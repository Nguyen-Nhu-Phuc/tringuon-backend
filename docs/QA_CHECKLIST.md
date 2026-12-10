# QA Checklist — Enterprise AI Knowledge Base

Checklist kiểm tra toàn diện FE (`FE`) + BE (`BE/api`, `BE/ai`, worker, Docker).

**Môi trường mặc định**

| Service | URL |
|---------|-----|
| Web | http://localhost:3000 |
| API (proxy qua Next) | http://localhost:3000/api/v1 → Nest :3001 |
| AI | http://localhost:8000 |
| MinIO | http://localhost:9000 |
| Postgres / Redis | Docker Compose `BE/infra/docker` |

**Khởi động nhanh** (mỗi terminal bắt đầu từ thư mục gốc)

```bash
docker compose -f BE/infra/docker/docker-compose.yml up -d
cd BE/api && (test -f .env || cp .env.example .env) && npx prisma migrate deploy && npm run start:dev
# terminal 2
cd BE/api && npm run start:worker:dev
# terminal 3
cd BE/ai && .venv/bin/python -m uvicorn app.main:app --reload --port 8000
# terminal 4
cd FE && (test -f .env.local || cp .env.example .env.local) && npm run dev
```

Đánh dấu: `[ ]` chưa làm · `[x]` pass · `[!]` fail (ghi note)

> **FE fixes (2026-11-20):** Auth hydrate, same-origin API proxy, SSE refresh,
> MinIO public presign, invite org refresh, open-redirect, RBAC UI gates
> (KB write/create/analytics), org switch kbId reset, optimistic chat + stream
> error cleanup, role badge, `allow_member_create_kb` settings, chunks poll,
> confirm delete doc, archived KB write lock.

---

## 0. Smoke / Health

- [ ] `GET http://localhost:3001/api/v1/health` → 200
- [ ] `GET http://localhost:8000/health` → 200
- [ ] Web `http://localhost:3000` load được (redirect login hoặc /app)
- [ ] MinIO console/API reachable (`S3_PUBLIC_ENDPOINT`)
- [ ] Redis ping OK (worker không crash khi start)

---

## 1. Auth

### 1.1 Register
- [ ] Register với password `< 8` hoặc thiếu số/chữ → lỗi client (không gọi API / hoặc message rõ)
- [ ] Register hợp lệ → nhận `accessToken`, vào `/app`
- [ ] Email trùng → lỗi CONFLICT rõ ràng

