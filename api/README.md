# API (NestJS)

NestJS API + Prisma + BullMQ workers cho AI Knowledge Base.

## Stack

- NestJS 11 + Prisma + PostgreSQL / pgvector  
- BullMQ (ingestion + embedding)  
- MinIO / S3 presigned upload  
- JWT + refresh cookie, RBAC multi-tenant  

## Chạy local từ thư mục gốc

```bash
# Infra
docker compose -f infra/docker/docker-compose.yml up -d

# API
cd BE/api
cp .env.example .env
npm install
npx prisma migrate deploy
npm run start:dev

# Worker (terminal khác)
npm run start:worker:dev
```

AI service: xem [`../ai/README.md`](../ai/README.md).

API: `http://localhost:3001/api/v1`

## Modules chính

- **Auth / Users** — register, login, refresh, logout, profile  
- **Organizations** — yêu cầu tạo org (Super Admin duyệt), members, invite  
- **Knowledge Bases & Documents** — CRUD, upload, jobs, versions, chunks  
- **Search** — hybrid vector + FTS + RRF  
- **Chat** — SSE RAG / research + feedback  
- **Notifications** — in-app  
- **Admin** — Super Admin. Quyền được cấp qua màn hình quản trị hoặc lệnh đối soát bên dưới.

Chi tiết env và kiến trúc: [README gốc](../../README.md).


## Đối soát Super Admin

Đăng ký công khai chỉ tạo tài khoản thường. Màn hình Super Admin chỉ cấp quyền cho tài khoản đang hoạt động được tạo qua nhà cung cấp OIDC xác nhận email. Tài khoản cũ, tài khoản mật khẩu và tài khoản SCIM có thể được cấp quyền qua lệnh vận hành sau khi xác minh danh tính ngoài hệ thống.

Chạy từ `BE/api` sau khi build và migrate cơ sở dữ liệu đích. Khi triển khai, tạm ngừng truy cập API và xác minh chủ tài khoản cùng các phương thức đăng nhập đã liên kết. Lấy UUID từ bảng `users` hoặc màn hình quản trị. Truyền toàn bộ UUID đã rà soát, kể cả quản trị viên hiện có muốn giữ lại. Trong ví dụ, đặt `REVIEWED_ADMIN_ID` thành UUID đã xác nhận và `OPERATOR_ID` thành định danh người áp dụng.

```bash
npm run admin:reconcile -- --id "$REVIEWED_ADMIN_ID"
npm run admin:reconcile -- --id "$REVIEWED_ADMIN_ID" --apply --operator "$OPERATOR_ID"
```

Lặp lại `--id` nếu có nhiều quản trị viên. Lệnh đầu chỉ in dự kiến thay đổi. Lệnh có `--apply` cấp quyền cho danh sách đã xác nhận và thu hồi quyền của các tài khoản còn lại. Đăng nhập bằng một quản trị viên đã duyệt để xác nhận trước khi mở API. Gỡ `PLATFORM_ADMIN_EMAILS` khỏi cấu hình cũ. Với môi trường demo riêng, có thể đăng ký tài khoản demo, đối soát UUID của tài khoản đó rồi chạy lại script seed.
