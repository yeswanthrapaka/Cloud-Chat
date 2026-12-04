import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GoogleGenAI, Type } from '@google/genai';
import express, { type Response } from 'express';
import multer from 'multer';
import type { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import type { Attachment, UserRole } from '../../src/shared/types';
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  generateClientMessageId,
  MAX_UPLOAD_BYTES,
  validateAttachmentMeta,
} from '../../src/utils/messageOrdering';
import type { AppConfig } from '../config';
import type { ChatRepository } from '../db/repository';
import {
  type AuthenticatedRequest,
  clearSessionCookie,
  createAuthMiddleware,
  extractTokenFromRequest,
  hashPassword,
  requireRole,
  setSessionCookie,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from '../middleware/auth';
import { createHttpRateLimiters } from '../middleware/rateLimit';
import type { ObservabilityTracker } from '../observability/logger';
import type { DistributedBus } from '../redis/distributedBus';

const RegisterSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  email: z.string().trim().email('Enter a valid email address').max(120),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  title: z.string().trim().max(80).optional(),
});

const LoginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

const CreateConversationSchema = z.object({
  type: z.enum(['direct', 'group']),
  name: z.string().trim().min(1).max(80),
  topic: z.string().trim().max(200).optional(),
  memberIds: z.array(z.string().min(1)).min(1),
});

const AddMemberSchema = z.object({
  userId: z.string().min(1),
});

const UpdateRoleSchema = z.object({
  role: z.enum(['admin', 'moderator', 'member']),
});

