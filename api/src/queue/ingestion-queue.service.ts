import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { INGESTION_JOB_NAME, INGESTION_QUEUE } from './queue.constants';

export type IngestionQueuePayload = {
  ingestionJobId: string;
  dispatchId?: string;
};

@Injectable()
export class IngestionQueueService {
  private readonly logger = new Logger(IngestionQueueService.name);

  constructor(
    @InjectQueue(INGESTION_QUEUE) private readonly ingestionQueue: Queue,
  ) {}

  async enqueueParseChunk(ingestionJobId: string, dispatchId: string) {
    try {
      await this.ingestionQueue.add(
        INGESTION_JOB_NAME,
        { ingestionJobId, dispatchId } satisfies IngestionQueuePayload,
        {
          jobId: `ingest-${ingestionJobId}-${dispatchId}`,
          attempts: 3,
          backoff: { type: 'exponential', delay: 3000 },
          removeOnComplete: 100,
          removeOnFail: 200,
        },
      );
    } catch (error) {
      this.logger.warn(
        `Could not dispatch ingestion ${ingestionJobId}: ${String(error)}`,
      );
    }
  }
}
