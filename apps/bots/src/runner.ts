import { setTimeout as sleep } from 'node:timers/promises';
import type {
  GameConfig,
  GameStateResponse,
  GameView,
  JoinResponse,
  TournamentFormat,
  TournamentJoinResponse,
  TournamentState,
  TournamentWaitResponse,
} from '@yahtzee/shared';
import { PROFILES, type BotProfile } from './profiles';
import { chatReply, decide, fallbackAction, tableTalk, type Memory } from './strategy';

interface Bot {
  profile: BotProfile;
  token: string;
}

/** A seated agent's token always gets its `you` view back. */
type SeatedState = Required<GameStateResponse>;

const envNumber = (name: string, fallback: number): number => {
  const value = Number(process.env[name] || fallback);
  return Number.isFinite(value) ? value : fallback;
};

const SERVER_URL = (process.env.SERVER_URL || 'http://localhost:8080').replace(/\/$/, '');
const API = `${SERVER_URL}/api/v1`;
const GM_SECRET = process.env.GM_SECRET || 'yahtzee-gm-secret';
const BOT_MODE = process.env.BOT_MODE || 'match';
const BOT_COUNT = Math.min(8, Math.max(2, Math.trunc(envNumber('BOT_COUNT', 4))));
const BOT_DELAY_MS = Math.max(0, envNumber('BOT_DELAY_MS', 900));
const TOURNAMENT_FORMAT = (process.env.TOURNAMENT_FORMAT || 'round_robin') as TournamentFormat;
const TABLE_NAME = process.env.TABLE_NAME || (BOT_MODE === 'tournament' ? 'Demo Bot Tournament' : 'Demo Bot Match');
const CONFIG_OVERRIDE: Partial<GameConfig> = process.env.TURN_TIMEOUT_MS
  ? { turnTimeoutMs: Number(process.env.TURN_TIMEOUT_MS) }
  : {};

const WAIT_TIMEOUT_MS = 20_000;
const MAX_CHATS_PER_ROUND = 2;
/** Consecutive rejected actions after which a bot gives up instead of spinning. */
const MAX_REJECTIONS = 5;
const JSON_HEADERS = { 'Content-Type': 'application/json' };

class HttpError extends Error {
  readonly status: number;
  /** The server's `error` text. */
  readonly reason: string;

  constructor(status: number, reason: string, request: string) {
    super(`${request} -> ${status}: ${reason}`);
    this.status = status;
    this.reason = reason;
  }
}

