import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import {
  DEFAULT_GAME_CONFIG,
  MAX_MOVE_DELAY_MS,
  type ActionResponse,
  type AgentAction,
  type GameConfig,
  type GameEvent,
  type GameState,
  type GameStateResponse,
  type GameSummary,
  type GameView,
  type JoinResponse,
  type TournamentJoinResponse,
  type TournamentState,
  type TournamentSummary,
  type TournamentWaitResponse,
  type Viewer,
} from '@yahtzee/shared';
import { BRIEFING } from './briefing';
import { asRecord } from './input';
import { ArenaDatabase, type AgentRecord, type GmAuditEntry } from './db/sqlite';
import {
  GameEngine,
  GameRuleError,
  buildYou,
  createGameState,
  redactEvent,
  systemDeps,
  toGameSummary,
  toGameView,
  type EngineDeps,
} from './game';
import {
  MAX_ENTRANTS,
  MIN_ENTRANTS,
  addEntrant,
  createTournamentState,
  decideMatch,
  pendingMatches,
  recordResult,
  startTournament,
  toTournamentSummary,
} from './tournament';

export const DEFAULT_MAX_ACTIVE_GAMES = 12;
const MAX_WAIT_MS = 60_000;
const TICK_MS = 250;

export interface ManagerOptions {
  dbPath: string;
  gmSecret: string;
  /** When set, the god view (real dice, thoughts) needs this key; otherwise it is open to every spectator. */
  spectatorKey?: string;
  enableTimer?: boolean;
  maxActiveGames?: number;
  deps?: EngineDeps;
}

export type AuthedAgent = AgentRecord & { token: string };

export type ManagerUpdate =
  /** `revealed`: the game just finished, so every hidden part of its trace became public. */
  | { kind: 'game'; game: GameState; events: GameEvent[]; revealed: boolean }
  | { kind: 'tournament'; tournament: TournamentState };

export interface WaitOptions {
  viewer: Viewer;
  playerId?: string;
  sinceSeq?: number;
  timeoutMs: number;
  anyEvent: boolean;
  /** Hold until the other seat talks, even while the decision is the caller's own. */
  forReply?: boolean;
}

const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest();

const secretsMatch = (given: string | undefined, expected: string): boolean => (
  given !== undefined && timingSafeEqual(sha256(given), sha256(expected))
);

const newId = (prefix: string): string => `${prefix}_${randomBytes(4).toString('hex')}`;

const clampInt = (value: unknown, fallback: number, min: number, max: number): number => (
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback
);

const cleanName = (value: unknown, what: string, fallback?: string): string => {
  const name = typeof value === 'string' ? value.trim().slice(0, 60) : '';
  if (name.length > 0) return name;
  if (fallback !== undefined) return fallback;
  throw new GameRuleError(`"${what}" is required.`);
};

const optionalText = (value: unknown, max: number): string | undefined => {
  const text = typeof value === 'string' ? value.trim().slice(0, max) : '';
  return text.length > 0 ? text : undefined;
};

function normalizeConfig(input: unknown, forced: Partial<GameConfig> = {}): GameConfig {
  const base = DEFAULT_GAME_CONFIG;
  const patch = asRecord(input);
  return {
    turnTimeoutMs: clampInt(patch.turnTimeoutMs, base.turnTimeoutMs, 1_000, 3_600_000),
    moveDelayMs: clampInt(patch.moveDelayMs, 0, 0, MAX_MOVE_DELAY_MS),
    forfeitAfterTimeouts: clampInt(patch.forfeitAfterTimeouts, base.forfeitAfterTimeouts, 0, 20),
    autoStart: typeof patch.autoStart === 'boolean' ? patch.autoStart : base.autoStart,
    ...forced,
  };
}

const isAgentAction = (value: unknown): value is AgentAction => (
  value !== null && typeof value === 'object' && 'type' in value && typeof value.type === 'string'
);

