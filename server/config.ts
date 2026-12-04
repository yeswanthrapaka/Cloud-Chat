import crypto from 'node:crypto';
import { z } from 'zod';

const normalizeEnvValue = (key: string, val: unknown): string | undefined => {
  if (typeof val !== 'string') {
    return undefined;
  }
  let trimmed = val.trim();
  const eqPrefix = `${key}=`;
  const tabPrefix = `${key}\t`;
  if (trimmed.startsWith(eqPrefix)) {
    trimmed = trimmed.slice(eqPrefix.length).trim();
  } else if (trimmed.startsWith(tabPrefix)) {
    trimmed = trimmed.slice(tabPrefix.length).trim();
  }
  if (!trimmed || trimmed === 'undefined' || trimmed === 'null') {
    return undefined;
  }
  if (/^MY_[A-Z0-9_]+$/.test(trimmed) || /^__AISTUDIO_SECRET_[a-zA-Z0-9_-]+__$/.test(trimmed)) {
    return undefined;
  }
  return trimmed;
};

const envString = <T extends z.ZodTypeAny>(key: string, schema: T) =>
  z.preprocess((val) => normalizeEnvValue(key, val), schema);

const envInt = <T extends z.ZodTypeAny>(key: string, schema: T) =>
  z.preprocess((val) => {
    const cleaned = normalizeEnvValue(key, val);
    if (cleaned === undefined) {
      return undefined;
    }
    const parsed = Number(cleaned);
    return Number.isInteger(parsed) ? parsed : undefined;
  }, schema);

const EnvSchema = z.object({
  NODE_ENV: envString('NODE_ENV', z.enum(['development', 'production', 'test']).default('development')),
  PORT: envInt('PORT', z.number().int().min(1).max(65535).default(3000)),
  DEFAULT_APP_PORT: envInt('DEFAULT_APP_PORT', z.number().int().min(1).max(65535).optional()),
  NGINX_PORT: envInt('NGINX_PORT', z.number().int().min(1).max(65535).optional()),
  INSTANCE_ID: envString('INSTANCE_ID', z.string().min(1).default('cloudchat-node-1')),
  GEMINI_API_KEY: envString('GEMINI_API_KEY', z.string().optional().default('')),
  APP_URL: envString('APP_URL', z.string().optional().default('http://localhost:3000')),
  JWT_SECRET: envString('JWT_SECRET', z.string().optional().default('')),
  MONGODB_URI: envString('MONGODB_URI', z.string().optional().default('')),
  REDIS_URL: envString('REDIS_URL', z.string().optional().default('')),
  GCS_BUCKET: envString('GCS_BUCKET', z.string().optional().default('')),
  CLOUD_MONITORING_PROJECT_ID: envString('CLOUD_MONITORING_PROJECT_ID', z.string().optional().default('')),
  RATE_LIMIT_MAX: envInt('RATE_LIMIT_MAX', z.number().int().min(10).max(10000).default(240)),
  DB_PATH: envString('DB_PATH', z.string().optional().default('./data/cloudchat.db')),
  UPLOAD_DIR: envString('UPLOAD_DIR', z.string().optional().default('./uploads')),
});

export interface AppConfig {
  nodeEnv: 'development' | 'production' | 'test';
  port: number;
  instanceId: string;
  geminiApiKey: string;
  appUrl: string;
  jwtSecret: string;
  mongodbUri: string;
  redisUrl: string;
  gcsBucket: string;
  cloudMonitoringProjectId: string;
  rateLimitMax: number;
  dbPath: string;
  uploadDir: string;
}

let cachedConfig: AppConfig | null = null;
const ephemeralJwtSecret = crypto.randomBytes(32).toString('hex');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (cachedConfig && env === process.env) {
    return cachedConfig;
  }

  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const raw = parsed.data;
  const occupiedByNginx =
    (raw.NGINX_PORT !== undefined && raw.PORT === raw.NGINX_PORT) ||
    (raw.NODE_ENV !== 'production' && raw.PORT === 8080);
  const resolvedPort = occupiedByNginx ? (raw.DEFAULT_APP_PORT ?? 3000) : raw.PORT;

  const cfg: AppConfig = {
    nodeEnv: raw.NODE_ENV,
    port: resolvedPort,
    instanceId: raw.INSTANCE_ID,
    geminiApiKey: raw.GEMINI_API_KEY,
    appUrl: raw.APP_URL,
    jwtSecret: raw.JWT_SECRET.length >= 16 ? raw.JWT_SECRET : ephemeralJwtSecret,
    mongodbUri: raw.MONGODB_URI,
    redisUrl: raw.REDIS_URL,
    gcsBucket: raw.GCS_BUCKET,
    cloudMonitoringProjectId: raw.CLOUD_MONITORING_PROJECT_ID,
    rateLimitMax: raw.RATE_LIMIT_MAX,
    dbPath: raw.DB_PATH,
    uploadDir: raw.UPLOAD_DIR,
  };

  if (env === process.env) {
    cachedConfig = cfg;
  }
  return cfg;
}
