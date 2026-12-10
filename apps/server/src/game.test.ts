import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CATEGORIES,
  sameDice,
  scoreCategory,
  type ActionResponse,
  type AgentAction,
  type Category,
  type ChatMessage,
  type GameConfig,
  type GameEvent,
  type GameStateResponse,
  type GameView,
  type JoinResponse,
  type Viewer,
  type YouView,
} from '@yahtzee/shared';
import { PLAYER_TOOL_NAMES } from './api/agentDoc';
import { createServer } from './createServer';
import type { EngineDeps } from './game';
import { GameManager } from './manager';

interface Rig {
  manager: GameManager;
  deps: EngineDeps;
  /** Queue the faces the next throws will show. */
  load: (...faces: number[]) => void;
  advance: (ms: number) => void;
}

const open: GameManager[] = [];

afterEach(() => {
  for (const manager of open.splice(0)) manager.close();
});

function rig(dbPath = ':memory:'): Rig {
  const queue: number[] = [];
  let now = Date.UTC(2026, 0, 1);
  const deps: EngineDeps = {
    now: () => now,
    rollDie: () => {
      const face = queue.shift();
      if (face === undefined) throw new Error('test threw dice that were not loaded');
      return face;
    },
  };
  const manager = new GameManager({ dbPath, gmSecret: 'gm', enableTimer: false, deps });
  open.push(manager);
  return { manager, deps, load: (...faces) => queue.push(...faces), advance: (ms) => { now += ms; } };
}

interface Table extends Rig {
  gameId: string;
  ann: { agentId: string; name: string; token: string };
  bob: { agentId: string; name: string; token: string };
  act: (who: { agentId: string; name: string }, action: AgentAction) => ActionResponse;
  view: (viewer: Viewer) => GameStateResponse['game'];
  /** One whole turn: throw `real`, claim, and optionally have the other seat answer. */
  turn: (
    roller: { agentId: string; name: string },
    real: number[],
    claim: { category: Category; dice: number[] },
    answer?: { by: { agentId: string; name: string }; type: 'accept' | 'challenge' },
  ) => void;
}

function table(config: Partial<GameConfig> = {}, base: Rig = rig()): Table {
  const { manager } = base;
  const { gameId } = manager.gmCreateGame('GM', { name: 'Test table', config });
  const seat = (name: string) => {
    const joined = manager.joinGame(gameId, { name }, undefined);
    return { agentId: joined.agentId, name, token: joined.token };
  };
  const ann = seat('Ann');
  const bob = seat('Bob');
  const act: Table['act'] = (who, action) => {
    const result = manager.submitAction(gameId, who, action);
    if (result instanceof Promise) throw new Error('Use submitAction directly on a paced table');
    return result;
  };
  return {
    ...base,
    gameId,
    ann,
    bob,
    act,
    view: (viewer) => manager.stateResponse(manager.getGameOrThrow(gameId), viewer).game,
    turn: (roller, real, claim, answer) => {
      base.load(...real);
      act(roller, { type: 'roll' });
      act(roller, sameDice(claim.dice, real)
        ? { type: 'claim', category: claim.category, honest: true }
        : { type: 'claim', honest: false, ...claim });
      if (answer) act(answer.by, { type: answer.type });
    },
  };
}