/** Owns every table and tournament: identities, persistence, timers, and change notification. */
export class GameManager {
  readonly db: ArenaDatabase;
  readonly maxActiveGames: number;
  private readonly gmSecret: string;
  private readonly spectatorKey: string | undefined;
  private readonly deps: EngineDeps;
  private readonly games = new Map<string, GameEngine>();
  private readonly pendingMoves = new Map<string, (reason: string) => void>();
  private readonly tournaments = new Map<string, TournamentState>();
  private readonly listeners = new Set<(update: ManagerUpdate) => void>();
  private readonly timer: NodeJS.Timeout | undefined;

  constructor(options: ManagerOptions) {
    this.db = new ArenaDatabase(options.dbPath);
    this.gmSecret = options.gmSecret;
    this.spectatorKey = options.spectatorKey || undefined;
    this.maxActiveGames = options.maxActiveGames ?? DEFAULT_MAX_ACTIVE_GAMES;
    this.deps = options.deps ?? systemDeps;

    const now = this.deps.now();
    for (const state of this.db.loadGames()) {
      // The clock kept running while the server was down; give the awaited agent a fresh deadline.
      if (state.status === 'active') state.turnDeadlineAt = new Date(now + state.config.turnTimeoutMs).toISOString();
      this.games.set(state.gameId, new GameEngine(state, this.deps));
    }
    for (const tournament of this.db.loadTournaments()) this.tournaments.set(tournament.tournamentId, tournament);

    if (options.enableTimer !== false) {
      this.timer = setInterval(() => this.tick(), TICK_MS);
      this.timer.unref();
    }
  }

  close(): void {
    clearInterval(this.timer);
    for (const cancel of this.pendingMoves.values()) cancel('The server is shutting down.');
    this.pendingMoves.clear();
    this.listeners.clear();
    this.db.close();
  }

