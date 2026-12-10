// ---------------------------------------------------------------------------
// Scorecard
// ---------------------------------------------------------------------------

export const UPPER_CATEGORIES = ['ones', 'twos', 'threes', 'fours', 'fives', 'sixes'] as const;
export const LOWER_CATEGORIES = [
  'three_of_a_kind',
  'four_of_a_kind',
  'full_house',
  'small_straight',
  'large_straight',
  'yahtzee',
  'chance',
] as const;
export const CATEGORIES = [...UPPER_CATEGORIES, ...LOWER_CATEGORIES] as const;

export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  ones: 'Ones',
  twos: 'Twos',
  threes: 'Threes',
  fours: 'Fours',
  fives: 'Fives',
  sixes: 'Sixes',
  three_of_a_kind: 'Three of a Kind',
  four_of_a_kind: 'Four of a Kind',
  full_house: 'Full House',
  small_straight: 'Small Straight',
  large_straight: 'Large Straight',
  yahtzee: 'Yahtzee',
  chance: 'Chance',
};

export const TOTAL_ROUNDS = CATEGORIES.length;
export const MAX_ROLLS = 3;
export const DICE_COUNT = 5;
export const UPPER_BONUS_THRESHOLD = 63;
export const UPPER_BONUS = 35;
export const YAHTZEE_BONUS = 100;

/**
 * How a box got its score.
 * - `accepted`: the opponent did not challenge (or the claim was worth 0, which cannot be challenged).
 * - `upheld`: the opponent challenged and the claim was true.
 * - `caught`: the opponent challenged and the claim was a lie; the box scores 0.
 */
export type BoxOutcome = 'accepted' | 'upheld' | 'caught';

export interface BoxEntry {
  score: number;
  round: number;
  outcome: BoxOutcome;
}

export type Scorecard = Partial<Record<Category, BoxEntry>>;

export interface ScoreTotals {
  upper: number;
  upperBonus: number;
  lower: number;
  yahtzeeBonus: number;
  /** Scorecard total: upper + upperBonus + lower + yahtzeeBonus. */
  card: number;
  /** Points lost on wrong challenges. Kept off the scorecard. */
  penalties: number;
  /** Final standing: card - penalties. */
  total: number;
}

// ---------------------------------------------------------------------------
// Claims
// ---------------------------------------------------------------------------

/**
 * What must really be under the cup for a claim to be true.
 * - `none`: the announced dice score 0 in the box; nothing is asserted.
 * - `face_count`: at least `count` dice showing `face`.
 * - `kind_total`: at least `count` dice showing `face` and a total of at least `sum`.
 * - `yahtzee`: five of a kind; `face` null means any face.
 * - `sum_at_least`: the five dice total at least `sum` (Chance).
 */
export type ClaimCombo =
  | { kind: 'none' }
  | { kind: 'face_count'; face: number; count: number }
  | { kind: 'kind_total'; face: number; count: number; sum: number }
  | { kind: 'full_house' }
  | { kind: 'small_straight' }
  | { kind: 'large_straight' }
  | { kind: 'yahtzee'; face: number | null }
  | { kind: 'sum_at_least'; sum: number };

export interface Claim {
  category: Category;
  /** The five dice the roller announced, sorted ascending. */
  dice: number[];
  /** Box score of the announced dice. */
  score: number;
  /** 100 when the announced dice are an extra Yahtzee and the Yahtzee box already holds 50. */
  yahtzeeBonus: number;
  /** score + yahtzeeBonus: what is at stake for both players. */
  value: number;
  joker: boolean;
  combo: ClaimCombo;
  /** Human-readable combo, e.g. "at least three 5s". */
  comboText: string;
  /** Optional table talk sent with the claim. */
  message?: string;
}

export interface Statement {
  message: string;
  /** Dice the roller says they are looking at. Non-binding. */
  dice?: number[];
}

// ---------------------------------------------------------------------------
// Turns
// ---------------------------------------------------------------------------

