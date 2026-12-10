# Deploy TriNguồn

## Quan trọng

| Thành phần | Chạy trên Vercel? | Nơi deploy |
|---|---|---|
| **Web (Next.js)** | Có | **Vercel** |
| **API (NestJS)** | Không phù hợp (SSE chat dài, Prisma, worker) | Railway / Render / Fly / Coolify |
| **AI (FastAPI)** | Không | Cùng host với API |
| **Worker (BullMQ)** | Không | Process riêng cùng image API |
| **Postgres + Redis + S3** | Không | Neon/Supabase + Upstash + R2/S3 hoặc managed trên Railway |

Stack BE cần **process dài hạn** → Vercel serverless không đủ. FE lên Vercel, BE lên Railway (khuyến nghị).

---

## 1) Chuẩn bị infra BE

Cần các URL production:

- `DATABASE_URL` — Postgres **có pgvector** (Neon + extension, hoặc Railway Postgres pgvector)
- `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` — Upstash hoặc Redis Railway
- `S3_*` — Cloudflare R2 / AWS S3 / MinIO public
- `AI_SERVICE_URL` + `AI_SERVICE_SECRET`
- `GEMINI_API_KEY` (hoặc OpenAI) trên service AI
- `WEB_ORIGIN=https://<your-app>.vercel.app`
- `REFRESH_COOKIE_SECURE=true`
- `REFRESH_COOKIE_SAME_SITE=none` (nếu FE gọi API cross-origin). Nếu dùng Next rewrite proxy cùng origin thì có thể giữ `lax` + `API_PROXY_TARGET`.

### Deploy API + Worker + AI (Railway / Docker)

```bash
# API
docker build -t akb-api ./BE/api
# CMD mặc định: migrate + node dist/main.js
# Worker: docker run ... node dist/worker.js

# AI
docker build -t akb-ai ./BE/ai
```

File gợi ý: `BE/infra/deploy/railway.toml`, `BE/infra/deploy/render.yaml`.

---

## 2) Deploy FE lên Vercel

Trong thư mục `FE`:

```bash
npx vercel login
npx vercel link   # Root Directory = FE (nếu link từ monorepo root)
npx vercel env add API_PROXY_TARGET production   # https://<api-host>
npx vercel env add NEXT_PUBLIC_API_URL production # /api/v1  (khuyên dùng rewrite)
npx vercel env add NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME production
npx vercel env add NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET production
npx vercel --prod
```

Hoặc Dashboard Vercel:

1. Import repo → **Root Directory**: `FE`
2. Framework: Next.js
3. Env như trên
4. Deploy

`next.config.ts` đã rewrite `/api/v1/*` → `API_PROXY_TARGET`, nên browser vẫn gọi cùng origin.

---

## 3) Checklist sau deploy

- [ ] `GET https://<api>/api/v1/health` → ok
- [ ] `GET https://<ai>/health` → ok
- [ ] Login trên Vercel domain, cookie refresh hoạt động
- [ ] Upload document (presign S3 public endpoint đúng)
- [ ] Chat SSE không bị timeout (host BE phải hỗ trợ streaming dài)

---

## Env FE (production)

```env
NEXT_PUBLIC_API_URL=/api/v1
API_PROXY_TARGET=https://YOUR_API_HOST
NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME=
NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET=
```

## Google OAuth

Dùng frontend proxy cùng origin (`NEXT_PUBLIC_API_URL=/api/v1`). Đặt `WEB_ORIGIN` bằng URL người dùng mở, ví dụ `http://127.0.0.1:3000` cho local. Dùng cùng hostname khi đăng nhập, tạo connector và nhận callback để trình duyệt gửi đúng cookie. Giữ `REFRESH_COOKIE_SAME_SITE=lax` và bật `REFRESH_COOKIE_SECURE=true` khi chạy HTTPS.

Tạo hai **OAuth client ID** loại **Web application** trong Google Cloud Console và khai báo chính xác URL callback theo từng môi trường. Bật Google Drive API cho client Drive.

| Mục đích | Biến môi trường | URL callback |
|---|---|---|
| Đăng nhập và liên kết tài khoản | `OIDC_GOOGLE_CLIENT_ID`, `OIDC_GOOGLE_CLIENT_SECRET` | `<WEB_ORIGIN>/api/v1/auth/oidc/callback` |
| Kết nối Google Drive | `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET` | `<WEB_ORIGIN>/api/v1/connectors/google-drive/callback` |

Tạo `GOOGLE_DRIVE_TOKEN_KEY` bằng `openssl rand -base64 32` và lưu như secret. API và worker dùng cùng client Drive và khóa mã hóa. Giữ khóa ổn định giữa các lần deploy, vì thay khóa sẽ yêu cầu kết nối lại Drive. Chạy `npx prisma migrate deploy` trước khi khởi động bản mới. Quyền `drive.readonly` thuộc nhóm hạn chế của Google. Cấu hình tài khoản thử nghiệm trước khi kiểm tra OAuth và hoàn tất quy trình xác minh phù hợp trước khi mở rộng ra công chúng.

Owner hoặc Admin chọn kho đích, nhập liên kết hoặc ID thư mục rồi cấp quyền Drive. Lượt đầu được đưa vào hàng đợi ngay. Sau đó worker đồng bộ mỗi giờ và người dùng vẫn có thể bấm **Đồng bộ ngay**. Đồng bộ một chiều, áp dụng với tài liệu trực tiếp trong thư mục đã chọn. Ngắt kết nối dừng lịch và xóa thông tin ủy quyền khỏi TriNguồn. Tài liệu đã nhập tiếp tục chịu quyền đang lưu trong TriNguồn.
