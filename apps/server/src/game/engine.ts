import { randomInt } from 'node:crypto';
import {
  CATEGORIES,
  CATEGORY_LABELS,
  CHAT_BACKLOG,
  DICE_COUNT,
  MAX_ROLLS,
  TOTAL_ROUNDS,
  comboSatisfied,
  describeCombo,
  evaluateClaim,
  honestOptions,
  isSubMultiset,
  isValidDice,
  legalCategories,
  sameDice,
  scoreTotals,
  sortDice,
  throwSizeOf,
  type AgentAction,
  type Category,
  type Claim,
  type EndReason,
  type GameConfig,
  type GameEvent,
  type GameState,
  type GameTournamentRef,
  type PlayerState,
  type ScoreTotals,
  type Turn,
} from '@yahtzee/shared';

export class GameRuleError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
    this.name = 'GameRuleError';
  }
}

export interface Seat {
  id: string;
  name: string;
  model?: string;
  strategyNote?: string;
}

export interface EngineDeps {
  now: () => number;
  rollDie: () => number;
}

export const systemDeps: EngineDeps = {
  now: Date.now,
  rollDie: () => randomInt(1, 7),
};

const MAX_TEXT = 500;
const MAX_THOUGHT = 8000;

type EventInput = Pick<GameEvent, 'type' | 'text'>
  & Partial<Pick<GameEvent, 'playerId' | 'data' | 'secret' | 'thought' | 'latencyMs' | 'visibility'>>;

/** Per-action metadata attached to the first event the action emits. */
interface ActionMeta {
  thought?: string;
  latencyMs?: number;
}

const fmt = (dice: readonly number[]): string => dice.join(' ');

const cleanText = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text.length === 0 ? undefined : text.slice(0, max);
};

export function createGameState(
  gameId: string,
  name: string,
  config: GameConfig,
  now: number,
  tournament?: GameTournamentRef,
): GameState {
  return {
    gameId,
    name,
    status: 'lobby',
    phase: null,
    config,
    players: [],
    round: 0,
    totalRounds: TOTAL_ROUNDS,
    activePlayerId: null,
    awaitingPlayerId: null,
    turn: null,
    history: [],
    chat: [],
    seq: 0,
    createdAt: new Date(now).toISOString(),
    turnDeadlineAt: null,
    ...(tournament ? { tournament } : {}),
  };
}

/**
 * Rules and state transitions for one table. Every mutation appends trace events;
 * the owner drains them after each call and persists state + events together.
 */
export class GameEngine {
  private pending: GameEvent[] = [];
  /** When the awaited agent was last prompted; basis for `latencyMs`. */
  private promptedAt: number;

  constructor(readonly state: GameState, private readonly deps: EngineDeps = systemDeps) {
    this.promptedAt = deps.now();
  }

  drain(): GameEvent[] {
    const events = this.pending;
    this.pending = [];
    return events;
  }

  player(playerId: string): PlayerState | undefined {
    return this.state.players.find((p) => p.id === playerId);
  }

  totals(): Record<string, ScoreTotals> {
    return Object.fromEntries(this.state.players.map((p) => [p.id, scoreTotals(p)]));
  }

  // ---- lifecycle ----

  created(actor: string): void {
    this.emit({ type: 'game_created', text: `${actor} opened table "${this.state.name}".` });
  }

  addPlayer(seat: Seat): PlayerState {
    const { state } = this;
    if (state.status !== 'lobby') throw new GameRuleError('This table is no longer accepting agents.', 409);
    if (state.players.length >= 2) throw new GameRuleError('This table already has two agents.', 409);
    if (this.player(seat.id)) throw new GameRuleError('You are already seated at this table.', 409);
    const player: PlayerState = {
      id: seat.id,
      name: seat.name,
      ...(seat.model ? { model: seat.model } : {}),
      ...(seat.strategyNote ? { strategyNote: seat.strategyNote } : {}),
      seat: state.players.length,
      scorecard: {},
      yahtzeeBonus: 0,
      penalties: 0,
      consecutiveTimeouts: 0,
      forfeited: false,
    };
    state.players.push(player);
    this.emit({
      type: 'player_joined',
      playerId: player.id,
      text: `${player.name} took seat ${player.seat + 1}.`,
      data: { name: player.name, ...(player.model ? { model: player.model } : {}) },
    });
    if (state.players.length === 2 && state.config.autoStart) this.start();
    return player;
  }