### 1.2 Login / Logout
- [ ] Login sai password → message lỗi, không vào app
- [ ] Login đúng → cookie refresh được set (DevTools → Application → Cookies, path chứaapi/v1/auth`)
- [ ] Logout → clear session, về `/login`, gọi API lại → 401

### 1.3 Session / Refresh (đã fix)
- [ ] Hard refresh trên `/app` **không** đẩy về login (Zustand hydrate)
- [ ] Đã login mà mở `/login` → redirect `/app`
- [ ] Đợi access JWT hết hạn (~15m) hoặc xóa accessToken trong localStorage → thao tác tiếp theo vẫn OK nhờ `/auth/refresh` (cùng origin `/api/v1`)
- [ ] Chat sau khi access token hết hạn vẫn gửi được (SSE refresh + retry)

### 1.4 Open redirect
- [ ] `/login?next=//evil.com` → sau login vào `/app` (không redirect ra ngoài)
- [ ] `/login?next=/app/settings` → vào settings

---

## 2. Organization & Members

### 2.1 Org
- [ ] User mới không có org → dashboard hiện form create org
- [ ] Create org (có/không slug) → xuất hiện trong org switcher
- [ ] Switch org → KB/members/chat đổi context
- [ ] Rename org (admin+) → tên cập nhật trên header
- [ ] Member/viewer không thấy nút Delete org; owner xóa soft-delete OK

### 2.2 Members & Invite
- [ ] Admin add member bằng email user đã tồn tại → role đúng
- [ ] Add email chưa tồn tại → lỗi rõ
- [ ] Tạo invite link → URL dạng `http://localhost:3000/invite/{token}`
- [ ] User B login → mở invite → Accept → org mới trong switcher **và** selected
- [ ] Invite hết hạn / max uses → lỗi
- [ ] Viewer không thấy form Add/Invite; chỉ xem list
- [ ] Admin đổi role member ↔ viewer; không đổi được owner
- [ ] Admin remove member (không phải self/owner)

---

## 3. Knowledge Bases

- [ ] Viewer: không hiện form Create; vẫn xem list (active)
- [ ] Admin/owner: Create KB → list có item
- [ ] Open KB detail → upload / chat / search links OK
- [ ] Archive KB (admin) → status archived; upload lên KB archived → lỗi BE
- [ ] Activate lại → upload lại được
- [ ] Delete KB (admin) → biến mất khỏi list
- [ ] Tên KB trùng trong org → CONFLICT

---

## 4. Documents / Upload / Ingestion

### 4.1 Upload happy path
- [ ] Upload `.txt` / `.md` / `.pdf` / `.docx` ≤ 50MB
- [ ] Presign → PUT MinIO (`localhost:9000`) → confirm → document `pending`/`processing`
- [ ] Worker + AI chạy → document `ready`, `parseStatus=succeeded`
- [ ] Details → Versions có v1; Jobs `succeeded`; Chunks > 0

### 4.2 Upload errors
- [ ] File `.exe` / sai MIME → reject FE hoặc BE
- [ ] File > 50MB → reject
- [ ] MinIO down → PUT fail message rõ

### 4.3 Version / job / delete
- [ ] New version trên document → versionNumber tăng; Activate version cũ
- [ ] Reprocess → job mới / status quay pending→ready
- [ ] Job failed (tắt AI tạm) → Retry job → queued lại
- [ ] Delete document → biến mất list; soft-delete

---

## 5. Search

- [ ] Search trên KB chưa có chunk → empty results (không crash)
- [ ] Sau ingest ready → query keyword → hits + score
- [ ] KB sai / không quyền → error message (không unhandled rejection)
- [ ] `topK` mặc định 10; kết quả có `title`/`content`/`chunkId`

---

## 6. Chat SSE

- [ ] New chat + gửi câu hỏi → **user bubble hiện ngay** (optimistic)
- [ ] SSE: status → deltas → citations → completed
- [ ] Conversation xuất hiện sidebar; reload vẫn còn messages + citations
- [ ] Feedback 👍/👎 trên assistant message
- [ ] Research mode ON → vẫn stream (mock AI OK)
- [ ] Query rewrite ON → request body có `rewrite: true` (Network)
- [ ] Rename / Delete conversation
- [ ] Chat khi token hết hạn → auto refresh, không bắt login lại

---

## 7. Analytics & Admin

- [ ] Viewer/member: không thấy nav Analytics (hoặc 403 nếu vào URL)
- [ ] Admin: usage totals + documentsByStatus + jobs + feedback
- [ ] Super Admin đã được cấp quyền qua lệnh đối soát: thấy Admin → list orgs + failed jobs
- [ ] Non-platform admin mở `/app/admin` → “Platform admin only”
- [ ] Disable org (platform) → org không còn dùng được

---

## 8. Settings / Profile

- [ ] PATCH name → header cập nhật
- [ ] Change password: wrong current → lỗi; đúng + rule letter+number → OK
- [ ] Login lại bằng password mới

---

## 9. RBAC matrix (spot-check)

| Action | viewer | member | admin | owner |
|--------|--------|--------|-------|-------|
| List KB / search / chat | ✅ | ✅ | ✅ | ✅ |
| Upload / reprocess / delete doc | ❌ | ✅ | ✅ | ✅ |
| Create KB | ❌* | ⚠️** | ✅ | ✅ |
| Archive/delete KB | ❌ | ❌ | ✅ | ✅ |
| Members add/invite | ❌ | ❌ | ✅ | ✅ |
| Usage/analytics | ❌ | ❌ | ✅ | ✅ |
| Delete org | ❌ | ❌ | ❌ | ✅ |

\* UI ẩn  
\*\* BE: chỉ khi `settings.allow_member_create_kb === true`

---

## 10. Security / Config

- [ ] `NEXT_PUBLIC_API_URL=/api/v1` + rewrite → cookie SameSite=Lax hoạt động
- [ ] CORS: chỉ `WEB_ORIGIN` được phép gọi API trực tiếp
- [ ] Refresh cookie `HttpOnly` (không đọc được từ JS)
- [ ] Access token trong localStorage — chấp nhận rủi ro XSS MVP; không log token ra console
- [ ] Docker: `S3_ENDPOINT` internal + `S3_PUBLIC_ENDPOINT=http://localhost:9000` → browser upload OK (presign bằng public client)

---

## 11. Build / Regression tự động

```bash
npm --prefix BE/api run build
npm --prefix FE run build
```

- [ ] API build OK
- [ ] Web build OK (15 routes, no type errors)
- [ ] (Optional) API unit/e2e nếu có trong repo

---

## 12. E2E happy path (end-to-end)

1. [ ] Register user A → create org → create KB  
2. [ ] Upload `sample.md` → chờ `ready` + chunks  
3. [ ] Search keyword trong file → có hit  
4. [ ] Chat hỏi nội dung file → answer + citations  
5. [ ] Invite user B → B accept → thấy cùng KB (ACL org-wide)  
6. [ ] B viewer: không upload được; A admin: upload OK  
7. [ ] Refresh browser giữa chừng → vẫn login  

---

## Bug log

| ID | Severity | Area | Steps | Expected | Actual | Status |
|----|----------|------|-------|----------|--------|--------|
| | | | | | | open/fixed |

---

## Ghi chú môi trường đã test

| Field | Value |
|-------|-------|
| Date | |
| Tester | |
| OS / Browser | |
| Commit / branch | |
| AI mode | mock / openai |
| Result summary | |
