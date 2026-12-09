import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { GameEvent, GameState, TournamentState } from '@yahtzee/shared';

export interface AgentRecord {
  agentId: string;
  name: string;
  model?: string;
}

export interface GmAuditEntry {
  id: number;
  ts: string;
  actor: string;
  action: string;
  target: string | null;
  detail: string | null;
}

/** SQLite persistence: agent identities, table snapshots, the event trace, tournaments, GM audit. */
export class ArenaDatabase {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agents (
        agent_id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        model TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS games (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        state TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        game_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event TEXT NOT NULL,
        PRIMARY KEY (game_id, seq)
      );
      CREATE TABLE IF NOT EXISTS tournaments (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        state TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gm_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT,
        detail TEXT
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  insertAgent(agent: AgentRecord, tokenHash: string): void {
    this.db
      .prepare('INSERT INTO agents (agent_id, token_hash, name, model, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(agent.agentId, tokenHash, agent.name, agent.model ?? null, new Date().toISOString());
  }

  findAgentByTokenHash(tokenHash: string): AgentRecord | undefined {
    const row = this.db.prepare('SELECT agent_id, name, model FROM agents WHERE token_hash = ?').get(tokenHash);
    if (!row) return undefined;
    return {
      agentId: String(row.agent_id),
      name: String(row.name),
      ...(typeof row.model === 'string' ? { model: row.model } : {}),
    };
  }

  /** Snapshot and new trace events land together so a restart never sees one without the other. */
  saveGame(game: GameState, events: readonly GameEvent[]): void {
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(`INSERT INTO games (id, status, state, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET status = excluded.status, state = excluded.state, updated_at = excluded.updated_at`)
        .run(game.gameId, game.status, JSON.stringify(game), new Date().toISOString());
      const insert = this.db.prepare('INSERT INTO events (game_id, seq, event) VALUES (?, ?, ?)');
      for (const event of events) insert.run(game.gameId, event.seq, JSON.stringify(event));
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  loadGames(): GameState[] {
    return this.db
      .prepare('SELECT state FROM games ORDER BY updated_at')
      .all()
      .map((row) => JSON.parse(String(row.state)) as GameState);
  }

  getEvents(gameId: string, fromSeq = 0, limit = 5000): GameEvent[] {
    return this.db
      .prepare('SELECT event FROM events WHERE game_id = ? AND seq > ? ORDER BY seq LIMIT ?')
      .all(gameId, fromSeq, limit)
      .map((row) => JSON.parse(String(row.event)) as GameEvent);
  }

  saveTournament(t: TournamentState): void {
    this.db
      .prepare(`INSERT INTO tournaments (id, status, state, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET status = excluded.status, state = excluded.state, updated_at = excluded.updated_at`)
      .run(t.tournamentId, t.status, JSON.stringify(t), new Date().toISOString());
  }

  loadTournaments(): TournamentState[] {
    return this.db
      .prepare('SELECT state FROM tournaments ORDER BY updated_at')
      .all()
      .map((row) => JSON.parse(String(row.state)) as TournamentState);
  }

  audit(actor: string, action: string, target?: string, detail?: string): void {
    this.db
      .prepare('INSERT INTO gm_audit (ts, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)')
      .run(new Date().toISOString(), actor, action, target ?? null, detail ?? null);
  }

  listAudit(limit = 100): GmAuditEntry[] {
    return this.db
      .prepare('SELECT id, ts, actor, action, target, detail FROM gm_audit ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map((row) => ({
        id: Number(row.id),
        ts: String(row.ts),
        actor: String(row.actor),
        action: String(row.action),
        target: typeof row.target === 'string' ? row.target : null,
        detail: typeof row.detail === 'string' ? row.detail : null,
      }));
  }
}