  start(): void {
    const { state } = this;
    if (state.status !== 'lobby') throw new GameRuleError('Only a lobby table can be started.', 409);
    if (state.players.length !== 2) throw new GameRuleError('Two seated agents are required to start.', 409);
    state.status = 'active';
    state.round = 1;
    state.startedAt = new Date(this.deps.now()).toISOString();
    const first = state.players[0];
    this.emit({
      type: 'game_started',
      text: `Game on: ${state.players[0].name} vs ${state.players[1].name}. ${first.name} rolls first.`,
      data: { firstPlayerId: first.id },
    });
    this.beginTurn(first);
  }

  pause(reason?: string): void {
    const { state } = this;
    if (state.status !== 'active') throw new GameRuleError('Only an active game can be paused.', 409);
    state.status = 'paused';
    state.pausedRemainingMs = state.turnDeadlineAt
      ? Math.max(0, Date.parse(state.turnDeadlineAt) - this.deps.now())
      : state.config.turnTimeoutMs;
    state.turnDeadlineAt = null;
    this.emit({ type: 'game_paused', text: `Game paused${reason ? `: ${reason}` : '.'}` });
  }

  resume(): void {
    const { state } = this;
    if (state.status !== 'paused') throw new GameRuleError('Only a paused game can be resumed.', 409);
    state.status = 'active';
    this.promptedAt = this.deps.now();
    state.turnDeadlineAt = new Date(this.promptedAt + (state.pausedRemainingMs ?? state.config.turnTimeoutMs)).toISOString();
    delete state.pausedRemainingMs;
    this.emit({ type: 'game_resumed', text: 'Game resumed.' });
  }

  end(reason: string | undefined): void {
    const { status } = this.state;
    if (status !== 'active' && status !== 'paused' && status !== 'lobby') {
      throw new GameRuleError('This game is already over.', 409);
    }
    this.finish('gm_ended', undefined, reason);
  }

  archive(): void {
    if (this.state.status !== 'finished') throw new GameRuleError('Only a finished game can be archived.', 409);
    this.state.status = 'archived';
  }

  // ---- table talk and reasoning ----

  /** Table talk is open to both seats at any time, whoever holds the cup. */
  chat(playerId: string, message: unknown): void {
    const player = this.seated(playerId);
    if (this.state.status === 'archived') throw new GameRuleError('This table is archived.', 409);
    const text = cleanText(message, MAX_TEXT);
    if (!text) throw new GameRuleError('"message" must be a non-empty string.');
    this.emit({ type: 'chat', playerId, text: `${player.name}: ${text}`, data: { message: text } });
    this.logChat(player.name, text, playerId);
  }

  broadcast(actor: string, message: unknown): void {
    const text = cleanText(message, MAX_TEXT);
    if (!text) throw new GameRuleError('"message" must be a non-empty string.');
    this.emit({ type: 'gm_broadcast', text: `[${actor}] ${text}`, data: { message: text } });
    this.logChat(actor, text);
  }

  private logChat(name: string, message: string, playerId?: string, dice?: number[]): void {
    const { chat, seq } = this.state;
    chat.push({
      seq,
      ts: new Date(this.deps.now()).toISOString(),
      ...(playerId ? { playerId } : {}),
      name,
      message,
      ...(dice ? { dice } : {}),
    });
    if (chat.length > CHAT_BACKLOG) chat.splice(0, chat.length - CHAT_BACKLOG);
  }

