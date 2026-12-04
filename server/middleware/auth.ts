import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { UserRole } from '../../src/shared/types';
import type { AppConfig } from '../config';

export interface JwtClaims {
  sub: string;
  email: string;
  role: UserRole;
  iat?: number;
  exp?: number;
}

export interface AuthenticatedRequest extends Request {
  auth?: JwtClaims;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, originalHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export function signAccessToken(
  user: { id: string; email: string; role: UserRole },
  config: AppConfig,
): string {
  return jwt.sign(
    { sub: user.id, email: user.email, role: user.role },
    config.jwtSecret,
    {
      expiresIn: '24h',
      issuer: 'cloudchat',
    },
  );
}

export function verifyAccessToken(token: string, config: AppConfig): JwtClaims {
  const decoded = jwt.verify(token, config.jwtSecret, { issuer: 'cloudchat' });
  if (typeof decoded === 'string' || !decoded.sub) {
    throw new Error('Invalid token payload');
  }
  return decoded as JwtClaims;
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    result[key] = decodeURIComponent(val);
  }
  return result;
}

export function extractTokenFromRequest(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const cookies = parseCookieHeader(req.headers.cookie);
  if (cookies.cc_session) {
    return cookies.cc_session;
  }
  return null;
}

export function setSessionCookie(res: Response, token: string): void {
  const encoded = encodeURIComponent(token);
  res.append(
    'Set-Cookie',
    `cc_session=${encoded}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=86400`,
  );
}

export function clearSessionCookie(res: Response): void {
  res.append(
    'Set-Cookie',
    'cc_session=; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=0',
  );
}

export function createAuthMiddleware(config: AppConfig) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const token = extractTokenFromRequest(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    // When relying on cookie auth for state-changing requests, verify Origin or custom header
    const usingCookieOnly = !req.headers.authorization?.startsWith('Bearer ');
    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase());
    if (usingCookieOnly && isMutation) {
      const requestedWith = req.headers['x-requested-with'];
      const origin = req.headers.origin;
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const originMatchesHost =
        typeof origin === 'string' &&
        typeof host === 'string' &&
        (() => {
          try {
            return new URL(origin).host === host;
          } catch {
            return false;
          }
        })();

      if (requestedWith !== 'CloudChat' && !originMatchesHost) {
        res.status(403).json({ error: 'CSRF check failed for cookie-authenticated mutation' });
        return;
      }
    }

    try {
      req.auth = verifyAccessToken(token, config);
      next();
    } catch {
      res.status(401).json({ error: 'Session expired or invalid token' });
    }
  };
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!allowedRoles.includes(req.auth.role)) {
      res.status(403).json({
        error: `Forbidden: requires role ${allowedRoles.join(' or ')}`,
      });
      return;
    }
    next();
  };
}
