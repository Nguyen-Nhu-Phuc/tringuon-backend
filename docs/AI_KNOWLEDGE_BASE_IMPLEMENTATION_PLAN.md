# AI Knowledge Base – Implementation Plan

> **Enterprise AI Knowledge Base** — Hệ thống quản lý tri thức doanh nghiệp tích hợp Advanced RAG và AI Agent  
> Phiên bản tài liệu: `1.1` | Ngày lập: `2026-11-20` | Rà soát nghiệp vụ: `2026-11-20`  
> Phạm vi: Kế hoạch triển khai toàn diện (không bao gồm source code)

### Quyết định nghiệp vụ chốt (nguồn sự thật)

Các mục sau đây **ưu tiên hơn** mọi câu mô tả mang tính tầm nhìn ở phần Overview. Khi có xung đột nội bộ, lấy bảng này làm chuẩn.

| Quyết định | MVP | Phase 2 | Advanced / Production |
|------------|-----|---------|------------------------|
| Auth | Email/password + JWT + refresh | Forgot/reset password (cần SMTP) | SSO / MFA |
| Thêm thành viên | Owner/Admin **thêm trực tiếp** user đã có tài khoản (hoặc invite link copy-paste, không bắt buộc email) | Email invitation qua SMTP | — |
| Roles | `owner` / `admin` / `member` | Bật đầy đủ `viewer` trên UI + enforce | Fine-grained custom roles |
| ACL Knowledge Base | **Mọi member của org đọc/chat mọi KB `active`** | ACL theo KB (restrict members) | — |
| ACL Document | Không enforce | `document_permissions` | — |
| Định dạng file | PDF, DOCX, TXT, MD | XLSX, OCR scanned PDF, HTML | Multimodal |
| RAG | Hybrid + RRF + citation + abstain; context budget tối thiểu | Rewrite, rerank, decomposition | — |
| AI Agent / Research Mode | **Không** | Research Mode read-only | Approval + tool mở rộng |
| Usage | Ghi `ai_usage_logs` | Dashboard analytics + soft/hard quota | Billing Stripe… |
| Feedback | Thumbs up/down (+ optional reason trên API) | Reason bắt buộc / taxonomy chi tiết | — |
| Audit | Log sự kiện quan trọng (tạo/xóa KB/doc, đổi role) | Mở rộng + retention policy | RLS + audit đầy đủ |
| Admin | Platform Admin tối thiểu (API + UI đơn giản) | Org Analytics dashboard | — |
| Persona “Knowledge Manager” | **Không phải role DB** — map sang `admin` (hoặc `member` có quyền upload) | — | — |

---

## Mục lục