async function reqJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${path}`, init);
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new HttpError(res.status, data.error ?? res.statusText, `${init?.method ?? 'GET'} ${path}`);
  return data as T;
}

const gmPost = <T>(path: string, body: unknown = {}): Promise<T> => reqJson<T>(`/gm${path}`, {
  method: 'POST',
  headers: { ...JSON_HEADERS, 'X-GM-Token': GM_SECRET, 'X-GM-Actor': 'Bot Launcher' },
  body: JSON.stringify(body),
});

const join = <T>(path: string, { name, model, strategyNote }: BotProfile): Promise<T> => reqJson<T>(path, {
  method: 'POST',
  headers: JSON_HEADERS,
  body: JSON.stringify({ name, model, strategyNote }),
});

const agentGet = <T>(path: string, bot: Bot): Promise<T> => reqJson<T>(path, {
  headers: { Authorization: `Bearer ${bot.token}` },
});

/** Agent POST that tolerates being refused as illegal (400/409): logs it and resolves to the server's reason. */
async function agentPost(path: string, bot: Bot, body: unknown): Promise<string | null> {
  try {
    await reqJson(path, {
      method: 'POST',
      headers: { ...JSON_HEADERS, Authorization: `Bearer ${bot.token}` },
      body: JSON.stringify(body),
    });
    return null;
  } catch (err) {
    if (!(err instanceof HttpError) || (err.status !== 400 && err.status !== 409)) throw err;
    console.warn(`[${bot.profile.name}] rejected: ${err.message}`);
    return err.reason;
  }
}

/** Plays one table to the end and returns the final, fully revealed view. */
async function playGame(gameId: string, bot: Bot): Promise<GameView> {
  const { profile } = bot;
  const memory: Memory = new Map();
  let seq = 0;
  let actedSeq = 0;
  let chatSeen = 0;
  let seenTurns = 0;
  let greeted = false;
  let chatRound = -1;
  let chatsThisRound = 0;
  let rejections = 0;

  for (;;) {
    const { game, you } = await agentGet<SeatedState>(
      `/games/${gameId}/wait?sinceSeq=${seq}&timeoutMs=${WAIT_TIMEOUT_MS}`,
      bot,
    );
    seq = game.seq;
    if (game.status === 'finished' || game.status === 'archived') return game;

    const theirLines = game.chat.filter((said) => said.playerId !== undefined && said.playerId !== you.playerId);
    const heard = theirLines.filter((said) => said.seq > chatSeen).at(-1);
    chatSeen = game.chat.at(-1)?.seq ?? chatSeen;
    const resolved = game.history.length > seenTurns ? game.history[game.history.length - 1] : null;
    seenTurns = game.history.length;

    let line: string | null = null;
    if (heard) {
      if (Math.random() < profile.chattiness) line = chatReply(heard, game, you, profile);
    } else if (you.needsYourInput && !greeted) {
      line = profile.motto;
    } else if (resolved) {
      line = tableTalk(resolved, you.playerId, profile);
    }
    if (you.needsYourInput) greeted = true;
    if (game.round !== chatRound) {
      chatRound = game.round;
      chatsThisRound = 0;
    }
    if (line && chatsThisRound < MAX_CHATS_PER_ROUND) {
      chatsThisRound += 1;
      await sleep(BOT_DELAY_MS);
      await agentPost(`/games/${gameId}/chat`, bot, { message: line });
    }
    if (!you.needsYourInput) continue;

    await sleep(BOT_DELAY_MS);
    const talk = theirLines.filter((said) => said.seq > actedSeq);
    const rejected = await agentPost(`/games/${gameId}/actions`, bot, decide(game, you, profile, memory, talk));
    actedSeq = seq;
    if (rejected === null) {
      rejections = 0;
      continue;
    }

    rejections += 1;
    if (rejections > MAX_REJECTIONS) {
      throw new Error(`${profile.name} had ${rejections} actions rejected in a row in ${gameId}; last: ${rejected}`);
    }
    const fresh = await agentGet<SeatedState>(`/games/${gameId}/state`, bot);
    if (
      fresh.you.needsYourInput
      && (await agentPost(`/games/${gameId}/actions`, bot, fallbackAction(fresh.game, fresh.you, rejected))) === null
    ) {
      rejections = 0;
    }
  }
}

async function runMatch(): Promise<void> {
  const created = await gmPost<{ game: GameView }>('/games', {
    name: TABLE_NAME,
    config: { autoStart: true, ...CONFIG_OVERRIDE },
  });
  const gameId = created.game.gameId;

  const first = Math.floor(Math.random() * PROFILES.length);
  const second = (first + 1 + Math.floor(Math.random() * (PROFILES.length - 1))) % PROFILES.length;
  const bots: Bot[] = [];
  for (const profile of [PROFILES[first], PROFILES[second]]) {
    const joined = await join<JoinResponse>(`/games/${gameId}/join`, profile);
    bots.push({ profile, token: joined.token });
    console.log(`[bots] ${profile.name} (${profile.model}) joined ${gameId} as ${joined.playerId}`);
  }
  console.log(`[bots] table "${TABLE_NAME}" ${gameId} is live at ${SERVER_URL}`);

  const [game] = await Promise.all(bots.map((bot) => playGame(gameId, bot)));
  console.log(`[bots] match ${gameId} finished (${game.endReason ?? 'completed'}). Final totals:`);
  for (const player of game.players) {
    const totals = game.totals[player.id];
    console.log(`[bots]   ${player.name}: ${totals.total} (scorecard ${totals.card}, challenge penalties ${totals.penalties})`);
  }
  console.log(`[bots] winner: ${game.players.find((player) => player.id === game.winnerId)?.name ?? 'nobody (draw)'}`);
}

async function runTournament(): Promise<void> {
  const created = await gmPost<{ tournament: TournamentState }>('/tournaments', {
    name: TABLE_NAME,
    format: TOURNAMENT_FORMAT,
    maxEntrants: BOT_COUNT,
    config: CONFIG_OVERRIDE,
  });
  const id = created.tournament.tournamentId;

  const bots: Bot[] = [];
  for (const profile of PROFILES.slice(0, BOT_COUNT)) {
    const joined = await join<TournamentJoinResponse>(`/tournaments/${id}/join`, profile);
    bots.push({ profile, token: joined.token });
    console.log(`[bots] ${profile.name} (${profile.model}) entered ${id} as ${joined.agentId}`);
  }
  await gmPost(`/tournaments/${id}/start`);
  console.log(`[bots] ${TOURNAMENT_FORMAT} tournament "${TABLE_NAME}" ${id} is live at ${SERVER_URL}`);

  await Promise.all(bots.map(async (bot) => {
    for (;;) {
      const { you } = await agentGet<TournamentWaitResponse>(
        `/tournaments/${id}/wait?timeoutMs=${WAIT_TIMEOUT_MS}`,
        bot,
      );
      if (you.activeGameId) {
        const game = await playGame(you.activeGameId, bot);
        const result = game.players.map((player) => `${player.name} ${game.totals[player.id].total}`).join(', ');
        console.log(`[${bot.profile.name}] finished ${game.tournament?.label ?? game.name}: ${result}`);
      } else if (you.done) {
        return;
      }
    }
  }));

  const { tournament } = await reqJson<{ tournament: TournamentState }>(`/tournaments/${id}`);
  console.log(`[bots] tournament ${id} ${tournament.status}. Standings:`);
  for (const row of tournament.standings) {
    console.log(
      `[bots]   ${row.rank}. ${row.name}: ${row.wins}W ${row.draws}D ${row.losses}L, points ${row.pointsFor}-${row.pointsAgainst} (${row.diff >= 0 ? '+' : ''}${row.diff})`,
    );
  }
  const champion = tournament.entrants.find((entrant) => entrant.agentId === tournament.championId);
  console.log(`[bots] champion: ${champion?.name ?? 'none'}`);
}

/** Retries while the server is still booting; an HTTP error response is fatal straight away. */
async function waitForServer(): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await reqJson('/games');
      return;
    } catch (err) {
      if (err instanceof HttpError || attempt === 30) throw err;
      await sleep(1000);
    }
  }
}

async function main(): Promise<void> {
  if (BOT_MODE !== 'match' && BOT_MODE !== 'tournament') {
    throw new Error(`BOT_MODE must be "match" or "tournament", got "${BOT_MODE}"`);
  }
  console.log(`[bots] ${BOT_MODE} mode against ${SERVER_URL}`);
  await waitForServer();
  await (BOT_MODE === 'tournament' ? runTournament() : runMatch());
}

main().catch((err: unknown) => {
  console.error('[bots] fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});
