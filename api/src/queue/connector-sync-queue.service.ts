import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  CONNECTOR_SYNC_JOB_NAME,
  CONNECTOR_SYNC_QUEUE,
} from './queue.constants';

@Injectable()
export class ConnectorSyncQueueService {
  private readonly logger = new Logger(ConnectorSyncQueueService.name);

  constructor(
    @InjectQueue(CONNECTOR_SYNC_QUEUE) private readonly queue: Queue,
  ) {}

  async enqueue(runId: string) {
    try {
      await this.queue.add(
        CONNECTOR_SYNC_JOB_NAME,
        { runId },
        {
          jobId: `sync-${runId}`,
          removeOnComplete: 100,
          removeOnFail: 50,
        },
      );
    } catch (error) {
      this.logger.warn(
        `Could not dispatch connector sync ${runId}: ${String(error)}`,
      );
    }
  }
}
