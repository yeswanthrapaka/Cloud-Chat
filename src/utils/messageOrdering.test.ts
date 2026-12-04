import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeLatencyPercentiles,
  computeNextCursor,
  generateClientMessageId,
  MAX_UPLOAD_BYTES,
  mergeAndDeduplicateMessages,
  validateAttachmentMeta,
} from './messageOrdering';
import type { Message } from '../shared/types';

function makeMsg(overrides: Partial<Message>): Message {
  return {
    id: 'msg_1',
    clientMessageId: 'cmsg_1',
    conversationId: 'conv_1',
    senderId: 'user_1',
    senderName: 'Alice',
    senderRole: 'admin',
    senderAvatarUrl: null,
    seq: 1,
    content: 'hello',
    attachments: [],
    status: 'sent',
    createdAt: '2026-11-30T10:00:00.000Z',
    ...overrides,
  };
}

test('mergeAndDeduplicateMessages replaces pending optimistic message with persisted server message', () => {
  const optimistic = makeMsg({
    id: 'temp_1',
    clientMessageId: 'cmsg_abc',
    seq: 0,
    status: 'pending',
  });
  const persisted = makeMsg({
    id: 'msg_42',
    clientMessageId: 'cmsg_abc',
    seq: 5,
    status: 'delivered',
  });

  const merged = mergeAndDeduplicateMessages([optimistic], [persisted]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'msg_42');
  assert.equal(merged[0].seq, 5);
  assert.equal(merged[0].status, 'delivered');
});

test('mergeAndDeduplicateMessages prevents duplicate messages and sorts out-of-order arrivals by seq', () => {
  const m1 = makeMsg({ id: 'm1', clientMessageId: 'c1', seq: 1 });
  const m3 = makeMsg({ id: 'm3', clientMessageId: 'c3', seq: 3 });
  const m2 = makeMsg({ id: 'm2', clientMessageId: 'c2', seq: 2 });
  const m2Dup = makeMsg({ id: 'm2', clientMessageId: 'c2', seq: 2, status: 'delivered' });

  const merged = mergeAndDeduplicateMessages([m3, m1], [m2, m2Dup, m1]);
  assert.deepEqual(
    merged.map((m) => m.seq),
    [1, 2, 3],
  );
  assert.equal(merged[1].status, 'delivered');
});

test('computeNextCursor returns lowest seq when older messages exist', () => {
  const page = [
    makeMsg({ id: 'm11', clientMessageId: 'c11', seq: 11 }),
    makeMsg({ id: 'm12', clientMessageId: 'c12', seq: 12 }),
  ];
  const cursor = computeNextCursor(page, 2, 10);
  assert.equal(cursor.hasMore, true);
  assert.equal(cursor.nextCursor, 11);

  const atBeginning = computeNextCursor([makeMsg({ id: 'm1', clientMessageId: 'c1', seq: 1 })], 2, 0);
  assert.equal(atBeginning.hasMore, false);
  assert.equal(atBeginning.nextCursor, null);
});

test('computeLatencyPercentiles calculates p50, p95, p99, avg accurately', () => {
  const samples = Array.from({ length: 100 }, (_, i) => i + 1);
  const stats = computeLatencyPercentiles(samples);
  assert.equal(stats.sampleCount, 100);
  assert.equal(stats.p50, 50);
  assert.equal(stats.p95, 95);
  assert.equal(stats.p99, 99);
  assert.equal(stats.avg, 50.5);
});

test('validateAttachmentMeta enforces strict MIME allowlist and size ceiling', () => {
  assert.equal(validateAttachmentMeta('image/png', 1024).valid, true);
  assert.equal(validateAttachmentMeta('application/pdf', 2048).valid, true);

  const badMime = validateAttachmentMeta('application/x-msdownload', 1024);
  assert.equal(badMime.valid, false);

  const tooBig = validateAttachmentMeta('image/png', MAX_UPLOAD_BYTES + 1);
  assert.equal(tooBig.valid, false);

  const empty = validateAttachmentMeta('text/plain', 0);
  assert.equal(empty.valid, false);
});

test('generateClientMessageId creates unique identifiers', () => {
  const a = generateClientMessageId();
  const b = generateClientMessageId();
  assert.notEqual(a, b);
  assert.ok(a.startsWith('cmsg_'));
});
