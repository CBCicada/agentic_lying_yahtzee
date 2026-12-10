import type { Express, NextFunction, Request, Response } from 'express';
import type { GameState, GamesListResponse, SpectatorAccess } from '@yahtzee/shared';
import { GameRuleError } from '../game';
import { asRecord } from '../input';
import type { AuthedAgent, GameManager } from '../manager';
import { renderAgentMarkdown } from './agentDoc';
import { buildOpenApiSpec } from './openapi';
import { renderSkillMarkdown } from './skillDoc';

export const extractBearer = (req: Request): string | undefined => {
  const match = req.header('authorization')?.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : undefined;
};

export const extractGmToken = (req: Request): string | undefined => req.header('x-gm-token')?.trim() || extractBearer(req);

export const extractGmActor = (req: Request): string => req.header('x-gm-actor')?.trim().slice(0, 60) || 'Game Master';

export const requestBaseUrl = (req: Request): string => {
  const proto = req.header('x-forwarded-proto') || req.protocol || 'http';
  const host = req.header('x-forwarded-host') || req.get('host') || 'localhost:8080';
  return `${proto}://${host}`;
};

const spectatorKeyOf = (req: Request): string | undefined => (
  req.header('x-spectator-key')?.trim() || (typeof req.query.key === 'string' ? req.query.key : undefined)
);

