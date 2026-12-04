import 'dotenv/config';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import { type AppConfig, loadConfig } from './server/config';
import { ChatRepository } from './server/db/repository';
import { ObservabilityTracker } from './server/observability/logger';
import { DistributedBus } from './server/redis/distributedBus';
import { createApiRouter } from './server/routes/api';
import { attachSocketHandlers } from './server/socket/handler';

export interface CloudChatServerInstance {
  app: express.Express;
  httpServer: http.Server;
  io: SocketIOServer;
  repo: ChatRepository;
  bus: DistributedBus;
  tracker: ObservabilityTracker;
  config: AppConfig;
  shutdown: () => Promise<void>;
}

export async function createCloudChatServer(
  overrides: Partial<AppConfig> = {},
): Promise<CloudChatServerInstance> {
  const baseConfig = loadConfig();
  const config: AppConfig = { ...baseConfig, ...overrides };

  const tracker = new ObservabilityTracker(
    config.instanceId,
    config.cloudMonitoringProjectId,
  );
  const repo = new ChatRepository(
    { mongodbUri: config.mongodbUri, dbPath: config.dbPath },
    tracker,
  );

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: true,
      credentials: true,
    },
    pingInterval: 20000,
    pingTimeout: 10000,
  });

  const bus = new DistributedBus(config.redisUrl, tracker);
  await Promise.all([repo.init(), bus.initialize(io)]);

  attachSocketHandlers({ io, config, repo, bus, tracker });

  const apiRouter = createApiRouter({ config, repo, bus, tracker, io });
  app.use(apiRouter);

  // Mount Vite middleware in development or static dist in production (skip in automated tests)
  if (config.nodeEnv !== 'test') {
    if (config.nodeEnv === 'production') {
      const distDir = path.resolve(process.cwd(), 'dist');
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    } else {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
        configLoader: 'native',
        cacheDir: path.join(os.tmpdir(), `cloudchat-vite-cache-${process.getuid?.() ?? 'user'}`),
      });
      app.use(vite.middlewares);
    }
  }

  // Centralized error handler
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    tracker.log('error', 'http.unhandled_error', err.message);
    res.status(500).json({ error: 'Internal server error' });
  });

  const shutdown = async () => {
    tracker.log('info', 'server.shutdown', 'Initiating graceful shutdown');
    await new Promise<void>((resolve) => {
      io.close(() => resolve());
    });
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
    await bus.shutdown();
    await repo.close();
  };

  return { app, httpServer, io, repo, bus, tracker, config, shutdown };
}

// Start server directly when executed as entrypoint
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.js'));

if (isDirectRun) {
  const instance = await createCloudChatServer();
  instance.httpServer.listen(instance.config.port, '0.0.0.0', () => {
    instance.tracker.log(
      'info',
      'server.listening',
      `CloudChat listening on http://0.0.0.0:${instance.config.port}`,
    );
  });

  const onSignal = async (signal: string) => {
    instance.tracker.log('info', 'server.signal', `Received ${signal}`);
    await instance.shutdown();
    process.exit(0);
  };

  process.on('SIGTERM', () => void onSignal('SIGTERM'));
  process.on('SIGINT', () => void onSignal('SIGINT'));
}
