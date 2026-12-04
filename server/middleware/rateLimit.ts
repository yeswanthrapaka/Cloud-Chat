import rateLimit from 'express-rate-limit';
import type { ObservabilityTracker } from '../observability/logger';

export function createHttpRateLimiters(
  maxPerWindow: number,
  tracker: ObservabilityTracker,
) {
  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: maxPerWindow,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      tracker.incrementRateLimitRejections();
      tracker.log('warn', 'rate_limit.http', 'HTTP API rate limit exceeded');
      res.status(429).json({ error: 'Too many requests. Please slow down.' });
    },
  });

  const authLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: Math.max(30, Math.floor(maxPerWindow / 2)),
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      tracker.incrementRateLimitRejections();
      tracker.log('warn', 'rate_limit.auth', 'Authentication rate limit exceeded');
      res.status(429).json({ error: 'Too many authentication attempts. Try again shortly.' });
    },
  });

  return { apiLimiter, authLimiter };
}

export class SocketEventRateLimiter {
  private readonly windows = new Map<string, number[]>();

  constructor(
    private readonly maxEvents: number = 40,
    private readonly windowMs: number = 10_000,
  ) {}

  allow(socketId: string): boolean {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const timestamps = (this.windows.get(socketId) ?? []).filter((t) => t > cutoff);
    if (timestamps.length >= this.maxEvents) {
      this.windows.set(socketId, timestamps);
      return false;
    }
    timestamps.push(now);
    this.windows.set(socketId, timestamps);
    return true;
  }

  cleanup(socketId: string): void {
    this.windows.delete(socketId);
  }
}
