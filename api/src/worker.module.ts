import { DriveSyncScheduler } from './connectors/drive-sync-scheduler.service';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { StorageModule } from './storage/storage.module';
import { DocumentRetentionService } from './documents/document-retention.service';
import { QueueRecoveryService } from './queue/queue-recovery.service';
import { QueueModule } from './queue/queue.module';
import { AiModule } from './ai/ai.module';
import { IngestionModule } from './ingestion/ingestion.module';
import { UsageModule } from './usage/usage.module';
import { AuditModule } from './audit/audit.module';
import { ConnectorSyncProcessor } from './connectors/connector-sync.processor';
import { ConnectorsModule } from './connectors/connectors.module';

@Module({
  providers: [QueueRecoveryService, ConnectorSyncProcessor, DocumentRetentionService, DriveSyncScheduler],
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
    }),
    PrismaModule,
    AuditModule,
    StorageModule,
    QueueModule,
    AiModule,
    UsageModule,
    IngestionModule,
    ConnectorsModule,
  ],
})
export class WorkerModule {}