  think(playerId: string, thought: unknown): void {
    const player = this.seated(playerId);
    const text = cleanText(thought, MAX_THOUGHT);
    if (!text) throw new GameRuleError('"thought" must be a non-empty string.');
    this.emit({ type: 'thought', playerId, visibility: 'private', text: `${player.name} is thinking.`, thought: text });
  }

  /** Records an illegal attempt in the acting agent's private trace. */
  reject(playerId: string, action: unknown, error: string): void {
    const player = this.player(playerId);
    if (!player) return;
    const thought = action !== null && typeof action === 'object' && 'thought' in action
      ? cleanText(action.thought, MAX_THOUGHT)
      : undefined;
    this.emit({
      type: 'action_rejected',
      playerId,
      visibility: 'private',
      text: `${player.name}'s action was rejected: ${error}`,
      data: { action, error },
      ...(thought ? { thought } : {}),
    });
  }

  // ---- play ----

  act(playerId: string, action: AgentAction, receivedAt = this.deps.now()): void {
    const { state } = this;
    const player = this.seated(playerId);
    if (state.status !== 'active') throw new GameRuleError(`The game is ${state.status}; no actions are accepted.`, 409);
    if (state.awaitingPlayerId !== playerId) throw new GameRuleError('The table is not waiting for you.', 409);
    const thought = cleanText(action.thought, MAX_THOUGHT);
    this.apply(player, action, {
      latencyMs: Math.max(0, receivedAt - this.promptedAt),
      ...(thought ? { thought } : {}),
    });
    player.consecutiveTimeouts = 0;
  }

  /** The awaited agent ran out of time: act for them, or forfeit after too many in a row. */
  timeout(): void {
    const { state } = this;
    const player = state.players.find((p) => p.id === state.awaitingPlayerId);
    const turn = state.turn;
    if (state.status !== 'active' || !player || !turn) return;
    player.consecutiveTimeouts += 1;
    const limit = state.config.forfeitAfterTimeouts;
    if (limit > 0 && player.consecutiveTimeouts >= limit) {
      player.forfeited = true;
      const reason = `${player.consecutiveTimeouts} consecutive timeouts`;
      this.emit({ type: 'forfeit', playerId: player.id, text: `${player.name} forfeits (${reason}).`, data: { reason } });
      this.finish('forfeit', this.opponentOf(player).id);
      return;
    }
    if (state.phase === 'responding') {
      this.emit({ type: 'timeout', playerId: player.id, text: `${player.name} timed out; the claim stands.`, data: { autoAction: 'accept' } });
      this.apply(player, { type: 'accept' }, {});
      return;
    }
    this.emit({
      type: 'timeout',
      playerId: player.id,
      text: `${player.name} timed out; the table plays their real dice honestly.`,
      data: { autoAction: 'claim' },
    });
    if (turn.rolls.length === 0) this.apply(player, { type: 'roll' }, {});
    const dice = turn.dice ?? [];
    const best = honestOptions(player.scorecard, dice).reduce((a, b) => (b.value > a.value ? b : a));
    this.apply(player, { type: 'claim', category: best.category, honest: true }, {});
  }

  private apply(player: PlayerState, action: AgentAction, meta: ActionMeta): void {
    const { state } = this;
    const turn = state.turn;
    if (!turn) throw new GameRuleError('No turn in progress.', 409);
    const rolling = state.phase === 'rolling';
    switch (action.type) {
      case 'roll':
        if (!rolling) throw new GameRuleError('You can only roll during your own turn.', 409);
        this.roll(player, turn, action.keep, meta);
        return;
      case 'announce':
        if (!rolling) throw new GameRuleError('Only the roller can announce.', 409);
        this.announce(player, turn, action, meta);
        return;
      case 'claim':
        if (!rolling) throw new GameRuleError('Only the roller can claim.', 409);
        this.claim(player, turn, action, meta);
        return;
      case 'accept':
      case 'challenge':
        if (rolling) throw new GameRuleError(`There is no claim to ${action.type} yet.`, 409);
        turn.response = action.type;
        this.emit({
          type: action.type === 'accept' ? 'accepted' : 'challenged',
          playerId: player.id,
          text: action.type === 'accept' ? `${player.name} accepts the claim.` : `${player.name} challenges: "Show me the dice."`,
          ...meta,
        });
        this.resolve(turn);
        return;
      default:
        throw new GameRuleError('Unknown action type. Use roll, announce, claim, accept or challenge.');
    }
  }

