# CloudChat Deployment & Operations Guide

## 1. Environments

### Development
1. Copy `.env.example` to `.env` and populate `GEMINI_API_KEY`.
2. Install dependencies: `npm install`
3. Start the integrated Express + Socket.IO + Vite dev server on port 3000:
   ```bash
   npm run dev
   ```
   Without `MONGODB_URI` or `REDIS_URL`, CloudChat runs using its persistent local SQLite WAL store (`./data/cloudchat.db`) and in-process Redis-compatible Pub/Sub bus.

### Production (Google Cloud Run + MongoDB Atlas + Memorystore Redis)
1. Provision MongoDB Atlas cluster and Memorystore for Redis instance in the same VPC/region (`asia-northeast1`).
2. *(Optional)* Configure `GCS_BUCKET` or mount persistent volume storage at `UPLOAD_DIR` for uploaded attachments (local attachment storage at `UPLOAD_DIR` works out of the box without `GCS_BUCKET`).
3. Store secrets in Google Secret Manager (`GEMINI_API_KEY`, `JWT_SECRET`, `MONGODB_URI`, `REDIS_URL`).
4. Build & deploy container with session affinity enabled for WebSocket sticky handshakes:
   ```bash
   gcloud run deploy cloudchat \
     --source . \
     --region asia-northeast1 \
     --session-affinity \
     --timeout 3600 \
     --min-instances 1 \
     --vpc-connector cloudchat-vpc
   ```

## 2. Horizontal Scaling Architecture
- **Stateless HTTP + Sticky WebSocket Upgrade**: Cloud Run routes connections across replicas; `@socket.io/redis-adapter` synchronizes room broadcasts across all instances via Redis Pub/Sub.
- **Distributed Presence**: Online connection sets (`userId -> Set<socketId>`) live in Redis hashes so multi-tab and multi-replica presence stays accurate.
- **Graceful Shutdown**: On `SIGTERM`, `server.ts` stops accepting new HTTP requests, broadcasts disconnect cleanly via Socket.IO, closes Redis Pub/Sub clients, and flushes database connections.

## 3. Observability & Cloud Monitoring
- `GET /health` and `GET /api/health` expose liveness and readiness status for Cloud Run probes.
- Structured JSON logs on stdout are automatically ingested by Google Cloud Logging.
- `GET /api/observability/metrics` (admin-only) reports p50/p95/p99 delivery latency, cache hit rate, active sockets, and recent structured logs.
