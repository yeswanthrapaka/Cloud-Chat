import type { Server as SocketIOServer, Socket } from 'socket.io';
import { z } from 'zod';
import type { WebRtcSignalPayload } from '../../src/shared/types';
import type { AppConfig } from '../config';
import type { ChatRepository } from '../db/repository';
import {
  type JwtClaims,
  parseCookieHeader,
  verifyAccessToken,
} from '../middleware/auth';
import { SocketEventRateLimiter } from '../middleware/rateLimit';
import type { ObservabilityTracker } from '../observability/logger';
import type { DistributedBus } from '../redis/distributedBus';

interface AuthedSocket extends Socket {
  data: {
    user: JwtClaims;
  };
}

const JoinRoomSchema = z.object({
  conversationId: z.string().min(1),
});

const SendMessageSchema = z.object({
  conversationId: z.string().min(1),
  clientMessageId: z.string().min(4).max(128),
  content: z.string().max(4000).default(''),
  attachments: z
    .array(
      z.object({
        id: z.string().min(1),
        filename: z.string().min(1).max(200),
        mimeType: z.string().min(1),
        sizeBytes: z.number().int().positive(),
        url: z.string().min(1),
        storageProvider: z.enum(['local', 'gcs']),
      }),
    )
    .max(5)
    .default([]),
});

const TypingSchema = z.object({
  conversationId: z.string().min(1),
});

const SyncSchema = z.object({
  conversationId: z.string().min(1),
  afterSeq: z.number().int().min(0),
});

const WebRtcSchema = z.object({
  conversationId: z.string().min(1),
  targetUserId: z.string().optional(),
  type: z.enum(['offer', 'answer', 'ice', 'hangup', 'call-invite']),
  sdp: z.string().optional(),
  candidate: z
    .object({
      candidate: z.string(),
      sdpMid: z.string().nullable(),
      sdpMLineIndex: z.number().nullable(),
    })
    .optional(),
});

