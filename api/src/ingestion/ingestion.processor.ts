import { randomUUID } from 'node:crypto';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import {
  DocumentStatus,
  IngestionJobStatus,
  ParseStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { AiClientService } from '../ai/ai-client.service';
import { EmbeddingQueueService } from '../queue/embedding-queue.service';
import { INGESTION_QUEUE } from '../queue/queue.constants';
import type { IngestionQueuePayload } from '../queue/ingestion-queue.service';

@Processor(INGESTION_QUEUE)
export class IngestionProcessor extends WorkerHost {
  private readonly logger = new Logger(IngestionProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly ai: AiClientService,
    private readonly embeddingQueue: EmbeddingQueueService,
  ) {
    super();
  }

  async process(job: Job<IngestionQueuePayload>): Promise<{
    chunkCount: number;
  }> {
    const { ingestionJobId } = job.data;
    this.logger.log(`Processing ingestion ${ingestionJobId}`);

    const ingestion = await this.prisma.ingestionJob.findUnique({
      where: { id: ingestionJobId },
      include: {
        document: true,
        documentVersion: true,
      },
    });

    if (
      !ingestion ||
      (job.data.dispatchId
        ? job.data.dispatchId !== ingestion.dispatchId
        : ingestion.status === IngestionJobStatus.queued) ||
      ingestion.status === IngestionJobStatus.succeeded ||
      ingestion.status === IngestionJobStatus.failed
    ) {
      return { chunkCount: 0 };
    }

    if (ingestion.document.deletedAt) {
      await this.failJob(
        ingestionJobId,
        ingestion.documentId,
        ingestion.documentVersionId,
        'Document deleted',
      );
      return { chunkCount: 0 };
    }

    await this.prisma.$transaction([
      this.prisma.ingestionJob.update({
        where: { id: ingestionJobId },
        data: {
          status: IngestionJobStatus.running,
          startedAt: new Date(),
          errorMessage: null,
          attempts: { increment: 1 },
        },
      }),
      this.prisma.document.updateMany({
        where: {
          id: ingestion.documentId,
          currentVersionId: ingestion.documentVersionId,
        },
        data: { status: DocumentStatus.processing },
      }),
      this.prisma.documentVersion.update({
        where: { id: ingestion.documentVersionId },
        data: {
          parseStatus: ParseStatus.processing,
          errorMessage: null,
          embeddingStatus: null,
          embeddingError: null,
          embeddingDispatchId: null,
        },
      }),
    ]);

    try {
      const fileBuffer = await this.storage.downloadObject(
        ingestion.documentVersion.storageKey,
      );
      const filename =
        ingestion.documentVersion.originalFilename ||
        ingestion.document.title ||
        'document';

      const parsed = await this.ai.parseAndChunk({
        fileBuffer,
        filename,
        mimeType: ingestion.documentVersion.mimeType,
      });

      if (parsed.chunks.length === 0) {
        throw new Error('The document contains no searchable text');
      }

      await this.prisma.$transaction(async (tx) => {
        const stored = await tx.documentChunk.findMany({
          where: { documentVersionId: ingestion.documentVersionId },
          select: { id: true, chunkIndex: true, content: true },
        });
        const parsedByIndex = new Map(
          parsed.chunks.map((chunk) => [chunk.chunk_index, chunk]),
        );
        const preserved = stored.filter(
          (chunk) =>
            parsedByIndex.get(chunk.chunkIndex)?.content === chunk.content,
        );
        const preservedIndexes = new Set(
          preserved.map((chunk) => chunk.chunkIndex),
        );
        await tx.documentChunk.deleteMany({
          where: {
            documentVersionId: ingestion.documentVersionId,
            id: { notIn: preserved.map((chunk) => chunk.id) },
          },
        });

        await tx.documentChunk.createMany({
          data: parsed.chunks
            .filter((chunk) => !preservedIndexes.has(chunk.chunk_index))
            .map((chunk) => ({
              organizationId: ingestion.organizationId,
              knowledgeBaseId: ingestion.document.knowledgeBaseId,
              documentId: ingestion.documentId,
              documentVersionId: ingestion.documentVersionId,
              chunkIndex: chunk.chunk_index,
              content: chunk.content,
              tokenCount: chunk.token_count,
              metadata: chunk.metadata as Prisma.InputJsonValue,
            })),
        });
      });

      const embeddingDispatchId = randomUUID();
      await this.prisma.$transaction([
        this.prisma.document.updateMany({
          where: {
            id: ingestion.documentId,
            currentVersionId: ingestion.documentVersionId,
          },
          data: { status: DocumentStatus.ready },
        }),
        this.prisma.document.updateMany({
          where: {
            id: ingestion.documentId,
            pendingVersionId: ingestion.documentVersionId,
            deletedAt: null,
          },
          data: {
            status: DocumentStatus.ready,
            currentVersionId: ingestion.documentVersionId,
            pendingVersionId: null,
          },
        }),
        this.prisma.documentVersion.update({
          where: { id: ingestion.documentVersionId },
          data: {
            parseStatus: ParseStatus.succeeded,
            embeddingStatus: 'pending',
            embeddingError: null,
            embeddingDispatchId,
            pageCount: parsed.page_count ?? null,
            errorMessage: null,
          },
        }),
        this.prisma.ingestionJob.update({
          where: { id: ingestionJobId },
          data: {
            status: IngestionJobStatus.succeeded,
            finishedAt: new Date(),
            errorMessage: null,
          },
        }),
      ]);

      void Promise.resolve()
        .then(() =>
          this.embeddingQueue.enqueueEmbedVersion(
            ingestion.documentVersionId,
            ingestion.organizationId,
            embeddingDispatchId,
          ),
        )
        .catch((error: unknown) =>
          this.logger.warn(`Embedding dispatch pending: ${String(error)}`),
        );

      this.logger.log(
        `Ingestion ${ingestionJobId} succeeded with ${parsed.chunk_count} chunks`,
      );
      return { chunkCount: parsed.chunk_count };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Ingestion ${ingestionJobId} failed: ${message}`);
      if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) {
        await this.failJob(
          ingestionJobId,
          ingestion.documentId,
          ingestion.documentVersionId,
          message,
        );
      }
      throw error;
    }
  }

  private async failJob(
    ingestionJobId: string,
    documentId: string,
    documentVersionId: string,
    message: string,
  ) {
    await this.prisma.$transaction([
      this.prisma.ingestionJob.update({
        where: { id: ingestionJobId },
        data: {
          status: IngestionJobStatus.failed,
          finishedAt: new Date(),
          errorMessage: message.slice(0, 2000),
        },
      }),
      this.prisma.document.updateMany({
        where: { id: documentId, currentVersionId: documentVersionId },
        data: { status: DocumentStatus.failed },
      }),
      this.prisma.documentVersion.update({
        where: { id: documentVersionId },
        data: {
          parseStatus: ParseStatus.failed,
          errorMessage: message.slice(0, 2000),
        },
      }),
    ]);
  }
}
