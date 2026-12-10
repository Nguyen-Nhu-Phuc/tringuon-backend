import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ConnectorsService } from './connectors.service';

@Injectable()
export class DriveSyncScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DriveSyncScheduler.name);
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly connectors: ConnectorsService,
  ) {}

  onModuleInit() {
    void this.enqueueDue();
  }

  onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private async enqueueDue() {
    try {
      const due = await this.prisma.connector.findMany({
        where: {
          type: 'google_drive',
          status: { not: 'paused' },
          nextSyncAt: { lte: new Date() },
        },
        select: { id: true, organizationId: true },
        orderBy: { nextSyncAt: 'asc' },
        take: 100,
      });
      for (const connector of due) {
        if (this.stopped) break;
        try {
          await this.connectors.syncNow(
            connector.organizationId,
            connector.id,
            true,
          );
        } catch {
          this.logger.warn(
            `Unable to schedule Drive connector ${connector.id}`,
          );
        }
      }
    } catch {
      this.logger.warn('Unable to check due Drive connectors');
    } finally {
      if (!this.stopped)
        this.timer = setTimeout(() => void this.enqueueDue(), 60_000);
    }
  }
}
