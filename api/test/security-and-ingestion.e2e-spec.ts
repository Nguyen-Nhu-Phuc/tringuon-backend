import type { Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { Job, Queue } from 'bullmq';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AclService } from '../src/acl/acl.service';
import { AiClientService } from '../src/ai/ai-client.service';
import { AuditService } from '../src/audit/audit.service';
import { hashToken } from '../src/common/utils/token-hash.util';
import { ChatService } from '../src/chat/chat.service';
import { ConnectorsService } from '../src/connectors/connectors.service';
import { DocumentRetentionService } from '../src/documents/document-retention.service';
import { DocumentsService } from '../src/documents/documents.service';
import { EmbeddingProcessor } from '../src/ingestion/embedding.processor';
import { IngestionProcessor } from '../src/ingestion/ingestion.processor';
import { McpService } from '../src/mcp/mcp.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { OrganizationsService } from '../src/organizations/organizations.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { ConnectorSyncQueueService } from '../src/queue/connector-sync-queue.service';
import { EmbeddingQueueService } from '../src/queue/embedding-queue.service';
import {
  IngestionQueuePayload,
  IngestionQueueService,
} from '../src/queue/ingestion-queue.service';
import { QueueRecoveryService } from '../src/queue/queue-recovery.service';
import { SearchService } from '../src/search/search.service';
import { StorageService } from '../src/storage/storage.service';
import { UsageService } from '../src/usage/usage.service';

