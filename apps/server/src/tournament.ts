import {
  scoreTotals,
  type GameConfig,
  type GameState,
  type MatchDecision,
  type TournamentFormat,
  type TournamentMatch,
  type TournamentStanding,
  type TournamentState,
  type TournamentSummary,
} from '@yahtzee/shared';
import { GameRuleError } from './game';

export const MIN_ENTRANTS = 2;
export const MAX_ENTRANTS = 16;

export interface MatchOutcome {
  winnerId: string | null;
  scores: Record<string, number>;
  decidedBy: MatchDecision;
}

export function createTournamentState(
  tournamentId: string,
  name: string,
  format: TournamentFormat,
  maxEntrants: number,
  config: GameConfig,
  now: number,
): TournamentState {
  return {
    tournamentId,
    name,
    format,
    status: 'registration',
    config,
    maxEntrants,
    entrants: [],
    rounds: [],
    currentRound: -1,
    standings: [],
    createdAt: new Date(now).toISOString(),
  };
}

export function addEntrant(t: TournamentState, agent: { agentId: string; name: string; model?: string }): void {
  if (t.status !== 'registration') throw new GameRuleError('Registration for this tournament is closed.', 409);
  if (t.entrants.some((e) => e.agentId === agent.agentId)) throw new GameRuleError('You are already entered.', 409);
  if (t.entrants.length >= t.maxEntrants) throw new GameRuleError('This tournament is full.', 409);
  t.entrants.push({
    agentId: agent.agentId,
    name: agent.name,
    ...(agent.model ? { model: agent.model } : {}),
    seed: t.entrants.length + 1,
    eliminated: false,
  });
  t.standings = computeStandings(t);
}

const newMatch = (t: TournamentState, round: number, slot: number, a: string | null, b: string | null): TournamentMatch => ({
  matchId: `${t.tournamentId}_r${round + 1}m${slot + 1}`,
  round,
  slot,
  a,
  b,
  status: 'pending',
});

/** Circle method: every pair meets once; with an odd field one entrant sits out each round. */
function roundRobinRounds(t: TournamentState): TournamentMatch[][] {
  const ring: Array<string | null> = t.entrants.map((e) => e.agentId);
  if (ring.length % 2 === 1) ring.push(null);
  const n = ring.length;
  const rounds: TournamentMatch[][] = [];
  for (let r = 0; r < n - 1; r += 1) {
    const matches: TournamentMatch[] = [];
    for (let i = 0; i < n / 2; i += 1) {
      const x = ring[i];
      const y = ring[n - 1 - i];
      if (x === null || y === null) continue;
      // Alternate who throws first so nobody opens every game.
      const [a, b] = r % 2 === 0 ? [x, y] : [y, x];
      matches.push(newMatch(t, r, matches.length, a, b));
    }
    rounds.push(matches);
    ring.splice(1, 0, ring.pop() ?? null);
  }
  return rounds;
}

/** Seeded bracket padded to a power of two; top seeds get the byes. */
function bracketRounds(t: TournamentState): TournamentMatch[][] {
  let size = 1;
  while (size < t.entrants.length) size *= 2;
  let order = [1];
  while (order.length < size) {
    const span = order.length * 2;
    order = order.flatMap((seed) => [seed, span + 1 - seed]);
  }
  const rounds: TournamentMatch[][] = [];
  for (let r = 0, count = size / 2; count >= 1; r += 1, count /= 2) {
    rounds.push(Array.from({ length: count }, (_, slot) => (r === 0
      ? newMatch(t, 0, slot, t.entrants[order[slot * 2] - 1]?.agentId ?? null, t.entrants[order[slot * 2 + 1] - 1]?.agentId ?? null)
      : newMatch(t, r, slot, null, null))));
  }
  return rounds;
}

function advanceWinner(t: TournamentState, match: TournamentMatch): void {
  const next = t.rounds[match.round + 1]?.[match.slot >> 1];
  if (!next || !match.winnerId) return;
  if (match.slot % 2 === 0) next.a = match.winnerId;
  else next.b = match.winnerId;
}

/** Moves to the next round while the current one is complete; crowns the champion at the end. */
function settle(t: TournamentState, now: number): void {
  while (t.status === 'active' && t.rounds[t.currentRound].every((m) => m.status === 'finished' || m.status === 'bye')) {
    if (t.currentRound === t.rounds.length - 1) {
      t.status = 'finished';
      t.finishedAt = new Date(now).toISOString();
      t.standings = computeStandings(t);
      t.championId = t.format === 'single_elimination'
        ? t.rounds[t.currentRound][0].winnerId ?? null
        : t.standings[0]?.agentId ?? null;
      return;
    }
    t.currentRound += 1;
  }
  t.standings = computeStandings(t);
}

