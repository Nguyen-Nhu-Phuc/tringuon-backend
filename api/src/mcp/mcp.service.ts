import { takeCharacters } from '../common/utils/text.util';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { McpToken } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { SearchService } from '../search/search.service';
import { AuditService } from '../audit/audit.service';

@Injectable()
export class McpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly search: SearchService,
    private readonly audit: AuditService,
  ) {}

  private hash(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  async createToken(
    orgId: string,
    name: string,
    actorUserId: string,
    knowledgeBaseId?: string,
    allowTaskCreation = false,
  ) {
    if (knowledgeBaseId) {
      const kb = await this.prisma.knowledgeBase.findFirst({
        where: {
          id: knowledgeBaseId,
          organizationId: orgId,
          status: 'active',
          deletedAt: null,
        },
      });
      if (!kb) throw new NotFoundException('Knowledge base not found');
    }
    const scopes = ['search', 'get_document'];
    if (allowTaskCreation) scopes.push('create_task');
    if (knowledgeBaseId) scopes.push(`kb:${knowledgeBaseId}`);
    const raw = `akb_mcp_${randomBytes(24).toString('hex')}`;
    const row = await this.prisma.mcpToken.create({
      data: {
        organizationId: orgId,
        name: name.trim() || 'MCP token',
        tokenHash: this.hash(raw),
        scopes,
      },
    });
    await this.audit.log({
      organizationId: orgId,
      actorUserId,
      action: 'mcp.token_create',
      resourceType: 'mcp_token',
      resourceId: row.id,
    });
    return {
      id: row.id,
      name: row.name,
      scopes: row.scopes,
      token: raw,
      createdAt: row.createdAt,
    };
  }

  listTokens(orgId: string) {
    return this.prisma.mcpToken.findMany({
      where: { organizationId: orgId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        scopes: true,
        revokedAt: true,
        lastUsedAt: true,
        createdAt: true,
      },
    });
  }

  async revokeToken(orgId: string, tokenId: string, actorUserId: string) {
    await this.prisma.mcpToken.updateMany({
      where: { id: tokenId, organizationId: orgId },
      data: { revokedAt: new Date() },
    });
    await this.audit.log({
      organizationId: orgId,
      actorUserId,
      action: 'mcp.token_revoke',
      resourceType: 'mcp_token',
      resourceId: tokenId,
    });
    return { success: true };
  }

  async resolveToken(raw: string) {
    const token = await this.prisma.mcpToken.findFirst({
      where: { tokenHash: this.hash(raw), revokedAt: null },
    });
    if (!token) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Invalid MCP token',
      });
    }
    await this.prisma.mcpToken.update({
      where: { id: token.id },
      data: { lastUsedAt: new Date() },
    });
    return token;
  }

  listTasks(organizationId: string) {
    return this.prisma.mcpTask.findMany({
      where: { organizationId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
  }

  tools() {
    return {
      tools: [
        {
          name: 'search',
          description: 'Hybrid search over a knowledge base',
          inputSchema: {
            type: 'object',
            properties: {
              knowledgeBaseId: { type: 'string' },
              query: { type: 'string' },
              topK: { type: 'number' },
              verifiedOnly: { type: 'boolean' },
            },
            required: ['knowledgeBaseId', 'query'],
          },
        },
        {
          name: 'get_document',
          description: 'Get document metadata and recent chunks',
          inputSchema: {
            type: 'object',
            properties: {
              documentId: { type: 'string' },
            },
            required: ['documentId'],
          },
        },
        {
          name: 'create_task',
          description:
            'Create an organization follow-up task with a write-enabled token',
          inputSchema: {
            type: 'object',
            properties: {
              title: { type: 'string', maxLength: 200 },
              detail: { type: 'string', maxLength: 4000 },
            },
            required: ['title'],
          },
        },
      ],
    };
  }

  async callTool(token: McpToken, name: string, args: Record<string, unknown>) {
    const orgId = token.organizationId;
    const organization = await this.prisma.organization.findFirst({
      where: { id: orgId, deletedAt: null },
      select: { settings: true },
    });
    const settings = organization?.settings as
      { acl_mode?: string } | undefined;
    if (
      !organization ||
      !token.scopes.includes(name) ||
      (settings?.acl_mode === 'restricted' && name !== 'create_task')
    ) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message:
          'This organization or token does not permit the requested MCP tool',
      });
    }

    if (name === 'create_task') {
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      const detail = args.detail ?? '';
      if (
        !title ||
        title.length > 200 ||
        typeof detail !== 'string' ||
        detail.length > 4000
      ) {
        throw new BadRequestException(
          'Expected a title up to 200 characters and optional detail up to 4000 characters',
        );
      }
      return this.prisma.$transaction(async (tx) => {
        const task = await tx.mcpTask.create({
          data: { organizationId: orgId, tokenId: token.id, title, detail },
        });
        await tx.auditLog.create({
          data: {
            organizationId: orgId,
            action: 'agent.create_task',
            resourceType: 'task',
            resourceId: task.id,
            metadata: { tokenId: token.id },
          },
        });
        return task;
      });
    }

    const scopedKb = token.scopes
      .find((scope) => scope.startsWith('kb:'))
      ?.slice(3);
    if (name === 'search') {
      const kbId = String(args.knowledgeBaseId || '');
      const query = String(args.query || '').trim();
      const topK = args.topK === undefined ? 8 : Number(args.topK);
      if (
        !isUUID(kbId) ||
        !query ||
        !Number.isInteger(topK) ||
        topK < 1 ||
        topK > 50
      ) {
        throw new BadRequestException(
          'Expected a knowledge base ID, query, and topK between 1 and 50',
        );
      }
      if (scopedKb && scopedKb !== kbId) {
        throw new ForbiddenException(
          'Token does not permit this knowledge base',
        );
      }
      const result = await this.search.hybridSearch({
        organizationId: orgId,
        knowledgeBaseId: kbId,
        query,
        topK,
        verifiedOnly: args.verifiedOnly === true,
      });
      return {
        results: result.results.map((r) => ({
          chunkId: r.chunkId,
          documentId: r.documentId,
          title: r.title,
          score: r.score,
          snippet: takeCharacters(r.content, 400),
        })),
      };
    }

    if (name === 'get_document') {
      const documentId = String(args.documentId || '');
      if (!isUUID(documentId))
        throw new BadRequestException('Expected a document ID');
      const doc = await this.prisma.document.findFirst({
        where: {
          id: documentId,
          organizationId: orgId,
          knowledgeBaseId: scopedKb,
          knowledgeBase: { status: 'active', deletedAt: null },
          deletedAt: null,
          OR: [
            { externalSource: null },
            { externalSource: { not: { startsWith: 'google_drive:' } } },
          ],
        },
        select: {
          id: true,
          title: true,
          status: true,
          currentVersion: { select: { trustStatus: true } },
          kind: true,
          currentVersionId: true,
        },
      });
      if (!doc) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Document not found',
        });
      }
      const chunks = doc.currentVersionId
        ? await this.prisma.documentChunk.findMany({
            where: {
              documentId: doc.id,
              documentVersionId: doc.currentVersionId,
            },
            orderBy: { chunkIndex: 'asc' },
            take: 5,
            select: {
              id: true,
              chunkIndex: true,
              content: true,
              tokenCount: true,
            },
          })
        : [];
      return {
        id: doc.id,
        title: doc.title,
        status: doc.status,
        trustStatus: doc.currentVersion?.trustStatus ?? 'unverified',
        kind: doc.kind,
        chunks,
      };
    }

    throw new NotFoundException({
      code: 'UNKNOWN_TOOL',
      message: `Unknown tool: ${name}`,
    });
  }
}
