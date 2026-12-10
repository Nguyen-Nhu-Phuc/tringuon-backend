import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AiClientService } from '../ai/ai-client.service';
import { readOrgAiPrefs } from '../ai/ai-prefs';
import { UsageService } from '../usage/usage.service';
import { reciprocalRankFusion } from '../common/utils/rrf.util';
import { AclService } from '../acl/acl.service';

export type SearchHit = {
  chunkId: string;
  documentId: string;
  documentVersionId: string;
  knowledgeBaseId: string;
  content: string;
  tokenCount: number;
  metadata: Prisma.JsonValue;
  score: number;
  title?: string | null;
};

@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiClientService,
    private readonly usage: UsageService,
    private readonly acl: AclService,
  ) {}

  private async assertKb(orgId: string, kbId: string) {
    const kb = await this.prisma.knowledgeBase.findFirst({
      where: { id: kbId, organizationId: orgId, deletedAt: null },
    });
    if (!kb) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Knowledge base not found',
      });
    }
    return kb;
  }

  visibleDocumentIds(orgId: string, kbId: string, userId: string) {
    return this.acl.visibleDocumentIds(orgId, kbId, userId);
  }

  async hybridSearch(params: {
    organizationId: string;
    knowledgeBaseId: string;
    query: string;
    topK?: number;
    userId?: string;
    candidateMultiplier?: number;
    skipRerank?: boolean;
    verifiedOnly?: boolean;
  }): Promise<{ results: SearchHit[]; rewrittenQuery?: string }> {
    const topK = params.topK ?? 10;
    const mult = params.candidateMultiplier ?? 5;
    await this.assertKb(params.organizationId, params.knowledgeBaseId);

    const visibleDocs = await this.acl.visibleDocumentIds(
      params.organizationId,
      params.knowledgeBaseId,
      params.userId,
    );
    if (!visibleDocs.length) return { results: [] };

    const org = await this.prisma.organization.findUnique({
      where: { id: params.organizationId },
      select: { settings: true },
    });
    const prefs = readOrgAiPrefs(org?.settings);

    let vectorLiteral: string | undefined;
    try {
      const started = Date.now();
      const embed = await this.ai.embedTexts(
        [params.query],
        prefs.embeddingProvider,
      );
      vectorLiteral = `[${embed.embeddings[0].join(',')}]`;

      await this.usage.log({
        organizationId: params.organizationId,
        userId: params.userId,
        feature: 'embed',
        provider: embed.provider,
        model: embed.model,
        tokensIn: embed.tokens_in,
        latencyMs: Date.now() - started,
        metadata: { purpose: 'search_query' },
      });
    } catch {
      this.logger.warn('Query embedding unavailable, using keyword search');
    }

    type RawChunk = {
      id: string;
      document_id: string;
      document_version_id: string;
      knowledge_base_id: string;
      content: string;
      token_count: number;
      metadata: Prisma.JsonValue;
      score: number;
      title: string | null;
    };

    const docFilter = Prisma.sql`AND c.document_id = ANY(${`{${visibleDocs.join(',')}}`}::uuid[])`;
    const versionFilter = params.verifiedOnly
      ? Prisma.sql`AND (d.expires_at IS NULL OR d.expires_at > NOW())
        AND c.document_version_id = (
          SELECT v.id FROM document_versions v
          WHERE v.document_id = d.id AND v.trust_status = 'verified'
            AND v.parse_status = 'succeeded' AND v.embedding_status = 'ready'
          ORDER BY v.version_number DESC LIMIT 1
        )`
      : Prisma.sql`AND d.current_version_id = c.document_version_id AND d.status = 'ready'
          AND dv.trust_status <> 'rejected'`;

    const candidateLimit = Math.max(topK * mult, topK);

    const vectorRows = vectorLiteral
      ? await this.prisma.$queryRaw<RawChunk[]>`
      SELECT c.id, c.document_id, c.document_version_id, c.knowledge_base_id,
             c.content, c.token_count, c.metadata,
             (1 - (c.embedding <=> ${vectorLiteral}::vector))::float8 AS score,
             d.title
      FROM document_chunks c
      INNER JOIN documents d ON d.id = c.document_id AND d.deleted_at IS NULL
      INNER JOIN document_versions dv ON dv.id = c.document_version_id
        WHERE c.organization_id = ${params.organizationId}::uuid
        AND c.knowledge_base_id = ${params.knowledgeBaseId}::uuid
        AND c.embedding IS NOT NULL
        ${docFilter}
        ${versionFilter}
      ORDER BY c.embedding <=> ${vectorLiteral}::vector
      LIMIT ${candidateLimit}
    `
      : [];

    // Prefer websearch_to_tsquery; fall back to plainto if it errors
    let ftsRows: RawChunk[] = [];
    try {
      ftsRows = await this.prisma.$queryRaw<RawChunk[]>`
        SELECT c.id, c.document_id, c.document_version_id, c.knowledge_base_id,
               c.content, c.token_count, c.metadata,
               ts_rank(
                 to_tsvector('simple', c.content),
                 websearch_to_tsquery('simple', ${params.query})
               )::float8 AS score,
               d.title
        FROM document_chunks c
        INNER JOIN documents d ON d.id = c.document_id AND d.deleted_at IS NULL
        INNER JOIN document_versions dv ON dv.id = c.document_version_id
        WHERE c.organization_id = ${params.organizationId}::uuid
          AND c.knowledge_base_id = ${params.knowledgeBaseId}::uuid
                ${docFilter}
          ${versionFilter}
          AND to_tsvector('simple', c.content) @@ websearch_to_tsquery('simple', ${params.query})
        ORDER BY score DESC
        LIMIT ${candidateLimit}
      `;
    } catch {
      ftsRows = await this.prisma.$queryRaw<RawChunk[]>`
        SELECT c.id, c.document_id, c.document_version_id, c.knowledge_base_id,
               c.content, c.token_count, c.metadata,
               ts_rank(to_tsvector('simple', c.content), plainto_tsquery('simple', ${params.query}))::float8 AS score,
               d.title
        FROM document_chunks c
        INNER JOIN documents d ON d.id = c.document_id AND d.deleted_at IS NULL
        INNER JOIN document_versions dv ON dv.id = c.document_version_id
        WHERE c.organization_id = ${params.organizationId}::uuid
          AND c.knowledge_base_id = ${params.knowledgeBaseId}::uuid
                ${docFilter}
          ${versionFilter}
          AND to_tsvector('simple', c.content) @@ plainto_tsquery('simple', ${params.query})
        ORDER BY score DESC
        LIMIT ${candidateLimit}
      `;
    }

    const vectorList = vectorRows.map((r) => ({ id: r.id, item: r }));
    const ftsList = ftsRows.map((r) => ({ id: r.id, item: r }));

    const fused =
      vectorList.length === 0
        ? ftsList.map((x, i) => ({
            id: x.id,
            item: x.item,
            score: 1 / (60 + i + 1),
          }))
        : reciprocalRankFusion([vectorList, ftsList], 60);

    let candidates: SearchHit[] = fused.slice(0, candidateLimit).map((f) => ({
      chunkId: f.item.id,
      documentId: f.item.document_id,
      documentVersionId: f.item.document_version_id,
      knowledgeBaseId: f.item.knowledge_base_id,
      content: f.item.content,
      tokenCount: f.item.token_count,
      metadata: f.item.metadata,
      score: f.score,
      title: f.item.title,
    }));

    // Soft-boost verified sources when not in verifiedOnly mode
    if (!params.verifiedOnly && candidates.length > 0) {
      const versionIds = [
        ...new Set(candidates.map((c) => c.documentVersionId)),
      ];
      const trustRows = await this.prisma.documentVersion.findMany({
        where: { id: { in: versionIds } },
        select: {
          id: true,
          trustStatus: true,
          document: { select: { expiresAt: true } },
        },
      });
      const boost = new Map(
        trustRows.map((v) => [
          v.id,
          v.trustStatus === 'verified' &&
          (!v.document.expiresAt || v.document.expiresAt.getTime() > Date.now())
            ? 1.15
            : 1,
        ]),
      );
      candidates = candidates
        .map((c) => ({
          ...c,
          score: c.score * (boost.get(c.documentVersionId) ?? 1),
        }))
        .sort((a, b) => b.score - a.score);
    }

    if (!params.skipRerank && candidates.length > 1) {
      try {
        const reranked = await this.ai.rerank({
          query: params.query,
          documents: candidates.map((c) => ({
            id: c.chunkId,
            content: c.content,
            score: c.score,
          })),
          top_n: topK,
        });
        const byId = new Map(candidates.map((c) => [c.chunkId, c]));
        const ordered: SearchHit[] = [];
        for (const r of reranked.results) {
          const id = String(r.id || r.chunk_id || '');
          const hit = byId.get(id);
          if (hit) {
            ordered.push({
              ...hit,
              score: Number(r.rerank_score ?? r.score ?? hit.score),
            });
          }
        }
        if (ordered.length) candidates = ordered;
      } catch {
        // keep RRF order
      }
    }

    return { results: candidates.slice(0, topK) };
  }
}
