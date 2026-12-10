-- Former Drive syncs stored imported and manual user read grants identically.
-- Preserve the original rows for review and exclude them from authorization.
UPDATE "document_acls" AS acl
SET "principal_type" = 'legacy_drive_user', "updated_at" = CURRENT_TIMESTAMP
FROM "documents" AS doc
WHERE acl."document_id" = doc."id"
  AND doc."external_source" LIKE 'google_drive:%'
  AND acl."principal_type" = 'user'
  AND acl."permission" = 'read';