const databaseUrl = process.env.AKB_TEST_DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase('Organization security and ingestion regressions', () => {
  let prisma: PrismaService;
  let directory: string;
  let orgId: string;
  let kbId: string;
  let owner: Awaited<ReturnType<PrismaService['user']['create']>>;
  let member: typeof owner;
  let otherUser: typeof owner;

  beforeAll(async () => {
    prisma = new PrismaService({ datasourceUrl: databaseUrl });
    await prisma.$connect();
  });

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'akb-import-'));
    const makeUser = () =>
      prisma.user.create({
        data: {
          name: 'Regression test',
          email: `${randomUUID()}@example.test`,
          passwordHash: '-',
        },
      });
    [owner, member, otherUser] = await Promise.all([
      makeUser(),
      makeUser(),
      makeUser(),
    ]);
    const org = await prisma.organization.create({
      data: {
        name: 'Regression test',
        slug: randomUUID(),
        createdBy: owner.id,
      },
    });
    orgId = org.id;
    const kb = await prisma.knowledgeBase.create({
      data: {
        name: 'Regression test',
        organizationId: orgId,
        createdBy: owner.id,
      },
    });
    kbId = kb.id;
    await prisma.organizationMember.create({
      data: { organizationId: orgId, userId: owner.id, role: 'owner' },
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await prisma.user.deleteMany({
      where: { id: { in: [owner.id, member.id, otherUser.id] } },
    });
    await rm(directory, { recursive: true, force: true });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  function connectorService() {
    const storage = { putObject: jest.fn().mockResolvedValue(undefined) };
    const service = new ConnectorsService(
      prisma,
      new ConfigService({ CONNECTOR_IMPORT_ROOT: directory }),
      storage as unknown as StorageService,
      { enqueueParseChunk: jest.fn() } as unknown as IngestionQueueService,
      { enqueue: jest.fn() } as unknown as ConnectorSyncQueueService,
    );
    return { service, storage };
  }

  it('reserves the final invite use atomically', async () => {
    const token = randomUUID();
    const link = await prisma.inviteLink.create({
      data: {
        organizationId: orgId,
        createdBy: owner.id,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + 60_000),
        maxUses: 1,
      },
    });
    const service = new OrganizationsService(
      prisma,
      new AuditService(prisma),
      new ConfigService(),
      {} as NotificationsService,
    );

    const results = await Promise.allSettled([
      service.acceptInviteLink(token, member),
      service.acceptInviteLink(token, otherUser),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      await prisma.inviteLink.findUnique({ where: { id: link.id } }),
    ).toMatchObject({ useCount: 1 });
    expect(
      await prisma.organizationMember.count({
        where: { organizationId: orgId },
      }),
    ).toBe(2);
  });

  it('protects owners and serializes competing changes to owner roles', async () => {
    await prisma.organizationMember.createMany({
      data: [
        { organizationId: orgId, userId: member.id, role: 'admin' },
        { organizationId: orgId, userId: otherUser.id, role: 'owner' },
      ],
    });
    const service = new OrganizationsService(
      prisma,
      new AuditService(prisma),
      new ConfigService(),
      {} as NotificationsService,
    );

    await expect(
      service.updateMemberRole(orgId, owner.id, member, 'viewer'),
    ).rejects.toThrow('Insufficient role');
    await expect(service.removeMember(orgId, owner.id, member)).rejects.toThrow(
      'Insufficient role',
    );
    const results = await Promise.allSettled([
      service.updateMemberRole(orgId, owner.id, otherUser, 'member'),
      service.updateMemberRole(orgId, otherUser.id, owner, 'member'),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      await prisma.organizationMember.count({
        where: { organizationId: orgId, role: 'owner' },
      }),
    ).toBe(1);
  });

  it('records only one outcome when an organization request is reviewed concurrently', async () => {
    const request = await prisma.organizationCreateRequest.create({
      data: { name: 'Review test', slug: randomUUID(), requestedBy: member.id },
    });
    const service = new OrganizationsService(
      prisma,
      new AuditService(prisma),
      new ConfigService(),
      { notify: jest.fn() } as unknown as NotificationsService,
    );
    const admin = { ...owner, isPlatformAdmin: true };
    try {
      const results = await Promise.allSettled([
        service.approveCreateRequest(request.id, admin),
        service.rejectCreateRequest(request.id, admin),
      ]);
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      const reviewed = await prisma.organizationCreateRequest.findUniqueOrThrow(
        { where: { id: request.id } },
      );
      const org = await prisma.organization.findUnique({
        where: { slug: request.slug },
      });
      expect(reviewed.status).toBe(org ? 'approved' : 'rejected');
      expect(reviewed.organizationId).toBe(org?.id ?? null);
    } finally {
      await prisma.organizationCreateRequest.delete({
        where: { id: request.id },
      });
      await prisma.organization.deleteMany({ where: { slug: request.slug } });
    }
  });

  it('uses the latest chat history and rewrites before retrieval within the conversation KB', async () => {
    const conversation = await prisma.conversation.create({
      data: { organizationId: orgId, knowledgeBaseId: kbId, userId: owner.id },
    });
    await prisma.message.createMany({
      data: Array.from({ length: 14 }, (_, i) => ({
        conversationId: conversation.id,
        organizationId: orgId,
        role: 'user',
        content: `turn ${i}`,
        createdAt: new Date(1000 * i),
      })),
    });
    const search = {
      hybridSearch: jest.fn().mockResolvedValue({ results: [] }),
    };
    const ai = {
      rewriteQuery: jest.fn().mockResolvedValue({ query: 'rewritten query' }),
      generate: jest.fn().mockResolvedValue({
        answer: 'answer',
        model: 'mock',
        provider: 'mock',
        tokens_in: 1,
        tokens_out: 1,
      }),
    };
    const chat = new ChatService(
      prisma,
      search as unknown as SearchService,
      ai as unknown as AiClientService,
      {
        log: jest.fn(),
        assertWithinQuota: jest.fn(),
      } as unknown as UsageService,
      new AuditService(prisma),
      new ConfigService(),
    );
    const res = { setHeader: jest.fn(), write: jest.fn(), end: jest.fn() };
    const dto = {
      conversationId: conversation.id,
      message: 'new turn',
      rewrite: true,
    };
    await chat.chatStream(
      orgId,
      randomUUID(),
      owner,
      dto,
      res as unknown as Response,
    );
    expect(search.hybridSearch).not.toHaveBeenCalled();
    expect(
      await prisma.message.count({
        where: { conversationId: conversation.id },
      }),
    ).toBe(14);
    await chat.chatStream(orgId, kbId, owner, dto, res as unknown as Response);
    expect(search.hybridSearch).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'rewritten query' }),
    );
    expect(ai.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'new turn',
        history: Array.from({ length: 12 }, (_, i) => ({
          role: 'user',
          content: `turn ${i + 2}`,
        })),
      }),
    );
  });

  it('hides replies and excludes their content from later prompts after a source is revoked', async () => {
    await prisma.organization.update({
      where: { id: orgId },
      data: { settings: { acl_mode: 'restricted' } },
    });
    await prisma.organizationMember.create({
      data: { organizationId: orgId, userId: member.id, role: 'member' },
    });
    const doc = await prisma.document.create({
      data: {
        organizationId: orgId,
        knowledgeBaseId: kbId,
        title: 'Source',
        createdBy: owner.id,
      },
    });
    const grant = await prisma.documentAcl.create({
      data: {
        documentId: doc.id,
        principalType: 'user',
        principalId: member.id,
      },
    });
    const conversation = await prisma.conversation.create({
      data: { organizationId: orgId, knowledgeBaseId: kbId, userId: member.id },
    });
    const reply = await prisma.message.create({
      data: {
        organizationId: orgId,
        conversationId: conversation.id,
        role: 'assistant',
        content: 'Source-derived answer',
        sourceDocumentIds: [doc.id],
      },
    });
    const acl = new AclService(prisma);
    const search = {
      hybridSearch: jest.fn().mockResolvedValue({ results: [] }),
      visibleDocumentIds: acl.visibleDocumentIds.bind(acl),
    };
    const ai = {
      generate: jest.fn().mockResolvedValue({
        answer: 'new answer',
        model: 'mock',
        provider: 'mock',
        tokens_in: 1,
        tokens_out: 1,
      }),
    };
    const chat = new ChatService(
      prisma,
      search as unknown as SearchService,
      ai as unknown as AiClientService,
      {
        log: jest.fn(),
        assertWithinQuota: jest.fn(),
      } as unknown as UsageService,
      new AuditService(prisma),
      new ConfigService(),
    );
    await expect(
      chat.listMessages(orgId, conversation.id, member.id),
    ).resolves.toMatchObject([
      { id: reply.id, content: 'Source-derived answer' },
    ]);
    await prisma.documentAcl.delete({ where: { id: grant.id } });
    await expect(
      chat.listMessages(orgId, conversation.id, member.id),
    ).resolves.toMatchObject([
      { id: reply.id, content: '', citations: [], sourcesUnavailable: true },
    ]);
    await chat.chatStream(
      orgId,
      kbId,
      member,
      { conversationId: conversation.id, message: 'next', rewrite: false },
      {
        setHeader: jest.fn(),
        write: jest.fn(),
        end: jest.fn(),
      } as unknown as Response,
    );
    expect(ai.generate).toHaveBeenCalledWith(
      expect.objectContaining({ history: [] }),
    );
  });

  it('rejects out-of-organization ACL resources and restricted MCP reads', async () => {
    await prisma.organization.update({
      where: { id: orgId },
      data: { settings: { acl_mode: 'restricted' } },
    });
    const doc = await prisma.document.create({
      data: {
        title: 'Private',
        knowledgeBaseId: kbId,
        organizationId: orgId,
        createdBy: owner.id,
      },
    });
    const acl = new AclService(prisma);
    await expect(
      acl.assertDocInOrganization(randomUUID(), doc.id),
    ).rejects.toThrow('Document not found');
    await expect(
      acl.assertKbInOrganization(randomUUID(), kbId),
    ).rejects.toThrow('Knowledge base not found');
    await prisma.organizationMember.create({
      data: { organizationId: orgId, userId: member.id, role: 'member' },
    });
    const documents = new DocumentsService(
      prisma,
      {} as StorageService,
      new AuditService(prisma),
      new ConfigService(),
      {} as IngestionQueueService,
      acl,
    );
    await expect(documents.getOne(orgId, doc.id, member.id)).rejects.toThrow(
      'No permission',
    );
    await expect(
      documents.listVersions(orgId, doc.id, member.id),
    ).rejects.toThrow('No permission');
    await expect(
      documents.listChunks(orgId, doc.id, member.id),
    ).rejects.toThrow('No permission');
    await expect(documents.listJobs(orgId, doc.id, member.id)).rejects.toThrow(
      'No permission',
    );
    await expect(
      documents.softDelete(orgId, doc.id, member, 'member'),
    ).rejects.toThrow('No permission');
    await expect(
      documents.getOne(orgId, doc.id, owner.id),
    ).resolves.toMatchObject({ id: doc.id });

    const search = { hybridSearch: jest.fn() };
    const mcp = new McpService(
      prisma,
      search as unknown as SearchService,
      new AuditService(prisma),
    );
    const created = await mcp.createToken(
      orgId,
      'Test token',
      owner.id,
      kbId,
      true,
    );
    const token = await mcp.resolveToken(created.token);

    await expect(
      mcp.callTool(token, 'search', {
        knowledgeBaseId: kbId,
        query: 'private',
      }),
    ).rejects.toThrow('does not permit');
    await expect(
      mcp.callTool(token, 'get_document', { documentId: doc.id }),
    ).rejects.toThrow('does not permit');
    expect(search.hybridSearch).not.toHaveBeenCalled();
    const task = await mcp.callTool(token, 'create_task', {
      title: 'Follow up',
    });
    expect(await mcp.listTasks(orgId)).toContainEqual(task);
  });

  it('imports regular files from the organization directory and skips links', async () => {
    const { service, storage } = connectorService();
    const inbox = join(directory, orgId, 'inbox');
    await mkdir(inbox, { recursive: true });
    const outside = join(directory, 'outside.txt');
    await writeFile(outside, 'outside');
    await writeFile(join(inbox, 'allowed.txt'), 'allowed');
    await symlink(outside, join(inbox, 'linked.txt'));
    await symlink(directory, join(directory, orgId, 'linked-folder'));

    const create = (folderPath: string) =>
      service.create(orgId, owner, {
        type: 'local_folder',
        name: 'Inbox',
        knowledgeBaseId: kbId,
        config: { folderPath },
      });
    await expect(create('../')).rejects.toThrow('organization-relative');
    const linked = await create('linked-folder');
    const blocked = await service.syncNow(orgId, linked.id);
    await service.runSync(blocked.id);
    expect(
      await prisma.connectorSyncRun.findUnique({ where: { id: blocked.id } }),
    ).toMatchObject({ status: 'failed' });
    const connector = await create('inbox');
    const [first, second] = await Promise.all([
      service.syncNow(orgId, connector.id),
      service.syncNow(orgId, connector.id),
    ]);
    expect(first.id).toBe(second.id);
    await service.runSync(first.id);
    expect(storage.putObject).toHaveBeenCalledTimes(1);
    expect(
      await prisma.document.findMany({
        where: { organizationId: orgId },
        select: { title: true },
      }),
    ).toEqual([{ title: 'allowed.txt' }]);
  });

  it('exports native Drive files, follows pagination, and revokes grants without changing content', async () => {
    const { service, storage } = connectorService();
    await prisma.organization.update({
      where: { id: orgId },
      data: { settings: { acl_mode: 'restricted' } },
    });
    await prisma.organizationMember.create({
      data: { organizationId: orgId, userId: member.id },
    });
    await prisma.user.update({
      where: { id: member.id },
      data: { emailVerifiedAt: new Date() },
    });
    const connector = await service.create(orgId, owner, {
      type: 'google_drive',
      name: 'Drive',
      knowledgeBaseId: kbId,
      config: { folderId: 'folder', accessToken: 'initial-token' },
    });
    expect(connector).not.toHaveProperty('config');
    await service.rotateDriveToken(orgId, connector.id, 'replacement-token');

    let permissions = [
      { type: 'user', emailAddress: member.email, role: 'reader' },
    ];
    let permissionsUnavailable = false;
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, options) => {
        const url = new URL(String(input));
        expect(options?.headers).toEqual({
          Authorization: 'Bearer replacement-token',
        });
        if (url.pathname.endsWith('/permissions'))
          return permissionsUnavailable
            ? new Response(null, { status: 403 })
            : Response.json({ permissions });
        if (url.pathname.endsWith('/export')) {
          expect(url.searchParams.get('mimeType')).toBe('text/plain');
          return new Response('same content');
        }
        return Response.json(
          url.searchParams.has('pageToken')
            ? {
                files: [
                  {
                    id: 'doc',
                    name: 'Native document',
                    mimeType: 'application/vnd.google-apps.document',
                  },
                ],
              }
            : { nextPageToken: 'second-page', files: [] },
        );
      });

    await service.runSync((await service.syncNow(orgId, connector.id)).id);
    const doc = await prisma.document.findFirstOrThrow({
      where: { organizationId: orgId },
    });
    await prisma.document.update({
      where: { id: doc.id },
      data: { status: 'ready' },
    });
    const acl = new AclService(prisma);
    await acl.upsertDocAcl({
      documentId: doc.id,
      principalType: 'user',
      principalId: otherUser.id,
      permission: 'read',
    });
    expect(await acl.visibleDocumentIds(orgId, kbId, member.id)).toEqual([
      doc.id,
    ]);

    await prisma.organization.update({
      where: { id: orgId },
      data: { settings: { acl_mode: 'org_wide' } },
    });
    expect(await acl.visibleDocumentIds(orgId, kbId, owner.id)).toEqual([]);
    expect(await acl.visibleDocumentIds(orgId, kbId)).toEqual([]);

    permissions = [
      { type: 'group', emailAddress: member.email, role: 'reader' },
    ];
    await service.runSync((await service.syncNow(orgId, connector.id)).id);
    expect(await acl.visibleDocumentIds(orgId, kbId, member.id)).toEqual([]);
    expect(await acl.listDocAcls(doc.id)).toEqual([
      expect.objectContaining({
        principalId: otherUser.id,
        principalType: 'user',
      }),
    ]);
    expect(storage.putObject).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(8);

    permissions = [
      { type: 'user', emailAddress: member.email, role: 'reader' },
    ];
    await service.runSync((await service.syncNow(orgId, connector.id)).id);
    expect(await acl.visibleDocumentIds(orgId, kbId, member.id)).toEqual([
      doc.id,
    ]);
    permissionsUnavailable = true;
    await service.runSync((await service.syncNow(orgId, connector.id)).id);
    expect(await acl.visibleDocumentIds(orgId, kbId, member.id)).toEqual([]);
  });

  it('recovers a confirmed upload after enqueue fails and indexes it for search', async () => {
    const failure = new Error('Redis unavailable');
    const add = jest
      .fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue(undefined);
    const ingestionQueue = new IngestionQueueService({
      add,
    } as unknown as Queue);
    const buffer = Buffer.from('unique searchable phrase');
    const storage = {
      assertUploadedObject: jest.fn().mockResolvedValue(undefined),
      downloadObject: jest.fn().mockResolvedValue(buffer),
    } as unknown as StorageService;
    const acl = new AclService(prisma);
    const documents = new DocumentsService(
      prisma,
      storage,
      new AuditService(prisma),
      new ConfigService(),
      ingestionQueue,
      acl,
    );
    const confirmed = await documents.confirmUpload(
      orgId,
      kbId,
      owner,
      'owner',
      {
        title: 'Test upload',
        originalFilename: 'test.txt',
        storageKey: `orgs/${orgId}/kbs/${kbId}/documents/${randomUUID()}/versions/${randomUUID()}/test.txt`,
        mimeType: 'text/plain',
        byteSize: buffer.byteLength,
        checksum: createHash('sha256').update(buffer).digest('hex'),
      },
    );
    expect(confirmed.status).toBe('pending');
    expect(add).toHaveBeenCalledTimes(1);

    const recovery = new QueueRecoveryService(prisma, ingestionQueue, {
      enqueue: jest.fn(),
    } as unknown as ConnectorSyncQueueService);
    recovery.onModuleInit();
    try {
      for (
        let attempt = 0;
        attempt < 100 && add.mock.calls.length < 2;
        attempt++
      ) {
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
    } finally {
      recovery.onModuleDestroy();
    }
    expect(add).toHaveBeenCalledTimes(2);
    expect(add.mock.calls[0]).toEqual(add.mock.calls[1]);
    const payload = add.mock.calls[1][1] as IngestionQueuePayload;

    const ai = {
      parseAndChunk: jest.fn().mockResolvedValue({
        chunk_count: 1,
        chunks: [
          {
            chunk_index: 0,
            content: buffer.toString(),
            token_count: 3,
            metadata: {},
          },
        ],
      }),
      embedTexts: jest.fn().mockResolvedValue({
        provider: 'mock',
        model: 'mock',
        embeddings: [[1, 0]],
      }),
    } as unknown as AiClientService;
    const processor = new IngestionProcessor(prisma, storage, ai, {
      enqueueEmbedVersion: jest.fn(),
    } as unknown as EmbeddingQueueService);
    await processor.process({
      data: payload,
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as Job<IngestionQueuePayload>);
    const usage = { log: jest.fn() } as unknown as UsageService;
    const search = new SearchService(prisma, ai, usage, acl);
    const result = await search.hybridSearch({
      organizationId: orgId,
      knowledgeBaseId: kbId,
      query: 'searchable',
      userId: owner.id,
    });
    expect(result.results).toEqual([
      expect.objectContaining({ documentId: confirmed.id }),
    ]);

    const approvedVersion = confirmed.currentVersionId!;
    await documents.updateGovernance(orgId, confirmed.id, owner, 'owner', {
      versionId: approvedVersion,
      verify: true,
    });
    await prisma.documentVersion.update({
      where: { id: approvedVersion },
      data: { embeddingStatus: 'ready' },
    });

    const nextVersionId = randomUUID();
    const next = await documents.confirmUpload(orgId, kbId, owner, 'owner', {
      title: 'Test upload',
      documentId: confirmed.id,
      versionId: nextVersionId,
      storageKey: `orgs/${orgId}/kbs/${kbId}/documents/${confirmed.id}/versions/${nextVersionId}/test.txt`,
      mimeType: 'text/plain',
      byteSize: buffer.byteLength,
      checksum: createHash('sha256').update(buffer).digest('hex'),
    });
    expect(next).toMatchObject({
      status: 'ready',
      currentVersionId: confirmed.currentVersionId,
    });
    jest
      .mocked(ai.parseAndChunk)
      .mockRejectedValueOnce(new Error('Unreadable upload'));
    const nextJob = {
      data: add.mock.lastCall![1],
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as Job<IngestionQueuePayload>;
    await expect(processor.process(nextJob)).rejects.toThrow(
      'Unreadable upload',
    );
    await expect(
      documents.getOne(orgId, confirmed.id, owner.id),
    ).resolves.toMatchObject({
      status: 'ready',
      currentVersionId: confirmed.currentVersionId,
    });
    await documents.retryJob(orgId, next.ingestionJob.id, owner, 'owner');
    await processor.process({
      ...nextJob,
      data: add.mock.lastCall![1],
    } as Job<IngestionQueuePayload>);
    await expect(
      documents.getOne(orgId, confirmed.id, owner.id),
    ).resolves.toMatchObject({
      status: 'ready',
      currentVersionId: nextVersionId,
    });

    await expect(
      documents.updateGovernance(orgId, confirmed.id, owner, 'owner', {
        verify: true,
        versionId: approvedVersion,
      }),
    ).rejects.toThrow('The current version has changed');
    const verifiedQuery = {
      organizationId: orgId,
      knowledgeBaseId: kbId,
      query: 'searchable',
      userId: owner.id,
      verifiedOnly: true,
    };
    await expect(
      documents.listChunks(orgId, confirmed.id, owner.id, approvedVersion),
    ).resolves.toEqual([
      expect.objectContaining({ content: buffer.toString() }),
    ]);
    await expect(search.hybridSearch(verifiedQuery)).resolves.toMatchObject({
      results: [
        expect.objectContaining({ documentVersionId: approvedVersion }),
      ],
    });

    const embedding = new EmbeddingProcessor(prisma, ai, usage);
    const failedDispatch = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: nextVersionId },
    });
    jest
      .mocked(ai.embedTexts)
      .mockRejectedValueOnce(new Error('Embedding unavailable'));
    await expect(
      embedding.process({
        data: {
          organizationId: orgId,
          documentVersionId: nextVersionId,
          dispatchId: failedDispatch.embeddingDispatchId,
        },
        opts: { attempts: 1 },
        attemptsMade: 0,
      } as Parameters<EmbeddingProcessor['process']>[0]),
    ).rejects.toThrow('Embedding unavailable');
    await expect(
      documents.listVersions(orgId, confirmed.id, owner.id),
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: nextVersionId,
          embeddingStatus: 'failed',
        }),
      ]),
    );
    await documents.retryEmbedding(
      orgId,
      confirmed.id,
      nextVersionId,
      owner,
      'owner',
    );
    const retry = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: nextVersionId },
    });
    expect(retry.embeddingDispatchId).not.toBe(
      failedDispatch.embeddingDispatchId,
    );
    jest.mocked(ai.embedTexts).mockResolvedValueOnce({
      provider: 'mock',
      model: 'mock',
      tokens_in: 1,
      dimensions: 1536,
      embeddings: [[1, ...Array(1535).fill(0)]],
    });
    await embedding.process({
      data: {
        organizationId: orgId,
        documentVersionId: nextVersionId,
        dispatchId: retry.embeddingDispatchId,
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as Parameters<EmbeddingProcessor['process']>[0]);
    await documents.updateGovernance(orgId, confirmed.id, owner, 'owner', {
      versionId: nextVersionId,
      verify: true,
    });
    jest
      .mocked(ai.embedTexts)
      .mockRejectedValueOnce(new Error('Use keyword search for this fixture'));
    await expect(search.hybridSearch(verifiedQuery)).resolves.toMatchObject({
      results: [expect.objectContaining({ documentVersionId: nextVersionId })],
    });

    jest
      .mocked(ai.embedTexts)
      .mockRejectedValueOnce(new Error('Embedding unavailable'));
    await expect(
      search.hybridSearch({
        organizationId: orgId,
        knowledgeBaseId: kbId,
        query: 'searchable',
        userId: owner.id,
      }),
    ).resolves.toMatchObject({
      results: [expect.objectContaining({ documentVersionId: nextVersionId })],
    });
  });

  it('expires documents only after retention is explicitly enabled', async () => {
    const document = await prisma.document.create({
      data: {
        organizationId: orgId,
        knowledgeBaseId: kbId,
        title: 'Old',
        createdAt: new Date('2020-01-01'),
        createdBy: owner.id,
      },
    });
    const organizations = new OrganizationsService(
      prisma,
      new AuditService(prisma),
      new ConfigService(),
      {} as NotificationsService,
    );
    const retention = new DocumentRetentionService(prisma);
    await organizations.update(orgId, owner, {
      settings: { retention_days: 1 },
    });
    await retention.expireDocuments();
    expect(
      await prisma.document.findUnique({ where: { id: document.id } }),
    ).toMatchObject({ deletedAt: null });

    await organizations.update(orgId, owner, {
      settings: { retention_enabled: true },
    });
    await retention.expireDocuments();
    expect(
      await prisma.document.findUnique({ where: { id: document.id } }),
    ).toMatchObject({
      deletedAt: expect.any(Date),
      retentionExpiredAt: expect.any(Date),
    });
  });
});
