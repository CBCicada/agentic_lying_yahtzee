import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import rateLimit from 'express-rate-limit';
import { Server } from 'socket.io';
import { mountMcpRoute } from './api/mcp';
import { mountApiRoutes } from './api/routes';
import { GameRuleError, type EngineDeps } from './game';
import { GameManager } from './manager';
import { registerSpectatorSocket } from './socket';
import type { AppServer } from './socket/types';

const { env } = process;
const currentDir = path.dirname(fileURLToPath(import.meta.url));

export interface ServerBundle {
  app: Express;
  server: HttpServer;
  io: AppServer;
  manager: GameManager;
}

export interface ServerOptions {
  dbPath?: string;
  gmSecret?: string;
  spectatorKey?: string;
  enableTimer?: boolean;
  deps?: EngineDeps;
}

export function createServer(options: ServerOptions = {}): ServerBundle {
  const app = express();
  const server = createHttpServer(app);

  if (env.NODE_ENV === 'production') app.set('trust proxy', 1);

  const corsOrigin = env.CORS_ORIGIN || true;
  app.use((req, res, next) => {
    const origin = req.header('origin');
    if (origin && (corsOrigin === true || corsOrigin === origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-GM-Token, X-GM-Actor, X-Spectator-Key');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '256kb' }));

  const io: AppServer = new Server(server, { cors: { origin: corsOrigin } });

  const manager = new GameManager({
    dbPath: options.dbPath ?? env.DB_PATH ?? '/data/yahtzee.sqlite',
    gmSecret: options.gmSecret ?? env.GM_SECRET ?? 'yahtzee-gm-secret',
    spectatorKey: options.spectatorKey ?? env.SPECTATOR_KEY,
    enableTimer: options.enableTimer,
    maxActiveGames: env.MAX_ACTIVE_GAMES ? Number(env.MAX_ACTIVE_GAMES) : undefined,
    deps: options.deps,
  });

  app.get('/healthz', (_req, res) => {
    res.status(200).json({ status: 'ok', activeGames: manager.activeGameCount(), maxActiveGames: manager.maxActiveGames });
  });

  mountApiRoutes(app, manager);
  mountMcpRoute(app, manager);
  registerSpectatorSocket(io, manager);

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (err instanceof GameRuleError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    if (err instanceof SyntaxError) {
      res.status(400).json({ error: 'The request body is not valid JSON.' });
      return;
    }
    console.error('[server] unhandled error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  if (env.NODE_ENV === 'production') {
    const clientDist = env.CLIENT_DIST || path.join(currentDir, '..', '..', 'client', 'dist');
    const staticLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 2000, standardHeaders: 'draft-8', legacyHeaders: false });
    app.use(staticLimiter, express.static(clientDist));
    app.get(/^(?!\/api\/|\/mcp|\/socket\.io|\/skill\.md|\/openapi\.json|\/healthz).*/, staticLimiter, (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  return { app, server, io, manager };
}
