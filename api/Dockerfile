# Nest API + BullMQ worker (same image, different CMD)
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate && npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
EXPOSE 3001
# RUN_WORKER=1 → BullMQ worker only (no HTTP / migrate). API service runs migrate + main.
CMD ["sh", "-c", "if [ \"$RUN_WORKER\" = \"1\" ]; then exec node dist/worker.js; else npx prisma migrate deploy && exec node dist/main.js; fi"]