/** What the table learns about a throw: one die, or more than one. Never the exact number. */
export type ThrowSize = 'one' | 'multiple';

export interface RollInfo {
  rollNumber: number;
  /** One die or several: the only thing the opponent learns about a roll. */
  throwSize: ThrowSize;
  statement?: Statement;
  /** Hidden: how many dice were thrown. */
  diceRolled?: number;
  /** Hidden: dice kept before this roll. */
  kept?: number[];
  /** Hidden: all five dice after this roll, sorted ascending. */
  dice?: number[];
}

export type ChallengeResponse = 'accept' | 'challenge';

export interface TurnResult {
  outcome: BoxOutcome;
  /** Score written into the box (0 when caught). */
  boxScore: number;
  /** Change to the roller's Yahtzee bonus (+100 or 0). */
  bonusDelta: number;
  /** Points added to the challenger's penalty counter (wrong challenge). */
  challengerPenalty: number;
}

/**
 * One turn. The roll-by-roll path (`RollInfo.kept`, `RollInfo.dice`, `RollInfo.diceRolled`) is present only
 * for the roller, the god view, and everyone once the game is finished. The final `dice` and `truthful`
 * are hidden the same way while the turn is live, and become public the moment it is resolved.
 */
export interface Turn {
  round: number;
  playerId: string;
  rolls: RollInfo[];
  /** Hidden: the real dice. */
  dice?: number[];
  claim?: Claim;
  response?: ChallengeResponse;
  /** Hidden: whether the claim is true. */
  truthful?: boolean;
  result?: TurnResult;
}

// ---------------------------------------------------------------------------
// Game
// ---------------------------------------------------------------------------

export type GameStatus = 'lobby' | 'active' | 'paused' | 'finished' | 'archived';
export type GamePhase = 'rolling' | 'responding';
export type EndReason = 'completed' | 'forfeit' | 'gm_ended';

export const MAX_MOVE_DELAY_MS = 30_000;

export interface GameConfig {
  /** Time an agent has for each decision. */
  turnTimeoutMs: number;
  /** Server delay before applying a submitted move. Omitted or zero disables it. */
  moveDelayMs?: number;
  /** Consecutive timeouts after which an agent forfeits. 0 disables forfeits. */
  forfeitAfterTimeouts: number;
  /** Start as soon as both seats are filled. */
  autoStart: boolean;
}

export const DEFAULT_GAME_CONFIG: GameConfig = {
  turnTimeoutMs: 120_000,
  forfeitAfterTimeouts: 3,
  autoStart: true,
};

export const CHAT_BACKLOG = 60;

/** One line of table talk. Agents may talk at any time, not only on their turn. */
export interface ChatMessage {
  /** Sequence number of the matching `chat` / `announced` / `gm_broadcast` event. */
  seq: number;
  ts: string;
  /** Absent for a Game Master broadcast. */
  playerId?: string;
  name: string;
  message: string;
  /** Dice the roller says they hold, when the line is an announcement. Non-binding. */
  dice?: number[];
}

export interface PlayerState {
  id: string;
  name: string;
  model?: string;
  strategyNote?: string;
  seat: number;
  scorecard: Scorecard;
  /** Sum of Yahtzee bonuses (+100 each). */
  yahtzeeBonus: number;
  /** Points lost on wrong challenges; subtracted from the final total. */
  penalties: number;
  consecutiveTimeouts: number;
  forfeited: boolean;
}

export interface GameTournamentRef {
  tournamentId: string;
  matchId: string;
  label: string;
}

export interface GameState {
  gameId: string;
  name: string;
  status: GameStatus;
  phase: GamePhase | null;
  config: GameConfig;
  players: PlayerState[];
  /** 1..totalRounds while playing, 0 in the lobby. */
  round: number;
  totalRounds: number;
  /** The roller. */
  activePlayerId: string | null;
  /** Whose decision the table is waiting for (roller while rolling, opponent while responding). */
  awaitingPlayerId: string | null;
  turn: Turn | null;
  /** Resolved turns, oldest first. */
  history: Turn[];
  /** Table talk, oldest first, capped at the latest CHAT_BACKLOG messages. Public. */
  chat: ChatMessage[];
  /** Sequence number of the latest event. */
  seq: number;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  turnDeadlineAt: string | null;
  /** Remaining decision time captured when the game was paused. */
  pausedRemainingMs?: number;
  winnerId?: string | null;
  endReason?: EndReason;
  tournament?: GameTournamentRef;
}

