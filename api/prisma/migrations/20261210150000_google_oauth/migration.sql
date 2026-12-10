CREATE TABLE "oauth_attempts" (
  "id" TEXT PRIMARY KEY,
  "binding_hash" TEXT NOT NULL,
  "verifier" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL
);
CREATE INDEX "oauth_attempts_expires_at_idx" ON "oauth_attempts"("expires_at");

ALTER TABLE "connectors" ADD COLUMN "next_sync_at" TIMESTAMPTZ(6);
CREATE INDEX "connectors_next_sync_at_idx" ON "connectors"("next_sync_at");
