ALTER TABLE "ingestion_jobs" ADD COLUMN "dispatch_id" UUID NOT NULL DEFAULT gen_random_uuid();

CREATE INDEX "ingestion_jobs_status_id_idx" ON "ingestion_jobs"("status", "id");
CREATE INDEX "connector_sync_runs_status_id_idx" ON "connector_sync_runs"("status", "id");
