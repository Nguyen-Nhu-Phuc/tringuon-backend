CREATE TYPE "EmbeddingStatus" AS ENUM ('pending', 'ready', 'failed');
ALTER TABLE document_versions
  ADD COLUMN embedding_status "EmbeddingStatus",
  ADD COLUMN embedding_dispatch_id UUID,
  ADD COLUMN embedding_error TEXT,
  ADD COLUMN trust_status "DocumentTrustStatus" NOT NULL DEFAULT 'unverified',
  ADD COLUMN verified_at TIMESTAMPTZ(6),
  ADD COLUMN verified_by UUID;
UPDATE document_versions v SET trust_status = 'rejected' FROM documents d
WHERE d.current_version_id = v.id AND d.trust_status = 'rejected';
UPDATE documents SET trust_status = 'unverified', verified_at = NULL, verified_by = NULL WHERE trust_status = 'verified';
UPDATE document_versions v SET embedding_status = 'ready'
WHERE v.parse_status = 'succeeded'
  AND EXISTS (SELECT 1 FROM document_chunks c WHERE c.document_version_id = v.id)
  AND NOT EXISTS (SELECT 1 FROM document_chunks c WHERE c.document_version_id = v.id AND c.embedding IS NULL);
UPDATE document_versions SET embedding_status = 'pending', embedding_dispatch_id = gen_random_uuid()
WHERE parse_status = 'succeeded' AND embedding_status IS NULL;
DELETE FROM document_acls WHERE principal_type = 'external_user'
  AND document_id IN (SELECT id FROM documents WHERE external_source LIKE 'google_drive:%');
ALTER TABLE messages ADD COLUMN source_document_ids JSONB;
