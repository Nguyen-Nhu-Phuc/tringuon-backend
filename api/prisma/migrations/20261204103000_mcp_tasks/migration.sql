CREATE TABLE "mcp_tasks" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "token_id" UUID,
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "mcp_tasks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mcp_tasks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "mcp_tasks_token_id_fkey" FOREIGN KEY ("token_id") REFERENCES "mcp_tokens"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "mcp_tasks_organization_id_created_at_idx" ON "mcp_tasks"("organization_id", "created_at");
