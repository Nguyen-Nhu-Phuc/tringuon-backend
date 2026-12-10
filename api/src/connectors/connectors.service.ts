import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { constants, promises as fs } from 'fs';
import { ConfigService } from '@nestjs/config';
import {
  basename,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'path';
import {
  ConnectorStatus,
  ConnectorSyncRun,
  ConnectorSyncStatus,
  ConnectorType,
  DocumentStatus,
  IngestionJobStatus,
  ParseStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { IngestionQueueService } from '../queue/ingestion-queue.service';
import { ConnectorSyncQueueService } from '../queue/connector-sync-queue.service';
import {
  ALLOWED_EXTENSIONS,
  ALLOWED_MIME_TYPES,
  DEFAULT_MAX_UPLOAD_BYTES,
} from '../common/constants/upload.constants';
import {
  DriveReconnectRequired, encryptDriveToken, driveOAuthConfig, refreshDriveAccess,
  type DriveConfig,
} from './drive-credentials';
import type { AuthUser } from '../auth/types/auth-user.type';

const HOUR_MS = 60 * 60_000;

const EXT_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx':
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
};

const DRIVE_EXPORTS: Record<string, { extension: string; mimeType: string }> = {
  'application/vnd.google-apps.document': {
    extension: '.txt',
    mimeType: 'text/plain',
  },
  'application/vnd.google-apps.spreadsheet': {
    extension: '.xlsx',
    mimeType: EXT_MIME['.xlsx'],
  },
  'application/vnd.google-apps.presentation': {
    extension: '.pdf',
    mimeType: 'application/pdf',
  },
};

type DriveAcl = {
  email: string | null;
  domain: string | null;
  type: string;
  role: string;
};

type DrivePermission = {
  emailAddress?: string;
  domain?: string;
  type?: string;
  role?: string;
  deleted?: boolean;
};

type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
};

const connectorSummary = {
  id: true,
  organizationId: true,
  knowledgeBaseId: true,
  type: true,
  name: true,
  status: true,
  lastSyncAt: true,
  createdAt: true,
} satisfies Prisma.ConnectorSelect;

