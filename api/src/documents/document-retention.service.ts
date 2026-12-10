import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

@Injectable()
export class DocumentRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DocumentRetentionService.name);
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    void this.run();
  }

  onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private async run() {
    try {
      await this.expireDocuments();
    } catch (error) {
      this.logger.error(`Document retention failed: ${String(error)}`);
    } finally {
      if (!this.stopped)
        this.timer = setTimeout(() => void this.run(), HOUR_MS);
    }
  }

  async expireDocuments(now = new Date()) {
    const organizations = await this.prisma.organization.findMany({
      where: {
        deletedAt: null,
        settings: { path: ['retention_enabled'], equals: true },
      },
      select: { id: true },
    });
    for (const { id } of organizations) {
      await this.prisma.$transaction(async (tx) => {
        const [org] = await tx.$queryRaw<Array<{ settings: Prisma.JsonValue }>>`
          SELECT settings FROM organizations
          WHERE id = ${id}::uuid AND deleted_at IS NULL
          FOR UPDATE
        `;
        const settings = org?.settings as
          { retention_enabled?: boolean; retention_days?: number } | undefined;
        const days = settings?.retention_days;
        if (
          settings?.retention_enabled !== true ||
          typeof days !== 'number' ||
          !Number.isInteger(days) ||
          days < 1 ||
          days > 3650
        )
          return;

        const cutoff = new Date(now.getTime() - days * DAY_MS);
        const { count } = await tx.document.updateMany({
          where: {
            organizationId: id,
            deletedAt: null,
            createdAt: { lt: cutoff },
          },
          data: { deletedAt: now, retentionExpiredAt: now },
        });
        if (count) {
          await tx.auditLog.create({
            data: {
              organizationId: id,
              action: 'document.retention_expire',
              resourceType: 'document',
              metadata: { count, cutoff: cutoff.toISOString() },
            },
          });
        }
      });
    }
  }
}