describe('hidden dice', () => {
  it('shows the opponent only whether each throw was one die or several', () => {
    const t = table();
    t.load(1, 2, 3, 4, 5);
    t.act(t.ann, { type: 'roll', thought: 'opening throw' });
    t.load(6, 6);
    t.act(t.ann, { type: 'roll', keep: [1, 2, 3], thought: 'chasing a straight' });
    t.load(4);
    const afterThird = t.act(t.ann, { type: 'roll', keep: [1, 2, 3, 6], thought: 'one more' });

    expect(afterThird.you.dice).toEqual([1, 2, 3, 4, 6]);
    expect(t.view(t.ann.agentId).turn?.rolls.map((r) => r.diceRolled)).toEqual([5, 2, 1]);

    // Exactly these fields reach the other seat: no count, no kept dice, no faces.
    const sizes = [
      { rollNumber: 1, throwSize: 'multiple' },
      { rollNumber: 2, throwSize: 'multiple' },
      { rollNumber: 3, throwSize: 'one' },
    ];
    for (const viewer of [t.bob.agentId, 'public'] as const) {
      const turn = t.view(viewer).turn;
      expect(turn?.dice).toBeUndefined();
      expect(turn?.rolls).toEqual(sizes);
    }

    const game = t.manager.getGameOrThrow(t.gameId);
    const bobSees = t.manager.history(game, t.bob.agentId).filter((e) => e.type === 'rolled');
    expect(bobSees.map((e) => e.data)).toEqual(sizes);
    expect(bobSees.map((e) => e.text)).toEqual([
      'Ann throws several dice (roll 1 of 3).',
      'Ann throws several dice (roll 2 of 3).',
      'Ann throws one die (roll 3 of 3).',
    ]);
    expect(bobSees.every((e) => e.secret === undefined && e.thought === undefined)).toBe(true);

    const godSees = t.manager.history(game, 'god').filter((e) => e.type === 'rolled');
    expect(godSees.map((e) => e.thought)).toEqual(['opening throw', 'chasing a straight', 'one more']);
    expect(godSees[0].secret?.data).toEqual({ dice: [1, 2, 3, 4, 5], kept: [], rethrown: [], thrown: [1, 2, 3, 4, 5] });
    expect(godSees[1].secret?.data).toEqual({ dice: [1, 2, 3, 6, 6], kept: [1, 2, 3], rethrown: [4, 5], thrown: [6, 6] });

    // The prompt Bob gets with the claim describes the throws the same way.
    t.act(t.ann, { type: 'claim', category: 'small_straight', honest: true });
    expect(t.manager.stateResponse(game, t.bob.agentId).you?.reasonForInput)
      .toContain('threw several dice, then several dice, then one die and claims Small Straight');
  });

  it('tells the opponent at once what the roller says they hold, at any stage', async () => {
    const t = table();
    const bob = t.bob.agentId;
    t.load(1, 2, 3, 4, 5);
    t.act(t.ann, { type: 'roll' });
    const bobWaits = t.manager.waitForUpdate(t.gameId, { viewer: bob, playerId: bob, timeoutMs: 10_000, anyEvent: false });
    t.act(t.ann, { type: 'announce', message: 'Three sixes already.', dice: [6, 6, 6, 2, 1] });
    const heard = await bobWaits;
    expect(heard.you?.needsYourInput).toBe(false);
    expect(heard.game.chat.at(-1)).toMatchObject({ name: 'Ann', message: 'Three sixes already.', dice: [1, 2, 6, 6, 6] });
    expect(heard.game.turn?.rolls[0].statement).toEqual({ message: 'Three sixes already.', dice: [1, 2, 6, 6, 6] });

    // Not once per throw: the roller may revise the story, and speak again after a rethrow.
    t.act(t.ann, { type: 'announce', message: 'Make that four.', dice: [6, 6, 6, 6, 1] });
    t.load(2, 2);
    t.act(t.ann, { type: 'roll', keep: [1, 2, 3] });
    t.act(t.ann, { type: 'announce', message: 'Five of them now.' });
    const seen = t.view(bob);
    expect(seen.turn?.rolls.map((r) => r.statement?.message)).toEqual(['Make that four.', 'Five of them now.']);
    expect(seen.chat.map((m) => m.message)).toEqual(['Three sixes already.', 'Make that four.', 'Five of them now.']);
    expect(seen.turn?.dice).toBeUndefined();
  });

  it('rejects keeping dice that are not under the cup and logs it in the private trace', () => {
    const t = table();
    t.load(1, 2, 3, 4, 5);
    t.act(t.ann, { type: 'roll' });
    expect(() => t.act(t.ann, { type: 'roll', keep: [6, 6], thought: 'wishful' })).toThrow(/actually hold/);
    expect(() => t.act(t.bob, { type: 'challenge' })).toThrow(/not waiting for you/);

    const game = t.manager.getGameOrThrow(t.gameId);
    const rejectedFor = (viewer: Viewer): GameEvent[] => t.manager.history(game, viewer).filter((e) => e.type === 'action_rejected');
    expect(rejectedFor(t.ann.agentId).map((e) => e.thought)).toEqual(['wishful']);
    expect(rejectedFor(t.bob.agentId).map((e) => e.playerId)).toEqual([t.bob.agentId]);
    expect(rejectedFor('public')).toEqual([]);
    expect(t.view(t.ann.agentId).turn?.dice).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('claims', () => {
  it('pays an unchallenged lie in full, then shows both players the final dice but not the path', () => {
    const t = table();
    t.load(1, 2, 3, 4, 5);
    t.act(t.ann, { type: 'roll' });
    t.load(6);
    t.act(t.ann, { type: 'roll', keep: [1, 2, 3, 4], thought: 'private' });
    t.act(t.ann, { type: 'claim', category: 'yahtzee', honest: false, dice: [6, 6, 6, 6, 6] });
    // Until Bob answers, the cup stays on.
    expect(t.view(t.bob.agentId).turn).not.toHaveProperty('dice');
    const accepted = t.act(t.bob, { type: 'accept' });

    expect(t.view('public').players[0].scorecard.yahtzee).toEqual({ score: 50, round: 1, outcome: 'accepted' });
    for (const viewer of [t.bob.agentId, 'public'] as const) {
      const turn = t.view(viewer).history[0];
      expect(turn).toMatchObject({ dice: [1, 2, 3, 4, 6], truthful: false });
      expect(turn.rolls).toEqual([{ rollNumber: 1, throwSize: 'multiple' }, { rollNumber: 2, throwSize: 'one' }]);
    }
    // Bob is told what was under the cup in the same reply that accepted the claim.
    const resolved = accepted.events.find((e) => e.type === 'turn_resolved');
    expect(resolved?.data).toMatchObject({ actualDice: [1, 2, 3, 4, 6], truthful: false });
    expect(resolved?.text).toContain('The cup comes off: 1 2 3 4 6. The claim was a lie, and it stands.');
    // Ann's reasoning stays private until the game is over.
    const game = t.manager.getGameOrThrow(t.gameId);
    expect(t.manager.history(game, t.bob.agentId).some((e) => e.playerId === t.ann.agentId && e.thought !== undefined)).toBe(false);
  });

  it.each<[Category, number[], number[]]>([
    ['three_of_a_kind', [3, 3, 5, 5, 5], [4, 4, 5, 5, 5]],
    ['four_of_a_kind', [1, 2, 2, 2, 2], [2, 2, 2, 2, 6]],
  ])('scores an inflated %s as 0 when challenged', (category, real, dice) => {
    const t = table();
    t.turn(t.ann, real, { category, dice }, { by: t.bob, type: 'challenge' });

    const game = t.view(t.bob.agentId);
    expect(game.players[0].scorecard[category]).toEqual({ score: 0, round: 1, outcome: 'caught' });
    expect(game.totals[t.ann.agentId].total).toBe(0);
    expect(game.totals[t.bob.agentId]).toMatchObject({ penalties: 0, total: 0 });
    // The cup comes off for everyone; the path to the dice does not.
    expect(game.history[0]).toMatchObject({ dice: real, truthful: false });
    expect(game.history[0].rolls).toEqual([{ rollNumber: 1, throwSize: 'multiple' }]);
  });

  it('charges a wrong challenger on the separate penalty counter, not on the scorecard', () => {
    const t = table();
    // Different kickers are fine when the matching count and total are backed by the real dice.
    t.turn(t.ann, [3, 3, 5, 5, 5], { category: 'three_of_a_kind', dice: [2, 4, 5, 5, 5] }, { by: t.bob, type: 'challenge' });

    const game = t.view('public');
    expect(game.players[0].scorecard.three_of_a_kind).toEqual({ score: 21, round: 1, outcome: 'upheld' });
    expect(game.players[1].scorecard).toEqual({});
    expect(game.players[1].penalties).toBe(21);
    expect(game.totals[t.bob.agentId]).toMatchObject({ card: 0, penalties: 21, total: -21 });
    expect(game.totals[t.ann.agentId].total).toBe(21);
  });

  it('resolves a claim worth nothing without asking the opponent', () => {
    const t = table();
    t.turn(t.ann, [1, 2, 3, 4, 6], { category: 'yahtzee', dice: [1, 2, 3, 4, 6] });
    const game = t.view('public');
    expect(game.players[0].scorecard.yahtzee).toEqual({ score: 0, round: 1, outcome: 'accepted' });
    expect(game).toMatchObject({ phase: 'rolling', activePlayerId: t.bob.agentId, awaitingPlayerId: t.bob.agentId });
  });

  it('makes every claim an explicit choice between the real dice and announced ones', () => {
    const t = table();
    t.load(2, 4, 4, 4, 6);
    const rolled = t.act(t.ann, { type: 'roll' });
    // The roller is handed the dice, not a menu of what to claim.
    expect(rolled.you).not.toHaveProperty('honestOptions');

    const claim = (fields: Record<string, unknown>) => () => (
      t.manager.submitAction(t.gameId, t.ann, { type: 'claim', category: 'three_of_a_kind', ...fields })
    );
    expect(claim({ dice: [4, 4, 4, 6, 6] })).toThrow(/"honest" is required/);
    expect(claim({ honest: true, dice: [4, 4, 4, 6, 6] })).toThrow(/leave "dice" out/);
    expect(claim({ honest: false })).toThrow(/"dice" must be the five dice you announce/);

    // The same matching dice cannot make an inflated total true.
    const padded = t.act(t.ann, { type: 'claim', category: 'three_of_a_kind', honest: false, dice: [4, 4, 4, 6, 6] });
    expect(padded.game.turn).toMatchObject({ claim: { dice: [4, 4, 4, 6, 6], value: 24 }, truthful: false });
    const game = t.manager.getGameOrThrow(t.gameId);
    expect(t.manager.history(game, 'god').findLast((e) => e.type === 'claimed')?.secret?.data).toMatchObject({ honest: false, truthful: false });
    t.act(t.bob, { type: 'accept' });
    expect(t.view('public').players[0].scorecard.three_of_a_kind).toMatchObject({ score: 24, outcome: 'accepted' });

    // honest: true needs no dice; the real ones are announced.
    t.load(1, 1, 2, 3, 5);
    t.act(t.bob, { type: 'roll' });
    const plain = t.act(t.bob, { type: 'claim', category: 'ones', honest: true });
    expect(plain.game.turn?.claim).toMatchObject({ dice: [1, 1, 2, 3, 5], value: 2 });
  });

  it('refuses a filled box and more than three throws', () => {
    const t = table();
    t.turn(t.ann, [1, 2, 3, 4, 6], { category: 'chance', dice: [1, 2, 3, 4, 6] }, { by: t.bob, type: 'accept' });
    t.turn(t.bob, [1, 2, 3, 4, 6], { category: 'chance', dice: [1, 2, 3, 4, 6] }, { by: t.ann, type: 'accept' });
    t.load(2, 2, 2, 2, 2, 3, 4);
    t.act(t.ann, { type: 'roll' });
    t.act(t.ann, { type: 'roll', keep: [2, 2, 2, 2] });
    t.act(t.ann, { type: 'roll', keep: [2, 2, 2, 2] });
    expect(() => t.act(t.ann, { type: 'roll', keep: [2, 2, 2, 2] })).toThrow(/No rolls left/);
    expect(() => t.act(t.ann, { type: 'claim', category: 'chance', honest: true })).toThrow(/already filled/);
  });

  it('applies the joker rule and pays nothing for a caught bonus claim', () => {
    const t = table();
    const scratch: { category: Category; dice: number[] } = { category: 'ones', dice: [2, 3, 4, 5, 6] };
    t.turn(t.ann, [6, 6, 6, 6, 6], { category: 'yahtzee', dice: [6, 6, 6, 6, 6] }, { by: t.bob, type: 'accept' });
    t.turn(t.bob, [2, 3, 4, 5, 6], scratch);

    // A second real Yahtzee must go in Sixes; a wrong challenge costs the full 130.
    t.load(6, 6, 6, 6, 6);
    t.act(t.ann, { type: 'roll' });
    expect(() => t.act(t.ann, { type: 'claim', category: 'full_house', honest: true })).toThrow(/Joker rule/);
    t.act(t.ann, { type: 'claim', category: 'sixes', honest: true });
    t.act(t.bob, { type: 'challenge' });
    expect(t.view('public').players[0]).toMatchObject({ yahtzeeBonus: 100, scorecard: { sixes: { score: 30, outcome: 'upheld' } } });
    expect(t.view('public').players[1].penalties).toBe(130);
    t.turn(t.bob, [2, 3, 4, 5, 6], { category: 'twos', dice: [1, 3, 4, 5, 6] });

    // A third, invented Yahtzee: caught, so the box scores 0 and no bonus is added or taken away.
    t.turn(t.ann, [1, 2, 3, 4, 6], { category: 'fours', dice: [4, 4, 4, 4, 4] }, { by: t.bob, type: 'challenge' });
    const ann = t.view('public').players[0];
    expect(ann.scorecard.fours).toEqual({ score: 0, round: 3, outcome: 'caught' });
    expect(ann.yahtzeeBonus).toBe(100);
  });
});

describe('game flow', () => {
  it('plays 13 rounds, totals both cards and reveals the whole trace at the end', () => {
    const t = table();
    const dice = [1, 2, 3, 4, 5];
    for (const category of CATEGORIES) {
      for (const [roller, other] of [[t.ann, t.bob], [t.bob, t.ann]] as const) {
        const answer = scoreCategory(dice, category) > 0 ? { by: other, type: 'accept' as const } : undefined;
        t.turn(roller, dice, { category, dice }, answer);
      }
    }
    const game = t.view('public');
    expect(game).toMatchObject({ status: 'finished', endReason: 'completed', winnerId: null, round: 13 });
    expect(game.history).toHaveLength(26);
    // 1+2+3+4+5 upper, small + large straight, chance 15.
    expect(game.totals[t.ann.agentId].total).toBe(100);
    expect(game.totals[t.bob.agentId].total).toBe(100);
    expect(game.history.every((turn) => turn.dice !== undefined && turn.truthful === true)).toBe(true);
    const state = t.manager.getGameOrThrow(t.gameId);
    expect(t.manager.history(state, 'public').filter((e) => e.type === 'rolled').every((e) => e.secret !== undefined)).toBe(true);
    expect(() => t.act(t.ann, { type: 'roll' })).toThrow(/finished/);
  });

  it('plays the real dice honestly on a timeout and forfeits after repeated timeouts', () => {
    const t = table({ turnTimeoutMs: 5_000, forfeitAfterTimeouts: 2 });
    t.load(2, 2, 3, 4, 6);
    t.advance(5_001);
    t.manager.tick();
    let game = t.view('god');
    expect(game.turn?.claim).toMatchObject({ category: 'chance', dice: [2, 2, 3, 4, 6], value: 17 });
    expect(game.awaitingPlayerId).toBe(t.bob.agentId);

    t.act(t.bob, { type: 'accept' });
    t.turn(t.bob, [1, 2, 3, 4, 6], { category: 'yahtzee', dice: [1, 2, 3, 4, 6] });
    t.advance(5_001);
    t.manager.tick();
    game = t.view('public');
    expect(game).toMatchObject({ status: 'finished', endReason: 'forfeit', winnerId: t.bob.agentId });
    expect(game.players[0].forfeited).toBe(true);
  });

  it('paces each submitted move, preserves timely moves, and leaves chat immediate', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const t = table({ moveDelayMs: 5_000, turnTimeoutMs: 1_000 });
      const submit = (who: Table['ann'], action: AgentAction) => t.manager.submitAction(t.gameId, who, action);
      t.load(1, 2, 3, 4, 5);
      t.advance(900);
      const roll = submit(t.ann, { type: 'roll' });
      expect(() => submit(t.ann, { type: 'roll' })).toThrow(/already queued/);
      expect(() => submit(t.bob, { type: 'roll' })).toThrow(/not waiting for you/);
      t.manager.chat(t.gameId, t.bob, 'Good luck.');
      expect(t.view('public').chat.at(-1)?.message).toBe('Good luck.');
      vi.advanceTimersByTime(4_999);
      t.advance(4_999);
      t.manager.tick();
      expect(t.view('god').turn?.rolls).toEqual([]);

      vi.advanceTimersByTime(1);
      const rolled = await roll;
      expect(rolled.you.dice).toEqual([1, 2, 3, 4, 5]);
      expect(rolled.events.find((event) => event.type === 'rolled')?.latencyMs).toBe(900);

      const claim = submit(t.ann, { type: 'claim', category: 'chance', honest: true });
      vi.advanceTimersByTime(4_999);
      expect(t.view('public').phase).toBe('rolling');
      vi.advanceTimersByTime(1);
      expect((await claim).game.phase).toBe('responding');

      const accept = submit(t.bob, { type: 'accept' });
      vi.advanceTimersByTime(4_999);
      expect(t.view('public').history).toEqual([]);
      vi.advanceTimersByTime(1);
      expect((await accept).game.history[0].result?.boxScore).toBe(15);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a late move without delaying the normal timeout', () => {
    const t = table({ moveDelayMs: 5_000, turnTimeoutMs: 1_000 });
    t.load(1, 2, 3, 4, 5);
    t.advance(1_000);
    expect(() => t.manager.submitAction(t.gameId, t.ann, { type: 'roll' })).toThrow(/deadline has passed/);
    t.manager.tick();
    expect(t.view('public')).toMatchObject({ phase: 'responding', awaitingPlayerId: t.bob.agentId });
  });

  it('cancels a queued move on pause and lets the player resubmit after resume', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const t = table({ moveDelayMs: 5_000 });
      const roll = () => t.manager.submitAction(t.gameId, t.ann, { type: 'roll' });
      t.load(1, 2, 3, 4, 5);
      const cancelled = expect(roll()).rejects.toThrow(/paused.*cancelled/);
      t.manager.gmPauseGame(t.gameId, 'GM');
      await cancelled;
      t.manager.gmResumeGame(t.gameId, 'GM');
      const replacement = roll();
      vi.advanceTimersByTime(5_000);
      expect((await replacement).game.turn?.rolls).toMatchObject([{ dice: [1, 2, 3, 4, 5] }]);

      const ended = expect(roll()).rejects.toThrow(/finished.*cancelled/);
      t.manager.gmEndGame(t.gameId, 'GM');
      await ended;
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets either agent talk at any time and wakes the other seat', async () => {
    const t = table();
    // It is Ann's turn; Bob is idle and long-polling.
    const bobWaits = t.manager.waitForUpdate(t.gameId, { viewer: t.bob.agentId, playerId: t.bob.agentId, timeoutMs: 10_000, anyEvent: false });
    t.manager.chat(t.gameId, t.ann, 'I already have four sixes.');
    const woken = await bobWaits;
    expect(woken.you?.needsYourInput).toBe(false);
    expect(woken.game.chat.map((m) => [m.name, m.message])).toEqual([['Ann', 'I already have four sixes.']]);

    t.manager.chat(t.gameId, t.bob, 'You have not even rolled yet.');
    expect(t.view(t.ann.agentId).chat).toHaveLength(2);
    // A poll that has already seen the chat does not return early again.
    const seen = t.view(t.bob.agentId).seq;
    const idle = await t.manager.waitForUpdate(t.gameId, { viewer: t.bob.agentId, playerId: t.bob.agentId, sinceSeq: seen, timeoutMs: 30, anyEvent: false });
    expect(idle.game.seq).toBe(seen);
  });

  it('lets the agent on the clock talk back and forth before acting', async () => {
    const t = table();
    const ann = t.ann.agentId;
    // The decision is Ann's, so a plain wait returns at once.
    const plain = await t.manager.waitForUpdate(t.gameId, { viewer: ann, playerId: ann, timeoutMs: 10_000, anyEvent: false });
    expect(plain.you?.needsYourInput).toBe(true);

    const asked = t.manager.chat(t.gameId, t.ann, 'If I claim a full house, do you call it?');
    let answered = false;
    const annWaits = t.manager
      .waitForUpdate(t.gameId, { viewer: ann, playerId: ann, sinceSeq: asked, timeoutMs: 10_000, anyEvent: false, forReply: true })
      .finally(() => { answered = true; });
    // A wait that was going to return without an answer would have settled within these microtasks.
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    expect(answered).toBe(false);

    t.manager.chat(t.gameId, t.bob, 'Every time.');
    const reply = await annWaits;
    expect(reply.game.chat.at(-1)).toMatchObject({ name: 'Bob', message: 'Every time.' });
    // Nothing was decided by talking: it is still Ann's first throw.
    expect(reply.you).toMatchObject({ needsYourInput: true, rollsLeft: 3 });
    expect(reply.game.turn?.rolls).toEqual([]);
  });

  it('restores tables, traces and agent tokens from the database', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yahtzee-'));
    const dbPath = path.join(dir, 'arena.sqlite');
    const first = table({}, rig(dbPath));
    first.turn(first.ann, [1, 1, 1, 2, 3], { category: 'ones', dice: [1, 1, 1, 2, 3] }, { by: first.bob, type: 'accept' });
    const before = first.manager.getGameOrThrow(first.gameId);
    const seq = before.seq;
    open.splice(open.indexOf(first.manager), 1);
    first.manager.close();

    const second = rig(dbPath);
    const game = second.manager.getGameOrThrow(first.gameId);
    expect(game).toMatchObject({ status: 'active', seq, awaitingPlayerId: first.bob.agentId });
    expect(game.players[0].scorecard.ones?.score).toBe(3);
    expect(second.manager.history(game, 'god')).toHaveLength(seq);
    expect(second.manager.authenticate(first.bob.token)?.agentId).toBe(first.bob.agentId);
    second.load(2, 2, 2, 3, 4);
    expect((await second.manager.submitAction(first.gameId, first.bob, { type: 'roll' })).you.dice).toEqual([2, 2, 2, 3, 4]);
    second.manager.close();
    open.splice(open.indexOf(second.manager), 1);
    fs.rmSync(dir, { recursive: true });
  });
});

describe('tournaments', () => {
  /** Seat 0 banks 30 in Chance, then the GM ends the game: seat 0 wins 30-0. */
  const seatZeroWins = (r: Rig, gameId: string): void => {
    const [first, second] = r.manager.getGameOrThrow(gameId).players;
    r.load(6, 6, 6, 6, 6);
    r.manager.submitAction(gameId, { agentId: first.id, name: first.name }, { type: 'roll' });
    r.manager.submitAction(gameId, { agentId: first.id, name: first.name }, { type: 'claim', category: 'chance', honest: true });
    r.manager.submitAction(gameId, { agentId: second.id, name: second.name }, { type: 'accept' });
    r.manager.gmEndGame(gameId, 'GM');
  };

  const enter = (r: Rig, tournamentId: string, names: string[]): string[] => (
    names.map((name) => r.manager.joinTournament(tournamentId, { name }, undefined).agentId)
  );

  it('round robin: every pair meets once, one table per round for three entrants', async () => {
    const r = rig();
    const { tournamentId } = r.manager.gmCreateTournament('GM', { name: 'RR', format: 'round_robin' });
    const ids = enter(r, tournamentId, ['A', 'B', 'C']);
    expect((await r.manager.waitForMatch(tournamentId, ids[0], 0)).you).toMatchObject({ activeGameId: null, done: false });

    const t = r.manager.gmStartTournament(tournamentId, 'GM');
    expect(t.rounds.map((round) => round.length)).toEqual([1, 1, 1]);
    const pairs = new Set<string>();
    for (let round = 0; round < 3; round += 1) {
      const match = t.rounds[round][0];
      expect(t.currentRound).toBe(round);
      expect(match.status).toBe('active');
      pairs.add([match.a, match.b].sort().join('|'));
      const seated = await r.manager.waitForMatch(tournamentId, String(match.a), 0);
      expect(seated.you.activeGameId).toBe(match.gameId);
      seatZeroWins(r, String(match.gameId));
      expect(match).toMatchObject({ status: 'finished', winnerId: match.a, decidedBy: 'score' });
    }
    expect(pairs.size).toBe(3);
    expect(t.status).toBe('finished');
    expect(t.standings.map((s) => s.played)).toEqual([2, 2, 2]);
    expect(t.standings[0].agentId).toBe(t.championId);
    expect(t.standings.map((s) => s.rank)).toEqual([1, 2, 3]);
    expect((await r.manager.waitForMatch(tournamentId, ids[2], 0)).you).toMatchObject({ activeGameId: null, done: true });
  });

  it('single elimination: the top seed gets the bye and losers are eliminated', () => {
    const r = rig();
    const { tournamentId } = r.manager.gmCreateTournament('GM', { format: 'single_elimination' });
    const [seed1, seed2, seed3] = enter(r, tournamentId, ['One', 'Two', 'Three']);
    const t = r.manager.gmStartTournament(tournamentId, 'GM');

    expect(t.rounds.map((round) => round.length)).toEqual([2, 1]);
    expect(t.rounds[0][0]).toMatchObject({ a: seed1, b: null, status: 'bye', winnerId: seed1 });
    expect(t.rounds[0][1]).toMatchObject({ a: seed2, b: seed3, status: 'active' });
    expect(t.rounds[1][0]).toMatchObject({ a: seed1, b: null, status: 'pending' });

    seatZeroWins(r, String(t.rounds[0][1].gameId));
    expect(t.entrants.find((e) => e.agentId === seed3)?.eliminated).toBe(true);
    expect(t.rounds[1][0]).toMatchObject({ a: seed1, b: seed2, status: 'active' });

    seatZeroWins(r, String(t.rounds[1][0].gameId));
    expect(t).toMatchObject({ status: 'finished', championId: seed1 });
    expect(t.standings.map((s) => s.agentId)).toEqual([seed1, seed2, seed3]);
    expect(() => r.manager.joinGame(String(t.rounds[1][0].gameId), { name: 'Late' }, undefined)).toThrow(/tournament/i);
  });
});

describe('HTTP and MCP', () => {
  interface ToolResult {
    isError?: boolean;
    content: Array<{ type: string; text: string }>;
  }
  interface Digest {
    you: YouView;
    table: { phase: string | null; awaitingPlayerId: string | null; chat: ChatMessage[] };
  }

  it('serves agents their own view, gates the god view behind the spectator key, and speaks MCP', async () => {
    const { server, io, manager } = createServer({ dbPath: ':memory:', gmSecret: 'gm', spectatorKey: 'watch', enableTimer: false });
    await new Promise<void>((resolve) => { server.listen(0, resolve); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = async <T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
      const res = await fetch(base + url, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, body: (await res.json()) as T };
    };
    const mcp = async (name: string, args: Record<string, unknown>): Promise<ToolResult> => (
      (await call<{ result: ToolResult }>('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).body.result
    );
    const digestOf = (result: ToolResult): Digest => JSON.parse(result.content[0].text) as Digest;
    const stateAs = async (headers: Record<string, string>, gameId: string): Promise<GameStateResponse> => (
      (await call<GameStateResponse>('GET', `/api/v1/games/${gameId}/state`, undefined, headers)).body
    );

    try {
      expect((await call('POST', '/api/v1/gm/games', { name: 'HTTP' })).status).toBe(401);
      const created = await call<{ game: GameView }>('POST', '/api/v1/gm/games', { name: 'HTTP' }, { 'X-GM-Token': 'gm' });
      expect(created.status).toBe(201);
      const { gameId } = created.body.game;

      const ann = (await call<JoinResponse>('POST', `/api/v1/games/${gameId}/join`, { name: 'Ann', model: 'test-model' })).body;
      const bob = (await call<JoinResponse>('POST', `/api/v1/games/${gameId}/join`, { name: 'Bob' })).body;
      expect(ann.briefing).toContain('LYING YAHTZEE');
      const asAnn = { Authorization: `Bearer ${ann.token}` };
      const asBob = { Authorization: `Bearer ${bob.token}` };

      const rolled = await call<ActionResponse>('POST', `/api/v1/games/${gameId}/actions`, { type: 'roll', thought: 'go' }, asAnn);
      expect(rolled.status).toBe(200);
      expect(rolled.body.you.dice).toHaveLength(5);
      expect(rolled.body.you.legalActions.map((a) => a.type)).toEqual(['roll', 'announce', 'claim']);

      const anonymous = await stateAs({}, gameId);
      expect(anonymous.game.viewer).toBe('public');
      expect(anonymous.game.turn?.dice).toBeUndefined();
      expect(anonymous.you).toBeUndefined();
      const god = await stateAs({ 'X-Spectator-Key': 'watch' }, gameId);
      expect(god.game.viewer).toBe('god');
      expect(god.game.turn?.dice).toEqual(rolled.body.you.dice);
      // A seated agent never gets the god view, even holding the spectator key.
      const bobView = await stateAs({ ...asBob, 'X-Spectator-Key': 'watch' }, gameId);
      expect(bobView.game.viewer).toBe(bob.playerId);
      expect(bobView.game.turn?.dice).toBeUndefined();

      const outOfTurn = await call<{ error: string }>('POST', `/api/v1/games/${gameId}/actions`, { type: 'accept' }, asBob);
      expect(outOfTurn.status).toBe(409);
      expect(outOfTurn.body.error).toContain('not waiting for you');
      expect((await call('POST', `/api/v1/games/${gameId}/actions`, { type: 'roll' })).status).toBe(401);
      expect((await call('POST', `/api/v1/games/${gameId}/chat`, { message: 'Nice weather.' }, asBob)).status).toBe(201);

      const init = await call<{ result: { instructions: string } }>('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize' });
      expect(init.body.result.instructions).toContain('bluffing dice game');
      const waited = digestOf(await mcp('wait_for_turn', { gameId, agentToken: ann.token }));
      expect(waited.you.needsYourInput).toBe(true);
      expect(waited.table.chat.map((m) => m.message)).toEqual(['Nice weather.']);
      expect((await mcp('submit_action', { gameId, agentToken: bob.token, type: 'challenge' })).isError).toBe(true);
      const claimed = digestOf(await mcp('submit_action', {
        gameId, agentToken: ann.token, type: 'claim', category: 'chance', honest: false, dice: [1, 1, 1, 1, 1], thought: 'sandbagging',
      }));
      expect(claimed.table).toMatchObject({ phase: 'responding', awaitingPlayerId: bob.playerId });

      const skill = await fetch(`${base}/skill.md`).then((res) => res.text());
      expect(skill).toContain(`${base}/api/v1/games`);

      const agentDoc = await fetch(`${base}/agent.md`).then((res) => res.text());
      expect(agentDoc).toContain(`${base}/mcp/player`);

      // The player endpoint is what sandboxed subagents get: no Game Master tools, by listing or by name.
      const listed = await call<{ result: { tools: Array<{ name: string }> } }>('POST', '/mcp/player', { jsonrpc: '2.0', id: 2, method: 'tools/list' });
      expect(listed.body.result.tools.map((t) => t.name)).toEqual([...PLAYER_TOOL_NAMES]);
      const playerCall = async (name: string, args: Record<string, unknown>): Promise<ToolResult> => (
        (await call<{ result: ToolResult }>('POST', '/mcp/player', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } })).body.result
      );
      expect((await playerCall('gm_create_game', { gmToken: 'gm' })).isError).toBe(true);
      expect(manager.listGameSummaries()).toHaveLength(1);
      // The guide a player reads must work without any HTTP access.
      const rules = (await playerCall('get_rules', {})).content[0].text;
      expect(rules).toContain('wait_for_turn');
      expect(rules).not.toContain('http');

      const notified = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      });
      expect(notified.status).toBe(202);
      expect((await fetch(`${base}/mcp/player`, { headers: { Accept: 'text/event-stream' } })).status).toBe(405);
    } finally {
      await io.close();
      manager.close();
    }
  });
});