export function attachSocketHandlers(deps: {
  io: SocketIOServer;
  config: AppConfig;
  repo: ChatRepository;
  bus: DistributedBus;
  tracker: ObservabilityTracker;
}) {
  const { io, config, repo, bus, tracker } = deps;
  const socketLimiter = new SocketEventRateLimiter(45, 10_000);

  io.use((socket, next) => {
    try {
      const authToken =
        typeof socket.handshake.auth?.token === 'string'
          ? socket.handshake.auth.token
          : null;
      const cookies = parseCookieHeader(socket.handshake.headers.cookie);
      const token = authToken || cookies.cc_session;

      if (!token) {
        next(new Error('Unauthorized: missing token'));
        return;
      }

      const claims = verifyAccessToken(token, config);
      (socket as AuthedSocket).data = { user: claims };
      next();
    } catch {
      next(new Error('Unauthorized: invalid or expired token'));
    }
  });

  io.on('connection', async (rawSocket: Socket) => {
    const socket = rawSocket as AuthedSocket;
    const userId = socket.data.user.sub;
    const userProfile = await repo.findUserById(userId);
    const userName = userProfile?.name ?? socket.data.user.email;

    // Personal room for DM/channel notifications
    socket.join(`user:${userId}`);

    // Join all authorized conversations immediately
    const userConversations = await repo.listConversationsForUser(userId);
    for (const conv of userConversations) {
      socket.join(`conv:${conv.id}`);
    }

    const becameOnline = await bus.addSocketPresence(userId, socket.id);
    if (becameOnline) {
      io.emit('presence:update', { userId, online: true, lastSeenAt: new Date().toISOString() });
    }

    tracker.log('info', 'socket.connected', `Socket connected for ${userName}`, {
      socketId: socket.id,
      userId,
    });

    const guardRateLimit = (ack?: (res: { ok: false; error: string }) => void): boolean => {
      tracker.incrementSocketEvents();
      if (!socketLimiter.allow(socket.id)) {
        tracker.incrementRateLimitRejections();
        tracker.log('warn', 'rate_limit.socket', `Socket rate limit exceeded by ${userId}`, {
          socketId: socket.id,
        });
        ack?.({ ok: false, error: 'Rate limit exceeded. Slow down.' });
        return false;
      }
      return true;
    };

    socket.on('conversation:join', async (payload: unknown, ack?: (res: unknown) => void) => {
      if (!guardRateLimit(ack)) return;
      const parsed = JoinRoomSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid conversation:join payload' });
        return;
      }

      const allowed = await repo.isConversationMember(parsed.data.conversationId, userId);
      if (!allowed) {
        tracker.log('warn', 'socket.unauthorized_room', `Blocked room join for ${userId}`, {
          conversationId: parsed.data.conversationId,
        });
        ack?.({ ok: false, error: 'Forbidden: not a member of this conversation' });
        return;
      }

      await socket.join(`conv:${parsed.data.conversationId}`);
      ack?.({ ok: true, conversationId: parsed.data.conversationId });
    });

    socket.on('message:send', async (payload: unknown, ack?: (res: unknown) => void) => {
      const start = performance.now();
      if (!guardRateLimit(ack)) return;

      const parsed = SendMessageSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid message payload' });
        return;
      }

      const { conversationId, clientMessageId, content, attachments } = parsed.data;
      if (!content.trim() && attachments.length === 0) {
        ack?.({ ok: false, error: 'Message content or attachment required' });
        return;
      }

      const allowed = await repo.isConversationMember(conversationId, userId);
      if (!allowed) {
        ack?.({ ok: false, error: 'Forbidden: cannot send to unauthorized conversation' });
        return;
      }

      try {
        // Persist BEFORE broadcasting (Message Reliability Guarantee)
        const { message, deduplicated } = await repo.insertMessageIdempotent({
          conversationId,
          clientMessageId,
          senderId: userId,
          content: content.trim(),
          attachments,
        });

        await socket.join(`conv:${conversationId}`);

        if (!deduplicated) {
          await bus.cacheDelPrefix('conversations:');
          io.to(`conv:${conversationId}`).emit('message:new', { message });
          tracker.recordDeliveryLatency(performance.now() - start);
        }

        ack?.({ ok: true, message, deduplicated });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to persist message';
        tracker.log('error', 'socket.message_send_error', msg, { conversationId, userId });
        ack?.({ ok: false, error: msg });
      }
    });

    socket.on('message:delivered', async (payload: unknown) => {
      if (!guardRateLimit()) return;
      const schema = z.object({ messageId: z.string().min(1), conversationId: z.string().min(1) });
      const parsed = schema.safeParse(payload);
      if (!parsed.success) return;

      const allowed = await repo.isConversationMember(parsed.data.conversationId, userId);
      if (!allowed) return;

      await repo.markMessageDelivered(parsed.data.messageId);
      io.to(`conv:${parsed.data.conversationId}`).emit('message:status', {
        messageId: parsed.data.messageId,
        conversationId: parsed.data.conversationId,
        status: 'delivered',
      });
    });

    socket.on('conversation:sync', async (payload: unknown, ack?: (res: unknown) => void) => {
      if (!guardRateLimit(ack)) return;
      const parsed = SyncSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid sync payload' });
        return;
      }

      const allowed = await repo.isConversationMember(parsed.data.conversationId, userId);
      if (!allowed) {
        ack?.({ ok: false, error: 'Forbidden' });
        return;
      }

      await socket.join(`conv:${parsed.data.conversationId}`);
      const syncResult = await repo.getMessagesCursor({
        conversationId: parsed.data.conversationId,
        afterSeq: parsed.data.afterSeq,
        limit: 100,
      });

      ack?.({ ok: true, ...syncResult });
    });

    socket.on('typing:start', async (payload: unknown) => {
      if (!guardRateLimit()) return;
      const parsed = TypingSchema.safeParse(payload);
      if (!parsed.success) return;
      const allowed = await repo.isConversationMember(parsed.data.conversationId, userId);
      if (!allowed) return;

      socket.to(`conv:${parsed.data.conversationId}`).emit('typing:update', {
        conversationId: parsed.data.conversationId,
        userId,
        userName,
        isTyping: true,
      });
    });

    socket.on('typing:stop', async (payload: unknown) => {
      if (!guardRateLimit()) return;
      const parsed = TypingSchema.safeParse(payload);
      if (!parsed.success) return;
      const allowed = await repo.isConversationMember(parsed.data.conversationId, userId);
      if (!allowed) return;

      socket.to(`conv:${parsed.data.conversationId}`).emit('typing:update', {
        conversationId: parsed.data.conversationId,
        userId,
        userName,
        isTyping: false,
      });
    });

    socket.on('webrtc:signal', async (payload: unknown, ack?: (res: unknown) => void) => {
      if (!guardRateLimit(ack)) return;
      const parsed = WebRtcSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid WebRTC signal payload' });
        return;
      }

      const allowed = await repo.isConversationMember(parsed.data.conversationId, userId);
      if (!allowed) {
        ack?.({ ok: false, error: 'Forbidden' });
        return;
      }

      const outbound: WebRtcSignalPayload = {
        conversationId: parsed.data.conversationId,
        fromUserId: userId,
        fromUserName: userName,
        targetUserId: parsed.data.targetUserId,
        type: parsed.data.type,
        sdp: parsed.data.sdp,
        candidate: parsed.data.candidate,
      };

      socket.to(`conv:${parsed.data.conversationId}`).emit('webrtc:signal', outbound);
      ack?.({ ok: true });
    });

    socket.on('disconnect', async (reason) => {
      socketLimiter.cleanup(socket.id);
      const becameOffline = await bus.removeSocketPresence(userId, socket.id);
      if (becameOffline) {
        await repo.updateLastSeen(userId);
        io.emit('presence:update', {
          userId,
          online: false,
          lastSeenAt: new Date().toISOString(),
        });
      }
      tracker.log('info', 'socket.disconnected', `Socket disconnected (${reason})`, {
        socketId: socket.id,
        userId,
      });
    });
  });
}