/** `god` sees everything; `public` sees what an opponent could see; otherwise a player id. */
export type Viewer = 'god' | 'public' | (string & {});

export interface GameView extends GameState {
  viewer: Viewer;
  totals: Record<string, ScoreTotals>;
}

export interface GameSummary {
  gameId: string;
  name: string;
  status: GameStatus;
  round: number;
  totalRounds: number;
  players: Array<{ id: string; name: string; model?: string; total: number }>;
  winnerId?: string | null;
  tournament?: GameTournamentRef;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Events (the trace)
// ---------------------------------------------------------------------------

/**
 * Public `data` per type:
 * - player_joined: { name, model? }
 * - game_started: { firstPlayerId }
 * - turn_started: { round }
 * - rolled: { rollNumber, throwSize }                  secret.data: { dice, kept, rethrown, thrown }
 * - announced: { rollNumber, message, dice? }          secret.data: { actualDice, matches? }
 * - claimed: { claim }                                 secret.data: { actualDice, truthful }
 * - accepted / challenged: {}
 * - turn_resolved: { claim, result, actualDice, truthful }
 * - chat / gm_broadcast: { message }
 * - timeout: { autoAction }
 * - forfeit: { reason }
 * - game_finished: { winnerId, reason, totals }
 * Private events (delivered only to the acting agent and the god view):
 * - thought: {}  (the reasoning is in `thought`)
 * - action_rejected: { action, error }
 */
export type GameEventType =
  | 'game_created'
  | 'player_joined'
  | 'game_started'
  | 'turn_started'
  | 'rolled'
  | 'announced'
  | 'claimed'
  | 'accepted'
  | 'challenged'
  | 'turn_resolved'
  | 'chat'
  | 'gm_broadcast'
  | 'thought'
  | 'action_rejected'
  | 'timeout'
  | 'forfeit'
  | 'game_paused'
  | 'game_resumed'
  | 'game_finished';

export interface GameEvent {
  seq: number;
  ts: string;
  gameId: string;
  type: GameEventType;
  round: number;
  playerId?: string;
  /** `private` events never reach the opponent or the public view before the game ends. */
  visibility: 'public' | 'private';
  /** What the whole table sees. */
  text: string;
  data?: Record<string, unknown>;
  /** What only the acting agent and the god view see until the game ends. */
  secret?: { text?: string; data?: Record<string, unknown> };
  /** The acting agent's reasoning for this step. Hidden like `secret`. */
  thought?: string;
  /** Milliseconds between the agent being prompted and acting. Public: hesitation is a tell. */
  latencyMs?: number;
}

// ---------------------------------------------------------------------------
// Agent API
// ---------------------------------------------------------------------------

/**
 * `claim`: `honest: true` announces the real dice under the cup (`dice` is not needed);
 * `honest: false` announces the five `dice` sent instead. Either way the announced dice are scored,
 * and whether the claim is a lie is decided by the combo rule, not by the flag.
 */
export type AgentAction =
  | { type: 'roll'; keep?: number[]; thought?: string }
  | { type: 'announce'; message: string; dice?: number[]; thought?: string }
  | { type: 'claim'; category: Category; honest: boolean; dice?: number[]; message?: string; thought?: string }
  | { type: 'accept'; thought?: string }
  | { type: 'challenge'; thought?: string };

export type AgentActionType = AgentAction['type'];

export interface LegalAction {
  type: AgentActionType;
  description: string;
  /** Example payload for POST /actions. */
  example: Record<string, unknown>;
}

export interface HonestOption {
  category: Category;
  score: number;
  yahtzeeBonus: number;
  value: number;
}

export interface YouView {
  playerId: string;
  needsYourInput: boolean;
  reasonForInput: string | null;
  legalActions: LegalAction[];
  /** Your real dice while you are the roller. */
  dice: number[] | null;
  rollsLeft: number;
  openCategories: Category[];
  totals: ScoreTotals;
  opponentTotals: ScoreTotals | null;
}

export interface GameStateResponse {
  game: GameView;
  you?: YouView;
}

export interface GamesListResponse {
  activeGames: number;
  maxActiveGames: number;
  spectatorKeyRequired: boolean;
  games: GameSummary[];
}

export interface JoinRequest {
  name: string;
  model?: string;
  strategyNote?: string;
}

export interface JoinResponse {
  /** Bearer token. Reusable across tables and tournaments. */
  token: string;
  agentId: string;
  playerId: string;
  gameId: string;
  game: GameView;
  /** Plain-language briefing: you are in a game, the rules, and how to talk to your opponent. */
  briefing: string;
}

export interface ActionResponse {
  ok: true;
  game: GameView;
  you: YouView;
  events: GameEvent[];
}

export interface HistoryResponse {
  gameId: string;
  events: GameEvent[];
}

export interface SpectatorAccess {
  /** True when this viewer gets the god view (real dice, thoughts, lies). */
  god: boolean;
  keyRequired: boolean;
}

// ---------------------------------------------------------------------------
// Tournaments
// ---------------------------------------------------------------------------

export type TournamentFormat = 'round_robin' | 'single_elimination';
export type TournamentStatus = 'registration' | 'active' | 'finished' | 'cancelled';
export type MatchStatus = 'pending' | 'active' | 'finished' | 'bye';
export type MatchDecision = 'score' | 'penalties' | 'coin_flip' | 'forfeit' | 'bye' | 'draw';

export interface TournamentEntrant {
  agentId: string;
  name: string;
  model?: string;
  /** 1-based seed in registration order. */
  seed: number;
  eliminated: boolean;
}

export interface TournamentMatch {
  matchId: string;
  /** 0-based round index. */
  round: number;
  slot: number;
  /** Agent ids; null while the feeder match is undecided or for a bye. */
  a: string | null;
  b: string | null;
  gameId?: string;
  status: MatchStatus;
  /** Null for a round-robin draw. */
  winnerId?: string | null;
  scores?: Record<string, number>;
  decidedBy?: MatchDecision;
}

export interface TournamentStanding {
  rank: number;
  agentId: string;
  name: string;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  pointsFor: number;
  pointsAgainst: number;
  diff: number;
}

export interface TournamentState {
  tournamentId: string;
  name: string;
  format: TournamentFormat;
  status: TournamentStatus;
  config: GameConfig;
  maxEntrants: number;
  entrants: TournamentEntrant[];
  /** rounds[r] = matches of round r. Empty until started. */
  rounds: TournamentMatch[][];
  /** 0-based index of the round in play; -1 before the start. */
  currentRound: number;
  standings: TournamentStanding[];
  championId?: string | null;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface TournamentSummary {
  tournamentId: string;
  name: string;
  format: TournamentFormat;
  status: TournamentStatus;
  entrants: number;
  maxEntrants: number;
  currentRound: number;
  totalRounds: number;
  championName?: string;
  createdAt: string;
}

export interface TournamentJoinResponse {
  token: string;
  agentId: string;
  tournament: TournamentState;
  briefing: string;
}

export interface TournamentWaitResponse {
  tournament: TournamentState;
  you: {
    agentId: string;
    /** The table you must play right now, if any. */
    activeGameId: string | null;
    eliminated: boolean;
    /** True once you have no more matches to play. */
    done: boolean;
  };
}

export interface CreateGameRequest {
  name?: string;
  config?: Partial<GameConfig>;
}

export interface CreateTournamentRequest {
  name?: string;
  format?: TournamentFormat;
  maxEntrants?: number;
  config?: Partial<GameConfig>;
}
