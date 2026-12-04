# CloudChat Backup & Recovery Strategy

## 1. Database Backup
- **MongoDB Atlas (Production)**: Continuous Cloud Backup snapshots every 6 hours with Point-in-Time Recovery (PITR) oplog window of 7 days across multi-region replica sets.
- **Local SQLite WAL (Single-Node / Staging)**: Atomic online backup via SQLite `VACUUM INTO` or checkpointed file copy of `./data/cloudchat.db`:
  ```bash
  sqlite3 data/cloudchat.db ".backup 'backups/cloudchat-$(date +%Y%m%d%H%M).db'"
  ```

## 2. Object Storage (Attachments)
- Enable Object Versioning and 30-day retention lock on `GCS_BUCKET`.
- Replicate bucket across dual-region storage for disaster recovery.

## 3. Recovery Objectives
- **RPO (Recovery Point Objective)**: < 5 minutes (MongoDB Atlas PITR oplog)
- **RTO (Recovery Time Objective)**: < 15 minutes (redeploy Cloud Run revision + restore snapshot)

## 4. Reconnection & Client Message Recovery
- Persisted messages use monotonically increasing per-conversation `seq` numbers and unique `(conversationId, clientMessageId)` indexes.
- Reconnecting clients automatically request `GET /api/conversations/:id/messages?afterSeq=<lastSeenSeq>` and Socket.IO `conversation:sync` to reconcile missed messages with zero duplicates.