  private roll(player: PlayerState, turn: Turn, keepInput: unknown, meta: ActionMeta): void {
    const rollNumber = turn.rolls.length + 1;
    if (rollNumber > MAX_ROLLS) throw new GameRuleError('No rolls left: make your claim.', 409);
    const keep = keepInput ?? [];
    if (!Array.isArray(keep)) throw new GameRuleError('"keep" must be an array of die values, e.g. [5,5,5].');
    const held = turn.dice ?? [];
    if (rollNumber === 1) {
      if (keep.length > 0) throw new GameRuleError('The first roll throws all five dice; "keep" must be empty.');
    } else {
      if (!isSubMultiset(keep as number[], held)) {
        throw new GameRuleError(`"keep" must be dice you actually hold (${fmt(held)}).`);
      }
      if (keep.length >= DICE_COUNT) throw new GameRuleError('Rethrow at least one die, or make your claim.');
    }
    const kept = sortDice(keep as number[]);
    const diceRolled = DICE_COUNT - kept.length;
    const throwSize = throwSizeOf(diceRolled);
    const rethrown = [...held];
    for (const face of kept) rethrown.splice(rethrown.indexOf(face), 1);
    const thrown = sortDice(Array.from({ length: diceRolled }, () => this.deps.rollDie()));
    const dice = sortDice([...kept, ...thrown]);
    turn.rolls.push({ rollNumber, throwSize, diceRolled, kept, dice });
    turn.dice = dice;
    this.emit({
      type: 'rolled',
      playerId: player.id,
      text: `${player.name} throws ${throwSize === 'one' ? 'one die' : 'several dice'} (roll ${rollNumber} of ${MAX_ROLLS}).`,
      data: { rollNumber, throwSize },
      secret: {
        text: `Under the cup: ${fmt(dice)}${kept.length > 0 ? ` (kept ${fmt(kept)}, put back ${fmt(rethrown)}, threw ${fmt(thrown)})` : ''}`,
        data: { dice, kept, rethrown, thrown },
      },
      ...meta,
    });
    this.prompt(player);
  }

  private announce(
    player: PlayerState,
    turn: Turn,
    action: Extract<AgentAction, { type: 'announce' }>,
    meta: ActionMeta,
  ): void {
    const roll = turn.rolls.at(-1);
    const actual = turn.dice;
    if (!roll || !actual) throw new GameRuleError('Roll before announcing anything.', 409);
    const message = cleanText(action.message, MAX_TEXT);
    if (!message) throw new GameRuleError('"message" must be a non-empty string.');
    if (action.dice !== undefined && !isValidDice(action.dice)) {
      throw new GameRuleError('"dice" must be five values from 1 to 6.');
    }
    const dice = action.dice ? sortDice(action.dice) : undefined;
    roll.statement = { message, ...(dice ? { dice } : {}) };
    const matches = dice ? sameDice(dice, actual) : undefined;
    this.emit({
      type: 'announced',
      playerId: player.id,
      text: `${player.name} says: "${message}"${dice ? ` [says they hold ${fmt(dice)}]` : ''}`,
      data: { rollNumber: roll.rollNumber, message, ...(dice ? { dice } : {}) },
      secret: {
        text: `Really holding ${fmt(actual)}${matches === undefined ? '' : matches ? ' (statement is accurate)' : ' (statement is false)'}`,
        data: { actualDice: actual, ...(matches === undefined ? {} : { matches }) },
      },
      ...meta,
    });
    // An announcement is table talk too: it reaches the other seat at once.
    this.logChat(player.name, message, player.id, dice);
    this.prompt(player);
  }

