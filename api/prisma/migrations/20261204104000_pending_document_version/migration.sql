ALTER TABLE documents ADD COLUMN pending_version_id UUID;
ALTER TABLE documents ADD CONSTRAINT documents_pending_version_id_fkey
  FOREIGN KEY (pending_version_id) REFERENCES document_versions(id) ON DELETE SET NULL ON UPDATE CASCADE;