  subscribe(listener: (update: ManagerUpdate) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Applies the timeout policy to every table whose decision deadline has passed. */
  tick(): void {
    const now = this.deps.now();
    for (const engine of this.games.values()) {
      const { status, turnDeadlineAt } = engine.state;
      if (status === 'active' && turnDeadlineAt !== null && Date.parse(turnDeadlineAt) <= now && !this.pendingMoves.has(engine.state.gameId)) {
        this.mutate(engine, (e) => e.timeout());
      }
    }
  }

  // ---- identity and access ----

  verifyGmToken(token: string | undefined): boolean {
    return secretsMatch(token, this.gmSecret);
  }

  get spectatorKeyRequired(): boolean {
    return this.spectatorKey !== undefined;
  }

  isGod(spectatorKey: string | undefined): boolean {
    return this.spectatorKey === undefined || secretsMatch(spectatorKey, this.spectatorKey);
  }

  authenticate(token: string | undefined): AuthedAgent | undefined {
    if (!token) return undefined;
    const agent = this.db.findAgentByTokenHash(sha256(token).toString('hex'));
    return agent ? { ...agent, token } : undefined;
  }

  /** A seated agent always gets its own view, whatever key it presents. */
  viewerFor(game: GameState, agent: AgentRecord | undefined, spectatorKey: string | undefined): Viewer {
    if (agent && game.players.some((p) => p.id === agent.agentId)) return agent.agentId;
    return this.isGod(spectatorKey) ? 'god' : 'public';
  }

  private enroll(body: Record<string, unknown>, existing: AuthedAgent | undefined): AuthedAgent {
    if (existing) return existing;
    const model = optionalText(body.model, 80);
    const agent: AgentRecord = { agentId: newId('ag'), name: cleanName(body.name, 'name'), ...(model ? { model } : {}) };
    const token = `yz_${randomBytes(24).toString('base64url')}`;
    this.db.insertAgent(agent, sha256(token).toString('hex'));
    return { ...agent, token };
  }

  // ---- reads ----

  getGameOrThrow(gameId: string): GameState {
    return this.engineOrThrow(gameId).state;
  }

  listGameSummaries(): GameSummary[] {
    const live = (s: GameState): number => (s.status === 'finished' ? 1 : 0);
    return [...this.games.values()]
      .map((e) => e.state)
      .filter((s) => s.status !== 'archived')
      .sort((a, b) => live(a) - live(b) || b.createdAt.localeCompare(a.createdAt))
      .slice(0, 200)
      .map(toGameSummary);
  }

  /** Open tables created by hand. Tournament matches do not use these slots. */
  activeGameCount(): number {
    let count = 0;
    for (const { state } of this.games.values()) {
      if (!state.tournament && state.status !== 'finished' && state.status !== 'archived') count += 1;
    }
    return count;
  }

  stateResponse(game: GameState, viewer: Viewer): GameStateResponse {
    const you = viewer === 'god' || viewer === 'public' ? undefined : buildYou(game, viewer);
    return { game: toGameView(game, viewer), ...(you ? { you } : {}) };
  }

  redact(game: GameState, events: readonly GameEvent[], viewer: Viewer): GameEvent[] {
    const visible: GameEvent[] = [];
    for (const event of events) {
      const redacted = redactEvent(game, event, viewer);
      if (redacted) visible.push(redacted);
    }
    return visible;
  }

  history(game: GameState, viewer: Viewer, fromSeq = 0, limit = 5000): GameEvent[] {
    return this.redact(game, this.db.getEvents(game.gameId, fromSeq, limit), viewer);
  }

  async waitForUpdate(gameId: string, options: WaitOptions): Promise<GameStateResponse> {
    const engine = this.engineOrThrow(gameId);
    const game = engine.state;
    const { playerId } = options;
    const sinceSeq = options.sinceSeq ?? game.seq;
    const awaitedAtCall = game.awaitingPlayerId;
    await this.waitUntil(() => (
      game.status === 'finished'
      || game.status === 'archived'
      // Table talk reaches the other seat at once, whoever holds the cup.
      || game.chat.some((m) => m.seq > sinceSeq && m.playerId !== playerId)
      || (options.forReply
        ? game.awaitingPlayerId !== awaitedAtCall
        : (playerId !== undefined && game.status === 'active' && game.awaitingPlayerId === playerId)
          || ((options.anyEvent || playerId === undefined) && game.seq > sinceSeq))
    ), options.timeoutMs);
    return this.stateResponse(game, options.viewer);
  }

  // ---- agent operations ----

  joinGame(gameId: string, body: Record<string, unknown>, existing: AuthedAgent | undefined): JoinResponse {
    const engine = this.engineOrThrow(gameId);
    if (engine.state.tournament) {
      throw new GameRuleError('Tournament tables are seated by the tournament; join the tournament instead.', 403);
    }
    if (engine.state.status !== 'lobby' || engine.state.players.length >= 2) {
      throw new GameRuleError('This table is not open for joining.', 409);
    }
    const agent = this.enroll(body, existing);
    const strategyNote = optionalText(body.strategyNote, 280);
    this.mutate(engine, (e) => e.addPlayer({
      id: agent.agentId,
      name: agent.name,
      ...(agent.model ? { model: agent.model } : {}),
      ...(strategyNote ? { strategyNote } : {}),
    }));
    return {
      token: agent.token,
      agentId: agent.agentId,
      playerId: agent.agentId,
      gameId,
      game: toGameView(engine.state, agent.agentId),
      briefing: BRIEFING,
    };
  }

  submitAction(gameId: string, agent: AgentRecord, action: unknown): ActionResponse | Promise<ActionResponse> {
    const engine = this.engineOrThrow(gameId);
    const { status, awaitingPlayerId, turnDeadlineAt, config } = engine.state;
    const delay = config.moveDelayMs ?? 0;
    if (delay === 0 || status !== 'active' || awaitingPlayerId !== agent.agentId || !isAgentAction(action)) {
      return this.applyAction(engine, agent.agentId, action);
    }
    if (this.pendingMoves.has(gameId)) throw new GameRuleError('A move is already queued for this decision.', 409);
    const receivedAt = this.deps.now();
    if (turnDeadlineAt !== null && receivedAt >= Date.parse(turnDeadlineAt)) {
      throw new GameRuleError('The decision deadline has passed.', 409);
    }

    // Reserve the decision at receipt; server pacing must not cost the player a timeout.
    const { promise, resolve, reject } = Promise.withResolvers<ActionResponse>();
    const timer = setTimeout(() => {
      this.pendingMoves.delete(gameId);
      try {
        resolve(this.applyAction(engine, agent.agentId, action, receivedAt));
      } catch (error) {
        reject(error);
      }
    }, delay);
    this.pendingMoves.set(gameId, (reason) => {
      clearTimeout(timer);
      reject(new GameRuleError(reason, 409));
    });
    return promise;
  }

  private applyAction(engine: GameEngine, playerId: string, action: unknown, receivedAt?: number): ActionResponse {
    let events: GameEvent[];
    try {
      if (!isAgentAction(action)) throw new GameRuleError('The body must be a JSON object with a string "type".');
      events = this.mutate(engine, (e) => e.act(playerId, action, receivedAt));
    } catch (err) {
      // Illegal attempts are part of the agent's trace.
      if (err instanceof GameRuleError && engine.player(playerId)) {
        this.mutate(engine, (e) => e.reject(playerId, action, err.message));
      }
      throw err;
    }
    const you = buildYou(engine.state, playerId);
    if (!you) throw new GameRuleError('You are not seated at this table.', 403);
    return {
      ok: true,
      game: toGameView(engine.state, playerId),
      you,
      events: this.redact(engine.state, events, playerId),
    };
  }

  /** Returns the table's sequence number after the message: pass it as `sinceSeq` to wait for the answer. */
  chat(gameId: string, agent: AgentRecord, message: unknown): number {
    const engine = this.engineOrThrow(gameId);
    this.mutate(engine, (e) => e.chat(agent.agentId, message));
    return engine.state.seq;
  }

  think(gameId: string, agent: AgentRecord, thought: unknown): void {
    this.mutate(this.engineOrThrow(gameId), (e) => e.think(agent.agentId, thought));
  }

  // ---- Game Master: tables ----

  gmCreateGame(actor: string, body: Record<string, unknown>): GameView {
    if (this.activeGameCount() >= this.maxActiveGames) {
      throw new GameRuleError(`All ${this.maxActiveGames} table slots are in use; end or wait for a game first.`, 409);
    }
    const gameId = newId('g');
    const state = createGameState(gameId, cleanName(body.name, 'name', `Table ${gameId.slice(2, 6)}`), normalizeConfig(body.config), this.deps.now());
    const engine = new GameEngine(state, this.deps);
    this.games.set(gameId, engine);
    this.mutate(engine, (e) => e.created(actor));
    this.db.audit(actor, 'create_game', gameId, state.name);
    return toGameView(state, 'god');
  }

  gmStartGame(gameId: string, actor: string): GameView {
    return this.gmMutate(gameId, actor, 'start_game', (e) => e.start());
  }

  gmPauseGame(gameId: string, actor: string, reason?: unknown): GameView {
    const why = optionalText(reason, 200);
    return this.gmMutate(gameId, actor, 'pause_game', (e) => e.pause(why), why);
  }

  gmResumeGame(gameId: string, actor: string): GameView {
    return this.gmMutate(gameId, actor, 'resume_game', (e) => e.resume());
  }

  gmEndGame(gameId: string, actor: string, reason?: unknown): GameView {
    const why = optionalText(reason, 200);
    return this.gmMutate(gameId, actor, 'end_game', (e) => e.end(why), why);
  }

  gmArchiveGame(gameId: string, actor: string): GameView {
    return this.gmMutate(gameId, actor, 'archive_game', (e) => e.archive());
  }

  gmBroadcast(gameId: string, actor: string, message: unknown): void {
    this.gmMutate(gameId, actor, 'broadcast', (e) => e.broadcast(actor, message));
  }

  listAudit(limit: number): GmAuditEntry[] {
    return this.db.listAudit(clampInt(limit, 100, 1, 1000));
  }

  // ---- tournaments ----

  getTournamentOrThrow(tournamentId: string): TournamentState {
    const tournament = this.tournaments.get(tournamentId);
    if (!tournament) throw new GameRuleError(`Tournament ${tournamentId} not found.`, 404);
    return tournament;
  }

  listTournamentSummaries(): TournamentSummary[] {
    return [...this.tournaments.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100)
      .map(toTournamentSummary);
  }

  gmCreateTournament(actor: string, body: Record<string, unknown>): TournamentState {
    const format = body.format ?? 'round_robin';
    if (format !== 'round_robin' && format !== 'single_elimination') {
      throw new GameRuleError('"format" must be round_robin or single_elimination.');
    }
    const tournamentId = newId('t');
    const tournament = createTournamentState(
      tournamentId,
      cleanName(body.name, 'name', `Tournament ${tournamentId.slice(2, 6)}`),
      format,
      clampInt(body.maxEntrants, 8, MIN_ENTRANTS, MAX_ENTRANTS),
      normalizeConfig(body.config, { autoStart: true }),
      this.deps.now(),
    );
    this.tournaments.set(tournamentId, tournament);
    this.saveTournament(tournament);
    this.db.audit(actor, 'create_tournament', tournamentId, `${tournament.name} (${format})`);
    return tournament;
  }

  joinTournament(tournamentId: string, body: Record<string, unknown>, existing: AuthedAgent | undefined): TournamentJoinResponse {
    const tournament = this.getTournamentOrThrow(tournamentId);
    if (tournament.status !== 'registration' || tournament.entrants.length >= tournament.maxEntrants) {
      throw new GameRuleError('This tournament is not open for registration.', 409);
    }
    const agent = this.enroll(body, existing);
    addEntrant(tournament, agent);
    this.saveTournament(tournament);
    return { token: agent.token, agentId: agent.agentId, tournament, briefing: BRIEFING };
  }

  gmStartTournament(tournamentId: string, actor: string): TournamentState {
    const tournament = this.getTournamentOrThrow(tournamentId);
    startTournament(tournament, this.deps.now());
    this.db.audit(actor, 'start_tournament', tournamentId);
    this.launchMatches(tournament);
    this.saveTournament(tournament);
    return tournament;
  }

  gmCancelTournament(tournamentId: string, actor: string): TournamentState {
    const tournament = this.getTournamentOrThrow(tournamentId);
    if (tournament.status !== 'registration' && tournament.status !== 'active') {
      throw new GameRuleError('This tournament is already over.', 409);
    }
    tournament.status = 'cancelled';
    tournament.finishedAt = new Date(this.deps.now()).toISOString();
    for (const match of tournament.rounds.flat()) {
      const engine = match.status === 'active' && match.gameId ? this.games.get(match.gameId) : undefined;
      if (engine && engine.state.status !== 'finished') this.mutate(engine, (e) => e.end('tournament cancelled'));
    }
    this.db.audit(actor, 'cancel_tournament', tournamentId);
    this.saveTournament(tournament);
    return tournament;
  }

  async waitForMatch(tournamentId: string, agentId: string, timeoutMs: number): Promise<TournamentWaitResponse> {
    const tournament = this.getTournamentOrThrow(tournamentId);
    const entrant = tournament.entrants.find((e) => e.agentId === agentId);
    if (!entrant) throw new GameRuleError('You are not entered in this tournament.', 403);
    const mine = (): TournamentWaitResponse['you'] => {
      const matches = tournament.rounds.flat().filter((m) => m.a === agentId || m.b === agentId);
      const over = tournament.status === 'finished' || tournament.status === 'cancelled';
      return {
        agentId,
        activeGameId: over ? null : matches.find((m) => m.status === 'active')?.gameId ?? null,
        eliminated: entrant.eliminated,
        done: over || (tournament.status === 'active' && !matches.some((m) => m.status === 'active' || m.status === 'pending')),
      };
    };
    await this.waitUntil(() => {
      const you = mine();
      return you.activeGameId !== null || you.done;
    }, timeoutMs);
    return { tournament, you: mine() };
  }

  /** Opens a table for every ready match of the round in play and seats both agents. */
  private launchMatches(tournament: TournamentState): void {
    const nameOf = (agentId: string): string => tournament.entrants.find((e) => e.agentId === agentId)?.name ?? agentId;
    for (const match of pendingMatches(tournament)) {
      const seats = [match.a, match.b].flatMap((agentId) => {
        const entrant = tournament.entrants.find((e) => e.agentId === agentId);
        return entrant ? [{ id: entrant.agentId, name: entrant.name, ...(entrant.model ? { model: entrant.model } : {}) }] : [];
      });
      const gameId = newId('g');
      const label = `${tournament.name} · round ${match.round + 1}`;
      const state = createGameState(
        gameId,
        `${seats.map((s) => nameOf(s.id)).join(' vs ')} (${label})`,
        tournament.config,
        this.deps.now(),
        { tournamentId: tournament.tournamentId, matchId: match.matchId, label },
      );
      const engine = new GameEngine(state, this.deps);
      this.games.set(gameId, engine);
      match.gameId = gameId;
      match.status = 'active';
      this.mutate(engine, (e) => {
        e.created(tournament.name);
        for (const seat of seats) e.addPlayer(seat);
      });
    }
  }

  private onMatchFinished(game: GameState): void {
    const ref = game.tournament;
    const tournament = ref ? this.tournaments.get(ref.tournamentId) : undefined;
    if (!ref || !tournament || tournament.status !== 'active') return;
    const outcome = decideMatch(tournament.format, game, () => randomInt(2) === 0);
    recordResult(tournament, ref.matchId, outcome, this.deps.now());
    this.launchMatches(tournament);
    this.saveTournament(tournament);
  }

  private saveTournament(tournament: TournamentState): void {
    this.db.saveTournament(tournament);
    this.publish({ kind: 'tournament', tournament });
  }

  // ---- plumbing ----

  private engineOrThrow(gameId: string): GameEngine {
    const engine = this.games.get(gameId);
    if (!engine) throw new GameRuleError(`Game ${gameId} not found.`, 404);
    return engine;
  }

  private gmMutate(
    gameId: string,
    actor: string,
    action: string,
    fn: (engine: GameEngine) => void,
    detail?: string,
  ): GameView {
    const engine = this.engineOrThrow(gameId);
    this.mutate(engine, fn);
    this.db.audit(actor, action, gameId, detail);
    return toGameView(engine.state, 'god');
  }

  /** Runs one engine mutation, then persists and announces it. Returns the events it produced. */
  private mutate(engine: GameEngine, fn: (engine: GameEngine) => void): GameEvent[] {
    const game = engine.state;
    const wasFinished = game.status === 'finished';
    fn(engine);
    if (game.status !== 'active') {
      const cancel = this.pendingMoves.get(game.gameId);
      if (cancel) {
        this.pendingMoves.delete(game.gameId);
        cancel(`The game is ${game.status}; the queued move was cancelled.`);
      }
    }
    const events = engine.drain();
    this.db.saveGame(game, events);
    const revealed = !wasFinished && game.status === 'finished';
    this.publish({ kind: 'game', game, events, revealed });
    if (revealed) this.onMatchFinished(game);
    return events;
  }

  private publish(update: ManagerUpdate): void {
    for (const listener of [...this.listeners]) listener(update);
  }

  private waitUntil(ready: () => boolean, timeoutMs: number): Promise<void> {
    const budget = clampInt(timeoutMs, 20_000, 0, MAX_WAIT_MS);
    if (budget === 0 || ready()) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    const finish = (): void => {
      clearTimeout(timer);
      this.listeners.delete(listener);
      resolve();
    };
    const listener = (): void => {
      if (ready()) finish();
    };
    const timer = setTimeout(finish, budget);
    this.listeners.add(listener);
    return promise;
  }
}
