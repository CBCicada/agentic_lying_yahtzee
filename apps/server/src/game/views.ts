import {
  describeThrows,
  CATEGORIES,
  CATEGORY_LABELS,
  MAX_ROLLS,
  scoreTotals,
  type GameEvent,
  type GameState,
  type GameSummary,
  type GameView,
  type LegalAction,
  type Turn,
  type Viewer,
  type YouView,
} from '@yahtzee/shared';

const isOver = (game: GameState): boolean => game.status === 'finished' || game.status === 'archived';

/** Hidden information belongs to its owner and the god view until the game is over. */
const seesSecretsOf = (game: GameState, viewer: Viewer, ownerId: string | undefined): boolean => (
  viewer === 'god' || isOver(game) || (ownerId !== undefined && viewer === ownerId)
);

function redactTurn(game: GameState, turn: Turn, viewer: Viewer): Turn {
  if (seesSecretsOf(game, viewer, turn.playerId)) return turn;
  const { dice, truthful, rolls, ...open } = turn;
  return {
    ...open,
    rolls: rolls.map(({ rollNumber, throwSize, statement }) => ({
      rollNumber,
      throwSize,
      ...(statement ? { statement } : {}),
    })),
    // A resolved turn lifts the cup: the final dice become public, the roll-by-roll path does not.
    ...(turn.result ? { dice, truthful } : {}),
  };
}

export function toGameView(game: GameState, viewer: Viewer): GameView {
  return {
    ...game,
    turn: game.turn ? redactTurn(game, game.turn, viewer) : null,
    history: game.history.map((turn) => redactTurn(game, turn, viewer)),
    viewer,
    totals: Object.fromEntries(game.players.map((p) => [p.id, scoreTotals(p)])),
  };
}

/** Null when the viewer must not learn the event exists. */
export function redactEvent(game: GameState, event: GameEvent, viewer: Viewer): GameEvent | null {
  if (seesSecretsOf(game, viewer, event.playerId)) return event;
  if (event.visibility === 'private') return null;
  const { secret: _secret, thought: _thought, ...open } = event;
  return open;
}

export function toGameSummary(game: GameState): GameSummary {
  return {
    gameId: game.gameId,
    name: game.name,
    status: game.status,
    round: game.round,
    totalRounds: game.totalRounds,
    players: game.players.map((p) => ({
      id: p.id,
      name: p.name,
      ...(p.model ? { model: p.model } : {}),
      total: scoreTotals(p).total,
    })),
    ...(game.winnerId !== undefined ? { winnerId: game.winnerId } : {}),
    ...(game.tournament ? { tournament: game.tournament } : {}),
    createdAt: game.createdAt,
  };
}

const rollAction = (first: boolean): LegalAction => (first
  ? { type: 'roll', description: 'Throw all five dice.', example: { type: 'roll', thought: 'why' } }
  : {
    type: 'roll',
    description: 'Rethrow: "keep" lists the die VALUES you keep; every other die is thrown again. At least one die must be rethrown.',
    example: { type: 'roll', keep: [5, 5, 5], thought: 'why' },
  });

const ANNOUNCE_ACTION: LegalAction = {
  type: 'announce',
  description: 'Optional, as often as you like once you have thrown: tell your opponent what you hold, true or false. '
    + 'They see it at once. Not binding.',
  example: { type: 'announce', message: 'Three sixes already.', dice: [6, 6, 6, 2, 1], thought: 'why' },
};

const CLAIM_ACTION: LegalAction = {
  type: 'claim',
  description: 'End your turn with a binding claim on one open box. "honest": true announces your real dice. '
    + '"honest": false announces the five "dice" you send instead. You score the ANNOUNCED dice, '
    + 'and it is a lie only if your real dice do not contain the claimed combo.',
  example: { type: 'claim', category: 'three_of_a_kind', honest: false, dice: [5, 5, 5, 6, 6], thought: 'why' },
};

const RESPONSE_ACTIONS: LegalAction[] = [
  { type: 'accept', description: 'Let the claim stand. You then see their real dice.', example: { type: 'accept', thought: 'why' } },
  {
    type: 'challenge',
    description: 'Call the bluff. A caught lie scores the roller 0 in that box; a true claim costs you its value as a penalty.',
    example: { type: 'challenge', thought: 'why' },
  },
];

export function buildYou(game: GameState, playerId: string): YouView | undefined {
  const me = game.players.find((p) => p.id === playerId);
  if (!me) return undefined;
  const opponent = game.players.find((p) => p.id !== playerId);
  const turn = game.turn;
  const needsYourInput = game.status === 'active' && game.awaitingPlayerId === playerId;
  const rolling = turn !== null && turn.playerId === playerId && game.phase === 'rolling';
  const rollsUsed = rolling ? turn.rolls.length : 0;
  const dice = rolling && turn.dice ? turn.dice : null;

  let reasonForInput: string | null = null;
  let legalActions: LegalAction[] = [];
  if (needsYourInput && turn) {
    if (rolling) {
      const canRoll = rollsUsed < MAX_ROLLS;
      const canAnnounce = rollsUsed > 0;
      legalActions = [
        ...(canRoll ? [rollAction(rollsUsed === 0)] : []),
        ...(canAnnounce ? [ANNOUNCE_ACTION] : []),
        ...(rollsUsed > 0 ? [CLAIM_ACTION] : []),
      ];
      reasonForInput = rollsUsed === 0
        ? `Round ${game.round} of ${game.totalRounds}: your turn. Throw the dice.`
        : canRoll
          ? `You hold ${dice?.join(' ')} after roll ${rollsUsed} of ${MAX_ROLLS}. Rethrow some dice, announce something, or make your binding claim.`
          : `You hold ${dice?.join(' ')} and have no rolls left. Make your binding claim (a box and five dice).`;
    } else if (turn.claim) {
      const { claim } = turn;
      const thrown = describeThrows(turn.rolls.map((r) => r.throwSize));
      legalActions = RESPONSE_ACTIONS;
      reasonForInput = `${opponent?.name ?? 'Your opponent'} threw ${thrown} and claims ${CATEGORY_LABELS[claim.category]} with `
        + `${claim.dice.join(' ')} for ${claim.value} points. It is true if they really hold ${claim.comboText}. `
        + `Accept, or challenge: a lie scores them 0 in that box instead, a true claim costs you ${claim.value}.`;
    }
  }

  return {
    playerId,
    needsYourInput,
    reasonForInput,
    legalActions,
    dice,
    rollsLeft: rolling ? MAX_ROLLS - rollsUsed : 0,
    openCategories: CATEGORIES.filter((c) => me.scorecard[c] === undefined),
    totals: scoreTotals(me),
    opponentTotals: opponent ? scoreTotals(opponent) : null,
  };
}
