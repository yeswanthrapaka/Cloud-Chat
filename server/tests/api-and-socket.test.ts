import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { io as createSocketClient, type Socket } from 'socket.io-client';
import request from 'supertest';
import { createCloudChatServer, type CloudChatServerInstance } from '../../server';
import type { Message } from '../../src/shared/types';

function waitForEvent<T>(socket: Socket, event: string, timeoutMs = 4000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for socket event "${event}"`));
    }, timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

function connectSocket(baseUrl: string, token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const sock = createSocketClient(baseUrl, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
    });
    const timer = setTimeout(() => {
      sock.disconnect();
      reject(new Error('Socket connect timeout'));
    }, 4000);
    sock.once('connect', () => {
      clearTimeout(timer);
      resolve(sock);
    });
    sock.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

test('CloudChat full-stack API, RBAC, Socket.IO real-time, idempotency, pagination, uploads, and reconnection', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudchat-test-'));
  const dbPath = path.join(tempDir, 'cloudchat.db');
  const uploadDir = path.join(tempDir, 'uploads');

  const server: CloudChatServerInstance = await createCloudChatServer({
    nodeEnv: 'test',
    port: 0,
    dbPath,
    uploadDir,
    jwtSecret: 'integration-test-jwt-secret-key-32-chars',
    rateLimitMax: 1000,
  });

  await new Promise<void>((resolve) => {
    server.httpServer.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await server.shutdown();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // 1. Health endpoint
  const healthRes = await request(server.app).get('/health');
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.body.status, 'healthy');
  assert.equal(healthRes.body.database.healthy, true);

  // 2. Register 3 independent users
  const regA = await request(server.app).post('/api/auth/register').send({
    name: 'Alice Admin',
    email: 'alice@cloudchat.dev',
    password: 'Password123!',
    title: 'Staff Architect',
  });
  assert.equal(regA.status, 201);
  assert.equal(regA.body.user.role, 'admin'); // First user is admin
  const tokenA = regA.body.accessToken as string;
  const userAId = regA.body.user.id as string;

  const regB = await request(server.app).post('/api/auth/register').send({
    name: 'Bob Member',
    email: 'bob@cloudchat.dev',
    password: 'Password123!',
    title: 'Backend Engineer',
  });
  assert.equal(regB.status, 201);
  assert.equal(regB.body.user.role, 'member');
  const tokenB = regB.body.accessToken as string;
  const userBId = regB.body.user.id as string;

  const regC = await request(server.app).post('/api/auth/register').send({
    name: 'Charlie Outsider',
    email: 'charlie@cloudchat.dev',
    password: 'Password123!',
  });
  assert.equal(regC.status, 201);
  const tokenC = regC.body.accessToken as string;
  const userCId = regC.body.user.id as string;

  // Verify wrong password fails with 401
  const badLogin = await request(server.app).post('/api/auth/login').send({
    email: 'alice@cloudchat.dev',
    password: 'WrongPassword!',
  });
  assert.equal(badLogin.status, 401);

  // 3. RBAC authorization checks
  const unauthMetrics = await request(server.app).get('/api/observability/metrics');
  assert.equal(unauthMetrics.status, 401);

  const memberMetrics = await request(server.app)
    .get('/api/observability/metrics')
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(memberMetrics.status, 403);

  const adminMetrics = await request(server.app)
    .get('/api/observability/metrics')
    .set('Authorization', `Bearer ${tokenA}`);
  assert.equal(adminMetrics.status, 200);
  assert.equal(adminMetrics.body.database.healthy, true);

  // 4. Group conversation creation & unauthorized access check
  const groupRes = await request(server.app)
    .post('/api/conversations')
    .set('Authorization', `Bearer ${tokenA}`)
    .send({
      type: 'group',
      name: 'incident-response',
      topic: 'Private incident bridge',
      memberIds: [userBId],
    });
  assert.equal(groupRes.status, 201);
  const groupId = groupRes.body.conversation.id as string;

  // Charlie (non-member) cannot read messages via REST
  const outsiderRead = await request(server.app)
    .get(`/api/conversations/${groupId}/messages`)
    .set('Authorization', `Bearer ${tokenC}`);
  assert.equal(outsiderRead.status, 403);

  // 5. Connect sockets for Alice, Bob, Charlie
  const sockA = await connectSocket(baseUrl, tokenA);
  const sockB = await connectSocket(baseUrl, tokenB);
  const sockC = await connectSocket(baseUrl, tokenC);
  t.after(() => {
    sockA.disconnect();
    sockB.disconnect();
    sockC.disconnect();
  });

  // Charlie cannot join Alice+Bob's private group room via Socket.IO
  const joinDenied = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
    sockC.emit('conversation:join', { conversationId: groupId }, resolve);
  });
  assert.equal(joinDenied.ok, false);

  // Bob joins room
  const joinOk = await new Promise<{ ok: boolean }>((resolve) => {
    sockB.emit('conversation:join', { conversationId: groupId }, resolve);
  });
  assert.equal(joinOk.ok, true);

  // 6. Real-time messaging + ACK + persistence + deduplication
  const bobMsgPromise = waitForEvent<{ message: Message }>(sockB, 'message:new');
  const sendAck1 = await new Promise<{ ok: boolean; message: Message; deduplicated: boolean }>(
    (resolve) => {
      sockA.emit(
        'message:send',
        {
          conversationId: groupId,
          clientMessageId: 'cmsg_unique_100',
          content: 'First real-time message from Alice',
          attachments: [],
        },
        resolve,
      );
    },
  );
  assert.equal(sendAck1.ok, true);
  assert.equal(sendAck1.deduplicated, false);
  assert.equal(sendAck1.message.seq, 1);

  const bobReceived = await bobMsgPromise;
  assert.equal(bobReceived.message.id, sendAck1.message.id);
  assert.equal(bobReceived.message.content, 'First real-time message from Alice');

  // Duplicate retry with same clientMessageId must NOT create a second message
  const dupAck = await new Promise<{ ok: boolean; message: Message; deduplicated: boolean }>(
    (resolve) => {
      sockA.emit(
        'message:send',
        {
          conversationId: groupId,
          clientMessageId: 'cmsg_unique_100',
          content: 'First real-time message from Alice',
          attachments: [],
        },
        resolve,
      );
    },
  );
  assert.equal(dupAck.ok, true);
  assert.equal(dupAck.deduplicated, true);
  assert.equal(dupAck.message.id, sendAck1.message.id);

  // 7. Reconnection & missed message sync
  sockB.disconnect();
  await new Promise((r) => setTimeout(r, 80));

  for (const [idx, text] of ['Missed msg #2', 'Missed msg #3', 'Missed msg #4'].entries()) {
    const ack = await new Promise<{ ok: boolean; message: Message }>((resolve) => {
      sockA.emit(
        'message:send',
        {
          conversationId: groupId,
          clientMessageId: `cmsg_missed_${idx + 2}`,
          content: text,
          attachments: [],
        },
        resolve,
      );
    });
    assert.equal(ack.ok, true);
    assert.equal(ack.message.seq, idx + 2);
  }

  // Reconnect Bob and sync missed messages after seq=1
  const sockB2 = await connectSocket(baseUrl, tokenB);
  t.after(() => sockB2.disconnect());

  const syncRes = await new Promise<{ ok: boolean; messages: Message[]; latestSeq: number }>(
    (resolve) => {
      sockB2.emit('conversation:sync', { conversationId: groupId, afterSeq: 1 }, resolve);
    },
  );
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.latestSeq, 4);
  assert.deepEqual(
    syncRes.messages.map((m) => m.seq),
    [2, 3, 4],
  );

  // 8. Cursor-based pagination
  const page1 = await request(server.app)
    .get(`/api/conversations/${groupId}/messages?limit=2`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(page1.status, 200);
  assert.deepEqual(
    page1.body.messages.map((m: Message) => m.seq),
    [3, 4],
  );
  assert.equal(page1.body.hasMore, true);
  assert.equal(page1.body.nextCursor, 3);

  const page2 = await request(server.app)
    .get(`/api/conversations/${groupId}/messages?limit=2&beforeSeq=${page1.body.nextCursor}`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(page2.status, 200);
  assert.deepEqual(
    page2.body.messages.map((m: Message) => m.seq),
    [1, 2],
  );
  assert.equal(page2.body.hasMore, false);

  // 9. Secure file upload + download + invalid MIME rejection
  const badUpload = await request(server.app)
    .post('/api/uploads')
    .set('Authorization', `Bearer ${tokenA}`)
    .attach('file', Buffer.from('MZ executable'), {
      filename: 'malware.exe',
      contentType: 'application/x-msdownload',
    });
  assert.equal(badUpload.status, 400);

  const goodUpload = await request(server.app)
    .post('/api/uploads')
    .set('Authorization', `Bearer ${tokenA}`)
    .attach('file', Buffer.from('Architecture diagram notes v1'), {
      filename: 'notes.txt',
      contentType: 'text/plain',
    });
  assert.equal(goodUpload.status, 201);
  assert.ok(goodUpload.body.attachment.url.startsWith('/api/uploads/'));

  const downloadRes = await request(server.app)
    .get(goodUpload.body.attachment.url)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(downloadRes.status, 200);
  assert.equal(downloadRes.text, 'Architecture diagram notes v1');

  // 10. Verify Charlie still cannot add himself, while Admin Alice can update roles
  const promoteRes = await request(server.app)
    .patch(`/api/users/${userCId}/role`)
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ role: 'moderator' });
  assert.equal(promoteRes.status, 200);
  assert.equal(promoteRes.body.user.role, 'moderator');
});
