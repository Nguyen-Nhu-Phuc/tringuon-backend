import { AuthModule } from '../auth/auth.module';
import { DriveOAuthController } from './drive-oauth.controller';
import { Module } from '@nestjs/common';
import { ConnectorsController } from './connectors.controller';
import { ConnectorsService } from './connectors.service';
import { QueueModule } from '../queue/queue.module';
import { StorageModule } from '../storage/storage.module';

@Module({
  imports: [QueueModule, StorageModule, AuthModule],
  controllers: [ConnectorsController, DriveOAuthController],
  providers: [ConnectorsService],
  exports: [ConnectorsService],
})
export class ConnectorsModule {}