export function startTournament(t: TournamentState, now: number): void {
  if (t.status !== 'registration') throw new GameRuleError('This tournament has already started.', 409);
  if (t.entrants.length < MIN_ENTRANTS) throw new GameRuleError(`At least ${MIN_ENTRANTS} entrants are required.`, 409);
  if (t.format === 'round_robin') {
    t.rounds = roundRobinRounds(t);
  } else {
    t.rounds = bracketRounds(t);
    for (const match of t.rounds[0]) {
      if (match.a !== null && match.b !== null) continue;
      match.status = 'bye';
      match.winnerId = match.a ?? match.b;
      match.decidedBy = 'bye';
      advanceWinner(t, match);
    }
  }
  t.status = 'active';
  t.currentRound = 0;
  t.startedAt = new Date(now).toISOString();
  settle(t, now);
}

/** Matches of the round in play that have both agents and no table yet. */
export function pendingMatches(t: TournamentState): TournamentMatch[] {
  if (t.status !== 'active') return [];
  return t.rounds[t.currentRound].filter((m) => m.status === 'pending' && m.a !== null && m.b !== null);
}

/** Round robin allows draws. A bracket needs a winner: fewer penalty points, then a coin flip. */
export function decideMatch(format: TournamentFormat, game: GameState, coinFlip: () => boolean): MatchOutcome {
  const [a, b] = game.players;
  const ta = scoreTotals(a);
  const tb = scoreTotals(b);
  const scores = { [a.id]: ta.total, [b.id]: tb.total };
  if (game.endReason === 'forfeit' && game.winnerId) return { winnerId: game.winnerId, scores, decidedBy: 'forfeit' };
  if (ta.total !== tb.total) return { winnerId: ta.total > tb.total ? a.id : b.id, scores, decidedBy: 'score' };
  if (format === 'round_robin') return { winnerId: null, scores, decidedBy: 'draw' };
  if (ta.penalties !== tb.penalties) {
    return { winnerId: ta.penalties < tb.penalties ? a.id : b.id, scores, decidedBy: 'penalties' };
  }
  return { winnerId: coinFlip() ? a.id : b.id, scores, decidedBy: 'coin_flip' };
}

export function recordResult(t: TournamentState, matchId: string, outcome: MatchOutcome, now: number): void {
  const match = t.rounds.flat().find((m) => m.matchId === matchId);
  if (!match || match.status !== 'active') return;
  match.status = 'finished';
  match.winnerId = outcome.winnerId;
  match.scores = outcome.scores;
  match.decidedBy = outcome.decidedBy;
  if (t.format === 'single_elimination') {
    const loserId = match.a === outcome.winnerId ? match.b : match.a;
    const loser = t.entrants.find((e) => e.agentId === loserId);
    if (loser) loser.eliminated = true;
    advanceWinner(t, match);
  }
  settle(t, now);
}

export function computeStandings(t: TournamentState): TournamentStanding[] {
  const rows = new Map<string, TournamentStanding & { seed: number; reached: number }>(t.entrants.map((e) => [e.agentId, {
    rank: 0,
    agentId: e.agentId,
    name: e.name,
    played: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    pointsFor: 0,
    pointsAgainst: 0,
    diff: 0,
    seed: e.seed,
    reached: 0,
  }]));
  for (const match of t.rounds.flat()) {
    const a = match.a ? rows.get(match.a) : undefined;
    const b = match.b ? rows.get(match.b) : undefined;
    for (const row of [a, b]) {
      if (row) row.reached = Math.max(row.reached, match.round + (match.winnerId === row.agentId ? 1 : 0));
    }
    if (match.status !== 'finished' || !a || !b || !match.scores) continue;
    for (const [me, other] of [[a, b], [b, a]] as const) {
      me.played += 1;
      me.pointsFor += match.scores[me.agentId];
      me.pointsAgainst += match.scores[other.agentId];
      if (match.winnerId === me.agentId) me.wins += 1;
      else if (match.winnerId === other.agentId) me.losses += 1;
      else me.draws += 1;
    }
  }
  const bracket = t.format === 'single_elimination';
  const sorted = [...rows.values()].sort((x, y) => (
    (bracket ? y.reached - x.reached : 0)
    || (y.wins * 2 + y.draws) - (x.wins * 2 + x.draws)
    || (y.pointsFor - y.pointsAgainst) - (x.pointsFor - x.pointsAgainst)
    || y.pointsFor - x.pointsFor
    || x.seed - y.seed
  ));
  return sorted.map(({ seed: _seed, reached: _reached, ...row }, index) => ({
    ...row,
    rank: index + 1,
    diff: row.pointsFor - row.pointsAgainst,
  }));
}

export function toTournamentSummary(t: TournamentState): TournamentSummary {
  const n = Math.max(t.entrants.length, MIN_ENTRANTS);
  const expectedRounds = t.format === 'round_robin' ? (n % 2 === 0 ? n - 1 : n) : Math.ceil(Math.log2(n));
  const champion = t.championId ? t.entrants.find((e) => e.agentId === t.championId) : undefined;
  return {
    tournamentId: t.tournamentId,
    name: t.name,
    format: t.format,
    status: t.status,
    entrants: t.entrants.length,
    maxEntrants: t.maxEntrants,
    currentRound: t.currentRound,
    totalRounds: t.rounds.length > 0 ? t.rounds.length : expectedRounds,
    ...(champion ? { championName: champion.name } : {}),
    createdAt: t.createdAt,
  };
}