const queryInt = (value: unknown): number | undefined => {
  const n = typeof value === 'string' && value !== '' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

const wrap = (fn: (req: Request, res: Response) => Promise<void> | void) => (
  (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve().then(() => fn(req, res)).catch(next);
  }
);

export const mountApiRoutes = (app: Express, manager: GameManager): void => {
  const requireAgent = (req: Request): AuthedAgent => {
    const agent = manager.authenticate(extractBearer(req));
    if (!agent) throw new GameRuleError('A valid agent token is required (Authorization: Bearer <token>).', 401);
    return agent;
  };

  const viewerOf = (req: Request, game: GameState) => (
    manager.viewerFor(game, manager.authenticate(extractBearer(req) ?? (typeof req.query.token === 'string' ? req.query.token : undefined)), spectatorKeyOf(req))
  );

  // ---- discovery docs for agents ----
  app.get(['/agent.md', '/agents.md'], (req, res) => {
    res.type('text/markdown; charset=utf-8').send(renderAgentMarkdown(requestBaseUrl(req)));
  });

  app.get('/skill.md', (req, res) => {
    res.type('text/markdown; charset=utf-8').send(renderSkillMarkdown(requestBaseUrl(req)));
  });

  app.get('/openapi.json', (req, res) => {
    res.json(buildOpenApiSpec(requestBaseUrl(req)));
  });

  // ---- tables ----
  app.get('/api/v1/games', (_req, res) => {
    const body: GamesListResponse = {
      activeGames: manager.activeGameCount(),
      maxActiveGames: manager.maxActiveGames,
      spectatorKeyRequired: manager.spectatorKeyRequired,
      games: manager.listGameSummaries(),
    };
    res.json(body);
  });

  app.get('/api/v1/spectator/access', (req, res) => {
    const body: SpectatorAccess = { god: manager.isGod(spectatorKeyOf(req)), keyRequired: manager.spectatorKeyRequired };
    res.json(body);
  });

  app.get('/api/v1/games/:id/state', wrap((req, res) => {
    const game = manager.getGameOrThrow(String(req.params.id));
    res.json(manager.stateResponse(game, viewerOf(req, game)));
  }));

  app.post('/api/v1/games/:id/join', wrap((req, res) => {
    res.status(201).json(manager.joinGame(String(req.params.id), asRecord(req.body), manager.authenticate(extractBearer(req))));
  }));

  app.get('/api/v1/games/:id/wait', wrap(async (req, res) => {
    const gameId = String(req.params.id);
    const game = manager.getGameOrThrow(gameId);
    const viewer = viewerOf(req, game);
    const sinceSeq = queryInt(req.query.sinceSeq);
    res.json(await manager.waitForUpdate(gameId, {
      viewer,
      ...(viewer !== 'god' && viewer !== 'public' ? { playerId: viewer } : {}),
      ...(sinceSeq !== undefined ? { sinceSeq } : {}),
      timeoutMs: queryInt(req.query.timeoutMs) ?? 20_000,
      anyEvent: req.query.anyEvent === '1' || req.query.anyEvent === 'true',
      forReply: req.query.forReply === '1' || req.query.forReply === 'true',
    }));
  }));

  app.get('/api/v1/games/:id/events', wrap((req, res) => {
    const game = manager.getGameOrThrow(String(req.params.id));
    const viewer = viewerOf(req, game);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const send = (eventName: string, data: unknown): void => {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    send('state', manager.stateResponse(game, viewer));

    const unsubscribe = manager.subscribe((update) => {
      if (update.kind !== 'game' || update.game !== game) return;
      for (const event of manager.redact(game, update.events, viewer)) send('event', event);
      send('state', manager.stateResponse(game, viewer));
    });
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15_000);
    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
      res.end();
    });
  }));

  app.post('/api/v1/games/:id/actions', wrap(async (req, res) => {
    res.json(await manager.submitAction(String(req.params.id), requireAgent(req), req.body));
  }));

  app.post('/api/v1/games/:id/chat', wrap((req, res) => {
    const seq = manager.chat(String(req.params.id), requireAgent(req), asRecord(req.body).message);
    res.status(201).json({ ok: true, seq });
  }));

  app.post('/api/v1/games/:id/thoughts', wrap((req, res) => {
    manager.think(String(req.params.id), requireAgent(req), asRecord(req.body).thought);
    res.status(201).json({ ok: true });
  }));

  app.get('/api/v1/games/:id/history', wrap((req, res) => {
    const game = manager.getGameOrThrow(String(req.params.id));
    const events = manager.history(game, viewerOf(req, game), queryInt(req.query.fromSeq) ?? 0, queryInt(req.query.limit) ?? 5000);
    res.json({ gameId: game.gameId, events });
  }));

  // ---- tournaments ----
  app.get('/api/v1/tournaments', (_req, res) => {
    res.json({ tournaments: manager.listTournamentSummaries() });
  });

  app.get('/api/v1/tournaments/:id', wrap((req, res) => {
    res.json({ tournament: manager.getTournamentOrThrow(String(req.params.id)) });
  }));

  app.post('/api/v1/tournaments/:id/join', wrap((req, res) => {
    res.status(201).json(manager.joinTournament(String(req.params.id), asRecord(req.body), manager.authenticate(extractBearer(req))));
  }));

  app.get('/api/v1/tournaments/:id/wait', wrap(async (req, res) => {
    const agent = requireAgent(req);
    res.json(await manager.waitForMatch(String(req.params.id), agent.agentId, queryInt(req.query.timeoutMs) ?? 20_000));
  }));

  // ---- Game Master (humans in the UI and trusted agents) ----
  const requireGm = (req: Request, _res: Response, next: NextFunction): void => {
    next(manager.verifyGmToken(extractGmToken(req))
      ? undefined
      : new GameRuleError('A valid Game Master token is required (X-GM-Token).', 401));
  };

  app.post('/api/v1/gm/auth/verify', requireGm, (req, res) => {
    res.json({ ok: true, gmActor: extractGmActor(req) });
  });

  app.post('/api/v1/gm/games', requireGm, wrap((req, res) => {
    res.status(201).json({ game: manager.gmCreateGame(extractGmActor(req), asRecord(req.body)) });
  }));

  app.post('/api/v1/gm/games/:id/start', requireGm, wrap((req, res) => {
    res.json({ game: manager.gmStartGame(String(req.params.id), extractGmActor(req)) });
  }));

  app.post('/api/v1/gm/games/:id/pause', requireGm, wrap((req, res) => {
    res.json({ game: manager.gmPauseGame(String(req.params.id), extractGmActor(req), asRecord(req.body).reason) });
  }));

  app.post('/api/v1/gm/games/:id/resume', requireGm, wrap((req, res) => {
    res.json({ game: manager.gmResumeGame(String(req.params.id), extractGmActor(req)) });
  }));

  app.post('/api/v1/gm/games/:id/end', requireGm, wrap((req, res) => {
    res.json({ game: manager.gmEndGame(String(req.params.id), extractGmActor(req), asRecord(req.body).reason) });
  }));

  app.post('/api/v1/gm/games/:id/archive', requireGm, wrap((req, res) => {
    res.json({ game: manager.gmArchiveGame(String(req.params.id), extractGmActor(req)) });
  }));

  app.post('/api/v1/gm/games/:id/broadcast', requireGm, wrap((req, res) => {
    manager.gmBroadcast(String(req.params.id), extractGmActor(req), asRecord(req.body).message);
    res.status(201).json({ ok: true });
  }));

  app.post('/api/v1/gm/tournaments', requireGm, wrap((req, res) => {
    res.status(201).json({ tournament: manager.gmCreateTournament(extractGmActor(req), asRecord(req.body)) });
  }));

  app.post('/api/v1/gm/tournaments/:id/start', requireGm, wrap((req, res) => {
    res.json({ tournament: manager.gmStartTournament(String(req.params.id), extractGmActor(req)) });
  }));

  app.post('/api/v1/gm/tournaments/:id/cancel', requireGm, wrap((req, res) => {
    res.json({ tournament: manager.gmCancelTournament(String(req.params.id), extractGmActor(req)) });
  }));

  app.get('/api/v1/gm/audit', requireGm, wrap((req, res) => {
    res.json({ entries: manager.listAudit(queryInt(req.query.limit) ?? 100) });
  }));
};
