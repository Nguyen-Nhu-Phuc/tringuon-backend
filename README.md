# TriNguồn — Enterprise AI Knowledge Base

Hệ thống quản lý tri thức doanh nghiệp (Advanced RAG + AI Agent).

## Deploy (production)

| Thành phần | URL |
|------|------|
| **Frontend** (Vercel) | https://tringuon-web.vercel.app |
| **API** (Railway) | https://akb-api-production.up.railway.app |
| API health | https://akb-api-production.up.railway.app/api/v1/health |

Chi tiết deploy: [`DEPLOY.md`](./docs/DEPLOY.md) · Railway project dashboard: [tringuon](https://railway.com/project/b8704f4d-a6ac-4f72-9dd0-dce9bed7ec6d)

## Monorepo

| Path | Nội dung |
|------|----------|
| `BE/api` | NestJS API + BullMQ worker |
| `BE/ai` | FastAPI embed / LLM / OCR |
| `FE` | Next.js frontend |
| `BE/infra/docker` | Postgres (pgvector) + Redis + MinIO |

Hướng dẫn dùng: [`HUONG_DAN_SU_DUNG.md`](./docs/HUONG_DAN_SU_DUNG.md) · Kiến trúc: [`ARCHITECTURE.md`](./docs/ARCHITECTURE.md)

## Quick start (local monorepo)

Chạy mỗi nhóm lệnh từ thư mục gốc của monorepo. Giữ API, worker, AI và web chạy ở bốn terminal riêng.

**Hạ tầng**

```bash
docker compose -f BE/infra/docker/docker-compose.yml up -d --wait
```

**Terminal 1 · API**

```bash
cd BE/api
test -f .env || cp .env.example .env
npm ci
npx prisma generate
npx prisma migrate deploy
npm run start:dev
```

**Terminal 2 · Worker** (sau khi cài dependencies và chạy migration)

```bash
cd BE/api
npm run start:worker:dev
```

**Terminal 3 · AI**

```bash
cd BE/ai
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
test -f .env || cp .env.example .env
.venv/bin/python -m uvicorn app.main:app --reload --port 8000
```

**Terminal 4 · Web**

```bash
cd FE
test -f .env.local || cp .env.example .env.local
npm ci
npm run dev
```

- Web: http://localhost:3000  
- API: http://localhost:3001/api/v1  
- AI: http://localhost:8000/health

### Connector và dữ liệu

- Để bật connector dạng thư mục, đặt cùng một `CONNECTOR_IMPORT_ROOT` cho API và worker. Người vận hành tạo thư mục thật `<root>/<orgId>/` và cấp quyền đọc cho worker. Điền đường dẫn tương đối như `inbox` hoặc `exports/notion` trên giao diện. Connector có cấu hình tuyệt đối trước đây cần tạo lại với đường dẫn mới.
- Notion, Confluence và Slack nhận dữ liệu export đặt trong vùng nhập của tổ chức. Google Drive hỗ trợ kết nối Google OAuth, đồng bộ ngay và tự đồng bộ mỗi giờ. Connector dùng token cũ có thể chuyển sang OAuth qua **Kết nối Google Drive**. Xem [cấu hình Google](./docs/DEPLOY.md#google-oauth).
- Sau khi cập nhật và chạy migration, đồng bộ lại các connector Google Drive. Migration tạm vô hiệu hóa quyền **đọc cá nhân** cũ trên tài liệu Drive vì dữ liệu cũ không phân biệt quyền nhập tự động và quyền cấp tay. Các bản ghi cũ được giữ để admin đối chiếu và cấp lại quyền thủ công cần giữ.
- Chính sách lưu giữ tài liệu mặc định tắt, kể cả khi đã lưu số ngày theo phiên bản cũ. Bật bằng cách lưu số ngày trong Cài đặt tổ chức và xác nhận. Worker xóa mềm tài liệu theo ngày tạo. Tệp gốc và dữ liệu đã trích xuất vẫn được lưu.

### Kiểm tra hồi quy backend

Dùng Node.js 24.9 trở lên cho E2E. Sau khi migrate một database kiểm thử với pgvector, chạy trong `BE/api`.

```bash
AKB_TEST_DATABASE_URL='<database kiểm thử>' npm run test:e2e -- --runInBand security-and-ingestion
```