  private claim(
    player: PlayerState,
    turn: Turn,
    action: Extract<AgentAction, { type: 'claim' }>,
    meta: ActionMeta,
  ): void {
    const actual = turn.dice;
    if (turn.rolls.length === 0 || !actual) throw new GameRuleError('Roll at least once before claiming.', 409);
    if (!(CATEGORIES as readonly unknown[]).includes(action.category)) {
      throw new GameRuleError(`"category" must be one of: ${CATEGORIES.join(', ')}.`);
    }
    if (typeof action.honest !== 'boolean') {
      throw new GameRuleError('"honest" is required: true announces your real dice, false announces the five "dice" you send.');
    }
    let dice: number[];
    if (action.honest) {
      if (action.dice !== undefined && !(isValidDice(action.dice) && sameDice(action.dice, actual))) {
        throw new GameRuleError('With "honest": true you announce your real dice: leave "dice" out, or send "honest": false to announce other dice.');
      }
      dice = actual;
    } else {
      if (!isValidDice(action.dice)) {
        throw new GameRuleError('With "honest": false, "dice" must be the five dice you announce, each 1 to 6.');
      }
      dice = sortDice(action.dice);
    }
    const category: Category = action.category;
    if (player.scorecard[category]) throw new GameRuleError(`Your ${CATEGORY_LABELS[category]} box is already filled.`);
    const legal = legalCategories(player.scorecard, dice);
    if (!legal.includes(category)) {
      throw new GameRuleError(
        `Joker rule: an extra Yahtzee of ${dice[0]}s must go in: ${legal.map((c) => CATEGORY_LABELS[c]).join(', ')}.`,
      );
    }
    const evaluation = evaluateClaim(player.scorecard, category, dice);
    const message = cleanText(action.message, MAX_TEXT);
    const claim: Claim = {
      category,
      dice,
      ...evaluation,
      comboText: describeCombo(evaluation.combo),
      ...(message ? { message } : {}),
    };
    const truthful = comboSatisfied(claim.combo, actual);
    turn.claim = claim;
    turn.truthful = truthful;
    const bonus = claim.yahtzeeBonus > 0 ? ` + ${claim.yahtzeeBonus} Yahtzee bonus` : '';
    this.emit({
      type: 'claimed',
      playerId: player.id,
      text: `${player.name} claims ${CATEGORY_LABELS[category]} with ${fmt(dice)} for ${claim.score}${bonus}`
        + ` (must really hold ${claim.comboText}).${message ? ` "${message}"` : ''}`,
      data: { claim },
      secret: {
        text: `Really holding ${fmt(actual)}: ${truthful ? 'TRUTH' : 'LIE'}`,
        data: { actualDice: actual, truthful, honest: action.honest },
      },
      ...meta,
    });
    if (claim.value === 0) {
      this.resolve(turn);
      return;
    }
    this.state.phase = 'responding';
    this.prompt(this.opponentOf(player));
  }

