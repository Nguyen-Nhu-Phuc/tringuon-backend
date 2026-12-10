# Railway deploy (API + AI + infra)

Services in project **tringuon**:

| Service | Source | Port | Notes |
|---------|--------|------|-------|
| `postgres` | Docker `pgvector/pgvector:pg16` | 5432 | private; run `init-db.sql` extensions once |
| `redis` | Docker `redis:7-alpine` | 6379 | private |
| `minio` | Docker `minio/minio` | 9000 | public for browser uploads |
| `api` | `BE/api/Dockerfile` | 3001 | public |
| `worker` | same image | — | `node dist/worker.js` |
| `ai` | `BE/ai/Dockerfile` | 8000 | private (API calls it) |

## One-shot (CLI)

```bash
# from repo root
npx @railway/cli login
npx @railway/cli link   # or create project
./infra/deploy/railway/setup.sh
```

Then set Vercel `API_PROXY_TARGET` to the public API URL (e.g. `https://api-xxx.up.railway.app`).