const SendMessageBodySchema = z.object({
  clientMessageId: z.string().min(4).max(128).optional(),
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

const AiConversationSchema = z.object({
  conversationId: z.string().min(1),
});

export function createApiRouter(deps: {
  config: AppConfig;
  repo: ChatRepository;
  bus: DistributedBus;
  tracker: ObservabilityTracker;
  io: SocketIOServer;
}) {
  const { config, repo, bus, tracker, io } = deps;
  const router = express.Router();
  const requireAuth = createAuthMiddleware(config);
  const { apiLimiter, authLimiter } = createHttpRateLimiters(config.rateLimitMax, tracker);

  let uploadRoot = path.resolve(config.uploadDir);
  try {
    fs.mkdirSync(uploadRoot, { recursive: true });
    fs.accessSync(uploadRoot, fs.constants.W_OK);
  } catch {
    uploadRoot = path.join(os.tmpdir(), `cloudchat-uploads-${process.getuid?.() ?? 'user'}`);
    fs.mkdirSync(uploadRoot, { recursive: true });
  }

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
    fileFilter: (_req, file, cb) => {
      if (!ALLOWED_UPLOAD_MIME_TYPES.has(file.mimetype)) {
        cb(new Error(`Unsupported file type: ${file.mimetype}`));
        return;
      }
      cb(null, true);
    },
  });

  const handleHealth = async (_req: express.Request, res: Response) => {
    const dbStatus = await repo.ping();
    const redisStats = bus.getStats();
    const healthy = dbStatus.healthy && redisStats.healthy;
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'healthy' : 'degraded',
      instanceId: config.instanceId,
      database: {
        driver: repo.dbDriver,
        ...dbStatus,
      },
      redis: redisStats,
      timestamp: new Date().toISOString(),
    });
  };

  router.get('/health', handleHealth);

  router.use('/api', apiLimiter);
  router.get('/api/health', handleHealth);

  // --- Auth Routes ---
  router.post('/api/auth/register', authLimiter, async (req, res) => {
    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' });
      return;
    }

    try {
      const passwordHash = hashPassword(parsed.data.password);
      const user = await repo.registerUser({
        name: parsed.data.name,
        email: parsed.data.email,
        passwordHash,
        title: parsed.data.title,
      });

      const accessToken = signAccessToken(user, config);
      setSessionCookie(res, accessToken);
      await bus.cacheDelPrefix('conversations:');

      tracker.log('info', 'auth.register', `Registered user ${user.email}`, {
        userId: user.id,
        role: user.role,
      });

      // Notify connected clients about new directory member
      io.emit('directory:updated');

      res.status(201).json({ accessToken, user });
    } catch (err) {
      const status = (err as { status?: number }).status ?? 500;
      const message = err instanceof Error ? err.message : 'Registration failed';
      if (status >= 500) {
        tracker.log('error', 'auth.register_error', message);
      }
      res.status(status).json({ error: message });
    }
  });

  router.post('/api/auth/login', authLimiter, async (req, res) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid credentials' });
      return;
    }

    try {
      const userRecord = await repo.findUserByEmailWithHash(parsed.data.email);
      if (!userRecord || !userRecord.passwordHash) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }

      const valid = verifyPassword(parsed.data.password, userRecord.passwordHash);
      if (!valid) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }

      await repo.updateLastSeen(userRecord.id);
      const { passwordHash: _ignored, ...publicUser } = userRecord;
      publicUser.online = await bus.isUserOnline(userRecord.id);

      const accessToken = signAccessToken(publicUser, config);
      setSessionCookie(res, accessToken);

      tracker.log('info', 'auth.login', `User signed in: ${publicUser.email}`, {
        userId: publicUser.id,
      });

      res.json({ accessToken, user: publicUser });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Login failed';
      tracker.log('error', 'auth.login_error', message);
      res.status(500).json({ error: 'Authentication failed' });
    }
  });

  router.post('/api/auth/logout', (_req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  router.get('/api/auth/session', async (req, res) => {
    const token = extractTokenFromRequest(req);
    if (!token) {
      res.json({ authenticated: false, accessToken: null, user: null });
      return;
    }

    try {
      const claims = verifyAccessToken(token, config);
      const onlineIds = await bus.getOnlineUserIds();
      const user = await repo.findUserById(claims.sub, onlineIds);
      if (!user) {
        clearSessionCookie(res);
        res.json({ authenticated: false, accessToken: null, user: null });
        return;
      }
      const accessToken = signAccessToken(user, config);
      setSessionCookie(res, accessToken);
      res.json({ authenticated: true, accessToken, user });
    } catch {
      clearSessionCookie(res);
      res.json({ authenticated: false, accessToken: null, user: null });
    }
  });

  // --- Directory & RBAC ---
  router.get('/api/users', requireAuth, async (_req, res) => {
    try {
      const onlineIds = await bus.getOnlineUserIds();
      const users = await repo.listUsers(onlineIds);
      res.json({ users });
    } catch (err) {
      tracker.log('error', 'users.list_error', String(err));
      res.status(500).json({ error: 'Failed to load workspace directory' });
    }
  });

  router.patch(
    '/api/users/:id/role',
    requireAuth,
    requireRole('admin'),
    async (req: AuthenticatedRequest, res) => {
      const parsed = UpdateRoleSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid role specified' });
        return;
      }
      const targetId = String(req.params.id);
      if (targetId === req.auth!.sub && parsed.data.role !== 'admin') {
        res.status(400).json({ error: 'Admins cannot demote themselves' });
        return;
      }

      const updated = await repo.updateUserRole(targetId, parsed.data.role as UserRole);
      if (!updated) {
        res.status(404).json({ error: 'User not found' });
        return;
      }

      tracker.log('info', 'rbac.role_updated', `Role updated for ${updated.email} -> ${updated.role}`, {
        actorId: req.auth!.sub,
        targetId,
      });
      io.emit('directory:updated');
      res.json({ user: updated });
    },
  );

  // --- Conversations ---
  router.get('/api/conversations', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.auth!.sub;
      const cacheKey = `conversations:${userId}`;
      const cached = await bus.cacheGet<{ conversations: unknown[] }>(cacheKey);
      if (cached) {
        res.json(cached);
        return;
      }

      const onlineIds = await bus.getOnlineUserIds();
      const conversations = await repo.listConversationsForUser(userId, onlineIds);
      const payload = { conversations };
      await bus.cacheSet(cacheKey, payload, 15);
      res.json(payload);
    } catch (err) {
      tracker.log('error', 'conversations.list_error', String(err));
      res.status(500).json({ error: 'Failed to fetch conversations' });
    }
  });

  router.post('/api/conversations', requireAuth, async (req: AuthenticatedRequest, res) => {
    const parsed = CreateConversationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid conversation data' });
      return;
    }

    try {
      const onlineIds = await bus.getOnlineUserIds();
      const conversation = await repo.createConversation(
        {
          type: parsed.data.type,
          name: parsed.data.name,
          topic: parsed.data.topic,
          createdBy: req.auth!.sub,
          memberIds: parsed.data.memberIds,
        },
        onlineIds,
      );

      for (const memberId of conversation.memberIds) {
        await bus.cacheDelPrefix(`conversations:${memberId}`);
        io.to(`user:${memberId}`).emit('conversation:created', { conversation });
      }

      res.status(201).json({ conversation });
    } catch (err) {
      tracker.log('error', 'conversations.create_error', String(err));
      res.status(500).json({ error: 'Failed to create conversation' });
    }
  });

  router.post(
    '/api/conversations/:id/members',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const conversationId = String(req.params.id);
      const parsed = AddMemberSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid userId is required' });
        return;
      }

      const isMember = await repo.isConversationMember(conversationId, req.auth!.sub);
      if (!isMember && req.auth!.role !== 'admin') {
        res.status(403).json({ error: 'Forbidden: you do not have access to this conversation' });
        return;
      }

      const targetUser = await repo.findUserById(parsed.data.userId);
      if (!targetUser) {
        res.status(404).json({ error: 'Target user not found' });
        return;
      }

      const onlineIds = await bus.getOnlineUserIds();
      const updated = await repo.addMemberToConversation(
        conversationId,
        parsed.data.userId,
        req.auth!.sub,
        onlineIds,
      );

      if (!updated) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      for (const mId of updated.memberIds) {
        await bus.cacheDelPrefix(`conversations:${mId}`);
      }
      io.to(`user:${parsed.data.userId}`).emit('conversation:created', { conversation: updated });
      io.to(`conv:${conversationId}`).emit('conversation:updated', { conversation: updated });

      res.json({ conversation: updated });
    },
  );

  // --- Messages (Cursor Pagination + Reconnection Sync) ---
  router.get(
    '/api/conversations/:id/messages',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const conversationId = String(req.params.id);
      const userId = req.auth!.sub;

      const allowed = await repo.isConversationMember(conversationId, userId);
      if (!allowed) {
        res.status(403).json({ error: 'Forbidden: you are not a member of this conversation' });
        return;
      }

      const beforeSeq = req.query.beforeSeq ? Number(req.query.beforeSeq) : undefined;
      const afterSeq = req.query.afterSeq ? Number(req.query.afterSeq) : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : 30;

      if (
        (beforeSeq !== undefined && !Number.isFinite(beforeSeq)) ||
        (afterSeq !== undefined && !Number.isFinite(afterSeq))
      ) {
        res.status(400).json({ error: 'Invalid pagination cursor' });
        return;
      }

      const result = await repo.getMessagesCursor({
        conversationId,
        beforeSeq,
        afterSeq,
        limit,
      });

      res.json(result);
    },
  );

  router.post(
    '/api/conversations/:id/messages',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const conversationId = String(req.params.id);
      const userId = req.auth!.sub;

      const allowed = await repo.isConversationMember(conversationId, userId);
      if (!allowed) {
        res.status(403).json({ error: 'Forbidden: you are not a member of this conversation' });
        return;
      }

      const parsed = SendMessageBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid message payload' });
        return;
      }

      if (!parsed.data.content.trim() && parsed.data.attachments.length === 0) {
        res.status(400).json({ error: 'Message must contain text or an attachment' });
        return;
      }

      const startedAt = performance.now();
      const clientMessageId = parsed.data.clientMessageId ?? generateClientMessageId();
      const { message, deduplicated } = await repo.insertMessageIdempotent({
        conversationId,
        clientMessageId,
        senderId: userId,
        content: parsed.data.content.trim(),
        attachments: parsed.data.attachments,
      });

      if (!deduplicated) {
        await bus.cacheDelPrefix('conversations:');
        io.to(`conv:${conversationId}`).emit('message:new', { message });
        tracker.recordDeliveryLatency(performance.now() - startedAt);
      }

      res.status(deduplicated ? 200 : 201).json({ message, deduplicated });
    },
  );

  router.post(
    '/api/conversations/:id/read',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const conversationId = String(req.params.id);
      const userId = req.auth!.sub;
      const allowed = await repo.isConversationMember(conversationId, userId);
      if (!allowed) {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
      const latestSeq = await repo.markConversationRead(conversationId, userId);
      await bus.cacheDelPrefix(`conversations:${userId}`);
      io.to(`conv:${conversationId}`).emit('message:read', {
        conversationId,
        userId,
        latestSeq,
      });
      res.json({ ok: true, latestSeq });
    },
  );

  // --- Secure File Uploads ---
  router.post(
    '/api/uploads',
    requireAuth,
    (req, res, next) => {
      upload.single('file')(req, res, (err) => {
        if (err) {
          res.status(400).json({ error: err instanceof Error ? err.message : 'Upload rejected' });
          return;
        }
        next();
      });
    },
    async (req: AuthenticatedRequest, res) => {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'No file provided' });
        return;
      }

      const check = validateAttachmentMeta(file.mimetype, file.size);
      if (!check.valid) {
        res.status(400).json({ error: check.reason });
        return;
      }

      const fileId = `att_${crypto.randomUUID().slice(0, 14)}`;
      const safeBaseName = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
      const storageKey = `${fileId}_${safeBaseName}`;
      const resolvedDest = path.resolve(uploadRoot, storageKey);

      if (!resolvedDest.startsWith(uploadRoot + path.sep)) {
        res.status(400).json({ error: 'Invalid storage path' });
        return;
      }

      fs.writeFileSync(resolvedDest, file.buffer);

      const attachment: Attachment = {
        id: fileId,
        filename: safeBaseName,
        mimeType: file.mimetype,
        sizeBytes: file.size,
        url: `/api/uploads/${fileId}`,
        storageProvider: 'local',
      };

      await repo.saveUploadRecord({
        ...attachment,
        uploaderId: req.auth!.sub,
        storageKey,
        createdAt: new Date().toISOString(),
      });

      tracker.log('info', 'upload.stored', `Stored attachment ${safeBaseName} (${file.size} bytes)`, {
        fileId,
        uploaderId: req.auth!.sub,
      });

      res.status(201).json({ attachment });
    },
  );

  router.get('/api/uploads/:fileId', requireAuth, async (req, res) => {
    const fileId = String(req.params.fileId);
    const record = await repo.getUploadRecord(fileId);
    if (!record) {
      res.status(404).json({ error: 'Attachment not found' });
      return;
    }

    const resolvedPath = path.resolve(uploadRoot, record.storageKey);
    if (!resolvedPath.startsWith(uploadRoot + path.sep) || !fs.existsSync(resolvedPath)) {
      res.status(404).json({ error: 'Attachment file missing' });
      return;
    }

    res.setHeader('Content-Type', record.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${record.filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(resolvedPath);
  });

  // --- Gemini AI Intelligence (Server-Side Only) ---
  router.post('/api/ai/summarize', requireAuth, async (req: AuthenticatedRequest, res) => {
    const parsed = AiConversationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'conversationId is required' });
      return;
    }

    const allowed = await repo.isConversationMember(parsed.data.conversationId, req.auth!.sub);
    if (!allowed) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    if (!config.geminiApiKey) {
      res.status(503).json({
        error: 'Gemini API key is not configured on the server. Configure GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    try {
      const history = await repo.getMessagesCursor({
        conversationId: parsed.data.conversationId,
        limit: 40,
      });

      if (history.messages.length === 0) {
        res.json({
          summary: 'No messages in this conversation yet.',
          actionItems: [],
          participantsCount: 0,
          messageCount: 0,
          model: 'gemini-4-hydrogen',
        });
        return;
      }

      const transcript = history.messages
        .map((m) => `[${m.senderName}]: ${m.content || '(attachment)'}`)
        .join('\n');

      const ai = new GoogleGenAI({
        apiKey: config.geminiApiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Summarize the following team conversation concisely and extract concrete action items.\n\nTranscript:\n${transcript}`,
        config: {
          systemInstruction:
            'You are an engineering thread analyst. Provide an accurate, concise summary and concrete action items strictly grounded in the transcript.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: {
                type: Type.STRING,
                description: '2-3 sentence executive summary of the conversation.',
              },
              actionItems: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'List of concrete follow-up action items.',
              },
            },
            required: ['summary', 'actionItems'],
          },
        },
      });

      const parsedJson = JSON.parse((response.text ?? '{}').trim()) as {
        summary?: string;
        actionItems?: string[];
      };

      const participants = new Set(history.messages.map((m) => m.senderId));

      res.json({
        summary: parsedJson.summary ?? 'Summary generated.',
        actionItems: Array.isArray(parsedJson.actionItems) ? parsedJson.actionItems : [],
        participantsCount: participants.size,
        messageCount: history.messages.length,
        model: 'gemini-4-hydrogen',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gemini request failed';
      tracker.log('error', 'ai.summarize_error', msg);
      res.status(502).json({ error: `AI summarization error: ${msg}` });
    }
  });

  router.post('/api/ai/smart-reply', requireAuth, async (req: AuthenticatedRequest, res) => {
    const parsed = AiConversationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'conversationId is required' });
      return;
    }

    const allowed = await repo.isConversationMember(parsed.data.conversationId, req.auth!.sub);
    if (!allowed) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    if (!config.geminiApiKey) {
      res.status(503).json({
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    try {
      const history = await repo.getMessagesCursor({
        conversationId: parsed.data.conversationId,
        limit: 10,
      });

      const transcript = history.messages
        .map((m) => `[${m.senderName}]: ${m.content || '(attachment)'}`)
        .join('\n');

      const ai = new GoogleGenAI({
        apiKey: config.geminiApiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Suggest 3 brief, natural professional replies for the next message in this thread:\n\n${transcript}`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              suggestions: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['suggestions'],
          },
        },
      });

      const parsedJson = JSON.parse((response.text ?? '{}').trim()) as {
        suggestions?: string[];
      };

      res.json({
        suggestions: Array.isArray(parsedJson.suggestions)
          ? parsedJson.suggestions.slice(0, 3)
          : [],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Smart reply failed';
      tracker.log('error', 'ai.smart_reply_error', msg);
      res.status(502).json({ error: `AI smart reply error: ${msg}` });
    }
  });

  // --- Observability Console (Admin-Only RBAC) ---
  router.get(
    '/api/observability/metrics',
    requireAuth,
    requireRole('admin'),
    async (_req, res) => {
      const dbStatus = await repo.ping();
      const redisStats = bus.getStats();
      const onlineIds = await bus.getOnlineUserIds();

      const snapshot = tracker.getSnapshot({
        dbDriver: repo.dbDriver,
        dbHealthy: dbStatus.healthy,
        dbPingMs: dbStatus.pingMs,
        redisMode: redisStats.mode,
        redisHealthy: redisStats.healthy,
        cacheHits: redisStats.cacheHits,
        cacheMisses: redisStats.cacheMisses,
        activeConnections: io.engine.clientsCount,
        onlineUsers: onlineIds.length,
      });

      res.json(snapshot);
    },
  );

  return router;
}