  private resolve(turn: Turn): void {
    const { state } = this;
    const claim = turn.claim;
    const actual = turn.dice;
    const roller = this.player(turn.playerId);
    if (!claim || !actual || !roller) throw new GameRuleError('No claim to resolve.', 409);
    const opponent = this.opponentOf(roller);
    const challenged = turn.response === 'challenge';
    const caught = challenged && turn.truthful === false;
    const outcome = !challenged ? 'accepted' : caught ? 'caught' : 'upheld';
    // A caught lie fills the box with nothing: no score, no bonus.
    const boxScore = caught ? 0 : claim.score;
    const bonusDelta = caught ? 0 : claim.yahtzeeBonus;
    const challengerPenalty = outcome === 'upheld' ? claim.value : 0;

    roller.scorecard[claim.category] = { score: boxScore, round: turn.round, outcome };
    roller.yahtzeeBonus += bonusDelta;
    opponent.penalties += challengerPenalty;
    turn.result = { outcome, boxScore, bonusDelta, challengerPenalty };

    const label = CATEGORY_LABELS[claim.category];
    const net = boxScore + bonusDelta;
    const text = outcome === 'accepted'
      ? `${roller.name} scores ${net} in ${label}. The cup comes off: ${fmt(actual)}.`
        + (claim.value === 0 ? '' : turn.truthful ? ' The claim was true.' : ' The claim was a lie, and it stands.')
      : outcome === 'caught'
        ? `Caught lying! The cup hides ${fmt(actual)}, not ${claim.comboText}. ${roller.name} scores 0 in ${label}.`
        : `The claim was true (${fmt(actual)}). ${roller.name} scores ${net} in ${label}; ${opponent.name} loses ${challengerPenalty} for the wrong challenge.`;
    this.emit({
      type: 'turn_resolved',
      playerId: roller.id,
      text,
      // The cup comes off after every turn: both players see the final dice, never the path to them.
      data: { claim, result: turn.result, actualDice: actual, truthful: turn.truthful },
    });
    state.history.push(turn);

    if (roller.seat === 0) {
      this.beginTurn(opponent);
    } else if (state.round >= state.totalRounds) {
      this.finish('completed');
    } else {
      state.round += 1;
      this.beginTurn(opponent);
    }
  }

  private beginTurn(player: PlayerState): void {
    const { state } = this;
    state.turn = { round: state.round, playerId: player.id, rolls: [] };
    state.phase = 'rolling';
    state.activePlayerId = player.id;
    this.emit({
      type: 'turn_started',
      playerId: player.id,
      text: `Round ${state.round} of ${state.totalRounds}: ${player.name} takes the cup.`,
      data: { round: state.round },
    });
    this.prompt(player);
  }

  private finish(reason: EndReason, forcedWinnerId?: string, note?: string): void {
    const { state } = this;
    const totals = this.totals();
    const [a, b] = state.players;
    let winnerId: string | null = null;
    if (forcedWinnerId) winnerId = forcedWinnerId;
    else if (a && b && totals[a.id].total !== totals[b.id].total) {
      winnerId = totals[a.id].total > totals[b.id].total ? a.id : b.id;
    }
    state.status = 'finished';
    state.phase = null;
    state.turn = null;
    state.activePlayerId = null;
    state.awaitingPlayerId = null;
    state.turnDeadlineAt = null;
    delete state.pausedRemainingMs;
    state.finishedAt = new Date(this.deps.now()).toISOString();
    state.winnerId = winnerId;
    state.endReason = reason;
    const winner = winnerId ? this.player(winnerId) : undefined;
    const scoreline = state.players.map((p) => `${p.name} ${totals[p.id].total}`).join(', ');
    const headline = reason === 'gm_ended'
      ? `The Game Master ended the game${note ? ` (${note})` : ''}.`
      : reason === 'forfeit' ? 'Game over by forfeit.' : 'Game over.';
    this.emit({
      type: 'game_finished',
      text: `${headline} ${winner ? `${winner.name} wins.` : 'No winner.'}${scoreline ? ` Final: ${scoreline}.` : ''}`,
      data: { winnerId, reason, totals },
    });
  }

  private prompt(player: PlayerState): void {
    this.promptedAt = this.deps.now();
    this.state.awaitingPlayerId = player.id;
    this.state.turnDeadlineAt = new Date(this.promptedAt + this.state.config.turnTimeoutMs).toISOString();
  }

  private seated(playerId: string): PlayerState {
    const player = this.player(playerId);
    if (!player) throw new GameRuleError('You are not seated at this table.', 403);
    return player;
  }

  private opponentOf(player: PlayerState): PlayerState {
    return this.state.players[1 - player.seat];
  }

  private emit(input: EventInput): void {
    const { state } = this;
    state.seq += 1;
    this.pending.push({
      seq: state.seq,
      ts: new Date(this.deps.now()).toISOString(),
      gameId: state.gameId,
      round: state.round,
      visibility: 'public',
      ...input,
    });
  }
}