@Injectable()
export class ConnectorsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly storage: StorageService,
    private readonly ingestionQueue: IngestionQueueService,
    private readonly syncQueue: ConnectorSyncQueueService,
  ) {}

  async list(orgId: string) {
    const connectors = await this.prisma.connector.findMany({
      where: { organizationId: orgId },
      orderBy: { createdAt: 'desc' },
      select: {
        ...connectorSummary,
        config: true,
        nextSyncAt: true,
        syncRuns: { orderBy: { createdAt: 'desc' }, take: 3 },
      },
    });
    return connectors.map(({ config, ...connector }) => {
      const drive = config as DriveConfig;
      return {
        ...connector,
        ...(connector.type === ConnectorType.google_drive ? {
          driveEmail: drive.driveEmail ?? null,
          driveConnection: connector.status === ConnectorStatus.paused
            ? 'reconnect' : drive.refreshTokenEncrypted ? 'connected' : 'legacy',
        } : {}),
      };
    });
  }

  async create(
    orgId: string,
    user: AuthUser,
    body: {
      knowledgeBaseId: string;
      type:
        | 'local_folder'
        | 'google_drive'
        | 'notion'
        | 'confluence'
        | 'slack_export';
      name: string;
      config: Record<string, unknown>;
    },
  ) {
    const kb = await this.prisma.knowledgeBase.findFirst({
      where: {
        id: body.knowledgeBaseId,
        organizationId: orgId,
        deletedAt: null,
      },
    });
    if (!kb) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Knowledge base not found',
      });
    }
    if (body.type === 'google_drive') {
      if (
        typeof body.config.folderId !== 'string' ||
        !/^[A-Za-z0-9_-]+$/.test(body.config.folderId) ||
        typeof body.config.accessToken !== 'string' ||
        !body.config.accessToken.trim() ||
        body.config.accessToken.length > 8192
      ) {
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          message:
            'Google Drive requires a valid folderId and OAuth accessToken',
        });
      }
    } else {
      const key = body.type === 'local_folder' ? 'folderPath' : 'exportPath';
      this.validateFolderPath(body.config[key]);
    }

    return this.prisma.connector.create({
      select: connectorSummary,
      data: {
        organizationId: orgId,
        knowledgeBaseId: body.knowledgeBaseId,
        type: body.type as ConnectorType,
        name: body.name.trim(),
        config: body.type === 'google_drive'
          ? { folderId: String(body.config.folderId), accessToken: String(body.config.accessToken).trim() }
          : body.config as Prisma.InputJsonValue,
        createdBy: user.id,
      },
    });
  }

  private validateFolderPath(value: unknown): asserts value is string {
    if (
      !this.config.get<string>('CONNECTOR_IMPORT_ROOT') ||
      typeof value !== 'string' ||
      !value.trim() ||
      isAbsolute(value) ||
      value.split(sep).includes('..')
    ) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message:
          'Folder connectors require a configured import root and an organization-relative folder path',
      });
    }
  }

  private async importFolder(orgId: string, value: unknown) {
    this.validateFolderPath(value);
    const configuredRoot = this.config.getOrThrow<string>(
      'CONNECTOR_IMPORT_ROOT',
    );
    if (!isAbsolute(configuredRoot))
      throw new Error('CONNECTOR_IMPORT_ROOT must be absolute');
    const root = await fs.realpath(configuredRoot);
    const orgRoot = join(root, orgId);
    if ((await fs.realpath(orgRoot)) !== orgRoot) {
      throw new Error('Organization import root must be a real directory');
    }
    const folder = resolve(orgRoot, value);
    const rel = relative(orgRoot, folder);
    if (
      rel === '..' ||
      rel.startsWith(`..${sep}`) ||
      isAbsolute(rel) ||
      (await fs.realpath(folder)) !== folder
    ) {
      throw new Error(
        'Import folder must be inside the organization import root without symbolic links',
      );
    }
    return folder;
  }

  private async readImportFile(file: string) {
    if ((await fs.realpath(file)) !== file) {
      throw new Error('Symbolic links are not supported in import folders');
    }
    const handle = await fs.open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > DEFAULT_MAX_UPLOAD_BYTES) {
        throw new Error(
          'Import file is not a regular file within the upload size limit',
        );
      }
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }

  syncNow(orgId: string, connectorId: string): Promise<ConnectorSyncRun>;
  syncNow(orgId: string, connectorId: string, scheduled: true): Promise<ConnectorSyncRun | null>;
  async syncNow(orgId: string, connectorId: string, scheduled = false) {
    const run = await this.prisma.$transaction(async (tx) => {
      const [connector] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM connectors
        WHERE id = ${connectorId}::uuid AND organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      if (!connector) {
        if (scheduled) return null;
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Connector not found',
        });
      }
      const current = await tx.connector.findUniqueOrThrow({ where: { id: connectorId } });
      if (scheduled && (!current.nextSyncAt || current.nextSyncAt.getTime() > Date.now())) return null;
      if (current.status === ConnectorStatus.paused) {
        throw new ConflictException('Reconnect Google Drive before syncing');
      }
      if (current.nextSyncAt) {
        await tx.connector.update({
          where: { id: connectorId },
          data: { nextSyncAt: new Date(Date.now() + HOUR_MS) },
        });
      }
      const activeRun = await tx.connectorSyncRun.findFirst({
        where: { connectorId, status: { in: ['queued', 'running'] } },
      });
      return (
        activeRun ??
        tx.connectorSyncRun.create({
          data: {
            connectorId,
            organizationId: orgId,
            status: ConnectorSyncStatus.queued,
          },
        })
      );
    });
    if (run?.status === ConnectorSyncStatus.queued)
      void this.syncQueue.enqueue(run.id);
    return run;
  }

  async runSync(runId: string) {
    const run = await this.prisma.connectorSyncRun.findUnique({
      where: { id: runId },
      include: { connector: true },
    });
    if (
      !run ||
      run.status === ConnectorSyncStatus.succeeded ||
      run.status === ConnectorSyncStatus.failed
    )
      return;

    await this.prisma.connectorSyncRun.update({
      where: { id: runId },
      data: { status: ConnectorSyncStatus.running, startedAt: new Date() },
    });

    try {
      const kb = await this.prisma.knowledgeBase.findFirst({
        where: {
          id: run.connector.knowledgeBaseId,
          organizationId: run.organizationId,
          status: 'active',
          deletedAt: null,
        },
        select: { id: true },
      });
      if (run.connector.status === ConnectorStatus.paused) throw new DriveReconnectRequired();
      if (!kb) throw new Error('Connector knowledge base is unavailable');
      let stats: Record<string, unknown>;
      switch (run.connector.type) {
        case ConnectorType.local_folder:
          stats = await this.syncLocalFolder(run.connector);
          break;
        case ConnectorType.google_drive:
          stats = await this.syncGoogleDrive(run.connector);
          break;
        case ConnectorType.notion:
          stats = await this.syncExportFolder(run.connector, 'notion');
          break;
        case ConnectorType.confluence:
          stats = await this.syncExportFolder(run.connector, 'confluence');
          break;
        case ConnectorType.slack_export:
          stats = await this.syncSlackExport(run.connector);
          break;
        default:
          throw new Error(`Unsupported connector type: ${run.connector.type}`);
      }

      await this.prisma.connectorSyncRun.update({
        where: { id: runId },
        data: {
          status: ConnectorSyncStatus.succeeded,
          stats: stats as Prisma.InputJsonValue,
          finishedAt: new Date(),
        },
      });
      await this.prisma.connector.update({
        where: { id: run.connectorId },
        data: {
          lastSyncAt: new Date(),
          status: ConnectorStatus.active,
          cursor: (stats.cursor || {}) as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.prisma.connectorSyncRun.update({
        where: { id: runId },
        data: {
          status: ConnectorSyncStatus.failed,
          error: message,
          finishedAt: new Date(),
        },
      });
      await this.prisma.connector.update({
        where: { id: run.connectorId },
        data: err instanceof DriveReconnectRequired
          ? { status: ConnectorStatus.paused, nextSyncAt: null }
          : { status: ConnectorStatus.error },
      });
    }
  }

  private async syncLocalFolder(connector: {
    id: string;
    organizationId: string;
    knowledgeBaseId: string;
    createdBy: string;
    config: unknown;
  }) {
    const cfg = (connector.config || {}) as { folderPath?: string };
    const folderPath = await this.importFolder(
      connector.organizationId,
      cfg.folderPath,
    );
    const entries = await fs.readdir(folderPath, { withFileTypes: true });
    let created = 0;
    let updated = 0;
    let skipped = 0;

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      const full = join(folderPath, name);
      const ext = extname(name).toLowerCase();
      if (!(ALLOWED_EXTENSIONS as readonly string[]).includes(ext)) {
        skipped += 1;
        continue;
      }
      const mime = EXT_MIME[ext] || 'application/octet-stream';
      if (!(ALLOWED_MIME_TYPES as readonly string[]).includes(mime)) {
        skipped += 1;
        continue;
      }
      const buf = await this.readImportFile(full);
      const checksum = createHash('sha256').update(buf).digest('hex');
      const externalId = full;
      const result = await this.upsertExternalDocument({
        orgId: connector.organizationId,
        kbId: connector.knowledgeBaseId,
        userId: connector.createdBy,
        title: basename(name),
        filename: name,
        mimeType: mime,
        buffer: buf,
        checksum,
        externalId,
        externalSource: `local_folder:${connector.id}`,
      });
      if (result === 'created') created += 1;
      else if (result === 'updated') updated += 1;
      else skipped += 1;
    }

    return {
      created,
      updated,
      skipped,
      cursor: { scannedAt: new Date().toISOString() },
    };
  }

  private async syncGoogleDrive(connector: {
    id: string;
    organizationId: string;
    knowledgeBaseId: string;
    createdBy: string;
    config: unknown;
    cursor: unknown;
  }) {
    const config = (connector.config || {}) as DriveConfig;
    const { folderId, refreshTokenEncrypted } = config;
    let accessToken = config.accessToken;
    if (refreshTokenEncrypted) {
      const refreshed = await refreshDriveAccess(this.config, connector.id, refreshTokenEncrypted);
      accessToken = refreshed.accessToken;
      if (refreshed.encryptedRefreshToken) {
        await this.prisma.connector.update({
          where: { id: connector.id },
          data: { config: { ...config, refreshTokenEncrypted: refreshed.encryptedRefreshToken } },
        });
      }
    }
    if (
      !folderId ||
      !/^[A-Za-z0-9_-]+$/.test(folderId) ||
      !accessToken?.trim()
    ) {
      throw new Error(
        'Google Drive requires a valid folder ID and OAuth access token',
      );
    }

    const headers = { Authorization: `Bearer ${accessToken.trim()}` };
    const externalSource = `google_drive:${connector.id}`;
    const listUrl = new URL('https://www.googleapis.com/drive/v3/files');
    listUrl.searchParams.set('q', `'${folderId}' in parents and trashed=false`);
    listUrl.searchParams.set(
      'fields',
      'nextPageToken,incompleteSearch,files(id,name,mimeType,size)',
    );
    listUrl.searchParams.set('pageSize', '100');
    listUrl.searchParams.set('supportsAllDrives', 'true');
    listUrl.searchParams.set('includeItemsFromAllDrives', 'true');

    const documents = await this.prisma.document.findMany({
      where: {
        organizationId: connector.organizationId,
        externalSource,
        deletedAt: null,
      },
      select: { id: true, externalId: true },
    });
    const unlisted = new Map(documents.map((doc) => [doc.externalId, doc.id]));
    const counts = { created: 0, updated: 0, skipped: 0 };
    let pageToken: string | undefined;
    try {
      do {
        if (pageToken) listUrl.searchParams.set('pageToken', pageToken);
        const response = await fetch(listUrl, {
          headers,
          signal: AbortSignal.timeout(30_000),
        });
        if (response.status === 401 && refreshTokenEncrypted) throw new DriveReconnectRequired();
        if (!response.ok)
          throw new Error(`Drive list failed (${response.status})`);
        const page = (await response.json()) as {
          nextPageToken?: string;
          incompleteSearch?: boolean;
          files?: DriveFile[];
        };
        if (page.incompleteSearch)
          throw new Error('Drive returned an incomplete file list');

        for (const file of page.files || []) {
          const documentId = unlisted.get(file.id);
          unlisted.delete(file.id);
          const fileUrl = new URL(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}`,
          );
          const format = DRIVE_EXPORTS[file.mimeType];
          const mimeType =
            format?.mimeType ||
            ((ALLOWED_MIME_TYPES as readonly string[]).includes(file.mimeType)
              ? file.mimeType
              : EXT_MIME[extname(file.name).toLowerCase()]);
          if (
            (!format &&
              file.mimeType.startsWith('application/vnd.google-apps.')) ||
            !mimeType
          ) {
            if (documentId) {
              await this.updateExternalAcl(
                connector.organizationId,
                documentId,
                [],
              );
            }
            counts.skipped += 1;
            continue;
          }

          const externalAcl = await this.listDrivePermissions(
            fileUrl,
            headers,
          ).catch(async (error: unknown) => {
            if (documentId)
              await this.updateExternalAcl(
                connector.organizationId,
                documentId,
                [],
              );
            throw error;
          });
          if (documentId) {
            await this.updateExternalAcl(
              connector.organizationId,
              documentId,
              externalAcl,
            );
          }
          if (Number(file.size) > DEFAULT_MAX_UPLOAD_BYTES) {
            counts.skipped += 1;
            continue;
          }

          if (format) {
            fileUrl.pathname += '/export';
            fileUrl.searchParams.set('mimeType', format.mimeType);
          } else {
            fileUrl.searchParams.set('alt', 'media');
            fileUrl.searchParams.set('supportsAllDrives', 'true');
          }
          const download = await fetch(fileUrl, {
            headers,
            signal: AbortSignal.timeout(60_000),
          });
          if (!download.ok) {
            if (download.status === 403 || download.status === 404) {
              counts.skipped += 1;
              continue;
            }
            throw new Error(`Drive download failed (${download.status})`);
          }
          const buffer = Buffer.from(await download.arrayBuffer());
          if (buffer.byteLength > DEFAULT_MAX_UPLOAD_BYTES) {
            counts.skipped += 1;
            continue;
          }
          const name = file.name || file.id;
          const result = await this.upsertExternalDocument({
            orgId: connector.organizationId,
            kbId: connector.knowledgeBaseId,
            userId: connector.createdBy,
            title: name,
            filename:
              format && !name.toLowerCase().endsWith(format.extension)
                ? name + format.extension
                : name,
            mimeType,
            buffer,
            checksum: createHash('sha256').update(buffer).digest('hex'),
            externalId: file.id,
            externalSource,
            externalAcl,
          });
          counts[result] += 1;
        }
        pageToken = page.nextPageToken;
      } while (pageToken);
    } finally {
      for (const documentId of unlisted.values()) {
        await this.updateExternalAcl(connector.organizationId, documentId, []);
      }
    }
    return { ...counts, cursor: { syncedAt: new Date().toISOString() } };
  }

  private async listDrivePermissions(
    fileUrl: URL,
    headers: Record<string, string>,
  ) {
    const url = new URL(fileUrl);
    url.pathname += '/permissions';
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set(
      'fields',
      'nextPageToken,permissions(emailAddress,type,role,domain,deleted)',
    );
    const acl: DriveAcl[] = [];
    let pageToken: string | undefined;
    do {
      if (pageToken) url.searchParams.set('pageToken', pageToken);
      const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 403 || response.status === 404) return [];
      if (!response.ok)
        throw new Error(`Drive permissions lookup failed (${response.status})`);
      const data = (await response.json()) as {
        nextPageToken?: string;
        permissions?: DrivePermission[];
      };
      for (const permission of data.permissions || []) {
        if (permission.deleted) continue;
        acl.push({
          email: permission.emailAddress || null,
          type: permission.type || '',
          role: permission.role || '',
          domain: permission.domain || null,
        });
      }
      pageToken = data.nextPageToken;
    } while (pageToken);
    return acl;
  }

  /** Notion / Confluence: sync markdown/text export folder (or API dump). */
  private async syncExportFolder(
    connector: {
      id: string;
      organizationId: string;
      knowledgeBaseId: string;
      createdBy: string;
      config: unknown;
    },
    source: 'notion' | 'confluence',
  ) {
    const cfg = (connector.config || {}) as { exportPath?: string };
    const folderPath = await this.importFolder(
      connector.organizationId,
      cfg.exportPath,
    );
    const entries = await fs.readdir(folderPath, { withFileTypes: true });
    let created = 0;
    let updated = 0;
    let skipped = 0;
    const allowed = new Set([
      '.md',
      '.markdown',
      '.txt',
      '.html',
      '.pdf',
      '.docx',
    ]);

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      const full = join(folderPath, name);
      const ext = extname(name).toLowerCase();
      if (!allowed.has(ext)) {
        skipped += 1;
        continue;
      }
      const mime = EXT_MIME[ext] || 'text/plain';
      const buf = await this.readImportFile(full);
      const checksum = createHash('sha256').update(buf).digest('hex');
      const result = await this.upsertExternalDocument({
        orgId: connector.organizationId,
        kbId: connector.knowledgeBaseId,
        userId: connector.createdBy,
        title: basename(name, ext),
        filename: name,
        mimeType: mime,
        buffer: buf,
        checksum,
        externalId: full,
        externalSource: `${source}:${connector.id}`,
      });
      if (result === 'created') created += 1;
      else if (result === 'updated') updated += 1;
      else skipped += 1;
    }

    return {
      created,
      updated,
      skipped,
      cursor: { scannedAt: new Date().toISOString() },
    };
  }

  /** Slack workspace export: channel JSON → markdown notes. */
  private async syncSlackExport(connector: {
    id: string;
    organizationId: string;
    knowledgeBaseId: string;
    createdBy: string;
    config: unknown;
  }) {
    const cfg = (connector.config || {}) as { exportPath?: string };
    const root = await this.importFolder(
      connector.organizationId,
      cfg.exportPath,
    );

    let created = 0;
    let updated = 0;
    let skipped = 0;
    const channels = await fs.readdir(root, { withFileTypes: true });

    for (const entry of channels) {
      if (!entry.isDirectory()) continue;
      const channel = entry.name;
      const channelDir = join(root, channel);
      if ((await fs.realpath(channelDir)) !== channelDir) continue;
      const files = (
        await fs.readdir(channelDir, { withFileTypes: true })
      ).filter((file) => file.isFile() && file.name.endsWith('.json'));
      const lines: string[] = [`# Slack #${channel}`, ''];
      for (const file of files.slice(0, 50)) {
        try {
          const raw = (
            await this.readImportFile(join(channelDir, file.name))
          ).toString('utf8');
          const msgs = JSON.parse(raw) as Array<{
            user?: string;
            text?: string;
            ts?: string;
          }>;
          for (const m of msgs) {
            if (!m.text) continue;
            lines.push(`- **${m.user || 'user'}** (${m.ts || ''}): ${m.text}`);
          }
        } catch {
          skipped += 1;
        }
      }
      if (lines.length <= 2) {
        skipped += 1;
        continue;
      }
      const content = lines.join('\n');
      const buf = Buffer.from(content, 'utf8');
      const checksum = createHash('sha256').update(buf).digest('hex');
      const result = await this.upsertExternalDocument({
        orgId: connector.organizationId,
        kbId: connector.knowledgeBaseId,
        userId: connector.createdBy,
        title: `Slack #${channel}`,
        filename: `${channel}.md`,
        mimeType: 'text/markdown',
        buffer: buf,
        checksum,
        externalId: channelDir,
        externalSource: `slack_export:${connector.id}`,
      });
      if (result === 'created') created += 1;
      else if (result === 'updated') updated += 1;
      else skipped += 1;
    }

    return {
      created,
      updated,
      skipped,
      cursor: { scannedAt: new Date().toISOString() },
    };
  }

  private async upsertExternalDocument(params: {
    orgId: string;
    kbId: string;
    userId: string;
    title: string;
    filename: string;
    mimeType: string;
    buffer: Buffer;
    checksum: string;
    externalId: string;
    externalSource: string;
    externalAcl?: DriveAcl[];
  }): Promise<'created' | 'updated' | 'skipped'> {
    const existing = await this.prisma.document.findFirst({
      where: {
        organizationId: params.orgId,
        externalSource: params.externalSource,
        externalId: params.externalId,
        deletedAt: null,
      },
      include: { currentVersion: true },
    });

    if (
      existing?.contentChecksum &&
      existing.currentVersion?.checksumSha256 === params.checksum &&
      !existing.pendingVersionId &&
      existing.status === DocumentStatus.ready
    ) {
      return 'skipped';
    }

    if (!existing) {
      const expired = await this.prisma.document.findFirst({
        where: {
          organizationId: params.orgId,
          externalSource: params.externalSource,
          externalId: params.externalId,
          contentChecksum: params.checksum,
          retentionExpiredAt: { not: null },
        },
        select: { id: true },
      });
      if (expired) return 'skipped';
    }

    const documentId = existing?.id ?? randomUUID();
    const versionId = randomUUID();
    const storageKey = `orgs/${params.orgId}/kbs/${params.kbId}/documents/${documentId}/versions/${versionId}/${params.filename}`;

    await this.storage.putObject({
      key: storageKey,
      body: params.buffer,
      contentType: params.mimeType,
    });

    const job = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM documents WHERE id = ${documentId}::uuid FOR UPDATE`;
      const latest = await tx.documentVersion.findFirst({
        where: { documentId },
        orderBy: { versionNumber: 'desc' },
        select: { versionNumber: true },
      });
      const versionNumber = (latest?.versionNumber ?? 0) + 1;
      const aclJson = (params.externalAcl || []) as Prisma.InputJsonValue;
      if (!existing) {
        await tx.document.create({
          data: {
            id: documentId,
            organizationId: params.orgId,
            knowledgeBaseId: params.kbId,
            title: params.title,
            status: DocumentStatus.pending,
            createdBy: params.userId,
            externalId: params.externalId,
            externalSource: params.externalSource,
            contentChecksum: params.checksum,
            externalAcl: aclJson,
          },
        });
      } else {
        await tx.document.update({
          where: { id: documentId },
          data: {
            title: params.title,
            contentChecksum: params.checksum,
            externalAcl: aclJson,
          },
        });
      }

      if (params.externalAcl && !existing) {
        await this.replaceExternalGrants(
          tx,
          params.orgId,
          documentId,
          params.externalAcl,
        );
      }

      await tx.documentVersion.create({
        data: {
          id: versionId,
          documentId,
          organizationId: params.orgId,
          versionNumber,
          storageKey,
          mimeType: params.mimeType,
          byteSize: BigInt(params.buffer.byteLength),
          checksumSha256: params.checksum,
          parseStatus: ParseStatus.pending,
          originalFilename: params.filename,
          createdBy: params.userId,
        },
      });

      const document = await tx.document.findUniqueOrThrow({
        where: { id: documentId },
      });
      await tx.document.update({
        where: { id: documentId },
        data:
          document.status === DocumentStatus.ready
            ? { pendingVersionId: versionId }
            : {
                currentVersionId: versionId,
                pendingVersionId: null,
                status: DocumentStatus.pending,
              },
      });

      return tx.ingestionJob.create({
        data: {
          organizationId: params.orgId,
          documentId,
          documentVersionId: versionId,
          status: IngestionJobStatus.queued,
        },
      });
    });

    void this.ingestionQueue.enqueueParseChunk(job.id, job.dispatchId);

    return existing ? 'updated' : 'created';
  }

  private async updateExternalAcl(
    orgId: string,
    documentId: string,
    externalAcl: DriveAcl[],
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.document.update({
        where: { id: documentId, organizationId: orgId },
        data: { externalAcl: externalAcl as Prisma.InputJsonValue },
      });
      await this.replaceExternalGrants(tx, orgId, documentId, externalAcl);
    });
  }

  private async replaceExternalGrants(
    tx: Prisma.TransactionClient,
    orgId: string,
    documentId: string,
    externalAcl: DriveAcl[],
  ) {
    const emails = new Set(
      externalAcl.flatMap(({ type, email }) =>
        type === 'user' && email ? [email.toLowerCase()] : [],
      ),
    );
    const members = emails.size
      ? await tx.organizationMember.findMany({
          where: {
            organizationId: orgId,
            user: {
              emailVerifiedAt: { not: null },
              status: 'active',
              deletedAt: null,
            },
          },
          select: { user: { select: { id: true, email: true } } },
        })
      : [];
    const principalIds = members
      .filter(({ user }) => emails.has(user.email.toLowerCase()))
      .map(({ user }) => user.id);
    await tx.documentAcl.deleteMany({
      where: {
        documentId,
        principalType: 'external_user',
        principalId: { notIn: principalIds },
      },
    });
    if (principalIds.length) {
      await tx.documentAcl.createMany({
        data: principalIds.map((principalId) => ({
          documentId,
          principalType: 'external_user',
          principalId,
        })),
        skipDuplicates: true,
      });
    }
  }

  async rotateDriveToken(orgId: string, connectorId: string, value: string) {
    const accessToken = value.trim();
    if (!accessToken)
      throw new BadRequestException('Google Drive access token is required');
    const updated = await this.prisma.$executeRaw`
      UPDATE connectors
      SET config = jsonb_set(config, '{accessToken}', to_jsonb(${accessToken}::text)),
          updated_at = NOW()
      WHERE id = ${connectorId}::uuid
        AND organization_id = ${orgId}::uuid
        AND type = 'google_drive'
        AND status <> 'paused'
        AND NOT (config ? 'refreshTokenEncrypted')
    `;
    if (!updated)
      throw new NotFoundException('Google Drive connector not found');
    return { success: true };
  }

  async driveTarget(orgId: string, userId: string, target: {
    knowledgeBaseId?: string; connectorId?: string; folderId?: string; name?: string;
  }, db: Prisma.TransactionClient = this.prisma) {
    const member = await db.organizationMember.findFirst({
      where: {
        organizationId: orgId, userId, role: { in: ['owner', 'admin'] },
        organization: { deletedAt: null },
        user: { status: 'active', deletedAt: null },
      },
      select: { id: true },
    });
    if (!member) throw new ForbiddenException('Only organization administrators can connect Drive');
    const existing = target.connectorId
      ? await db.connector.findFirst({
          where: { id: target.connectorId, organizationId: orgId, type: 'google_drive' },
        })
      : null;
    if (target.connectorId && !existing) throw new NotFoundException('Google Drive connector not found');
    const folderId = existing ? (existing.config as DriveConfig).folderId : target.folderId;
    const knowledgeBaseId = existing?.knowledgeBaseId ?? target.knowledgeBaseId;
    const name = existing?.name ?? target.name?.trim();
    if (!folderId || !/^[A-Za-z0-9_-]+$/.test(folderId) || !knowledgeBaseId || !name || name.length < 2) {
      throw new BadRequestException('Select an active knowledge base and enter a Google Drive folder');
    }
    const kb = await db.knowledgeBase.findFirst({
      where: { id: knowledgeBaseId, organizationId: orgId, deletedAt: null, status: 'active' },
      select: { id: true },
    });
    if (!kb) throw new NotFoundException('Knowledge base not found');
    return { folderId, knowledgeBaseId, name, existing };
  }

  private async lockIdleDrive(tx: Prisma.TransactionClient, orgId: string, connectorId: string) {
    const [connector] = await tx.$queryRaw<Array<{ config: Prisma.JsonValue }>>`
      SELECT config FROM connectors WHERE id = ${connectorId}::uuid
        AND organization_id = ${orgId}::uuid AND type = 'google_drive' FOR UPDATE
    `;
    if (!connector) throw new NotFoundException('Google Drive connector not found');
    const running = await tx.connectorSyncRun.findFirst({
      where: { connectorId, status: { in: ['queued', 'running'] } },
      select: { id: true },
    });
    if (running) throw new ConflictException('Wait for the current synchronization to finish');
    return connector.config as DriveConfig;
  }

  async connectDrive(orgId: string, userId: string, target: {
    knowledgeBaseId: string; connectorId?: string; folderId: string; name: string;
  }, credentials: { email: string; refreshToken: string }) {
    const { key } = driveOAuthConfig(this.config);
    const connector = await this.prisma.$transaction(async (tx) => {
      if (target.connectorId) await this.lockIdleDrive(tx, orgId, target.connectorId);
      const { folderId, knowledgeBaseId, name, existing } = await this.driveTarget(orgId, userId, target, tx);
      if (folderId !== target.folderId || knowledgeBaseId !== target.knowledgeBaseId) {
        throw new ConflictException('The connector changed during authorization');
      }
      const id = existing?.id ?? randomUUID();
      const config = {
        folderId,
        driveEmail: credentials.email,
        refreshTokenEncrypted: encryptDriveToken(key, id, credentials.refreshToken),
      };
      const data = { config, status: ConnectorStatus.active, nextSyncAt: new Date() };
      return existing
        ? tx.connector.update({ where: { id }, data, select: { id: true } })
        : tx.connector.create({
            data: { ...data, id, name, organizationId: orgId, knowledgeBaseId, type: 'google_drive', createdBy: userId },
            select: { id: true },
          });
    });
    await this.syncNow(orgId, connector.id, true);
  }

  async disconnectDrive(orgId: string, connectorId: string) {
    await this.prisma.$transaction(async (tx) => {
      const { folderId } = await this.lockIdleDrive(tx, orgId, connectorId);
      await tx.connector.update({
        where: { id: connectorId },
        data: {
          status: ConnectorStatus.paused, nextSyncAt: null, config: { folderId },
        },
      });
    });
    return { success: true };
  }

  async remove(orgId: string, connectorId: string) {
    await this.prisma.connector.deleteMany({
      where: { id: connectorId, organizationId: orgId },
    });
    return { success: true };
  }
}
