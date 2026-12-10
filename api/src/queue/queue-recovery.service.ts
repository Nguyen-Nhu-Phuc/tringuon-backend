import {
  Injectable,
  Logger,
  Optional,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ConnectorSyncQueueService } from './connector-sync-queue.service';
import { IngestionQueueService } from './ingestion-queue.service';

import { EmbeddingQueueService } from './embedding-queue.service';

const RECOVERY_INTERVAL_MS = 15_000;
const BATCH_SIZE = 100;

@Injectable()
export class QueueRecoveryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(QueueRecoveryService.name);
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ingestionQueue: IngestionQueueService,
    private readonly connectorQueue: ConnectorSyncQueueService,
    @Optional() private readonly embeddingQueue?: EmbeddingQueueService,
  ) {}

  onModuleInit() {
    void this.recover();
  }

  onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private async recover() {
    try {
      await Promise.allSettled([
        this.recoverIngestion(),
        this.recoverConnectors(),
        this.recoverEmbeddings(),
      ]).then((results) => {
        for (const result of results) {
          if (result.status === 'rejected') {
            this.logger.warn(`Queue recovery failed: ${String(result.reason)}`);
          }
        }
      });
    } finally {
      if (!this.stopped) {
        this.timer = setTimeout(
          () => void this.recover(),
          RECOVERY_INTERVAL_MS,
        );
      }
    }
  }

  private async recoverIngestion() {
    let after: string | undefined;
    while (!this.stopped) {
      const jobs: Array<{ id: string; dispatchId: string }> =
        await this.prisma.ingestionJob.findMany({
          where: { status: 'queued', id: after ? { gt: after } : undefined },
          orderBy: { id: 'asc' },
          take: BATCH_SIZE,
          select: { id: true, dispatchId: true },
        });
      if (!jobs.length) return;
      await Promise.all(
        jobs.map(({ id, dispatchId }) =>
          this.ingestionQueue.enqueueParseChunk(id, dispatchId),
        ),
      );
      after = jobs.at(-1)?.id;
    }
  }

  private async recoverEmbeddings() {
    const queue = this.embeddingQueue;
    if (!queue) return;
    let after: string | undefined;
    while (!this.stopped) {
      const versions: Array<{
        id: string;
        organizationId: string;
        embeddingDispatchId: string | null;
      }> = await this.prisma.documentVersion.findMany({
        where: {
          id: after ? { gt: after } : undefined,
          embeddingStatus: 'pending',
          embeddingDispatchId: { not: null },
          document: { deletedAt: null },
        },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
        select: { id: true, organizationId: true, embeddingDispatchId: true },
      });
      if (!versions.length) return;
      await Promise.all(
        versions.map(
          ({ id, organizationId, embeddingDispatchId }) =>
            embeddingDispatchId &&
            queue.enqueueEmbedVersion(id, organizationId, embeddingDispatchId),
        ),
      );
      after = versions.at(-1)?.id;
    }
  }

  private async recoverConnectors() {
    let after: string | undefined;
    while (!this.stopped) {
      const runs: Array<{ id: string }> =
        await this.prisma.connectorSyncRun.findMany({
          where: { status: 'queued', id: after ? { gt: after } : undefined },
          orderBy: { id: 'asc' },
          take: BATCH_SIZE,
          select: { id: true },
        });
      if (!runs.length) return;
      await Promise.all(runs.map(({ id }) => this.connectorQueue.enqueue(id)));
      after = runs.at(-1)?.id;
    }
  }
}
