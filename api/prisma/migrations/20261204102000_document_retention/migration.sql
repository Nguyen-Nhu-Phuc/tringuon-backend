ALTER TABLE "documents" ADD COLUMN "retention_expired_at" TIMESTAMPTZ(6);

CREATE INDEX "documents_organization_id_deleted_at_created_at_idx"
ON "documents"("organization_id", "deleted_at", "created_at");
