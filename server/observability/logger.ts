import crypto from 'node:crypto';
import type { LogEntry, ObservabilitySnapshot } from '../../src/shared/types';
import { computeLatencyPercentiles } from '../../src/utils/messageOrdering';

const MAX_LOG_BUFFER = 150;
const MAX_LATENCY_SAMPLES = 500;

export class ObservabilityTracker {
  private readonly logs: LogEntry[] = [];
  private readonly latencySamples: number[] = [];
  private readonly startedAt = Date.now();
  private totalApiErrors = 0;
  private lastErrorAt: string | null = null;
  private totalSocketEvents = 0;
  private rateLimitRejections = 0;

  constructor(
    private readonly instanceId: string,
    private readonly cloudMonitoringProjectId: string,
  ) {}

  log(
    level: LogEntry['level'],
    event: string,
    message: string,
    meta?: Record<string, unknown>,
  ): void {
    const entry: LogEntry = {
      id: `log_${crypto.randomBytes(6).toString('hex')}`,
      timestamp: new Date().toISOString(),
      level,
      event,
      message,
      meta,
    };

    this.logs.unshift(entry);
    if (this.logs.length > MAX_LOG_BUFFER) {
      this.logs.length = MAX_LOG_BUFFER;
    }

    if (level === 'error') {
      this.totalApiErrors += 1;
      this.lastErrorAt = entry.timestamp;
    }

    // Structured JSON logging for Google Cloud Logging ingestion
    if (process.env.NODE_ENV !== 'test') {
      const payload = JSON.stringify({
        severity: level.toUpperCase(),
        instanceId: this.instanceId,
        ...entry,
      });
      if (level === 'error') {
        console.error(payload);
      } else {
        console.log(payload);
      }
    }
  }

  recordDeliveryLatency(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.latencySamples.push(ms);
    if (this.latencySamples.length > MAX_LATENCY_SAMPLES) {
      this.latencySamples.shift();
    }
  }

  incrementSocketEvents(): void {
    this.totalSocketEvents += 1;
  }

  incrementRateLimitRejections(): void {
    this.rateLimitRejections += 1;
  }

  getSnapshot(deps: {
    dbDriver: 'mongodb' | 'sqlite';
    dbHealthy: boolean;
    dbPingMs: number;
    redisMode: 'redis-cluster' | 'in-process-pubsub';
    redisHealthy: boolean;
    cacheHits: number;
    cacheMisses: number;
    activeConnections: number;
    onlineUsers: number;
  }): ObservabilitySnapshot {
    const totalCache = deps.cacheHits + deps.cacheMisses;
    const hitRatePercent =
      totalCache > 0 ? Number(((deps.cacheHits / totalCache) * 100).toFixed(1)) : 0;

    return {
      instanceId: this.instanceId,
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      database: {
        driver: deps.dbDriver,
        healthy: deps.dbHealthy,
        pingMs: deps.dbPingMs,
      },
      redis: {
        mode: deps.redisMode,
        healthy: deps.redisHealthy,
        cacheHits: deps.cacheHits,
        cacheMisses: deps.cacheMisses,
        hitRatePercent,
      },
      sockets: {
        activeConnections: deps.activeConnections,
        onlineUsers: deps.onlineUsers,
        totalEventsProcessed: this.totalSocketEvents,
        rateLimitRejections: this.rateLimitRejections,
      },
      latencyMs: computeLatencyPercentiles(this.latencySamples),
      errors: {
        totalApiErrors: this.totalApiErrors,
        lastErrorAt: this.lastErrorAt,
      },
      recentLogs: this.logs.slice(0, 50),
      cloudMonitoringEnabled: Boolean(this.cloudMonitoringProjectId),
    };
  }
}