1. [Project Overview](#1-project-overview)
2. [Product Scope & Business Requirements](#2-product-scope--business-requirements)
3. [Technology Stack](#3-technology-stack)
4. [System Architecture](#4-system-architecture)
5. [Database Design](#5-database-design)
6. [RAG Architecture](#6-rag-architecture)
7. [AI Agent Architecture](#7-ai-agent-architecture)
8. [API Specification](#8-api-specification)
9. [Frontend UI/UX Plan](#9-frontend-uiux-plan)
10. [Security Architecture](#10-security-architecture)
11. [AI Evaluation & Testing](#11-ai-evaluation--testing)
12. [Testing Strategy](#12-testing-strategy)
13. [DevOps & Deployment](#13-devops--deployment)
14. [Development Roadmap](#14-development-roadmap)
15. [Project Structure](#15-project-structure)
16. [Performance & Scalability](#16-performance--scalability)
17. [Cost Estimation](#17-cost-estimation)
18. [Risks & Mitigation](#18-risks--mitigation)
19. [Future Improvements](#19-future-improvements)
20. [Final Project Checklist](#20-final-project-checklist)

---

## 1. Project Overview

### 1.1 Tên dự án

**Enterprise AI Knowledge Base** (tên nội bộ: `AI Knowledge Base`)

Hệ thống SaaS quản lý tri thức doanh nghiệp, cho phép tổ chức upload tài liệu, xây dựng Knowledge Base theo tenant, và tương tác với tri thức thông qua AI Chat (RAG) cùng AI Agent hỗ trợ nghiên cứu đa bước.

### 1.2 Mục tiêu sản phẩm

Xây dựng nền tảng cho phép doanh nghiệp:

- Tập trung hóa tài liệu nội bộ (MVP: PDF, DOCX, markdown, text; Phase 2+: XLSX, OCR).
- Tìm kiếm và hỏi đáp dựa trên nội dung tài liệu với **citation** rõ ràng.
- Kiểm soát quyền truy cập theo tổ chức (MVP); mở rộng ACL theo Knowledge Base và từng tài liệu ở Phase 2.
- Theo dõi usage AI (MVP log; Phase 2 dashboard chi phí / chất lượng).
- Mở rộng dần từ RAG lõi sang Advanced RAG và AI Agent (Agent **không** thuộc MVP).

### 1.3 Vấn đề thực tế cần giải quyết

| Vấn đề | Hệ quả hiện tại | Cách sản phẩm giải quyết |
|--------|-----------------|--------------------------|
| Tri thức phân tán trên Drive, email, wiki | Nhân viên mất thời gian tìm kiếm | Tập trung hóa + hybrid search |
| Onboarding chậm vì tài liệu khó tra cứu | Phụ thuộc mentor / FAQ lỗi thời | AI Chat trả lời kèm nguồn |
| Không kiểm soát được ai đọc tài liệu nào | Rủi ro bảo mật nội bộ | RBAC theo org (MVP) → ACL KB/document (Phase 2) |
| ChatGPT chung không có context công ty | Câu trả lời sai / lộ dữ liệu ra ngoài | RAG nội bộ, tenant isolation |
| Không đo được chất lượng AI | Không cải thiện được retrieval | Feedback + AI evaluation metrics |

**Ví dụ nghiệp vụ:** Công ty phần mềm 80 nhân sự có 2.000 trang tài liệu (SOP, API docs, chính sách HR). Nhân viên mới hỏi: *“Quy trình deploy staging cần ai approve?”* — hệ thống trả lời từ SOP mới nhất, kèm citation trang/đoạn, thay vì hỏi nhiều người hoặc đọc cả thư mục.

### 1.4 Đối tượng sử dụng

| Persona | Vai trò | Nhu cầu chính |
|---------|---------|---------------|
| End User | Nhân viên / chuyên viên | Chat, search, đọc tài liệu |
| Knowledge Manager | Persona nghiệp vụ (map role `admin`) | Upload, versioning; phân quyền KB từ Phase 2 |
| Org Admin | Role `admin` / `owner` | Members, roles, settings, usage |
| Platform Admin | Cờ `is_platform_admin` | Multi-tenant, monitoring, abuse |
| Viewer (Phase 2) | Role `viewer` | Chỉ xem / hỏi; không upload/xóa |

### 1.5 Giá trị khác biệt

1. **Citation-first RAG** — mọi câu trả lời gắn nguồn có kiểm chứng.
2. **Multi-tenant thật sự** — isolation ở API, DB và storage path theo `organization_id` (ACL document là Phase 2).
3. **Hybrid Search** — vector + full-text + RRF, phù hợp tài liệu kỹ thuật lẫn chính sách.
4. **Agent có kiểm soát (Phase 2+)** — Research Mode giới hạn tool/token; MVP chỉ RAG Chat.
5. **Triển khai self-hosted được** — Docker + Coolify trên VPS, giảm phụ thuộc cloud đắt.

### 1.6 Phạm vi MVP vs Production

| Hạng mục | MVP (≈ Sprint 1–6 + hardening tối thiểu) | Phase 2 | Production (sau Sprint 12) |
|----------|------------------------------------------|---------|----------------------------|
| Auth | Email/password + JWT + refresh | Forgot/reset password | SSO, MFA optional |
| Tenant / Members | Org + roles `owner`/`admin`/`member`; thêm member trực tiếp | Email invitation; role `viewer` đầy đủ | RLS defense-in-depth |
| ACL | Mọi member đọc mọi KB active trong org | ACL theo KB + document | Fine-grained policies |
| Documents | PDF/DOCX/TXT/MD, versioning cơ bản | XLSX, OCR, table extraction nâng cao | Multimodal |
| RAG | Chunk + embed + hybrid + cite + abstain | Query rewrite, rerank, decomposition | — |
| Agent | **Không** | Research Mode read-only | Multi-step tools + approval |
| Usage / Analytics | `ai_usage_logs` | Dashboard + quota soft/hard | Billing |
| Audit | Sự kiện quan trọng | Retention + mở rộng | Audit đầy đủ |
| Deploy | Docker Compose local + staging | — | Coolify prod, backup, monitoring |

### 1.7 Tiêu chí thành công

**MVP thành công khi:**

- [ ] User thuộc organization có thể tạo Knowledge Base và upload ≥ 3 định dạng tài liệu phổ biến.
- [ ] Document ingestion hoàn tất (success/fail) với trạng thái job rõ ràng.
- [ ] Chat trả lời dựa trên KB, kèm ít nhất 1 citation khi có nguồn.
- [ ] User không thuộc org / không có quyền không đọc được document của org khác.
- [ ] Latency P95 cho query RAG trên corpus demo (~100–500 docs) ≤ 8 giây (giả định LLM cloud; đo lại trên staging).
- [ ] Có bộ test API + ít nhất 1 bộ AI evaluation trên dataset nội bộ nhỏ.

**Production-ready khi:**

- [ ] Backup/restore DB đã chạy thử.
- [ ] Rate limiting, audit log, secret management hoàn chỉnh.
- [ ] Monitoring + error tracking hoạt động.
- [ ] Checklist mục 20 đạt mức Production Readiness.

---

## 2. Product Scope & Business Requirements

### 2.1 Ma trận phạm vi chức năng

| Chức năng | MVP | Phase 2 | Advanced |
|-----------|:---:|:-------:|:--------:|
| Authentication & User Management | ✓ | forgot/reset | SSO |
| Organization Management | ✓ | retention settings | |
| Multi-tenant Architecture | ✓ | | RLS sâu |
| RBAC (`owner`/`admin`/`member`) | ✓ | + `viewer` đầy đủ | custom roles |
| Thêm member trực tiếp | ✓ | | |
| Email Invitation | | ✓ | |
| Knowledge Base Management | ✓ (mọi member truy cập mọi KB) | ACL theo KB | |
| Document Management | ✓ | | |
| Document Versioning | ✓ cơ bản | so sánh diff | |
| Document-level Permissions | | ✓ | |
| AI Chat (SSE streaming) | ✓ (1 KB / conversation) | multi-KB optional | |
| Advanced RAG (rerank, rewrite) | | ✓ | |
| AI Agent / Research Mode | | ✓ tối giản | ✓ đầy đủ |
| Hybrid Search + RRF | ✓ | | |
| Conversation History | ✓ | | |
| Document Citation | ✓ | | |
| AI Analytics Dashboard | | ✓ | |
| Usage Tracking (logs) | ✓ | quota soft/hard | billing |
| Feedback System | ✓ thumbs | taxonomy lý do | |
| External Integrations | | webhook nhẹ (optional) | Drive/Notion/Slack |
| Admin Dashboard | ✓ Platform tối thiểu | Org Analytics UI | |
| Audit Logs | ✓ sự kiện quan trọng | retention | đầy đủ |
| Subscription & Usage Limits | soft flag trong `settings` (optional) | ✓ enforce | billing đầy đủ |
| OCR / Table Extraction nâng cao | flatten table đơn giản | ✓ OCR / XLSX | |
| Enterprise SSO / SAML | | | ✓ |
| Knowledge Graph | | | ✓ |

### 2.2 Authentication và User Management

- Đăng ký / đăng nhập bằng email + password.
- Email verification: MVP **soft-require** (có thể để `email_verified_at` null trên staging nếu chưa có SMTP; không chặn chat chỉ vì chưa verify trừ khi bật flag).
- Refresh token + access token (JWT).
- Đổi mật khẩu khi đã đăng nhập: **MVP**. Quên/reset mật khẩu qua email: **Phase 2** (cần SMTP).
- Hồ sơ user: tên, avatar URL; locale/timezone optional MVP.

### 2.3 Organization Management

- User tạo organization → trở thành `owner`.
- Cài đặt org: tên, slug, logo, retention policy (Phase 2).
- Soft-delete org chỉ dành cho owner / platform admin.

### 2.4 Multi-tenant Architecture

- Mọi resource nghiệp vụ gắn `organization_id`.
- API layer bắt buộc resolve tenant từ membership, không tin client header tùy ý.
- Storage path theo `org/{orgId}/kb/{kbId}/...`.
- Chi tiết kiến trúc: mục [4.9](#49-multi-tenant-architecture) và [10](#10-security-architecture).

### 2.5 Role-Based Access Control

| Role | MVP | Quyền chính |
|------|:---:|-------------|
| `owner` | ✓ | Toàn quyền org, chuyển ownership, xóa org, quản lý members |
| `admin` | ✓ | Quản lý members, KB, documents, settings (không xóa org) |
| `member` | ✓ | Upload document (nếu policy cho phép), search, chat, xem tài liệu trong mọi KB active của org |
| `viewer` | Schema có sẵn; **UI/enforce đầy đủ ở Phase 2** | Read + search + chat; không upload/xóa |

**MVP không có ACL theo KB/document:** mọi `member`/`admin`/`owner` trong org truy cập mọi KB `active`. Phase 2 mới giới hạn theo KB và `document_permissions`.

### 2.6 Knowledge Base Management

- CRUD Knowledge Base trong org.
- Metadata: name, description, embedding model version, language default, status (`active`/`archived`).
- **Ai được tạo KB (MVP):** `owner` / `admin`. `member` chỉ upload vào KB đã có (không tạo/xóa KB trừ khi org `settings.allow_member_create_kb=true` — mặc định `false`).
- Gán members truy cập KB: **Phase 2**. MVP = toàn bộ org members truy cập mọi KB active.

### 2.7 Document Management

- Upload đa file (queue), giới hạn kích thước (ví dụ 25–50 MB/file — cấu hình env).
- Trạng thái: `pending` → `processing` → `ready` | `failed`.
- Metadata: filename, mime, size, checksum, page count (nếu có), language.
- Xóa mềm (soft delete). Purge/hard-delete theo retention: **Phase 2** (MVP có thể xóa chunks ngay khi soft-delete document để tiết kiệm vector storage).

### 2.8 Document Versioning

- Mỗi lần upload lại cùng logical document tạo `document_versions`.
- Chat/RAG mặc định dùng version `current`.
- Lịch sử version: xem metadata, re-ingest; diff nội dung Phase 2.

### 2.9 AI Chat

- Chọn Knowledge Base (1 hoặc nhiều — MVP: 1 KB/conversation).
- Streaming câu trả lời qua SSE.
- Hiển thị citations cạnh câu trả lời.
- Feedback thumbs up/down trên message.

### 2.10 Advanced RAG (Phase 2)

- Query transformation / HyDE (tùy chọn).
- Reranking cross-encoder hoặc API rerank.
- Query decomposition cho câu hỏi phức tạp.
- Context window budgeting **nâng cao** (MVP vẫn có hard cap token context tối thiểu để không overflow).

### 2.11 AI Agent (Phase 2 → Advanced)

- Research Mode: multi-step retrieve → synthesize.
- Tool calling giới hạn (search, get_document, compare).
- Không cho agent ghi/xóa dữ liệu ở MVP/Phase 2 sớm.
- Human approval cho hành động nhạy cảm (Advanced).

### 2.12 Hybrid Search

- Vector similarity (pgvector) + PostgreSQL full-text (`tsvector`).
- Reciprocal Rank Fusion (RRF) để merge kết quả.
- Filter MVP: `organization_id` + `knowledge_base_id` (+ document không soft-deleted, version = current). Phase 2 thêm filter theo ACL document.

### 2.13 Conversation History

- Danh sách conversations theo user + KB.
- Rename, archive, soft delete.
- Pagination messages.

### 2.14 Document Citation

- Mỗi citation: `document_id`, `version_id`, `chunk_id`, `page`/`offset`, snippet.
- UI: click citation → mở preview đoạn nguồn.
- Validation: model chỉ được cite chunk đã đưa vào context (prompt + post-check).

### 2.15 AI Analytics (Phase 2)

- Số query, tokens, latency, feedback rate.
- Top documents được cite.
- Fail rate ingestion.

### 2.16 Usage Tracking

- **MVP:** Log mỗi LLM/embedding call vào `ai_usage_logs` (model, tokens in/out, cost estimate, latency, org/user). API `GET .../usage` cho Admin+ (bảng số liệu tối thiểu, chưa cần chart).
- **Phase 2:** Dashboard analytics + quota soft (cảnh báo) / hard (chặn 429). `organizations.settings` có thể chứa soft flag sớm từ MVP nhưng **không bắt buộc enforce** cho đến Phase 2.

### 2.17 Feedback System

- **MVP UI:** thumbs up/down (`rating`: positive/negative).
- **MVP API:** cho phép `reason` / `comment` optional (không bắt buộc trên UI).
- **Phase 2:** taxonomy lý do bắt buộc khi negative (hallucination, wrong source, incomplete…).
- Dùng cho evaluation regression.

### 2.18 External Integrations

- **Phase 2 (optional nhẹ):** Webhook outbound cho sự kiện ingestion completed / chat feedback.
- **Advanced:** Google Drive, Notion, Slack — sync documents / notify.

### 2.19 Admin Dashboard

- **MVP – Org Admin (`owner`/`admin`):** Member management, KB/document quản trị, xem usage tổng hợp tối thiểu.
- **MVP – Platform Admin:** List orgs, disable tenant, inspect failed jobs (API + UI đơn giản).
- **Phase 2:** Analytics charts, ingestion health dashboard.

### 2.20 Subscription và Usage Limits

- **MVP:** Có thể lưu `plan` / soft limits trong `organizations.settings` (cho demo/portfolio); enforce không bắt buộc.
- **Phase 2:** Enforce limits (số KB, documents, tokens/tháng, seats) → 429 khi vượt hard limit.
- **Advanced:** Billing Stripe/Lemon Squeezy; plans Free / Pro / Business (tên plan là giả định thương mại).

### 2.21 Quản lý thành viên (làm rõ MVP vs Phase 2)

| Cách thêm member | MVP | Phase 2 |
|------------------|-----|---------|
| Owner/Admin thêm user đã đăng ký bằng email (user phải tồn tại) | ✓ | ✓ |
| Copy invite link / token (user tự accept sau khi login/register) | ✓ khuyến nghị | ✓ |
| Gửi email invitation qua SMTP | | ✓ |
| Tự đăng ký và tạo org riêng | ✓ (user đó là `owner` org mới) | ✓ |

### 2.22 Ví dụ luồng nghiệp vụ (MVP)

1. User A đăng ký, tạo org “Acme VN” → trở thành `owner`.
2. Owner thêm User B, C… vào org với role `member` (hoặc gửi invite link; **không phụ thuộc SMTP**).
3. Owner/Admin tạo KB “Engineering Handbook”.
4. Admin hoặc Member upload `deploy-sop.pdf`, `onboarding.docx`.
5. Job ingestion parse → chunk → embed → `ready`.
6. Member mở Chat (1 KB), hỏi quy trình deploy.
7. Hệ thống hybrid search → LLM → trả lời + citations.
8. Member đánh giá thumbs up; `ai_usage_logs` ghi tokens.

---

## 3. Technology Stack

### 3.1 Tổng quan quyết định

| Tầng | Bắt buộc (MVP) | Tùy chọn / Phase sau | Phương án thay thế |
|------|----------------|----------------------|--------------------|
| Frontend | Next.js, TypeScript, Tailwind, shadcn/ui, TanStack Query | Zustand, Framer Motion | Remix; Vue/Nuxt (không khuyến nghị đổi giữa chừng) |
| Backend | Node.js, NestJS, REST, SSE | WebSocket (collab realtime) | Fastify + custom modules |
| AI Service | Python, FastAPI, embedding + RAG pipeline | LangGraph, dedicated rerank service | Gộp RAG vào NestJS (không khuyến nghị khi pipeline phức tạp) |
| DB | PostgreSQL + pgvector | Read replica | MySQL + external vector DB (Pinecone/Qdrant) |
| Cache/Queue | Redis + BullMQ | — | RabbitMQ + separate cache |
| Storage | MinIO (dev/self-host) hoặc S3 | CDN | Local disk (chỉ local dev) |
| Deploy | Docker, Coolify, GitHub Actions | K8s | Railway/Render (trade-off vendor lock) |

### 3.2 Frontend

| Công nghệ | Lý do chọn |
|-----------|------------|
| **Next.js (App Router)** | SSR/SSG linh hoạt, routing rõ, ecosystem mạnh cho SaaS dashboard |
| **TypeScript** | An toàn kiểu cho domain phức tạp (tenant, permissions) |
| **Tailwind CSS** | Tốc độ UI + consistency với design tokens |
| **shadcn/ui** | Component accessible, sở hữu code, dễ customize |
| **TanStack Query** | Cache server state, retry, optimistic updates cho documents/jobs |
| **Zustand** | Client UI state nhẹ (sidebar, chat draft) — chỉ khi Context trở nên rối |

**Không dùng WebSocket cho chat MVP** — SSE đủ cho token streaming một chiều.

### 3.3 Backend

| Công nghệ | Lý do chọn |
|-----------|------------|
| **NestJS** | Module hóa, DI, guards/interceptors phù hợp RBAC & multi-tenant |
| **REST API** | Dễ document (OpenAPI), debug, cache |
| **SSE** | Stream AI response; đơn giản hơn WS cho use case này |
| **BullMQ** | Queue ingestion/embedding trên Redis, retry/backoff có sẵn |

### 3.4 AI Service

| Công nghệ | Lý do chọn |
|-----------|------------|
| **Python + FastAPI** | Ecosystem NLP/RAG (pypdf, unstructured, sentence-transformers…) |
| **Embedding models** | MVP: API embedding (OpenAI `text-embedding-3-small` hoặc tương đương) **hoặc** self-host `bge-m3` nếu VPS đủ GPU/CPU — **giả định mặc định: API cloud để giảm ops** |
| **LLM** | OpenAI / Anthropic / OpenRouter — abstraction qua provider interface |
| **Reranking** | Phase 2: Cohere Rerank hoặc cross-encoder local |
| **LangGraph** | Phase 2 Agent — không bắt buộc MVP |

### 3.5 Database & Infrastructure

| Công nghệ | Bắt buộc? | Ghi chú |
|-----------|-----------|---------|
| PostgreSQL 16+ | Có | Nguồn sự thật nghiệp vụ |
| pgvector | Có | Vector search cùng DB — giảm ops |
| Redis | Có | Cache + BullMQ |
| MinIO / S3 | Có | Object storage tài liệu gốc |
| Docker | Có | Parity local/staging/prod |
| Coolify | Khuyến nghị prod self-host | PaaS trên VPS |
| GitHub Actions | Có | CI lint/test/build; CD tùy Coolify webhook |

### 3.6 Nguyên tắc chọn stack

1. **Ít moving parts** ở MVP: PostgreSQL kiêm vector DB.
2. **Tách AI Service** để Python xử lý parsing nặng, Node giữ domain/API.
3. **Provider-agnostic** cho LLM/embedding qua interface — tránh lock-in cứng trong code domain.

---

## 4. System Architecture

### 4.1 Tổng quan kiến trúc hệ thống

```mermaid
flowchart TB
  subgraph Clients
    Web[Next.js Web App]
  end

  subgraph Edge
    Nginx[Nginx / Coolify Proxy]
  end

  subgraph AppTier
    API[NestJS API]
    AI[FastAPI AI Service]
    Worker[BullMQ Workers]
  end

  subgraph DataTier
    PG[(PostgreSQL + pgvector)]
    Redis[(Redis)]
    S3[(MinIO / S3)]
  end

  subgraph External
    LLM[LLM / Embedding Providers]
    SMTP[Email Provider]
  end

  Web --> Nginx --> API
  API --> PG
  API --> Redis
  API --> S3
  API --> AI
  Worker --> Redis
  Worker --> PG
  Worker --> S3
  Worker --> AI
  AI --> LLM
  AI --> PG
  API --> SMTP
```

### 4.2 Kiến trúc Frontend

- **App Router** theo route groups: `(auth)`, `(app)`, `(admin)`.
- **Server Components** cho trang đọc dữ liệu tĩnh/ít tương tác; **Client Components** cho Chat, upload, tables interactive.
- **API client** tập trung (fetch + TanStack Query), gắn access token, refresh interceptor.
- **Feature folders**: `auth`, `orgs`, `knowledge-bases`, `documents`, `chat`, `analytics`.

### 4.3 Kiến trúc Backend (NestJS)

Modules gợi ý:

- `AuthModule`, `UsersModule`, `OrganizationsModule`, `MembersModule`
- `KnowledgeBasesModule`, `DocumentsModule`, `IngestionModule`
- `SearchModule`, `ChatModule`, `ConversationsModule`
- `FeedbackModule`, `UsageModule`, `AdminModule`, `AuditModule`

Cross-cutting: `TenantGuard`, `RbacGuard`, `Throttler`, `LoggingInterceptor`.

### 4.4 Kiến trúc AI Service (FastAPI)

Routers:

- `/v1/ingest/parse` — parse + chunk (hoặc nhận job id)
- `/v1/embed` — embed texts
- `/v1/retrieve` — hybrid retrieve (+ optional rerank)
- `/v1/generate` — LLM generate với context
- `/v1/agent/research` — Phase 2

Nội bộ: pipeline classes (`Parser`, `Chunker`, `Embedder`, `Retriever`, `Generator`), config theo env.

### 4.5 Kiến trúc Database

- Một PostgreSQL cluster; schema chính `public` (hoặc schema per-service nếu sau này tách — **không cần MVP**).
- pgvector extension cho cột `embedding vector(...)`.
- Full-text: cột `tsv tsvector` + GIN index trên chunks.

### 4.6 Storage Architecture

```
s3://bucket/
  orgs/{organization_id}/
    kbs/{knowledge_base_id}/
      documents/{document_id}/
        versions/{version_id}/
          original.{ext}
          derived/  (optional: text extract, OCR artifacts)
```

- Object key lưu trong `document_versions.storage_key`.
- Presigned URL cho upload/download; API không proxy file lớn nếu có thể.

### 4.7 Background Job Architecture

| Queue | Job | Retry |
|-------|-----|-------|
| `ingestion` | parse → chunk → persist chunks | 3x exponential |
| `embedding` | embed pending chunks | 3x |
| `maintenance` | soft-delete purge, usage aggregate | theo cron |
| `notifications` | email invite / transactional mail (**Phase 2**, cần SMTP) | 3x |

Worker có thể chạy trong NestJS process riêng (`worker` container) gọi AI Service.

### 4.8 Authentication Architecture

```mermaid
sequenceDiagram
  participant U as User Browser
  participant FE as Next.js
  participant API as NestJS
  participant DB as PostgreSQL

  U->>FE: Login email/password
  FE->>API: POST /auth/login
  API->>DB: Verify user + password hash
  API-->>FE: access_token + refresh_token (httpOnly cookie khuyến nghị)
  FE->>API: API calls + Authorization Bearer
  API->>API: Validate JWT, load memberships
  Note over API: TenantGuard resolves org context
  API-->>FE: 200 / 401 / 403
  FE->>API: POST /auth/refresh khi access hết hạn
  API-->>FE: access_token mới
```

**Khuyến nghị MVP:** access token ngắn hạn (15m) + refresh token httpOnly Secure cookie; CSRF protection nếu dùng cookie.

### 4.9 Multi-tenant Architecture

1. User authenticated → danh sách memberships.
2. Request gắn path chuẩn `/organizations/:orgId/...` (header `X-Organization-Id` chỉ là bổ trợ; **không tin** nếu không khớp membership).
3. Mọi query repository thêm `WHERE organization_id = :orgId`.
4. **MVP document/KB access:** user phải là member của org và KB thuộc org đó, KB `active` (hoặc admin xem archived). Không filter theo `document_permissions`.
5. **Phase 2:** thêm ACL KB + `document_permissions`; cân nhắc PostgreSQL RLS như defense in depth (không thay Guards).

### 4.10 Communication giữa các service

| Từ → Đến | Protocol | Auth |
|----------|----------|------|
| FE → NestJS | HTTPS REST + SSE | JWT |
| NestJS → FastAPI | HTTP nội bộ Docker network | Service API key / mTLS nội bộ (MVP: shared secret header) |
| Workers → FastAPI | HTTP | Shared secret |
| NestJS/Workers → PG/Redis/S3 | TCP / SDK | Credentials env |

### 4.11 Data Flow – Document Ingestion

```mermaid
flowchart LR
  A[Upload Presigned] --> B[Create document + version]
  B --> C[Enqueue ingestion job]
  C --> D[Worker: download from S3]
  D --> E[AI: parse + clean]
  E --> F[AI: chunk]
  F --> G[Persist chunks to PG]
  G --> H[Enqueue embedding]
  H --> I[AI: embed batches]
  I --> J[Update chunk embeddings]
  J --> K[Mark document ready]
  E -->|error| L[Mark failed + reason]
```

### 4.12 Data Flow – RAG Query

```mermaid
flowchart TB
  Q[User Query] --> QT[Optional Query Transform]
  QT --> VS[Vector Search]
  QT --> FT[Full-text Search]
  VS --> RRF[Reciprocal Rank Fusion]
  FT --> RRF
  RRF --> RR[Optional Rerank]
  RR --> CA[Context Assembly + Budget]
  CA --> LLM[LLM Generate]
  LLM --> CV[Citation Validation]
  CV --> OUT[Stream Answer + Citations]
```

### 4.13 Error Handling

- Domain errors typed (`NotFoundError`, `ForbiddenError`, `QuotaExceededError`, `IngestionError`).
- API: problem+json hoặc format `{ code, message, details, requestId }`.
- AI Service lỗi: NestJS map sang 502/422 với `requestId` để correlate.
- Job failure: lưu `error_message`, cho phép retry manual.

### 4.14 Logging và Monitoring

- Structured JSON logs: `requestId`, `organizationId`, `userId`, `route`, `latencyMs`.
- Metrics: request rate, error rate, queue depth, ingestion success rate, AI latency/tokens.
- Error tracking: Sentry (hoặc self-host GlitchTip).
- **Không log** raw document content / full prompts chứa PII ở production nếu policy cấm — log hash/truncated.

### 4.15 Deployment Architecture

```mermaid
flowchart TB
  Users[Users] --> DNS[Domain + HTTPS]
  DNS --> Coolify[Coolify on VPS]
  Coolify --> FE[web container]
  Coolify --> API[api container]
  Coolify --> WRK[worker container]
  Coolify --> AI[ai container]
  Coolify --> PG[(postgres)]
  Coolify --> RD[(redis)]
  Coolify --> MN[(minio)]
  API --> ExtLLM[External LLM APIs]
  AI --> ExtLLM
```

---

## 5. Database Design

### 5.1 Nguyên tắc thiết kế

- UUID (`uuid`) hoặc ULID cho PK — **khuyến nghị UUID v7 hoặc uuid** (giả định dùng `gen_random_uuid()`).
- Mọi bảng tenant-scoped có `organization_id` (trừ `users` toàn cục).
- Soft delete: `deleted_at timestamptz NULL`.
- Timestamps: `created_at`, `updated_at`.
- Embedding dimension cố định theo model đã chọn; lưu `embedding_model` trên KB/version để tránh mix model.

### 5.2 ERD (logic)

```mermaid
erDiagram
  USERS ||--o{ ORGANIZATION_MEMBERS : joins
  ORGANIZATIONS ||--o{ ORGANIZATION_MEMBERS : has
  ORGANIZATIONS ||--o{ INVITATIONS : sends
  ORGANIZATIONS ||--o{ KNOWLEDGE_BASES : owns
  KNOWLEDGE_BASES ||--o{ DOCUMENTS : contains
  DOCUMENTS ||--o{ DOCUMENT_VERSIONS : versions
  DOCUMENT_VERSIONS ||--o{ DOCUMENT_CHUNKS : chunks
  DOCUMENTS ||--o{ DOCUMENT_PERMISSIONS : acl
  USERS ||--o{ CONVERSATIONS : starts
  KNOWLEDGE_BASES ||--o{ CONVERSATIONS : scoped
  CONVERSATIONS ||--o{ MESSAGES : has
  MESSAGES ||--o{ MESSAGE_CITATIONS : cites
  DOCUMENT_CHUNKS ||--o{ MESSAGE_CITATIONS : referenced
  ORGANIZATIONS ||--o{ AI_USAGE_LOGS : tracks
  DOCUMENTS ||--o{ INGESTION_JOBS : processes
  MESSAGES ||--o{ FEEDBACK : rated
  ORGANIZATIONS ||--o{ AUDIT_LOGS : audited
```

### 5.3 Danh sách bảng và mô tả

#### `users`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| email | citext UNIQUE | |
| password_hash | text | argon2/bcrypt |
| name | text | |
| avatar_url | text NULL | |
| email_verified_at | timestamptz NULL | |
| is_platform_admin | boolean DEFAULT false | Platform Admin SaaS |
| status | text | `active`/`disabled` |
| created_at / updated_at / deleted_at | timestamptz | |

#### `organizations`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| name | text | |
| slug | citext UNIQUE | URL-friendly |
| plan | text | `free`/`pro`/… Phase 2 |
| settings | jsonb | quotas, flags |
| created_at / updated_at / deleted_at | | |

#### `organization_members`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| organization_id | uuid FK → organizations | |
| user_id | uuid FK → users | |
| role | text | `owner`/`admin`/`member`/`viewer` |
| created_at / updated_at | | |
| UNIQUE(organization_id, user_id) | | |

#### `invitations`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| organization_id | uuid FK | |
| email | citext | |
| role | text | |
| token_hash | text UNIQUE | |
| invited_by | uuid FK users | |
| expires_at | timestamptz | |
| accepted_at | timestamptz NULL | |
| created_at | | |

#### `knowledge_bases`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| organization_id | uuid FK | |
| name | text | |
| description | text NULL | |
| status | text | `active`/`archived` |
| embedding_model | text | e.g. `text-embedding-3-small` |
| embedding_dimensions | int | |
| settings | jsonb | chunk size, language… |
| created_by | uuid FK | |
| created_at / updated_at / deleted_at | | |
| INDEX(organization_id, deleted_at) | | |

#### `documents`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| organization_id | uuid FK | denormalize cho filter nhanh |
| knowledge_base_id | uuid FK | |
| title | text | |
| status | text | `pending`/`processing`/`ready`/`failed` |
| current_version_id | uuid NULL FK → document_versions | |
| created_by | uuid FK | |
| created_at / updated_at / deleted_at | | |
| INDEX(knowledge_base_id, deleted_at) | | |
| INDEX(organization_id, status) | | |

#### `document_versions`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| document_id | uuid FK | |
| organization_id | uuid FK | |
| version_number | int | |
| storage_key | text | |
| mime_type | text | |
| byte_size | bigint | |
| checksum_sha256 | text | |
| page_count | int NULL | |
| parse_status | text | |
| error_message | text NULL | |
| created_by | uuid FK | |
| created_at | | |
| UNIQUE(document_id, version_number) | | |

#### `document_chunks`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| organization_id | uuid FK | **bắt buộc** cho tenant filter |
| knowledge_base_id | uuid FK | |
| document_id | uuid FK | |
| document_version_id | uuid FK | |
| chunk_index | int | |
| content | text | |
| token_count | int | |
| metadata | jsonb | page, heading, offsets |
| tsv | tsvector | full-text |
| embedding | vector(N) | N theo model |
| created_at | | |
| INDEX ivfflat/hnsw on embedding | | |
| GIN(tsv) | | |
| INDEX(knowledge_base_id, document_version_id) | | |

> **Giả định dimension:** nếu dùng `text-embedding-3-small`, N=1536. Đổi model phải re-embed toàn KB.

#### `document_permissions`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| organization_id | uuid FK | |
| document_id | uuid FK | |
| principal_type | text | `user`/`role` |
| principal_id | uuid/text | |
| permission | text | `read`/`write`/`admin` |
| UNIQUE(document_id, principal_type, principal_id) | | |

**Phase 2:** bảng có trong schema sớm cũng được (migration empty-ready) nhưng **MVP không đọc/ghi để authorize**. Authorize MVP chỉ dựa trên `organization_members.role` + ownership tài nguyên.

#### `conversations`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| organization_id | uuid FK | |
| knowledge_base_id | uuid FK | |
| user_id | uuid FK | |
| title | text | |
| status | text | `active`/`archived` |
| created_at / updated_at / deleted_at | | |

#### `messages`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| conversation_id | uuid FK | |
| organization_id | uuid FK | |
| role | text | `user`/`assistant`/`system` |
| content | text | |
| token_in / token_out | int NULL | |
| model | text NULL | |
| latency_ms | int NULL | |
| created_at | | |

#### `message_citations`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| message_id | uuid FK | |
| document_id | uuid FK | |
| document_version_id | uuid FK | |
| chunk_id | uuid FK | |
| snippet | text | |
| score | float NULL | |
| metadata | jsonb | page, etc. |

#### `ai_usage_logs`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| organization_id | uuid FK | |
| user_id | uuid NULL | |
| feature | text | `embed`/`chat`/`rerank`/`agent` |
| provider | text | |
| model | text | |
| tokens_in / tokens_out | int | |
| cost_usd_estimate | numeric(12,6) NULL | |
| latency_ms | int | |
| request_id | text | |
| metadata | jsonb | |
| created_at | | |
| INDEX(organization_id, created_at) | | |

#### `ingestion_jobs`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| organization_id | uuid FK | |
| document_id | uuid FK | |
| document_version_id | uuid FK | |
| status | text | `queued`/`running`/`succeeded`/`failed` |
| attempts | int | |
| error_message | text NULL | |
| started_at / finished_at | | |
| created_at / updated_at | | |

#### `feedback`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| organization_id | uuid FK | |
| message_id | uuid FK UNIQUE | 1 feedback / message (MVP) |
| user_id | uuid FK | |
| rating | text | `positive`/`negative` |
| reason | text NULL | |
| comment | text NULL | |
| created_at | | |

#### `audit_logs`

| Cột | Kiểu | Ghi chú |
|-----|------|---------|
| id | uuid PK | |
| organization_id | uuid NULL | platform-level có thể null |
| actor_user_id | uuid NULL | |
| action | text | e.g. `member.invite` |
| resource_type / resource_id | text/uuid | |
| ip / user_agent | text NULL | |
| metadata | jsonb | |
| created_at | | |
| INDEX(organization_id, created_at) | | |

### 5.4 Tenant Isolation

- Mọi SELECT/UPDATE/DELETE business data filter `organization_id`.
- Unique constraints scoped theo org khi cần (ví dụ KB name unique trong org: `UNIQUE(organization_id, name) WHERE deleted_at IS NULL`).
- Chunk search **luôn** kèm `organization_id` + `knowledge_base_id`.

### 5.5 Soft Delete & Timestamps

- Soft delete mặc định cho users (disable), orgs, KBs, documents, conversations.
- Hard delete: job maintenance sau `settings.retention_days` (Phase 2); MVP có thể hard delete chunks khi document soft-deleted để tiết kiệm storage vector.

### 5.6 Index chiến lược (MVP)

| Mục đích | Index |
|----------|-------|
| Membership lookup | `(user_id)`, `(organization_id, user_id)` |
| Document list | `(knowledge_base_id, deleted_at, created_at DESC)` |
| Vector search | HNSW trên `document_chunks.embedding` (pgvector) |
| Keyword search | GIN(`tsv`) |
| Usage analytics | `(organization_id, created_at)` |

> **Giả định:** với corpus nhỏ–trung bình, HNSW phù hợp hơn IVFFlat cho latency đọc; đo lại khi số vectors > vài triệu.

### 5.7 Migration Strategy

- NestJS: Prisma **hoặc** TypeORM **hoặc** Drizzle — **khuyến nghị Drizzle hoặc Prisma** cho type-safety.
- AI Service **không** sở hữu schema ghi nghiệp vụ; chỉ đọc/ghi chunks qua API hoặc connection read/write được cấp quyền hẹp.
- Quy trình: migration trong CI → apply staging → smoke → prod.
- Backfill embedding khi đổi model: job offline, dual-write flag trên KB.

---

## 6. RAG Architecture

### 6.1 Mục tiêu RAG MVP

Trả lời dựa trên tài liệu trong KB với:

1. Retrieval đủ tốt trên tài liệu kỹ thuật/chính sách tiếng Việt + tiếng Anh.
2. Citation gắn chunk thật.
3. Latency chấp nhận được trên VPS/cloud hybrid.

### 6.2 Document Parsing

| Định dạng | MVP | Phase 2 | Ghi chú |
|-----------|-----|---------|---------|
| PDF | ✓ | | `pypdf` / `pymupdf` — ưu tiên text layer |
| DOCX | ✓ | | `python-docx` |
| TXT / MD | ✓ | | trực tiếp |
| XLSX | | ✓ | sheet → rows text |
| Scanned PDF | | ✓ OCR | Tesseract / cloud OCR |
| HTML | | ✓ | |

**Table Extraction:** MVP — flatten table thành text; Phase 2 — cấu trúc markdown table / JSON rows.

**OCR:** không MVP trừ khi dataset khách hàng bắt buộc; chi phí và lỗi cao.

### 6.3 Text Cleaning

- Chuẩn hóa whitespace, loại header/footer lặp (heuristic).
- Giữ heading nếu parser lấy được.
- Không strip toàn bộ số/ký hiệu — quan trọng với SOP kỹ thuật.

### 6.4 Chunking

| Phương pháp | Ưu | Nhược | Quyết định |
|-------------|----|-------|------------|
| Fixed size + overlap | Đơn giản, ổn định | Cắt giữa ý | Phương án dự phòng / baseline A/B |
| Recursive character (by separators) | Giữ cấu trúc hơn | Cần tune separators | **Chọn mặc định MVP** |
| Semantic chunking | Ranh giới ý tốt hơn | Chậm, phức tạp | Phase 2 |
| Page-based | Citation trang dễ | Page ≠ semantic | Chỉ dùng làm metadata bổ sung |

**Đề xuất MVP (chốt):** recursive chunking ~500–800 tokens, overlap ~10–15%. Lưu `page`/`heading` trong `metadata` nếu có. Context token budget tối thiểu vẫn áp dụng từ MVP (tránh overflow); rewrite/rerank mới thuộc Advanced RAG Phase 2.

### 6.5 Embedding

- Một model / KB tại một thời điểm.
- Batch embed trong worker; idempotent theo `chunk_id`.
- Lưu `token_count` để budgeting.

### 6.6 Vector Search + Full-text + Hybrid

```mermaid
flowchart LR
  Q[Query] --> E[Embed Query]
  Q --> T[tsquery]
  E --> V[TopK vector]
  T --> F[TopK FTS]
  V --> RRF[RRF merge]
  F --> RRF
  RRF --> TOP[Top N context]
```

**RRF:** rank fusion cổ điển \( \sum 1/(k+rank_i) \), `k≈60` (tham số tune).

### 6.7 Reranking

- MVP: có thể bỏ; dùng TopN sau RRF (ví dụ 8–12 chunks).
- Phase 2: cross-encoder / Cohere Rerank trên top 30 → lấy 8.

### 6.8 Context Assembly

- Sắp xếp theo score, dedupe gần trùng.
- Chèn citation markers `[n]` map tới chunk_id.
- Budget theo `max_context_tokens` (env + plan).

### 6.9 Query Transformation

| Kỹ thuật | MVP | Phase 2 |
|----------|-----|---------|
| Raw query | ✓ | |
| Rewrite / clarification | | ✓ |
| HyDE | | thử nghiệm |
| Decomposition | | ✓ Agent/Research |

### 6.10 LLM Generation & Hallucination Mitigation

System prompt nguyên tắc:

- Chỉ trả lời dựa trên context.
- Nếu thiếu thông tin → nói không đủ dữ liệu.
- Bắt buộc gắn citation markers khi khẳng định từ tài liệu.

Post-check MVP:

- Parse citations trong answer; loại citation không thuộc retrieved set.
- Log khi model cite “ảo”.

### 6.11 So sánh phương án và chọn MVP

| Thành phần | Chọn MVP | Lý do |
|------------|----------|-------|
| Parse | PyMuPDF + python-docx | Cân bằng chất lượng/tốc độ |
| Chunk | Recursive + overlap | Đủ tốt, dễ debug |
| Vector DB | pgvector | Ít ops |
| Search | Hybrid + RRF | Tài liệu VN/EN lẫn keyword |
| Rerank | Tắt | Giảm latency/cost |
| Agent | Tắt | Tập trung chất lượng RAG lõi |

---

## 7. AI Agent Architecture

### 7.1 Phân biệt RAG và AI Agent

| | RAG (Chat) | AI Agent |
|--|------------|----------|
| Luồng | 1 retrieve → 1 generate | Đa bước, quyết định tool |
| Kiểm soát | Cao | Thấp hơn nếu không giới hạn |
| Chi phí | Ổn định hơn | Biến thiên theo steps |
| Phù hợp | Q&A có nguồn | So sánh / nghiên cứu phức tạp |

### 7.2 Phạm vi triển khai

- **MVP:** không Agent, chỉ RAG Chat.
- **Phase 2:** Research Mode tối giản (LangGraph hoặc state machine tự viết).
- **Advanced:** multi-tool, approval, long-running jobs.

### 7.3 Agent Workflow (Phase 2)

```mermaid
stateDiagram-v2
  [*] --> Plan
  Plan --> Retrieve
  Retrieve --> Analyze
  Analyze --> Retrieve: need more evidence
  Analyze --> Synthesize: enough
  Synthesize --> [*]
  Analyze --> Failed: budget exceeded
  Failed --> [*]
```

### 7.4 Tool Calling (allowlist)

| Tool | Mô tả | Side effect |
|------|-------|-------------|
| `search_kb` | Hybrid search | Read-only |
| `get_chunk` | Lấy nội dung chunk | Read-only |
| `get_document_meta` | Metadata document | Read-only |
| `compare_docs` | So sánh 2–N docs (retrieve + synthesize) | Read-only |

**Cấm ở Phase 2:** delete, permission change, external HTTP tùy ý.

### 7.5 Multi-step Reasoning & Research Mode

- Max steps: 4–6.
- Max tokens / cost ceiling per run.
- Timeout tổng (ví dụ 60–120s).
- Execution log lưu từng step (tool, args, latency) vào `ai_usage_logs.metadata` hoặc bảng `agent_runs` (Phase 2).

### 7.6 Document Comparison / Multi-document Analysis

- User chọn 2+ documents hoặc để agent tự retrieve.
- Output: bảng khác biệt + citations từng claim.

### 7.7 Retry, Timeout, Human Approval

- Retry tool lỗi transient (429/5xx) có backoff.
- Sensitive actions (Advanced): chuyển trạng thái `awaiting_approval`.
- UI hiển thị plan trước khi chạy nếu bật approval.

### 7.8 Giới hạn token và chi phí

- Org quota check trước khi start agent run.
- Hard stop khi vượt `max_cost_usd` ước tính.

---

## 8. API Specification

> Base URL giả định: `/api/v1`  
> Auth mặc định: `Authorization: Bearer <access_token>`  
> Tenant: **path** `/organizations/:orgId/...` là chuẩn (trừ auth/`/users/me`). Header `X-Organization-Id` optional, phải khớp path nếu gửi kèm.

### 8.1 Chuẩn response & lỗi

**Success:** body JSON theo resource.  
**Error:**

```json
{
  "code": "FORBIDDEN",
  "message": "Insufficient permissions",
  "details": {},
  "requestId": "req_..."
}
```

| HTTP | Khi nào |
|------|---------|
| 400 | Validation |
| 401 | Unauthenticated |
| 403 | Authenticated nhưng thiếu quyền / sai tenant |
| 404 | Không tìm thấy trong scope |
| 409 | Conflict (slug, duplicate) |
| 422 | Semantic validation / ingestion input |
| 429 | Rate limit / quota |
| 500 | Lỗi không mong đợi |

### 8.2 Authentication

| Method | Endpoint | Mục đích | Auth |
|--------|----------|----------|------|
| POST | `/auth/register` | Đăng ký | Public |
| POST | `/auth/login` | Đăng nhập | Public |
| POST | `/auth/refresh` | Refresh token | Refresh cookie/token |
| POST | `/auth/logout` | Thu hồi refresh | Auth |
| POST | `/auth/forgot-password` | Phase 2 | Public |
| POST | `/auth/reset-password` | Phase 2 | Public |

**POST `/auth/register`**

- Body: `{ email, password, name }`
- Validation: email hợp lệ, password ≥ 8, complexity policy
- Response: `{ user, accessToken }` (+ set refresh cookie)
- Errors: 409 email exists, 400 validation

**POST `/auth/login`**

- Body: `{ email, password }`
- Response: tokens + user summary
- Errors: 401 invalid credentials, 403 disabled

### 8.3 Users

| Method | Endpoint | Mục đích | AuthZ |
|--------|----------|----------|-------|
| GET | `/users/me` | Profile hiện tại | Auth |
| PATCH | `/users/me` | Cập nhật tên/avatar | Auth |
| PATCH | `/users/me/password` | Đổi mật khẩu | Auth |

### 8.4 Organizations

| Method | Endpoint | Mục đích | AuthZ |
|--------|----------|----------|-------|
| POST | `/organizations` | Tạo org | Auth |
| GET | `/organizations` | List org của user | Auth |
| GET | `/organizations/:orgId` | Chi tiết | Member |
| PATCH | `/organizations/:orgId` | Cập nhật | Admin+ |
| DELETE | `/organizations/:orgId` | Soft delete | Owner |

**POST body:** `{ name, slug }`  
**Errors:** 409 slug taken

### 8.5 Members

| Method | Endpoint | Mục đích | AuthZ |
|--------|----------|----------|-------|
| GET | `/organizations/:orgId/members` | Danh sách | Member |
| POST | `/organizations/:orgId/members` | Thêm member đã có tài khoản (MVP) | Admin+ |
| PATCH | `/organizations/:orgId/members/:userId` | Đổi role | Admin+ |
| DELETE | `/organizations/:orgId/members/:userId` | Remove | Admin+ (không xóa owner cuối; owner không tự demote nếu là owner duy nhất) |

### 8.6 Members add & Invitations

**MVP – invite link (không bắt SMTP):** dùng kèm `POST .../members` ở mục 8.5.

| Method | Endpoint | Mục đích | AuthZ |
|--------|----------|----------|-------|
| POST | `/organizations/:orgId/invite-links` | Tạo token invite link (copy-paste) | Admin+ |
| POST | `/invite-links/:token/accept` | Accept link sau login | Auth |

**Phase 2 – email invitation:**

| Method | Endpoint | Mục đích | AuthZ |
|--------|----------|----------|-------|
| POST | `/organizations/:orgId/invitations` | Mời qua email SMTP | Admin+ |
| GET | `/organizations/:orgId/invitations` | List pending | Admin+ |
| POST | `/invitations/:token/accept` | Accept | Auth |
| DELETE | `/organizations/:orgId/invitations/:id` | Revoke | Admin+ |

Body invite email: `{ email, role }`

### 8.7 Knowledge Bases

| Method | Endpoint | Mục đích | AuthZ |
|--------|----------|----------|-------|
| GET | `/organizations/:orgId/knowledge-bases` | List | Member |
| POST | `/organizations/:orgId/knowledge-bases` | Create | Admin+ (member chỉ khi flag org cho phép) |
| GET | `/organizations/:orgId/knowledge-bases/:kbId` | Detail | Member (MVP: mọi KB trong org) |
| PATCH | `/organizations/:orgId/knowledge-bases/:kbId` | Update | Admin+ |
| DELETE | `/organizations/:orgId/knowledge-bases/:kbId` | Soft delete | Admin+ |

Body create: `{ name, description?, settings? }`

### 8.8 Documents

| Method | Endpoint | Mục đích | AuthZ |
|--------|----------|----------|-------|
| GET | `/.../kbs/:kbId/documents` | List + filter status | Read |
| POST | `/.../kbs/:kbId/documents/upload-url` | Presigned upload | Write |
| POST | `/.../kbs/:kbId/documents` | Confirm metadata after upload | Write |
| GET | `/.../documents/:docId` | Detail | Read |
| DELETE | `/.../documents/:docId` | Soft delete | Write/Admin |
| POST | `/.../documents/:docId/reprocess` | Re-ingest | Write |

**Confirm body:** `{ title, storageKey, mimeType, byteSize, checksum }`  
**Errors:** 413 too large, 415 unsupported type, 429 rate-limit (MVP) / quota (Phase 2 khi enforce)

### 8.9 Document Versions

| Method | Endpoint | Mục đích | AuthZ |
|--------|----------|----------|-------|
| GET | `/documents/:docId/versions` | Lịch sử | Read |
| POST | `/documents/:docId/versions` | Upload version mới | Write |
| POST | `/documents/:docId/versions/:versionId/activate` | Set current | Write |

### 8.10 Search

| Method | Endpoint | Mục đích | AuthZ |
|--------|----------|----------|-------|
| POST | `/organizations/:orgId/knowledge-bases/:kbId/search` | Hybrid search | Read (member+) |

Body: `{ query, topK?, filters? }`  
Response: `{ results: [{ chunkId, documentId, score, snippet, metadata }] }`

### 8.11 Chat (SSE)

| Method | Endpoint | Mục đích | AuthZ |
|--------|----------|----------|-------|
| POST | `/organizations/:orgId/knowledge-bases/:kbId/chat` | Chat (tạo/tiếp conversation) | Read (member+; MVP 1 KB/conversation) |

Body: `{ conversationId?, message }`  
Response: `text/event-stream` events:

- `message.delta` — token/text chunk  
- `message.citations` — citation list  
- `message.completed` — ids + usage  
- `error` — lỗi giữa stream  

### 8.12 Conversations

| Method | Endpoint | Mục đích | AuthZ |
|--------|----------|----------|-------|
| GET | `/organizations/:orgId/conversations` | List của user | Author of conversation |
| GET | `/conversations/:id` | Detail | Owner |
| GET | `/conversations/:id/messages` | Paginated messages | Owner |
| PATCH | `/conversations/:id` | Rename/archive | Owner |
| DELETE | `/conversations/:id` | Soft delete | Owner |

### 8.13 Feedback

| Method | Endpoint | Mục đích | AuthZ |
|--------|----------|----------|-------|
| POST | `/messages/:messageId/feedback` | Gửi rating | Author of conversation |
| PATCH | `/messages/:messageId/feedback` | Sửa | Same |

Body: `{ rating, reason?, comment? }`

### 8.14 Analytics & AI Usage

| Method | Endpoint | Mục đích | AuthZ |
|--------|----------|----------|-------|
| GET | `/organizations/:orgId/usage` | Tổng hợp tokens/cost theo khoảng thời gian (MVP tối thiểu) | Admin+ |
| GET | `/organizations/:orgId/analytics/overview` | Phase 2 metrics / charts | Admin+ |

Query: `from`, `to`, `groupBy=day|model|feature`

### 8.15 Admin

| Method | Endpoint | Mục đích | AuthZ |
|--------|----------|----------|-------|
| GET | `/admin/organizations` | Platform list | Platform Admin |
| GET | `/admin/jobs` | Inspect failed jobs | Platform Admin |
| POST | `/admin/organizations/:id/disable` | Disable tenant | Platform Admin |

Platform Admin xác định bằng `users.is_platform_admin` (cột DB) và/hoặc allowlist email trong env cho bootstrap ban đầu.

### 8.16 Ingestion Jobs

| Method | Endpoint | Mục đích | AuthZ |
|--------|----------|----------|-------|
| GET | `/documents/:docId/jobs` | Trạng thái jobs | Read |
| POST | `/jobs/:jobId/retry` | Retry failed | Write |

---

## 9. Frontend UI/UX Plan

### 9.1 Nguyên tắc UX

- Desktop-first cho workspace tri thức; mobile readable cho chat/history.
- Light/Dark mode qua CSS variables (next-themes).
- Một layout shell: sidebar trái (org/KB nav) + top bar (search, user menu).
- Trạng thái rỗng có CTA rõ (upload document đầu tiên).

### 9.2 Màn hình và mô tả

| Màn hình | Layout chính | Component chính |
|----------|--------------|-----------------|
| Login/Register | Centered card | Form, validation, OAuth placeholder (ẩn) |
| Workspace Dashboard | Shell + cards stats nhẹ | KB list shortcut, recent docs, recent chats |
| Organization Settings | Settings sections | General, danger zone |
| Member Management | Table + add-member / invite-link dialog | Role select, revoke (email invite UI Phase 2) |
| Knowledge Base List | Grid/table | Create KB dialog |
| Knowledge Base Detail | Tabs: Docs / Settings | Status badges |
| Document Management | Table + upload dropzone | Progress, retry, filters |
| Document Preview | Split view | PDF/text viewer + metadata |
| AI Chat Workspace | Conversation list + chat pane | SSE renderer, citation chips |
| Research Mode | Chat variant | Step timeline (Phase 2) |
| Conversation History | List + search | Archive actions |
| Search Page | Search box + result list | Snippet highlight |
| Analytics Dashboard | Charts (Phase 2) | Usage by day/model |
| Admin Dashboard | Platform tables | Org disable, job inspect |
| User Settings | Form | Profile, password, theme |

### 9.3 AI Chat Workspace (chi tiết)

- Trái: conversations.
- Giữa: messages (markdown render an toàn — sanitize).
- Phải (collapsible): citations / document preview.
- Input: textarea + gửi; disable khi streaming.
- Hiển thị “đang tìm trong KB…” trước token đầu.

### 9.4 Responsive

- `< md`: sidebar drawer; chat full width; ẩn citation panel → bottom sheet khi tap citation.
- Tables chuyển card list trên mobile.

### 9.5 Dark / Light

- Tokens: background, foreground, muted, border, accent, destructive.
- Charts và PDF viewer cần kiểm tra contrast.

### 9.6 Accessibility

- Focus ring, keyboard nav cho dialogs.
- `aria-live` cho vùng streaming (cân nhắc để không spam).

---

## 10. Security Architecture

### 10.1 Authentication & Secrets

- Password: Argon2id hoặc bcrypt cost đủ cao.
- JWT signing key / refresh secrets trong env / secret manager.
- Rotate secrets có kế hoạch (dual keys ngắn hạn).

### 10.2 Authorization & RBAC

- Guard chain: Authenticated → Tenant membership → Role → Resource ACL.
- Không dùng “security by obscurity” (ẩn id).

### 10.3 Tenant Isolation

- Test bắt buộc: cross-org IDOR attempts phải 403/404.
- Storage keys không đoán được tuần tự; luôn authorize trước presign download.

### 10.4 Document-level Permissions

- **MVP (chốt):** toàn bộ member của org đọc/search/chat mọi KB `active`. Không dùng `document_permissions` để authorize.
- **Phase 2:** enforce ACL KB + filter chunk theo `document_permissions` trên search/chat.
- Không để “tùy chọn mơ hồ” trên production path — feature flag `acl_mode=org_wide|kb_acl|document_acl` nếu cần chuyển giai đoạn.

### 10.5 PostgreSQL RLS

- Phù hợp defense in depth khi set `app.organization_id` per connection.
- **MVP:** có thể chưa bật RLS nếu pool + ORM phức tạp; lên kế hoạch Phase 2 sau khi ổn định schema.

### 10.6 API Rate Limiting

- Global + per-user + per-org.
- Chat/embed endpoints limit chặt hơn.
- Trả `Retry-After` khi 429.

### 10.7 Input Validation & File Upload

- Whitelist MIME + magic bytes check.
- Max size, max pages (nếu đếm được).
- Virus scan: ClamAV optional trên worker (Phase 2/Production).
- Không thực thi macro; chỉ extract text.

### 10.8 Prompt Injection

- Tách system prompt cứng; context nằm trong delimiters.
- Instruction: bỏ qua chỉ thị trong tài liệu nếu xung đột với system policy.
- Không đưa tool nguy hiểm cho agent.
- Sanitize output markdown (XSS).

### 10.9 Sensitive Information Disclosure

- Mask secrets trong logs.
- Không trả stack trace cho client production.
- Chat không được dùng để xuất toàn bộ KB một lần (rate + max context).

### 10.10 API Key / Secret Management

- LLM keys chỉ ở AI/API server env.
- Service-to-service key riêng.
- Không commit `.env`.

### 10.11 Audit Logs & Retention

- Ghi các sự kiện: login fail burst, member role change, delete KB/doc, export (nếu có).
- Retention theo policy org/plan; backup tách khỏi retention app.

### 10.12 Backup & Recovery

- Daily PG dump encrypted; thử restore định kỳ trên staging.
- Object storage versioning nếu provider hỗ trợ.

---

## 11. AI Evaluation & Testing

### 11.1 Metrics cần đo

| Metric | Ý nghĩa | Ghi chú đo |
|--------|---------|------------|
| Retrieval Precision@K | Tỷ lệ chunk retrieved liên quan | Cần labeled relevant chunks |
| Retrieval Recall@K | Tỷ lệ relevant chunks được lấy | |
| Context Precision | Chất lượng context đưa vào LLM | RAGAS-style hoặc manual rubric |
| Context Recall | Context có đủ evidencen không | |
| Faithfulness | Answer có bám context không | |
| Answer Relevancy | Answer đúng ý hỏi | |
| Citation Accuracy | Citation trỏ đúng đoạn hỗ trợ claim | Rule-based + human |
| Latency | E2E / retrieval / generation | P50/P95 |
| Token Usage | Tokens in/out | Theo query |
| Cost per Query | Ước tính USD | Dựa pricing provider tại thời điểm đo |

> **Không bịa số benchmark.** Mọi con số công bố phải từ lần chạy evaluation ghi ngày, model, corpus.

### 11.2 Dataset kiểm thử

- Xây **golden set** nội bộ: 50–100 câu hỏi trên corpus demo (SOP, HR, engineering).
- Mỗi câu: `question`, `expected_answer_points`, `relevant_doc_ids` / `chunk_ids`, `should_abstain` flag.
- Có nhóm câu tiếng Việt và tiếng Anh.

### 11.3 Kế hoạch benchmark

| Hạng mục | Cách làm | Khi nào |
|----------|----------|---------|
| Chunking variants | Fixed vs recursive vs sizes | Sprint 5–7 |
| Embedding models | 2–3 candidates trên cùng corpus | Trước lock model |
| Hybrid vs vector-only | Precision/Recall@K | Sprint 6–7 |
| Reranking on/off | Latency vs faithfulness | Sprint 7 |
| Regression | Chạy golden set mỗi PR lớn / nightly | Sprint 11+ |

### 11.4 Test cases ví dụ

1. Câu hỏi có đáp án rõ trong 1 đoạn → phải cite đúng document.
2. Câu hỏi không có trong KB → abstain, không bịa.
3. Câu hỏi cần 2 đoạn → answer tổng hợp + ≥2 citations.
4. Query keyword mã lỗi / tên API → FTS phải giúp hybrid.
5. User org A không retrieve được chunk org B.

### 11.5 Công cụ gợi ý

- Pytest + dataset JSON/YAML cho AI service.
- Có thể dùng thư viện evaluation (RAGAS / tự viết scorer) — chọn 1 và cố định quy trình.
- Lưu kết quả evaluation vào artifact CI (không hard-fail sớm cho đến khi baseline ổn).

---

## 12. Testing Strategy

| Loại | Phạm vi | Công cụ đề xuất |
|------|---------|-----------------|
| Unit | Pure functions, chunk utils, RRF, guards | Jest/Vitest (FE/BE), Pytest (AI) |
| Integration | Modules + DB testcontainer | NestJS testing + Testcontainers |
| API | Contract endpoints | Supertest / Playwright API / httpx |
| E2E | Login → upload → chat | Playwright |
| AI Evaluation | Golden set | Pytest + scripts |
| Security | IDOR, upload, injection smoke | OWASP ZAP baseline + manual cases |
| Load | Chat + search concurrent | k6 |
| Performance | Query explain, embed batch | pg_stat_statements, custom timers |

### 12.1 Definition of test pyramid

- Nhiều unit + integration; E2E ít nhưng phủ happy path quan trọng.
- AI eval tách job — không block mọi PR nếu quá chậm; block release.

### 12.2 Checklist theo giai đoạn

- [ ] CI chạy lint + unit bắt buộc
- [ ] Integration DB trên PR
- [ ] E2E nightly / pre-release
- [ ] Security smoke trước prod
- [ ] Load test trước khi mở nhiều tenant thật

---

## 13. DevOps & Deployment

### 13.1 Local Development

- Docker Compose: `postgres`, `redis`, `minio`, `mailpit` (optional), `api`, `worker`, `ai`, `web`.
- File `.env.example` đầy đủ keys (không giá trị thật).
- Seed script: org demo + KB + vài documents text nhỏ.

### 13.2 Environments

| Env | Mục đích | Data |
|-----|----------|------|
| Local | Dev | Fake/seed |
| Staging | UAT, eval | Clone anonymized / synthetic |
| Production | Thật | Backup bắt buộc |

### 13.3 CI/CD (GitHub Actions)

1. Lint + typecheck
2. Unit tests
3. Build Docker images
4. Integration tests
5. (Optional) deploy staging qua Coolify webhook
6. Manual approval → production

### 13.4 Coolify + VPS

- Một VPS (hoặc tách DB sau).
- Coolify quản lý containers, SSL (Let's Encrypt), env.
- Nginx reverse proxy do Coolify/Nginx terminate HTTPS.

### 13.5 Environment Variables (nhóm)

- `DATABASE_URL`, `REDIS_URL`, `S3_*`
- `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`
- `AI_SERVICE_URL`, `AI_SERVICE_SECRET`
- `LLM_API_KEY`, `EMBEDDING_API_KEY`
- `SENTRY_DSN`, `APP_URL`

### 13.6 Backup / Logging / Monitoring / Rollback

- Cron dump PG + upload encrypted sang storage khác.
- Centralize logs (Loki/Dozzle/Coolify logs tối thiểu).
- Uptime check endpoint `/health` (api + ai + dependencies).
- Rollback: giữ image tag trước; Coolify redeploy tag cũ; migration down chỉ khi an toàn — ưu tiên forward-fix migrations.

### 13.7 Checklist Deploy Production

- [ ] HTTPS hoạt động
- [ ] Healthchecks
- [ ] Backup restore drill
- [ ] Secrets không nằm trong image
- [ ] Rate limit bật
- [ ] Error tracking bật
- [ ] CORS đúng domain

---

## 14. Development Roadmap

> Lộ trình tham khảo **12 tuần / 12 sprints** (1 tuần/sprint). Có thể gộp Sprint 7–8 nếu team nhỏ — Agent không phải blocker MVP.

### Sprint 1: Project Planning & Architecture

- **Goal:** Chốt kiến trúc, monorepo skeleton quyết định, ADRs ngắn.
- **Tasks:** Chốt stack; thiết kế DB v0; OpenAPI outline; Compose file plan; coding standards.
- **Tech:** Repo structure, lint, CI skeleton.
- **Dependencies:** Không.
- **Deliverables:** ADR list, ERD v0, plan đã review (file này).
- **AC:** Team thống nhất tenant model, auth model, RAG MVP scope.
- **Testing:** N/A
- **DoD:** Tài liệu architecture approved; backlog Sprint 2 sẵn sàng.

### Sprint 2: Authentication & Organization

- **Goal:** User có thể đăng ký, tạo org, thêm members (trực tiếp / invite link), phân role cơ bản.
- **Tasks:** Auth endpoints; JWT; org CRUD; `POST members` + invite-link accept; roles `owner`/`admin`/`member`; FE login + org switcher + member table.
- **Tech:** NestJS AuthModule, password hashing, FE auth pages.
- **Dependencies:** Sprint 1.
- **Deliverables:** Auth + Org + member management (không phụ thuộc SMTP).
- **AC:** User A không truy cập org B; admin thêm được member; không xóa được owner cuối cùng.
- **Testing:** API tests auth/org/members; E2E login.
- **DoD:** Coverage happy path + IDOR tests tối thiểu. Email invitation để Sprint Phase 2 / backlog riêng.

### Sprint 3: Knowledge Base & Document Management

- **Goal:** CRUD KB + upload document metadata + MinIO.
- **Tasks:** KB APIs; presigned upload; document list/detail; FE dropzone.
- **Dependencies:** Sprint 2.
- **Deliverables:** Upload file vào storage thành công.
- **AC:** File lưu đúng path tenant; list filter theo KB.
- **Testing:** Upload validation tests; MIME reject.
- **DoD:** Soft delete document; audit log tạo/xóa.

### Sprint 4: Document Ingestion Pipeline

- **Goal:** Parse + chunk + job status end-to-end.
- **Tasks:** BullMQ ingestion; FastAPI parse/chunk; persist chunks; FE status polling.
- **Dependencies:** Sprint 3.
- **Deliverables:** PDF/DOCX/TXT → chunks trong DB.
- **AC:** Job failed có error; retry được.
- **Testing:** Integration parse fixtures; worker retry.
- **DoD:** Không block API thread; timeout/job limits có.

### Sprint 5: Embedding & Vector Search

- **Goal:** Embed chunks + vector/FTS search API.
- **Tasks:** Embedding worker; pgvector indexes; FTS `tsv`; search endpoint; FE Search page.
- **Dependencies:** Sprint 4.
- **Deliverables:** Hybrid search trả kết quả liên quan trên corpus demo.
- **AC:** Filter đúng org/KB; latency đo được.
- **Testing:** Search relevance smoke trên fixture.
- **DoD:** Re-embed job khi cần; model name lưu trên KB.

### Sprint 6: Core RAG & AI Chat

- **Goal:** Chat SSE + citations + conversation history.
- **Tasks:** Retrieve → generate; citation model; conversations APIs; Chat UI; feedback thumbs.
- **Dependencies:** Sprint 5.
- **Deliverables:** Q&A có nguồn trên KB demo.
- **AC:** Abstain khi không có context; citation click mở snippet.
- **Testing:** API chat; E2E chat; citation validation unit.
- **DoD:** Usage log ghi tokens; rate limit chat.

**→ Cột mốc MVP chức năng cốt lõi**

### Sprint 7: Advanced RAG

- **Goal:** Cải thiện chất lượng retrieval/answer.
- **Tasks:** Query rewrite; rerank optional; context budgeting; eval harness v1.
- **Dependencies:** Sprint 6.
- **Deliverables:** Feature flags advanced RAG; báo cáo eval so với baseline.
- **AC:** Feature tắt được về MVP path.
- **Testing:** Golden set comparison.
- **DoD:** Không tăng P95 quá ngưỡng đã chọn trên staging (ngưỡng đo thực tế).

### Sprint 8: AI Agent & Research Mode

- **Goal:** Research Mode read-only tối giản.
- **Tasks:** Tool allowlist; step limit; execution logs; UI timeline.
- **Dependencies:** Sprint 6–7.
- **Deliverables:** Agent trả báo cáo ngắn + citations.
- **AC:** Không có tool write; vượt budget thì stop sạch.
- **Testing:** Unit tool router; abuse prompts smoke.
- **DoD:** Quota check; timeout.

### Sprint 9: Analytics & Usage Tracking

- **Goal:** Org admin thấy dashboard usage/chi phí và sức khỏe ingestion (Phase 2 UX).
- **Tasks:** Aggregate endpoints nâng cao; dashboard FE charts; soft/hard quota enforce; export CSV optional.
- **Dependencies:** `ai_usage_logs` + `GET .../usage` tối thiểu từ Sprint 5–6.
- **Deliverables:** Analytics page + quota enforcement.
- **AC:** Số liệu khớp log mẫu; vượt hard quota → 429.
- **Testing:** Aggregation unit tests; quota tests.
- **DoD:** Không lộ data cross-tenant trong analytics.

### Sprint 10: Security & Optimization

- **Goal:** Cứng hóa bảo mật và hiệu năng.
- **Tasks:** Rate limits; upload hardening; audit review; index tune; cache hot queries; IDOR battery.
- **Dependencies:** Toàn bộ modules chính.
- **Deliverables:** Security checklist pass nội bộ.
- **AC:** OWASP smoke không có critical mở.
- **Testing:** Security + load light.
- **DoD:** Secrets scan trong CI.

### Sprint 11: Testing & Deployment

- **Goal:** Staging ổn định, CI xanh, deploy Coolify.
- **Tasks:** E2E suite; backup script; monitoring; staging deploy.
- **Dependencies:** Sprint 10.
- **Deliverables:** Staging URL + runbook.
- **AC:** Restore backup thử thành công.
- **Testing:** Full suites.
- **DoD:** Runbook on-call tối thiểu.

### Sprint 12: Production Readiness

- **Goal:** Go-live checklist + portfolio demo.
- **Tasks:** Prod deploy; seed demo; docs user; performance pass; known issues list.
- **Dependencies:** Sprint 11.
- **Deliverables:** Production (hoặc prod-like) + presentation kit.
- **AC:** Checklist mục 20 đạt các mục bắt buộc.
- **Testing:** Smoke prod.
- **DoD:** Rollback đã diễn tập; owners rõ.

### Checklist roadmap tổng

- [ ] MVP = hết Sprint 6 + hardening tối thiểu từ Sprint 10
- [ ] Phase 2 = Sprint 7–9
- [ ] Production polish = Sprint 10–12

---

## 15. Project Structure

### 15.1 Monorepo đề xuất

```text
ai-knowledge-base/
├── FE/                      # Next.js frontend
├── BE/
│   ├── api/                 # NestJS backend
│   └── ai/                  # FastAPI AI service
├── packages/
│   ├── shared-types/        # DTO / zod schemas dùng chung (nếu generate)
│   ├── tsconfig/            # Shared TS config
│   └── eslint-config/       # Shared lint
├── infra/
│   ├── docker/
│   │   ├── docker-compose.yml
│   │   └── Dockerfile.*
│   ├── coolify/             # notes / templates
│   └── scripts/             # backup, seed, migrate helpers
├── docs/
│   ├── AI_KNOWLEDGE_BASE_IMPLEMENTATION_PLAN.md
│   ├── adr/
│   ├── api/
│   └── runbooks/
├── tests/
│   ├── e2e/
│   └── fixtures/
├── package.json             # pnpm workspace root (giả định)
└── README.md                # (tạo sau khi bắt đầu code — không thuộc task này)
```

### 15.2 Trách nhiệm module

| Module | Trách nhiệm |
|--------|-------------|
| `FE` | UI, auth client, SSE consume |
| `BE/api` | Domain, RBAC, jobs orchestration, persistence |
| `BE/ai` | Parse, chunk, embed, retrieve helpers, generate, agent |
| `packages/shared-types` | Contracts tránh lệch FE/BE |
| `infra` | Chạy hệ thống nhất quán |
| `docs` | ADR, runbooks — không thay thế code comments cần thiết |
| `tests/e2e` | Cross-app journeys |

### 15.3 Nguyên tắc tổ chức code

- Feature-based folders trong từng app.
- Không import ngược `web` → `ai`.
- Boundary rõ: API là gateway duy nhất từ FE (FE không gọi AI service trực tiếp).
- Config qua env; không hardcode secrets.

---

## 16. Performance & Scalability

### 16.1 Database & Vector

- Index HNSW/IVFFlat phù hợp kích thước; `ANALYZE` định kỳ.
- Partition `ai_usage_logs` theo thời gian khi lớn (Phase sau).
- Tránh `SELECT *` embeddings khi chỉ cần metadata.

### 16.2 Caching

- Redis cache: org membership, KB settings, hot search cho query identical ngắn hạn (cẩn thận invalidation khi ingest xong).
- HTTP cache không dùng cho dữ liệu tenant nhạy cảm thiếu auth.

### 16.3 Background Processing

- Tách `api` và `worker` containers để upload/chat không bị parse PDF chiếm CPU.
- Concurrency giới hạn theo CPU/API rate provider.
- Dead-letter / failed job UI.

### 16.4 Concurrent Upload & Rate Limiting

- Giới hạn số job `processing` đồng thời / org.
- Client multipart → presign giúp API nhẹ.

### 16.5 Connection Pooling

- PgBouncer hoặc pool NestJS/Drizzle vừa phải.
- AI service dùng pool riêng với max thấp nếu share DB.

### 16.6 Horizontal Scaling

- `api`/`web`/`ai` stateless → scale replicas sau proxy.
- Redis/PG/MinIO scale riêng; queue dual-consume cần job idempotent.
- Sticky session không cần cho SSE nếu request gắn auth và state ở DB (mỗi chat 1 connection tới 1 instance là đủ).

### 16.7 AI Provider Fallback

- Interface multi-provider; fallback model khi primary 5xx/429.
- Circuit breaker đơn giản; alert khi fallback kéo dài.

---

## 17. Cost Estimation

> Số liệu dưới đây là **khung ước tính có giả định**, không phải báo giá cố định. Giá cloud/LLM thay đổi — cần cập nhật theo bảng giá nhà cung cấp tại thời điểm triển khai. Ưu tiên self-host để kiểm soát chi phí cố định.

### 17.1 Giả định chung

- Đội dev nhỏ (1–2 người) dùng máy cá nhân cho development.
- LLM/embedding qua API cloud ở giai đoạn sớm.
- Production self-host trên 1 VPS (Coolify).
- Chưa tính lương nhân sự — chỉ hạ tầng & API usage.

### 17.2 Development

| Khoản | Hướng xử lý | Ghi chú chi phí |
|-------|-------------|-----------------|
| Máy local | Có sẵn | $0 thêm |
| Docker services | Local | $0 |
| LLM/embedding API | Pay-as-you-go | Thường vài–vài chục USD/tháng tùy mức thử (theo dõi dashboard provider) |
| Domain/email | Optional | Có thể trì hoãn |

### 17.3 Small Demo (portfolio / POC)

| Khoản | Phương án | Ghi chú |
|-------|-----------|---------|
| VPS 2–4 vCPU / 4–8 GB | Self-host all-in-one | Chọn nhà cung cấp theo thị trường hiện tại |
| Domain + TLS | Let's Encrypt | TLS $0 |
| Managed DB | Không bắt buộc | Dùng Postgres trên VPS |
| Object storage | MinIO trên VPS | $0 thêm |
| LLM API | Giới hạn demo | Bật hard cap budget |
| Monitoring | Coolify logs + uptime free tier | |

### 17.4 Small Business

| Khoản | Gợi ý |
|-------|--------|
| VPS lớn hơn hoặc tách DB | Khi concurrent users tăng |
| Backup storage offsite | Object storage rẻ |
| LLM + embedding | Theo seats × queries/ngày — **đo thực tế** rồi nhân pricing |
| OCR (nếu bật) | Cloud OCR thường đắt hơn text parse — chỉ bật khi cần |
| Email transactional | Free tier nhỏ / trả phí nhẹ |

### 17.5 Production Scale

| Khoản | Gợi ý |
|-------|--------|
| HA Postgres / replica | Khi RPO/RTO yêu cầu cao |
| Redis managed hoặc VPS riêng | Tránh noisy neighbor |
| CDN cho FE static | Optional |
| Multi-provider LLM | Tránh outage |
| Observability stack | Sentry/GlitchTip + metrics |
| Support on-call | Chi phí quy trình hơn là infra |

### 17.6 Cách tính AI cost (công thức)

\[
\text{Cost/tháng} \approx N_{\text{queries}} \times (T_{\text{in}}+T_{\text{out}}) \times P_{\text{token}} + N_{\text{chunks_embedded}} \times T_{\text{emb}} \times P_{\text{emb}}
\]

- Đo \(T\) trung bình trên staging.
- Đặt budget alert 50%/80%/100%.
- Self-host embedding giảm biến phí nhưng tăng VPS/GPU.

### 17.7 Giải pháp miễn phí / self-hosted có thể dùng

- MinIO, PostgreSQL, Redis, Coolify, Let's Encrypt, Playwright, GitHub Actions free tier (giới hạn), embedding local model (trade-off phần cứng).

---

## 18. Risks & Mitigation

| Rủi ro | Tác động | Phòng tránh | Xử lý khi xảy ra |
|--------|----------|-------------|------------------|
| AI Hallucination | Sai quyết định nghiệp vụ | Prompt chặt, abstain, citations | Feedback negative → review eval; tạm hạ temperature |
| Poor Retrieval | Answer kém | Hybrid + tune chunk; golden set | Bật rerank; chỉnh topK; re-chunk |
| Incorrect Citation | Mất tin cậy | Post-validate citation ids | Ẩn citation invalid; log anomaly |
| Prompt Injection | Lộ system / hành vi lệch | Delimiters, no dangerous tools | Patch prompt; kill agent tools |
| Cross-tenant Leakage | Sự cố bảo mật nghiêm trọng | Guards + tests IDOR + path isolation | Incident response; rotate keys; audit |
| Large Document Processing | Queue nghẽn, OOM | Size/page limits; streaming parse | Fail soft; split jobs |
| OCR Errors | Sai nội dung | OCR chỉ Phase 2; confidence flag | Cho user re-upload text PDF |
| High API Costs | Burn budget | Quotas, caching, smaller models | Kill switch; fallback cheaper model |
| Provider Outage | Chat down | Multi-provider interface | Failover; status page |
| Queue Failure | Docs kẹt `processing` | Persistence Redis; monitoring depth | Replay jobs; repair script |
| Database Performance | Latency cao | Index, pool, explain | Add index; scale vertical; read replica |

---

## 19. Future Improvements

| Hướng mở rộng | Giá trị | Độ ưu tiên gợi ý |
|---------------|---------|------------------|
| Knowledge Graph | Quan hệ entity giữa docs | Advanced |
| Multimodal RAG | Hình/biểu đồ trong PDF | Advanced |
| Voice Assistant | Hands-free query | Advanced |
| Google Drive Integration | Sync tự động | Phase 2+/Advanced |
| Notion Integration | Wiki sync | Advanced |
| Slack Integration | Ask từ kênh làm việc | Advanced |
| Advanced Agent Workflow | Approval + write tools có kiểm soát | Advanced |
| AI Report Generator | Báo cáo định kỳ từ KB | Phase 2 |
| Enterprise SSO (SAML/OIDC) | Khách enterprise | Advanced |
| Billing & Subscription | Stripe + plans | Advanced (Phase 2 chỉ soft/hard quota) |

---

## 20. Final Project Checklist

### 20.1 Architecture

- [ ] Diagram hệ thống cập nhật đúng triển khai thực tế
- [ ] Ranh giới FE / API / AI / Worker rõ
- [ ] ADR cho quyết định lớn (DB vector, auth cookie, provider)

### 20.2 Backend

- [ ] OpenAPI/Swagger publish nội bộ
- [ ] Guards tenant + RBAC trên mọi route nhạy cảm
- [ ] Job ingestion idempotent + retry
- [ ] SSE chat ổn định khi client ngắt

### 20.3 Frontend

- [ ] Auth flow + org switcher
- [ ] Upload + trạng thái document
- [ ] Chat + citations + history
- [ ] Light/Dark + responsive cơ bản
- [ ] Empty/error/loading states

### 20.4 Database

- [ ] Migrations có phiên bản
- [ ] Indexes vector + FTS
- [ ] Soft delete nhất quán
- [ ] Seed demo

### 20.5 RAG

- [ ] Parse PDF/DOCX/TXT/MD
- [ ] Chunk + embed pipeline
- [ ] Hybrid + RRF
- [ ] Citation validation
- [ ] Abstain behavior
- [ ] Context token budget tối thiểu (tránh overflow)

### 20.6 AI Agent

- [ ] (Phase 2) Research Mode read-only
- [ ] Step/budget limits
- [ ] Execution logs
- [ ] Không tool nguy hiểm

### 20.7 Security

- [ ] Password hashing chuẩn
- [ ] Rate limiting
- [ ] Upload whitelist + size limit
- [ ] IDOR tests pass
- [ ] Secrets chỉ qua env
- [ ] Audit logs sự kiện quan trọng

### 20.8 Testing

- [ ] Unit + integration CI
- [ ] E2E happy path
- [ ] AI golden set chạy được
- [ ] Load smoke trước release

### 20.9 DevOps

- [ ] Docker Compose local
- [ ] Staging trên Coolify
- [ ] HTTPS
- [ ] Backup + restore drill
- [ ] Healthchecks + error tracking
- [ ] Rollback đã thử

### 20.10 Documentation

- [ ] README chạy local
- [ ] Runbook deploy/incident
- [ ] Env var catalog
- [ ] User guide ngắn cho demo

### 20.11 Production Readiness

- [ ] Quotas/budget alerts
- [ ] Monitoring dashboards tối thiểu
- [ ] Known issues documented
- [ ] Privacy/retention policy draft

### 20.12 Portfolio Presentation

- [ ] Demo script 5–7 phút
- [ ] Corpus mẫu + câu hỏi ấn tượng
- [ ] Slide kiến trúc (Mermaid export)
- [ ] Số liệu eval **thật** (Precision/Latency đo được)
- [ ] Nhấn mạnh tenant isolation + citations

---

## Phụ lục A – Definition of Done (chung)

Một hạng mục được coi là Done khi:

1. Code merged, CI xanh cho phạm vi liên quan.
2. Có test tương ứng (unit/integration/E2E tùy tầng).
3. Chạy được trên môi trường ngoài máy dev (Compose hoặc staging).
4. Có xử lý lỗi/empty state quan sát được trên UI hoặc API.
5. Không mở lỗ hổng tenant/auth đã biết.
6. Tài liệu/runbook cập nhật nếu thay đổi vận hành.

---

## Phụ lục B – Giả định kỹ thuật còn mở / đã chốt nghiệp vụ

### Đã chốt nghiệp vụ (không mở lại trừ khi có ADR mới)

| Hạng mục | Quyết định |
|----------|------------|
| ACL MVP | Org-wide: mọi member đọc mọi KB active |
| Agent MVP | Không có Agent / Research Mode |
| Invitation MVP | Thêm member trực tiếp + invite link; email SMTP = Phase 2 |
| Viewer | Schema cho phép; enforce UI đầy đủ = Phase 2 |
| Định dạng MVP | PDF, DOCX, TXT, MD |
| API tenant path | Chuẩn `/organizations/:orgId/...` |
| Tạo KB MVP | Chỉ `owner`/`admin` (trừ flag org) |
| Knowledge Manager | Persona → role `admin` |

### Còn mở (kỹ thuật / thương mại — chốt trước khi code tương ứng)

| Hạng mục | Giả định hiện tại | Cần chốt |
|----------|-------------------|----------|
| Embedding provider | API cloud mặc định | Self-host vs API theo budget VPS |
| Auth refresh lưu trữ | httpOnly cookie + CSRF | Cookie vs body token thuần |
| ORM | Prisma hoặc Drizzle | Chọn 1 trước Sprint 2 |
| Ngôn ngữ corpus chính | VI + EN | Ảnh hưởng tokenizer/FTS config (`simple` vs ngôn ngữ) |
| Billing provider | Chưa chọn | Stripe / Lemon Squeezy / chỉ soft quota |
| Virus scan | Optional Phase 2/Production | ClamAV self-host hay bỏ |
| AI eval library | RAGAS hoặc scorer tự viết | Chọn 1 trước Sprint 7 |

---

## Phụ lục C – Thuật ngữ

| Thuật ngữ | Nghĩa ngắn |
|-----------|------------|
| RAG | Retrieval-Augmented Generation |
| Hybrid Search | Kết hợp vector + keyword |
| RRF | Reciprocal Rank Fusion |
| Chunk | Đoạn văn bản đơn vị retrieve/embed |
| Tenant | Tổ chức cô lập dữ liệu |
| SSE | Server-Sent Events |
| Citation | Tham chiếu nguồn trong câu trả lời |

---

*Hết tài liệu kế hoạch triển khai. File này là nguồn tham chiếu duy nhất cho giai đoạn lập kế hoạch; mọi thay đổi phạm vi sau này nên được ghi nhận bằng ADR trong `docs/adr/` khi bắt đầu giai đoạn coding.*
