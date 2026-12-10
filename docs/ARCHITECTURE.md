# AI Knowledge Base Platform — Architecture

Mapped from the target platform diagram and three competitive pillars, plus **enterprise parity** layers inspired by Glean / Copilot / Guru / Notion.

## Layer map (diagram → this repo)

| Diagram | This monorepo | Notes |
|---|---|---|
| Frontend Next.js + TS + Tailwind | `FE` | Same |
| Backend Node + Express (Auth, RBAC, Bot, File, Chat) | `BE/api` **NestJS** | Nest = Express-class API; same responsibilities |
| Processing OCR/PDF/DOCX/XLSX + Semantic Chunking | `BE/ai` FastAPI | Parse/OCR/chunk + DLP redact |
| AI Engine OpenAI/Gemini Embedding+LLM | `BE/ai` + org settings | mock / openai / gemini |
| Qdrant Vector DB | **Postgres + pgvector** | Same role: vector retrieval |
| MongoDB Users/Bots/Files/Chats | **Postgres (Prisma)** | Relational model instead of document DB |
| Redis + BullMQ jobs | Redis + BullMQ | Ingestion, embedding, connector sync |

```mermaid
flowchart TB
  Web[NextWeb] --> Api[NestAPI]
  Slack[Slack_Teams] --> Api
  McpClients[MCP_Clients] --> Api
  Api --> Ai[FastAPI_AI]
  Api --> Redis[Redis_BullMQ]
  Redis --> Workers[Ingest_Embed_Connector]
  Workers --> Ai
  Workers --> Pg[(Postgres_pgvector_MinIO)]
  Api --> Pg
  Ai --> Providers[OpenAI_Gemini_Mock]
```

## Three pillars (+ enterprise parity)

### 1. Document Intelligence
- PDF (text + OCR scan), DOCX, TXT/MD, images, **XLSX**, markdown **notes**
- Semantic / structure-aware chunking (pages, headings, sheets, tables-as-rows)
- **DLP**: PII/secret redaction on embed/generate (`BE/ai/app/dlp.py`)

### 2. Retrieval Quality
- Hybrid search (vector + FTS) + RRF + local rerank
- LLM query rewrite, multi-hop research, cited answers
- **Verified-only** filter + soft boost for verified sources
- **Eval runs** with score dashboard (`/eval-runs`)

### 3. Enterprise Management
- Org RBAC, ACL modes, connectors, async jobs
- **Multi-bot**: named assistants bound to a knowledge base
- **Governance (Guru-like)**: `trustStatus`, verify/unverify, owner, expiry
- **Connectors**: local, Google Drive (+ external ACL → DocumentAcl), Notion/Confluence/Slack export
- **Surfaces**: Slack slash + Teams webhook (`/integrations/...`)
- **Identity**: OIDC Google/Microsoft (+ stub), SCIM user provision/disable
- **Audit trail** UI + API
- **People graph**: entities + links (members, ownership, title mentions)
- **MCP**: `search` and `get_document` are available in `org_wide` organizations. Set `knowledgeBaseId` when issuing a token to restrict its reads to one knowledge base. Admins can issue a write-enabled token with `allowTaskCreation: true`, create follow-up records with `create_task`, and list them at `GET /organizations/:orgId/mcp/tasks`.
- **Quotas / retention** organization settings. Retention requires explicit activation, then the worker soft-deletes expired documents based on creation time.

## Out of scope for literal diagram swap
- Migrating to MongoDB or Qdrant (no functional gain for current stage)
- Replacing Nest with Express
- Full realtime Notion-style collab editor / 100+ production connectors / SOC2 process
