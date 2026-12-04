import { EventEmitter } from 'node:events';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import type { Server as SocketIOServer } from 'socket.io';
import type { ObservabilityTracker } from '../observability/logger';

interface CacheEntry {
  value: string;
  expiresAt: number;
}

/**
 * Distributed Cache, Pub/Sub, Presence, and Socket.IO Adapter Layer.
 * Uses real Redis + @socket.io/redis-adapter when REDIS_URL is configured,
 * and falls back cleanly to an API-compatible in-process Pub/Sub + TTL cache engine.
 */
export class DistributedBus {
  private pubClient: Redis | null = null;
  private subClient: Redis | null = null;
  private readonly localEmitter = new EventEmitter();
  private readonly localCache = new Map<string, CacheEntry>();
  private readonly localPresence = new Map<string, Set<string>>();
  private cacheHits = 0;
  private cacheMisses = 0;
  private redisHealthy = true;

  constructor(
    private readonly redisUrl: string,
    private readonly tracker: ObservabilityTracker,
  ) {}

  get mode(): 'redis-cluster' | 'in-process-pubsub' {
    return this.pubClient ? 'redis-cluster' : 'in-process-pubsub';
  }

  async initialize(io: SocketIOServer): Promise<void> {
    if (!this.redisUrl) {
      this.tracker.log(
        'info',
        'redis.fallback',
        'REDIS_URL not configured; using in-process Pub/Sub & TTL cache engine',
      );
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      this.pubClient = new Redis(this.redisUrl, {
        connectTimeout: 1500,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        lazyConnect: true,
        retryStrategy: () => null,
      });
      this.subClient = this.pubClient.duplicate({
        connectTimeout: 1500,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        lazyConnect: true,
        retryStrategy: () => null,
      });

      this.pubClient.on('error', (err) => {
        this.redisHealthy = false;
        this.tracker.log('error', 'redis.error', err.message);
      });
      this.subClient.on('error', (err) => {
        this.redisHealthy = false;
        this.tracker.log('error', 'redis.sub_error', err.message);
      });
      this.pubClient.on('ready', () => {
        this.redisHealthy = true;
      });

      await Promise.race([
        Promise.all([this.pubClient.connect(), this.subClient.connect()]),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Redis connect timeout (1500ms)')), 1500);
        }),
      ]);
      if (timer) clearTimeout(timer);
      io.adapter(createAdapter(this.pubClient, this.subClient));
      this.tracker.log(
        'info',
        'redis.connected',
        'Connected to Redis and attached Socket.IO Redis Adapter',
      );
    } catch (err) {
      if (timer) clearTimeout(timer);
      this.redisHealthy = true; // in-process fallback is healthy
      const msg = err instanceof Error ? err.message : String(err);
      this.tracker.log(
        'warn',
        'redis.connect_failed',
        `Redis connection failed (${msg}); falling back to in-process Pub/Sub`,
      );
      await this.closeRedisClients();
    }
  }

  async cacheGet<T>(key: string): Promise<T | null> {
    if (this.pubClient && this.redisHealthy) {
      try {
        const raw = await this.pubClient.get(key);
        if (raw === null) {
          this.cacheMisses += 1;
          return null;
        }
        this.cacheHits += 1;
        return JSON.parse(raw) as T;
      } catch {
        this.cacheMisses += 1;
        return null;
      }
    }

    const entry = this.localCache.get(key);
    if (!entry || entry.expiresAt <= Date.now()) {
      this.localCache.delete(key);
      this.cacheMisses += 1;
      return null;
    }
    this.cacheHits += 1;
    return JSON.parse(entry.value) as T;
  }

  async cacheSet(key: string, value: unknown, ttlSeconds = 30): Promise<void> {
    const serialized = JSON.stringify(value);
    if (this.pubClient && this.redisHealthy) {
      try {
        await this.pubClient.set(key, serialized, 'EX', ttlSeconds);
        return;
      } catch {
        // fallback to local cache
      }
    }
    this.localCache.set(key, {
      value: serialized,
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
  }

  async cacheDelPrefix(prefix: string): Promise<void> {
    if (this.pubClient && this.redisHealthy) {
      try {
        const keys = await this.pubClient.keys(`${prefix}*`);
        if (keys.length > 0) {
          await this.pubClient.del(...keys);
        }
      } catch {
        // ignore
      }
    }
    for (const key of this.localCache.keys()) {
      if (key.startsWith(prefix)) {
        this.localCache.delete(key);
      }
    }
  }

  async publish(channel: string, payload: unknown): Promise<void> {
    const serialized = JSON.stringify(payload);
    if (this.pubClient && this.redisHealthy) {
      await this.pubClient.publish(channel, serialized);
      return;
    }
    this.localEmitter.emit(channel, serialized);
  }

  subscribe(channel: string, handler: (payload: string) => void): () => void {
    this.localEmitter.on(channel, handler);
    return () => {
      this.localEmitter.off(channel, handler);
    };
  }

  async addSocketPresence(userId: string, socketId: string): Promise<boolean> {
    if (this.pubClient && this.redisHealthy) {
      try {
        const countBefore = await this.pubClient.scard(`presence:sockets:${userId}`);
        await this.pubClient.sadd(`presence:sockets:${userId}`, socketId);
        await this.pubClient.sadd('presence:online_users', userId);
        return countBefore === 0;
      } catch {
        // fall through to local map
      }
    }
    let sockets = this.localPresence.get(userId);
    const wasOffline = !sockets || sockets.size === 0;
    if (!sockets) {
      sockets = new Set();
      this.localPresence.set(userId, sockets);
    }
    sockets.add(socketId);
    return wasOffline;
  }

  async removeSocketPresence(userId: string, socketId: string): Promise<boolean> {
    if (this.pubClient && this.redisHealthy) {
      try {
        await this.pubClient.srem(`presence:sockets:${userId}`, socketId);
        const remaining = await this.pubClient.scard(`presence:sockets:${userId}`);
        if (remaining === 0) {
          await this.pubClient.srem('presence:online_users', userId);
          return true;
        }
        return false;
      } catch {
        // fall through to local map
      }
    }
    const sockets = this.localPresence.get(userId);
    if (!sockets) return false;
    sockets.delete(socketId);
    if (sockets.size === 0) {
      this.localPresence.delete(userId);
      return true;
    }
    return false;
  }

  async getOnlineUserIds(): Promise<string[]> {
    if (this.pubClient && this.redisHealthy) {
      try {
        return await this.pubClient.smembers('presence:online_users');
      } catch {
        // fall through
      }
    }
    return Array.from(this.localPresence.keys());
  }

  async isUserOnline(userId: string): Promise<boolean> {
    const onlineIds = await this.getOnlineUserIds();
    return onlineIds.includes(userId);
  }

  getStats() {
    return {
      mode: this.mode,
      healthy: this.redisHealthy,
      cacheHits: this.cacheHits,
      cacheMisses: this.cacheMisses,
      onlineUsers: this.localPresence.size,
    };
  }

  private async closeRedisClients(): Promise<void> {
    if (this.subClient) {
      try {
        if (this.subClient.status === 'ready') {
          await this.subClient.quit();
        } else {
          this.subClient.disconnect();
        }
      } catch {
        // ignore
      }
      this.subClient = null;
    }
    if (this.pubClient) {
      try {
        if (this.pubClient.status === 'ready') {
          await this.pubClient.quit();
        } else {
          this.pubClient.disconnect();
        }
      } catch {
        // ignore
      }
      this.pubClient = null;
    }
  }

  async shutdown(): Promise<void> {
    await this.closeRedisClients();
    this.localCache.clear();
    this.localPresence.clear();
  }
}
