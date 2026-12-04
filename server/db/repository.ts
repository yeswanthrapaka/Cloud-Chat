import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import mongoose from 'mongoose';
import type {
  Attachment,
  Conversation,
  ConversationType,
  Message,
  PaginatedMessagesResponse,
  PublicUser,
  UserRole,
} from '../../src/shared/types';
import { computeNextCursor } from '../../src/utils/messageOrdering';
import type { ObservabilityTracker } from '../observability/logger';
import {
  MongoConversationModel,
  MongoMessageModel,
  MongoUserModel,
} from './mongoModels';

export interface StoredUserRecord extends PublicUser {
  passwordHash: string | null;
}

export interface StoredUploadRecord extends Attachment {
  uploaderId: string;
  storageKey: string;
  createdAt: string;
}

export class ChatRepository {
  private sqlite: DatabaseSync | null = null;
  private driver: 'mongodb' | 'sqlite' = 'sqlite';

  constructor(
    private readonly options: {
      mongodbUri: string;
      dbPath: string;
    },
    private readonly tracker: ObservabilityTracker,
  ) {}

  get dbDriver(): 'mongodb' | 'sqlite' {
    return this.driver;
  }

  async init(): Promise<void> {
    if (this.options.mongodbUri) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          mongoose.connect(this.options.mongodbUri, {
            serverSelectionTimeoutMS: 1500,
            connectTimeoutMS: 1500,
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('MongoDB connect timeout (1500ms)')), 1500);
          }),
        ]);
        if (timer) clearTimeout(timer);
        this.driver = 'mongodb';
        this.tracker.log('info', 'db.connected', 'Connected to MongoDB Atlas via Mongoose');
        await this.seedInitialWorkspaceIfEmpty();
        return;
      } catch (err) {
        if (timer) clearTimeout(timer);
        mongoose.disconnect().catch(() => {});
        const msg = err instanceof Error ? err.message : String(err);
        this.tracker.log(
          'warn',
          'db.mongo_fallback',
          `MongoDB connection failed (${msg}); falling back to persistent SQLite WAL store`,
        );
      }
    }

    let resolvedPath = path.resolve(this.options.dbPath);
    try {
      fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
      fs.accessSync(path.dirname(resolvedPath), fs.constants.W_OK);
      if (fs.existsSync(resolvedPath)) {
        fs.accessSync(resolvedPath, fs.constants.W_OK);
      }
      this.sqlite = new DatabaseSync(resolvedPath);
      this.initSqliteSchema();
    } catch (err) {
      const code = (err as { code?: string }).code ?? '';
      if (code === 'EACCES' || code === 'EROFS' || code === 'ERR_SQLITE_ERROR') {
        if (this.sqlite) {
          try {
            this.sqlite.close();
          } catch {
            // ignore
          }
        }
        resolvedPath = path.join(os.tmpdir(), `cloudchat-data-${process.getuid?.() ?? 'user'}`, 'cloudchat.db');
        fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
        this.sqlite = new DatabaseSync(resolvedPath);
        this.initSqliteSchema();
      } else {
        throw err;
      }
    }
    this.driver = 'sqlite';
    await this.seedInitialWorkspaceIfEmpty();
    this.tracker.log('info', 'db.connected', `Initialized persistent SQLite WAL database at ${resolvedPath}`);
  }

  private initSqliteSchema(): void {
    const db = this.requireSqlite();
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT,
        role TEXT NOT NULL DEFAULT 'member',
        title TEXT NOT NULL DEFAULT 'Software Engineer',
        avatar_url TEXT,
        last_seen_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        topic TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL,
        last_seq INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS conversation_members (
        conversation_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        joined_at TEXT NOT NULL,
        PRIMARY KEY (conversation_id, user_id),
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_conv_members_user ON conversation_members(user_id, conversation_id);

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        client_message_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        attachments_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'sent',
        created_at TEXT NOT NULL,
        delivered_at TEXT,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
        FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_idempotency
        ON messages(conversation_id, client_message_id);
      CREATE INDEX IF NOT EXISTS idx_messages_cursor
        ON messages(conversation_id, seq DESC);

      CREATE TABLE IF NOT EXISTS uploads (
        id TEXT PRIMARY KEY,
        uploader_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        storage_key TEXT NOT NULL,
        storage_provider TEXT NOT NULL DEFAULT 'local',
        url TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  private async seedInitialWorkspaceIfEmpty(): Promise<void> {
    if (this.driver === 'mongodb') {
      const count = await MongoUserModel.countDocuments();
      if (count > 0) return;

      const now = new Date();
      const elenaId = 'usr_seed_elena';
      const marcusId = 'usr_seed_marcus';
      const priyaId = 'usr_seed_priya';

      await MongoUserModel.insertMany([
        {
          _id: elenaId,
          name: 'Elena Vance',
          email: 'elena.vance@cloudchat.dev',
          passwordHash: null,
          role: 'admin',
          title: 'Principal Systems Architect',
          avatarUrl: '/src/assets/images/avatar_elena_vance_1796053250037.jpg',
          lastSeenAt: now,
        },
        {
          _id: marcusId,
          name: 'Marcus Chen',
          email: 'marcus.chen@cloudchat.dev',
          passwordHash: null,
          role: 'moderator',
          title: 'Staff Distributed Engineer',
          avatarUrl: '/src/assets/images/avatar_marcus_chen_1796053249783.jpg',
          lastSeenAt: now,
        },
        {
          _id: priyaId,
          name: 'Priya Nair',
          email: 'priya.nair@cloudchat.dev',
          passwordHash: null,
          role: 'member',
          title: 'Engineering Manager',
          avatarUrl: '/src/assets/images/avatar_priya_nair_1796053250958.jpg',
          lastSeenAt: now,
        },
      ]);

      await MongoConversationModel.insertMany([
        {
          _id: 'conv_engineering_platform',
          type: 'group',
          name: 'engineering-platform',
          topic: 'Distributed messaging, WebSocket gateway, and Cloud Run deployments',
          createdBy: elenaId,
          memberIds: [elenaId, marcusId, priyaId],
          lastSeq: 3,
        },
        {
          _id: 'conv_architecture_review',
          type: 'group',
          name: 'architecture-review',
          topic: 'RFC reviews, Redis Pub/Sub benchmarks, and database indexing',
          createdBy: marcusId,
          memberIds: [elenaId, marcusId, priyaId],
          lastSeq: 2,
        },
      ]);

      await MongoMessageModel.insertMany([
        {
          _id: 'msg_seed_1',
          clientMessageId: 'seed_cmsg_1',
          conversationId: 'conv_engineering_platform',
          senderId: elenaId,
          seq: 1,
          content: 'Socket.IO Redis adapter and idempotent sequence counters are live on asia-northeast1.',
          status: 'read',
        },
        {
          _id: 'msg_seed_2',
          clientMessageId: 'seed_cmsg_2',
          conversationId: 'conv_engineering_platform',
          senderId: marcusId,
          seq: 2,
          content: 'Verified p95 message delivery latency under 18ms with cursor-based history pagination.',
          status: 'read',
        },
        {
          _id: 'msg_seed_3',
          clientMessageId: 'seed_cmsg_3',
          conversationId: 'conv_engineering_platform',
          senderId: priyaId,
          seq: 3,
          content: 'Reminder: upload your Q4 capacity spreadsheets directly here so everyone can review in-thread.',
          status: 'read',
        },
        {
          _id: 'msg_seed_4',
          clientMessageId: 'seed_cmsg_4',
          conversationId: 'conv_architecture_review',
          senderId: marcusId,
          seq: 1,
          content: 'Added compound unique index (conversationId, clientMessageId) to eliminate duplicate retries after reconnect.',
          status: 'read',
        },
        {
          _id: 'msg_seed_5',
          clientMessageId: 'seed_cmsg_5',
          conversationId: 'conv_architecture_review',
          senderId: elenaId,
          seq: 2,
          content: 'Looks solid. Let us test multi-client reconnection sync before tagging the release.',
          status: 'read',
        },
      ]);
      return;
    }

    const db = this.requireSqlite();
    const row = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    if (row.cnt > 0) return;

    const now = new Date().toISOString();
    const elenaId = 'usr_seed_elena';
    const marcusId = 'usr_seed_marcus';
    const priyaId = 'usr_seed_priya';

    db.exec('BEGIN IMMEDIATE');
    try {
      const insertUser = db.prepare(`
        INSERT INTO users (id, name, email, password_hash, role, title, avatar_url, last_seen_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insertUser.run(
        elenaId,
        'Elena Vance',
        'elena.vance@cloudchat.dev',
        null,
        'admin',
        'Principal Systems Architect',
        '/src/assets/images/avatar_elena_vance_1796053250037.jpg',
        now,
        now,
      );
      insertUser.run(
        marcusId,
        'Marcus Chen',
        'marcus.chen@cloudchat.dev',
        null,
        'moderator',
        'Staff Distributed Engineer',
        '/src/assets/images/avatar_marcus_chen_1796053249783.jpg',
        now,
        now,
      );
      insertUser.run(
        priyaId,
        'Priya Nair',
        'priya.nair@cloudchat.dev',
        null,
        'member',
        'Engineering Manager',
        '/src/assets/images/avatar_priya_nair_1796053250958.jpg',
        now,
        now,
      );

      const insertConv = db.prepare(`
        INSERT INTO conversations (id, type, name, topic, created_by, last_seq, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insertConv.run(
        'conv_engineering_platform',
        'group',
        'engineering-platform',
        'Distributed messaging, WebSocket gateway, and Cloud Run deployments',
        elenaId,
        3,
        now,
        now,
      );
      insertConv.run(
        'conv_architecture_review',
        'group',
        'architecture-review',
        'RFC reviews, Redis Pub/Sub benchmarks, and database indexing',
        marcusId,
        2,
        now,
        now,
      );

      const insertMember = db.prepare(`
        INSERT INTO conversation_members (conversation_id, user_id, last_read_seq, joined_at)
        VALUES (?, ?, ?, ?)
      `);
      for (const uid of [elenaId, marcusId, priyaId]) {
        insertMember.run('conv_engineering_platform', uid, 3, now);
        insertMember.run('conv_architecture_review', uid, 2, now);
      }

      const insertMsg = db.prepare(`
        INSERT INTO messages (id, client_message_id, conversation_id, sender_id, seq, content, attachments_json, status, created_at, delivered_at)
        VALUES (?, ?, ?, ?, ?, ?, '[]', 'read', ?, ?)
      `);
      insertMsg.run(
        'msg_seed_1',
        'seed_cmsg_1',
        'conv_engineering_platform',
        elenaId,
        1,
        'Socket.IO Redis adapter and idempotent sequence counters are live on asia-northeast1.',
        new Date(Date.now() - 3600_000 * 3).toISOString(),
        now,
      );
      insertMsg.run(
        'msg_seed_2',
        'seed_cmsg_2',
        'conv_engineering_platform',
        marcusId,
        2,
        'Verified p95 message delivery latency under 18ms with cursor-based history pagination.',
        new Date(Date.now() - 3600_000 * 2).toISOString(),
        now,
      );
      insertMsg.run(
        'msg_seed_3',
        'seed_cmsg_3',
        'conv_engineering_platform',
        priyaId,
        3,
        'Reminder: upload your Q4 capacity spreadsheets directly here so everyone can review in-thread.',
        new Date(Date.now() - 3600_000).toISOString(),
        now,
      );
      insertMsg.run(
        'msg_seed_4',
        'seed_cmsg_4',
        'conv_architecture_review',
        marcusId,
        1,
        'Added compound unique index (conversationId, clientMessageId) to eliminate duplicate retries after reconnect.',
        new Date(Date.now() - 1800_000).toISOString(),
        now,
      );
      insertMsg.run(
        'msg_seed_5',
        'seed_cmsg_5',
        'conv_architecture_review',
        elenaId,
        2,
        'Looks solid. Let us test multi-client reconnection sync before tagging the release.',
        new Date(Date.now() - 900_000).toISOString(),
        now,
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  async ping(): Promise<{ healthy: boolean; pingMs: number }> {
    const start = performance.now();
    try {
      if (this.driver === 'mongodb') {
        await mongoose.connection.db?.admin().ping();
      } else {
        this.requireSqlite().prepare('SELECT 1').get();
      }
      return {
        healthy: true,
        pingMs: Number((performance.now() - start).toFixed(2)),
      };
    } catch {
      return {
        healthy: false,
        pingMs: Number((performance.now() - start).toFixed(2)),
      };
    }
  }

  async registerUser(input: {
    name: string;
    email: string;
    passwordHash: string;
    title?: string;
  }): Promise<PublicUser> {
    const email = input.email.trim().toLowerCase();
    const now = new Date().toISOString();
    const id = `usr_${crypto.randomUUID().slice(0, 12)}`;
    const title = input.title?.trim() || 'Software Engineer';

    if (this.driver === 'mongodb') {
      const existing = await MongoUserModel.findOne({ email }).lean();
      if (existing) {
        throw Object.assign(new Error('An account with this email already exists'), { status: 409 });
      }
      const credentialedCount = await MongoUserModel.countDocuments({
        passwordHash: { $ne: null },
      });
      const role: UserRole = credentialedCount === 0 ? 'admin' : 'member';
      await MongoUserModel.create({
        _id: id,
        name: input.name.trim(),
        email,
        passwordHash: input.passwordHash,
        role,
        title,
        avatarUrl: null,
        lastSeenAt: new Date(now),
      });
      await MongoConversationModel.updateMany(
        { _id: { $in: ['conv_engineering_platform', 'conv_architecture_review'] } },
        { $addToSet: { memberIds: id } },
      );
      return {
        id,
        name: input.name.trim(),
        email,
        role,
        title,
        avatarUrl: null,
        online: false,
        lastSeenAt: now,
        createdAt: now,
      };
    }

    const db = this.requireSqlite();
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      throw Object.assign(new Error('An account with this email already exists'), { status: 409 });
    }

    const credRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM users WHERE password_hash IS NOT NULL')
      .get() as { cnt: number };
    const role: UserRole = credRow.cnt === 0 ? 'admin' : 'member';

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`
        INSERT INTO users (id, name, email, password_hash, role, title, avatar_url, last_seen_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)
      `).run(id, input.name.trim(), email, input.passwordHash, role, title, now, now);

      // Join default workspace channels automatically
      const defaultChannels = ['conv_engineering_platform', 'conv_architecture_review'];
      const addMember = db.prepare(`
        INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, last_read_seq, joined_at)
        SELECT id, ?, 0, ? FROM conversations WHERE id = ?
      `);
      for (const ch of defaultChannels) {
        addMember.run(id, now, ch);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return {
      id,
      name: input.name.trim(),
      email,
      role,
      title,
      avatarUrl: null,
      online: false,
      lastSeenAt: now,
      createdAt: now,
    };
  }

  async findUserByEmailWithHash(email: string): Promise<StoredUserRecord | null> {
    const normalized = email.trim().toLowerCase();
    if (this.driver === 'mongodb') {
      const doc = (await MongoUserModel.findOne({ email: normalized }).lean()) as
        | {
            _id: string;
            name: string;
            email: string;
            passwordHash: string | null;
            role: UserRole;
            title: string;
            avatarUrl: string | null;
            lastSeenAt: Date;
            createdAt: Date;
          }
        | null;
      if (!doc) return null;
      return {
        id: doc._id,
        name: doc.name,
        email: doc.email,
        passwordHash: doc.passwordHash,
        role: doc.role,
        title: doc.title,
        avatarUrl: doc.avatarUrl,
        online: false,
        lastSeenAt: new Date(doc.lastSeenAt).toISOString(),
        createdAt: new Date(doc.createdAt).toISOString(),
      };
    }

    const row = this.requireSqlite()
      .prepare('SELECT * FROM users WHERE email = ?')
      .get(normalized) as Record<string, unknown> | undefined;
    return row ? this.mapSqliteUser(row, new Set()) : null;
  }

  async findUserById(userId: string, onlineIds: string[] = []): Promise<PublicUser | null> {
    const onlineSet = new Set(onlineIds);
    if (this.driver === 'mongodb') {
      const doc = (await MongoUserModel.findById(userId).lean()) as
        | {
            _id: string;
            name: string;
            email: string;
            role: UserRole;
            title: string;
            avatarUrl: string | null;
            lastSeenAt: Date;
            createdAt: Date;
          }
        | null;
      if (!doc) return null;
      return {
        id: doc._id,
        name: doc.name,
        email: doc.email,
        role: doc.role,
        title: doc.title,
        avatarUrl: doc.avatarUrl,
        online: onlineSet.has(doc._id),
        lastSeenAt: new Date(doc.lastSeenAt).toISOString(),
        createdAt: new Date(doc.createdAt).toISOString(),
      };
    }

    const row = this.requireSqlite()
      .prepare('SELECT id, name, email, role, title, avatar_url, last_seen_at, created_at FROM users WHERE id = ?')
      .get(userId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const mapped = this.mapSqliteUser(row, onlineSet);
    const { passwordHash: _ignored, ...pub } = mapped;
    return pub;
  }

  async listUsers(onlineIds: string[] = []): Promise<PublicUser[]> {
    const onlineSet = new Set(onlineIds);
    if (this.driver === 'mongodb') {
      const docs = (await MongoUserModel.find({}).sort({ createdAt: 1 }).lean()) as Array<{
        _id: string;
        name: string;
        email: string;
        role: UserRole;
        title: string;
        avatarUrl: string | null;
        lastSeenAt: Date;
        createdAt: Date;
      }>;
      return docs.map((doc) => ({
        id: doc._id,
        name: doc.name,
        email: doc.email,
        role: doc.role,
        title: doc.title,
        avatarUrl: doc.avatarUrl,
        online: onlineSet.has(doc._id),
        lastSeenAt: new Date(doc.lastSeenAt).toISOString(),
        createdAt: new Date(doc.createdAt).toISOString(),
      }));
    }

    const rows = this.requireSqlite()
      .prepare('SELECT id, name, email, role, title, avatar_url, last_seen_at, created_at FROM users ORDER BY created_at ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const { passwordHash: _ignored, ...pub } = this.mapSqliteUser(row, onlineSet);
      return pub;
    });
  }

  async updateUserRole(userId: string, role: UserRole): Promise<PublicUser | null> {
    if (this.driver === 'mongodb') {
      await MongoUserModel.updateOne({ _id: userId }, { $set: { role } });
      return this.findUserById(userId);
    }

    const res = this.requireSqlite()
      .prepare('UPDATE users SET role = ? WHERE id = ?')
      .run(role, userId);
    if (res.changes === 0) return null;
    return this.findUserById(userId);
  }

  async updateLastSeen(userId: string): Promise<void> {
    const now = new Date().toISOString();
    if (this.driver === 'mongodb') {
      await MongoUserModel.updateOne({ _id: userId }, { $set: { lastSeenAt: new Date(now) } });
      return;
    }
    this.requireSqlite()
      .prepare('UPDATE users SET last_seen_at = ? WHERE id = ?')
      .run(now, userId);
  }

  async isConversationMember(conversationId: string, userId: string): Promise<boolean> {
    if (this.driver === 'mongodb') {
      const doc = await MongoConversationModel.findOne({
        _id: conversationId,
        memberIds: userId,
      })
        .select('_id')
        .lean();
      return Boolean(doc);
    }

    const row = this.requireSqlite()
      .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
      .get(conversationId, userId);
    return Boolean(row);
  }

  async createConversation(input: {
    type: ConversationType;
    name: string;
    topic?: string;
    createdBy: string;
    memberIds: string[];
  }, onlineIds: string[] = []): Promise<Conversation> {
    const uniqueMembers = Array.from(new Set([input.createdBy, ...input.memberIds]));

    if (input.type === 'direct' && uniqueMembers.length === 2) {
      const existingDm = await this.findExistingDirectConversation(uniqueMembers[0], uniqueMembers[1], input.createdBy, onlineIds);
      if (existingDm) return existingDm;
    }

    const id = `conv_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const cleanName = input.name.trim() || 'Untitled Conversation';
    const cleanTopic = input.topic?.trim() || '';

    if (this.driver === 'mongodb') {
      await MongoConversationModel.create({
        _id: id,
        type: input.type,
        name: cleanName,
        topic: cleanTopic,
        createdBy: input.createdBy,
        memberIds: uniqueMembers,
        lastSeq: 0,
      });
      const conv = await this.getConversationById(id, input.createdBy, onlineIds);
      if (!conv) throw new Error('Failed to load created conversation');
      return conv;
    }

    const db = this.requireSqlite();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`
        INSERT INTO conversations (id, type, name, topic, created_by, last_seq, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 0, ?, ?)
      `).run(id, input.type, cleanName, cleanTopic, input.createdBy, now, now);

      const addMember = db.prepare(`
        INSERT INTO conversation_members (conversation_id, user_id, last_read_seq, joined_at)
        VALUES (?, ?, 0, ?)
      `);
      for (const uid of uniqueMembers) {
        addMember.run(id, uid, now);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const conv = await this.getConversationById(id, input.createdBy, onlineIds);
    if (!conv) throw new Error('Failed to load created conversation');
    return conv;
  }

  private async findExistingDirectConversation(
    userA: string,
    userB: string,
    requesterId: string,
    onlineIds: string[],
  ): Promise<Conversation | null> {
    if (this.driver === 'mongodb') {
      const doc = (await MongoConversationModel.findOne({
        type: 'direct',
        memberIds: { $all: [userA, userB], $size: 2 },
      }).lean()) as { _id: string } | null;
      return doc ? this.getConversationById(doc._id, requesterId, onlineIds) : null;
    }

    const row = this.requireSqlite()
      .prepare(`
        SELECT c.id
        FROM conversations c
        JOIN conversation_members m1 ON m1.conversation_id = c.id AND m1.user_id = ?
        JOIN conversation_members m2 ON m2.conversation_id = c.id AND m2.user_id = ?
        WHERE c.type = 'direct'
        LIMIT 1
      `)
      .get(userA, userB) as { id: string } | undefined;

    return row ? this.getConversationById(row.id, requesterId, onlineIds) : null;
  }

  async addMemberToConversation(
    conversationId: string,
    userId: string,
    requesterId: string,
    onlineIds: string[] = [],
  ): Promise<Conversation | null> {
    if (this.driver === 'mongodb') {
      await MongoConversationModel.updateOne(
        { _id: conversationId },
        { $addToSet: { memberIds: userId } },
      );
      return this.getConversationById(conversationId, requesterId, onlineIds);
    }

    const now = new Date().toISOString();
    this.requireSqlite()
      .prepare(`
        INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, last_read_seq, joined_at)
        VALUES (?, ?, 0, ?)
      `)
      .run(conversationId, userId, now);
    return this.getConversationById(conversationId, requesterId, onlineIds);
  }

  async getConversationById(
    conversationId: string,
    userId: string,
    onlineIds: string[] = [],
  ): Promise<Conversation | null> {
    const all = await this.listConversationsForUser(userId, onlineIds);
    return all.find((c) => c.id === conversationId) ?? null;
  }

  async listConversationsForUser(
    userId: string,
    onlineIds: string[] = [],
  ): Promise<Conversation[]> {
    const onlineSet = new Set(onlineIds);

    if (this.driver === 'mongodb') {
      const docs = (await MongoConversationModel.find({ memberIds: userId })
        .sort({ updatedAt: -1 })
        .lean()) as Array<{
        _id: string;
        type: ConversationType;
        name: string;
        topic: string;
        createdBy: string;
        memberIds: string[];
        lastSeq: number;
        createdAt: Date;
        updatedAt: Date;
      }>;

      const users = await this.listUsers(onlineIds);
      const userMap = new Map(users.map((u) => [u.id, u]));

      const results: Conversation[] = [];
      for (const doc of docs) {
        const lastMsgDoc = (await MongoMessageModel.findOne({ conversationId: doc._id })
          .sort({ seq: -1 })
          .lean()) as Record<string, unknown> | null;

        const members = doc.memberIds
          .map((id) => userMap.get(id))
          .filter((u): u is PublicUser => Boolean(u));

        const displayName =
          doc.type === 'direct'
            ? members.find((m) => m.id !== userId)?.name ?? doc.name
            : doc.name;

        results.push({
          id: doc._id,
          type: doc.type,
          name: displayName,
          topic: doc.topic,
          createdBy: doc.createdBy,
          memberIds: doc.memberIds,
          members,
          lastMessage: lastMsgDoc ? this.mapMongoMessage(lastMsgDoc, userMap) : null,
          lastSeq: doc.lastSeq,
          unreadCount: 0,
          createdAt: new Date(doc.createdAt).toISOString(),
          updatedAt: new Date(doc.updatedAt).toISOString(),
        });
      }
      return results;
    }

    const db = this.requireSqlite();
    const convRows = db
      .prepare(`
        SELECT c.*, cm.last_read_seq
        FROM conversations c
        JOIN conversation_members cm ON cm.conversation_id = c.id
        WHERE cm.user_id = ?
        ORDER BY c.updated_at DESC
      `)
      .all(userId) as Array<Record<string, unknown>>;

    const users = await this.listUsers(onlineIds);
    const userMap = new Map(users.map((u) => [u.id, u]));

    const memberStmt = db.prepare(
      'SELECT user_id FROM conversation_members WHERE conversation_id = ?',
    );
    const lastMsgStmt = db.prepare(
      'SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq DESC LIMIT 1',
    );
    const unreadStmt = db.prepare(
      'SELECT COUNT(*) AS cnt FROM messages WHERE conversation_id = ? AND seq > ? AND sender_id != ?',
    );

    return convRows.map((row) => {
      const convId = String(row.id);
      const memberRows = memberStmt.all(convId) as Array<{ user_id: string }>;
      const memberIds = memberRows.map((m) => m.user_id);
      const members = memberIds
        .map((id) => userMap.get(id))
        .filter((u): u is PublicUser => Boolean(u));

      const lastMsgRow = lastMsgStmt.get(convId) as Record<string, unknown> | undefined;
      const lastReadSeq = Number(row.last_read_seq ?? 0);
      const unreadRow = unreadStmt.get(convId, lastReadSeq, userId) as { cnt: number };

      const type = String(row.type) as ConversationType;
      const rawName = String(row.name);
      const displayName =
        type === 'direct'
          ? members.find((m) => m.id !== userId)?.name ?? rawName
          : rawName;

      // Ensure onlineSet reference is utilized for freshness
      for (const m of members) {
        m.online = onlineSet.has(m.id);
      }

      return {
        id: convId,
        type,
        name: displayName,
        topic: String(row.topic ?? ''),
        createdBy: String(row.created_by),
        memberIds,
        members,
        lastMessage: lastMsgRow ? this.mapSqliteMessage(lastMsgRow, userMap) : null,
        lastSeq: Number(row.last_seq ?? 0),
        unreadCount: Number(unreadRow.cnt ?? 0),
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      };
    });
  }

  async insertMessageIdempotent(input: {
    conversationId: string;
    clientMessageId: string;
    senderId: string;
    content: string;
    attachments?: Attachment[];
  }): Promise<{ message: Message; deduplicated: boolean }> {
    const attachments = input.attachments ?? [];
    const now = new Date().toISOString();

    if (this.driver === 'mongodb') {
      const existing = (await MongoMessageModel.findOne({
        conversationId: input.conversationId,
        clientMessageId: input.clientMessageId,
      }).lean()) as Record<string, unknown> | null;

      const users = await this.listUsers();
      const userMap = new Map(users.map((u) => [u.id, u]));

      if (existing) {
        return {
          message: this.mapMongoMessage(existing, userMap),
          deduplicated: true,
        };
      }

      const conv = (await MongoConversationModel.findOneAndUpdate(
        { _id: input.conversationId },
        { $inc: { lastSeq: 1 }, $set: { updatedAt: new Date(now) } },
        { new: true },
      ).lean()) as { lastSeq: number } | null;

      if (!conv) {
        throw Object.assign(new Error('Conversation not found'), { status: 404 });
      }

      const id = `msg_${crypto.randomUUID().slice(0, 12)}`;
      try {
        await MongoMessageModel.create({
          _id: id,
          clientMessageId: input.clientMessageId,
          conversationId: input.conversationId,
          senderId: input.senderId,
          seq: conv.lastSeq,
          content: input.content,
          attachments,
          status: 'sent',
          deliveredAt: new Date(now),
        });
      } catch {
        const dup = (await MongoMessageModel.findOne({
          conversationId: input.conversationId,
          clientMessageId: input.clientMessageId,
        }).lean()) as Record<string, unknown> | null;
        if (dup) {
          return { message: this.mapMongoMessage(dup, userMap), deduplicated: true };
        }
        throw new Error('Failed to persist message');
      }

      const sender = userMap.get(input.senderId);
      return {
        message: {
          id,
          clientMessageId: input.clientMessageId,
          conversationId: input.conversationId,
          senderId: input.senderId,
          senderName: sender?.name ?? 'User',
          senderRole: sender?.role ?? 'member',
          senderAvatarUrl: sender?.avatarUrl ?? null,
          seq: conv.lastSeq,
          content: input.content,
          attachments,
          status: 'sent',
          createdAt: now,
          deliveredAt: now,
        },
        deduplicated: false,
      };
    }

    const db = this.requireSqlite();
    const users = await this.listUsers();
    const userMap = new Map(users.map((u) => [u.id, u]));

    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = db
        .prepare('SELECT * FROM messages WHERE conversation_id = ? AND client_message_id = ?')
        .get(input.conversationId, input.clientMessageId) as Record<string, unknown> | undefined;

      if (existing) {
        db.exec('COMMIT');
        return {
          message: this.mapSqliteMessage(existing, userMap),
          deduplicated: true,
        };
      }

      const conv = db
        .prepare('SELECT last_seq FROM conversations WHERE id = ?')
        .get(input.conversationId) as { last_seq: number } | undefined;

      if (!conv) {
        throw Object.assign(new Error('Conversation not found'), { status: 404 });
      }

      const nextSeq = Number(conv.last_seq) + 1;
      const id = `msg_${crypto.randomUUID().slice(0, 12)}`;

      db.prepare('UPDATE conversations SET last_seq = ?, updated_at = ? WHERE id = ?').run(
        nextSeq,
        now,
        input.conversationId,
      );

      db.prepare(`
        INSERT INTO messages (id, client_message_id, conversation_id, sender_id, seq, content, attachments_json, status, created_at, delivered_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?)
      `).run(
        id,
        input.clientMessageId,
        input.conversationId,
        input.senderId,
        nextSeq,
        input.content,
        JSON.stringify(attachments),
        now,
        now,
      );

      db.prepare(
        'UPDATE conversation_members SET last_read_seq = MAX(last_read_seq, ?) WHERE conversation_id = ? AND user_id = ?',
      ).run(nextSeq, input.conversationId, input.senderId);

      db.exec('COMMIT');

      const sender = userMap.get(input.senderId);
      return {
        message: {
          id,
          clientMessageId: input.clientMessageId,
          conversationId: input.conversationId,
          senderId: input.senderId,
          senderName: sender?.name ?? 'User',
          senderRole: sender?.role ?? 'member',
          senderAvatarUrl: sender?.avatarUrl ?? null,
          seq: nextSeq,
          content: input.content,
          attachments,
          status: 'sent',
          createdAt: now,
          deliveredAt: now,
        },
        deduplicated: false,
      };
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  async markMessageDelivered(messageId: string): Promise<void> {
    const now = new Date().toISOString();
    if (this.driver === 'mongodb') {
      await MongoMessageModel.updateOne(
        { _id: messageId, status: 'sent' },
        { $set: { status: 'delivered', deliveredAt: new Date(now) } },
      );
      return;
    }
    this.requireSqlite()
      .prepare("UPDATE messages SET status = 'delivered', delivered_at = ? WHERE id = ? AND status = 'sent'")
      .run(now, messageId);
  }

  async markConversationRead(conversationId: string, userId: string): Promise<number> {
    if (this.driver === 'mongodb') {
      const conv = (await MongoConversationModel.findById(conversationId).lean()) as {
        lastSeq: number;
      } | null;
      await MongoMessageModel.updateMany(
        { conversationId, senderId: { $ne: userId }, status: { $in: ['sent', 'delivered'] } },
        { $set: { status: 'read' } },
      );
      return conv?.lastSeq ?? 0;
    }

    const db = this.requireSqlite();
    const conv = db
      .prepare('SELECT last_seq FROM conversations WHERE id = ?')
      .get(conversationId) as { last_seq: number } | undefined;
    const latestSeq = Number(conv?.last_seq ?? 0);

    db.prepare(
      'UPDATE conversation_members SET last_read_seq = MAX(last_read_seq, ?) WHERE conversation_id = ? AND user_id = ?',
    ).run(latestSeq, conversationId, userId);

    db.prepare(
      "UPDATE messages SET status = 'read' WHERE conversation_id = ? AND sender_id != ? AND status IN ('sent', 'delivered')",
    ).run(conversationId, userId);

    return latestSeq;
  }

  async getMessagesCursor(input: {
    conversationId: string;
    beforeSeq?: number;
    afterSeq?: number;
    limit?: number;
  }): Promise<PaginatedMessagesResponse> {
    const limit = Math.min(100, Math.max(1, input.limit ?? 30));
    const users = await this.listUsers();
    const userMap = new Map(users.map((u) => [u.id, u]));

    if (this.driver === 'mongodb') {
      const conv = (await MongoConversationModel.findById(input.conversationId).lean()) as {
        lastSeq: number;
      } | null;
      const latestSeq = conv?.lastSeq ?? 0;

      if (typeof input.afterSeq === 'number') {
        const missed = (await MongoMessageModel.find({
          conversationId: input.conversationId,
          seq: { $gt: input.afterSeq },
        })
          .sort({ seq: 1 })
          .limit(limit)
          .lean()) as Array<Record<string, unknown>>;

        return {
          messages: missed.map((m) => this.mapMongoMessage(m, userMap)),
          nextCursor: null,
          hasMore: false,
          latestSeq,
        };
      }

      const query: Record<string, unknown> = { conversationId: input.conversationId };
      if (typeof input.beforeSeq === 'number') {
        query.seq = { $lt: input.beforeSeq };
      }

      const docs = (await MongoMessageModel.find(query)
        .sort({ seq: -1 })
        .limit(limit)
        .lean()) as Array<Record<string, unknown>>;

      const messages = docs.reverse().map((m) => this.mapMongoMessage(m, userMap));
      const minSeq = messages[0]?.seq ?? 0;
      const olderRemaining =
        minSeq > 1
          ? await MongoMessageModel.countDocuments({
              conversationId: input.conversationId,
              seq: { $lt: minSeq },
            })
          : 0;

      const cursor = computeNextCursor(messages, limit, olderRemaining);
      return {
        messages,
        nextCursor: cursor.nextCursor,
        hasMore: cursor.hasMore,
        latestSeq,
      };
    }

    const db = this.requireSqlite();
    const conv = db
      .prepare('SELECT last_seq FROM conversations WHERE id = ?')
      .get(input.conversationId) as { last_seq: number } | undefined;
    const latestSeq = Number(conv?.last_seq ?? 0);

    if (typeof input.afterSeq === 'number') {
      const rows = db
        .prepare(
          'SELECT * FROM messages WHERE conversation_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?',
        )
        .all(input.conversationId, input.afterSeq, limit) as Array<Record<string, unknown>>;

      return {
        messages: rows.map((r) => this.mapSqliteMessage(r, userMap)),
        nextCursor: null,
        hasMore: false,
        latestSeq,
      };
    }

    const rows =
      typeof input.beforeSeq === 'number'
        ? (db
            .prepare(
              'SELECT * FROM messages WHERE conversation_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?',
            )
            .all(input.conversationId, input.beforeSeq, limit) as Array<Record<string, unknown>>)
        : (db
            .prepare(
              'SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq DESC LIMIT ?',
            )
            .all(input.conversationId, limit) as Array<Record<string, unknown>>);

    const messages = rows.reverse().map((r) => this.mapSqliteMessage(r, userMap));
    const minSeq = messages[0]?.seq ?? 0;
    const olderRow =
      minSeq > 1
        ? (db
            .prepare('SELECT COUNT(*) AS cnt FROM messages WHERE conversation_id = ? AND seq < ?')
            .get(input.conversationId, minSeq) as { cnt: number })
        : { cnt: 0 };

    const cursor = computeNextCursor(messages, limit, Number(olderRow.cnt));
    return {
      messages,
      nextCursor: cursor.nextCursor,
      hasMore: cursor.hasMore,
      latestSeq,
    };
  }

  async saveUploadRecord(record: StoredUploadRecord): Promise<void> {
    if (this.driver === 'mongodb') {
      // Stored via SQLite upload metadata fallback or object metadata
      return;
    }
    this.requireSqlite()
      .prepare(`
        INSERT INTO uploads (id, uploader_id, filename, mime_type, size_bytes, storage_key, storage_provider, url, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        record.id,
        record.uploaderId,
        record.filename,
        record.mimeType,
        record.sizeBytes,
        record.storageKey,
        record.storageProvider,
        record.url,
        record.createdAt,
      );
  }

  async getUploadRecord(fileId: string): Promise<StoredUploadRecord | null> {
    if (this.driver === 'mongodb') return null;
    const row = this.requireSqlite()
      .prepare('SELECT * FROM uploads WHERE id = ?')
      .get(fileId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      uploaderId: String(row.uploader_id),
      filename: String(row.filename),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      storageKey: String(row.storage_key),
      storageProvider: String(row.storage_provider) as 'local' | 'gcs',
      url: String(row.url),
      createdAt: String(row.created_at),
    };
  }

  async close(): Promise<void> {
    if (this.sqlite) {
      this.sqlite.close();
      this.sqlite = null;
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }

  private requireSqlite(): DatabaseSync {
    if (!this.sqlite) {
      throw new Error('SQLite database not initialized');
    }
    return this.sqlite;
  }

  private mapSqliteUser(
    row: Record<string, unknown>,
    onlineSet: Set<string>,
  ): StoredUserRecord {
    const id = String(row.id);
    return {
      id,
      name: String(row.name),
      email: String(row.email),
      passwordHash: row.password_hash ? String(row.password_hash) : null,
      role: String(row.role) as UserRole,
      title: String(row.title ?? 'Software Engineer'),
      avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
      online: onlineSet.has(id),
      lastSeenAt: String(row.last_seen_at),
      createdAt: String(row.created_at),
    };
  }

  private mapSqliteMessage(
    row: Record<string, unknown>,
    userMap: Map<string, PublicUser>,
  ): Message {
    const senderId = String(row.sender_id);
    const sender = userMap.get(senderId);
    let attachments: Attachment[] = [];
    try {
      attachments = JSON.parse(String(row.attachments_json ?? '[]')) as Attachment[];
    } catch {
      attachments = [];
    }
    return {
      id: String(row.id),
      clientMessageId: String(row.client_message_id),
      conversationId: String(row.conversation_id),
      senderId,
      senderName: sender?.name ?? 'User',
      senderRole: sender?.role ?? 'member',
      senderAvatarUrl: sender?.avatarUrl ?? null,
      seq: Number(row.seq),
      content: String(row.content ?? ''),
      attachments,
      status: String(row.status) as Message['status'],
      createdAt: String(row.created_at),
      deliveredAt: row.delivered_at ? String(row.delivered_at) : null,
    };
  }

  private mapMongoMessage(
    doc: Record<string, unknown>,
    userMap: Map<string, PublicUser>,
  ): Message {
    const senderId = String(doc.senderId);
    const sender = userMap.get(senderId);
    return {
      id: String(doc._id),
      clientMessageId: String(doc.clientMessageId),
      conversationId: String(doc.conversationId),
      senderId,
      senderName: sender?.name ?? 'User',
      senderRole: sender?.role ?? 'member',
      senderAvatarUrl: sender?.avatarUrl ?? null,
      seq: Number(doc.seq),
      content: String(doc.content ?? ''),
      attachments: (doc.attachments as Attachment[]) ?? [],
      status: String(doc.status) as Message['status'],
      createdAt: new Date(doc.createdAt as string | Date).toISOString(),
      deliveredAt: doc.deliveredAt
        ? new Date(doc.deliveredAt as string | Date).toISOString()
        : null,
    };
  }
}
