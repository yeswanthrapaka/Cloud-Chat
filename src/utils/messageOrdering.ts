import type { Message } from '../shared/types';

export const ALLOWED_UPLOAD_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/json',
]);

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MiB

export function generateClientMessageId(prefix = 'cmsg'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now()}_${rand}`;
}

/**
 * Merges incoming messages into an existing list with strict idempotency
 * (deduplicating by server `id` and `clientMessageId`) and deterministic
 * chronological ordering by `(seq, createdAt, id)`.
 */
export function mergeAndDeduplicateMessages(
  existing: Message[],
  incoming: Message[],
): Message[] {
  const byClientId = new Map<string, Message>();
  const byServerId = new Map<string, string>();

  const upsert = (msg: Message) => {
    const existingClientKey = byServerId.get(msg.id);
    const key = existingClientKey ?? msg.clientMessageId ?? msg.id;
    const prev = byClientId.get(key);

    if (!prev) {
      byClientId.set(key, msg);
      byServerId.set(msg.id, key);
      return;
    }

    // Prefer persisted/higher-seq version over optimistic pending message
    const shouldReplace =
      (prev.status === 'pending' && msg.status !== 'pending') ||
      msg.seq > prev.seq ||
      (msg.seq === prev.seq && rankStatus(msg.status) >= rankStatus(prev.status));

    if (shouldReplace) {
      byClientId.set(key, { ...prev, ...msg });
      byServerId.set(msg.id, key);
    }
  };

  for (const m of existing) upsert(m);
  for (const m of incoming) upsert(m);

  return Array.from(byClientId.values()).sort((a, b) => {
    // Pending messages (seq === 0) stay after persisted messages
    if (a.seq === 0 && b.seq > 0) return 1;
    if (b.seq === 0 && a.seq > 0) return -1;
    if (a.seq !== b.seq) return a.seq - b.seq;
    const timeDiff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
    if (timeDiff !== 0) return timeDiff;
    return a.id.localeCompare(b.id);
  });
}

function rankStatus(status: Message['status']): number {
  switch (status) {
    case 'failed':
      return 0;
    case 'pending':
      return 1;
    case 'sent':
      return 2;
    case 'delivered':
      return 3;
    case 'read':
      return 4;
  }
}

export function computeNextCursor(
  messages: Message[],
  pageSize: number,
  totalAvailableBefore?: number,
): { nextCursor: number | null; hasMore: boolean } {
  if (messages.length === 0) {
    return { nextCursor: null, hasMore: false };
  }
  const minSeq = messages.reduce(
    (min, m) => (m.seq > 0 && m.seq < min ? m.seq : min),
    messages[0].seq,
  );
  const hasMore =
    typeof totalAvailableBefore === 'number'
      ? totalAvailableBefore > 0
      : messages.length >= pageSize && minSeq > 1;
  return {
    nextCursor: hasMore && minSeq > 1 ? minSeq : null,
    hasMore: hasMore && minSeq > 1,
  };
}

export function computeLatencyPercentiles(samples: number[]): {
  sampleCount: number;
  p50: number;
  p95: number;
  p99: number;
  avg: number;
} {
  if (samples.length === 0) {
    return { sampleCount: 0, p50: 0, p95: 0, p99: 0, avg: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (pct: number) => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * pct) - 1));
    return Number(sorted[idx].toFixed(2));
  };
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    sampleCount: sorted.length,
    p50: pick(0.5),
    p95: pick(0.95),
    p99: pick(0.99),
    avg: Number((sum / sorted.length).toFixed(2)),
  };
}

export function validateAttachmentMeta(
  mimeType: string,
  sizeBytes: number,
): { valid: true } | { valid: false; reason: string } {
  if (!ALLOWED_UPLOAD_MIME_TYPES.has(mimeType)) {
    return {
      valid: false,
      reason: `Unsupported file type (${mimeType}). Allowed: PNG, JPG, GIF, WEBP, PDF, TXT, CSV, JSON.`,
    };
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return { valid: false, reason: 'File cannot be empty.' };
  }
  if (sizeBytes > MAX_UPLOAD_BYTES) {
    return {
      valid: false,
      reason: `File exceeds the ${(MAX_UPLOAD_BYTES / (1024 * 1024)).toFixed(0)} MB upload limit.`,
    };
  }
  return { valid: true };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
