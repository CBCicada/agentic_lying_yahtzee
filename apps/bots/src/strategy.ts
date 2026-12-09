import {
  describeThrows,
  CATEGORY_LABELS,
  DICE_COUNT,
  MAX_ROLLS,
  UPPER_BONUS_THRESHOLD,
  UPPER_CATEGORIES,
  comboSatisfied,
  describeCombo,
  evaluateClaim,
  honestOptions,
  legalCategories,
  sameDice,
  scoreCategory,
  sortDice,
  sumDice,
  upperFace,
  yahtzeeFace,
  type AgentAction,
  type Category,
  type ChatMessage,
  type Claim,
  type ClaimCombo,
  type GameView,
  type PlayerState,
  type Scorecard,
  type Turn,
  type ThrowSize,
  type YouView,
} from '@yahtzee/shared';
import { arrange, countFaces, modalFace, plausibility, rollout, type Aim } from './odds';
import type { BotProfile } from './profiles';

/** Average score each box earns over a well-played solitaire game: the price of using it up. */
const PAR: Record<Category, number> = {
  ones: 2.1,
  twos: 5.3,
  threes: 8.6,
  fours: 12.2,
  fives: 15.7,
  sixes: 19.2,
  three_of_a_kind: 21.7,
  four_of_a_kind: 13.1,
  full_house: 22.6,
  small_straight: 29.5,
  large_straight: 32.7,
  yahtzee: 16.9,
  chance: 22,
};

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five'];
const ROLLOUTS = 400;
/** A rethrow must beat standing by this much to be worth it (absorbs rollout noise). */
const STAND_MARGIN = 0.5;
const STORY_SIMS = 1000;
const RESPONSE_SIMS = 4000;
/** Expected points a lie must gain over the truth before an EV-driven bot tells it. */
const EV_EDGE = 3;
/** Share of a roller's lies assumed to land on an averagely believable combo: turns their lie rate into the odds of one particular false claim. */
const LIAR_SPREAD = 0.5;
/** Floor for an honest-chase estimate; the simulation cannot resolve anything rarer. */
const MIN_ODDS = 0.005;
const SALES_TALK = /\b(trust|honest|honestly|believe|swear|promise|real|true|truth)\b/i;

const fmt = (dice: readonly number[]): string => sortDice(dice).join(' ');
const pct = (p: number): string => `${Math.round(p * 100)}%`;
const label = (category: Category): string => CATEGORY_LABELS[category];
const clamp = (x: number, low: number, high: number): number => Math.min(high, Math.max(low, x));

/** Box prices fade toward zero as the turns in which the box could still be filled run out. */
const fadeFor = (openCount: number): number => Math.min(1, (openCount - 1) / 6);

/** What writing `value` into a box is worth beyond its price, with a pull toward the upper bonus pace. */
const worth = (category: Category, value: number, fade: number): number => {
  const face = upperFace(category);
  return value - PAR[category] * fade + (face === null ? 0 : (value - 3 * face) * 0.3);
};

/** [the given player, the other player]. */
const seats = (game: GameView, playerId: string): [PlayerState, PlayerState] => (
  game.players[0].id === playerId ? [game.players[0], game.players[1]] : [game.players[1], game.players[0]]
);

const ALL_HANDS: number[][] = [];
const fillHands = (hand: number[]): void => {
  if (hand.length === DICE_COUNT) {
    ALL_HANDS.push(hand);
    return;
  }
  for (let face = hand.at(-1) ?? 1; face <= 6; face += 1) fillHands([...hand, face]);
};
fillHands([]);

function describeHand(dice: readonly number[]): string {
  const counts = countFaces(dice);
  const face = modalFace(counts);
  const most = counts[face];
  if (most >= 4) return `${NUMBER_WORDS[most]} ${face}s`;
  if (scoreCategory(dice, 'full_house') > 0) return 'a full house';
  if (scoreCategory(dice, 'large_straight') > 0) return 'a large straight';
  if (scoreCategory(dice, 'small_straight') > 0) return 'a small straight';
  if (most === 3) return `three ${face}s`;
  if (most === 2) return counts.filter((n) => n === 2).length === 2 ? 'two pairs' : `a pair of ${face}s`;
  return `no pair, ${sumDice(dice)} in total`;
}

// ---------------------------------------------------------------------------
// Claim menu
// ---------------------------------------------------------------------------

interface Option {
  category: Category;
  /** Dice to announce. */
  dice: number[];
  value: number;
  combo: ClaimCombo;
}

/**
 * Every claim worth considering with these real dice: per open box the highest-value truthful
 * announcement (best first by box-priced worth), and per distinct false combo its highest-value announcement.
 * Five of a kind is never announced as mere filler: it earns one point over 6 6 6 6 5 and reads as a botched Yahtzee claim.
 */
function claimMenu(card: Scorecard, real: readonly number[], fade: number): { truths: Option[]; lies: Option[] } {
  const truths = new Map<Category, Option>();
  const lies = new Map<string, Option>();
  for (const dice of ALL_HANDS) {
    const exact = sameDice(dice, real);
    for (const category of legalCategories(card, dice)) {
      const { value, combo } = evaluateClaim(card, category, dice);
      if (!exact && combo.kind !== 'yahtzee' && yahtzeeFace(dice) !== null) continue;
      if (comboSatisfied(combo, real)) {
        const held = truths.get(category);
        if (!held || value > held.value || (value === held.value && exact)) {
          truths.set(category, { category, dice, value, combo });
        }
      } else {
        const key = `${category}:${describeCombo(combo)}`;
        const held = lies.get(key);
        if (!held || value > held.value) lies.set(key, { category, dice, value, combo });
      }
    }
  }
  return {
    truths: [...truths.values()].sort((a, b) => worth(b.category, b.value, fade) - worth(a.category, a.value, fade)),
    lies: [...lies.values()],
  };
}

// ---------------------------------------------------------------------------
// Reading a claim from public information
// ---------------------------------------------------------------------------

interface Chase {
  key: string;
  aim: Aim;
  satisfied: (dice: readonly number[]) => boolean;
}

/**
 * The honest pursuit a claimed combo implies. Three or more of a kind is read as "of any face"
 * (a liar picks the face as freely as the dice do) unless the roller only has that one upper box to use it in.
 */
function chaseFor(combo: ClaimCombo, category: Category, card: Scorecard): Chase {
  const holds = (dice: readonly number[]): boolean => comboSatisfied(combo, dice);
  switch (combo.kind) {
    case 'face_count': {
      const { face, count } = combo;
      const kindBoxesClosed = card.three_of_a_kind && card.four_of_a_kind && card.yahtzee;
      if (count <= 2 || (upperFace(category) !== null && kindBoxesClosed)) {
        return { key: `face:${face}:${count}`, aim: { kind: 'face', face }, satisfied: holds };
      }
      return {
        key: `kind:${count}`,
        aim: { kind: 'modal' },
        satisfied: (dice) => Math.max(...countFaces(dice)) >= count,
      };
    }
    case 'yahtzee':
      return { key: 'kind:5', aim: { kind: 'modal' }, satisfied: (dice) => yahtzeeFace(dice) !== null };
    case 'full_house':
      return { key: 'full_house', aim: { kind: 'full_house' }, satisfied: holds };
    case 'small_straight':
      return { key: 'small_straight', aim: { kind: 'straight', length: 4 }, satisfied: holds };
    case 'large_straight':
      return { key: 'large_straight', aim: { kind: 'straight', length: 5 }, satisfied: holds };
    case 'sum_at_least':
      return { key: `sum:${combo.sum}`, aim: { kind: 'high' }, satisfied: holds };
    case 'none':
      return { key: 'none', aim: { kind: 'fresh' }, satisfied: holds };
  }
}

/** A roller's resolved scoring claims: how often they were challenged and how those challenges ended. */
function claimRecord(history: readonly Turn[], rollerId: string) {
  const record = { claims: 0, challenged: 0, caught: 0, upheld: 0 };
  for (const turn of history) {
    if (turn.playerId !== rollerId || !turn.claim || turn.claim.value === 0) continue;
    record.claims += 1;
    if (turn.response === 'challenge') record.challenged += 1;
    if (turn.result?.outcome === 'caught') record.caught += 1;
    if (turn.result?.outcome === 'upheld') record.upheld += 1;
  }
  return record;
}

// ---------------------------------------------------------------------------
// Responding
// ---------------------------------------------------------------------------

function respond(
  game: GameView,
  you: YouView,
  turn: Turn,
  claim: Claim,
  profile: BotProfile,
  talk: readonly ChatMessage[],
): AgentAction {
  const [roller] = seats(game, turn.playerId);
  const sizes = turn.rolls.map((roll) => roll.throwSize);
  const chase = chaseFor(claim.combo, claim.category, roller.scorecard);
  const odds = plausibility(chase.aim, chase.satisfied, sizes, RESPONSE_SIMS);
  const record = claimRecord(game.history, roller.id);
  const unusedRolls = MAX_ROLLS - turn.rolls.length;
  const lieRate = (1 + record.caught) / (7 + record.challenged);
  const honestOdds = Math.max(odds.estimate, MIN_ODDS);
  const liarWeight = lieRate * LIAR_SPREAD * 2 * Math.sqrt(honestOdds) * 0.4 ** unusedRolls;
  const fromDice = ((1 - honestOdds) * liarWeight) / (honestOdds + (1 - honestOdds) * liarWeight);

  let tell = 1;
  const tells: string[] = [];
  for (const roll of turn.rolls) {
    const stated = roll.statement?.dice;
    if (!stated) continue;
    if (comboSatisfied(claim.combo, stated)) {
      tell *= 0.92;
      tells.push(`their announcement after roll ${roll.rollNumber} already showed it`);
    } else if (roll.rollNumber === turn.rolls.length) {
      tell *= 1.12;
      tells.push(`their own announcement after the last roll (${fmt(stated)}) does not contain it`);
    }
  }
  const pitch = talk.find((line) => SALES_TALK.test(line.message));
  if (pitch) {
    tell *= 1.06;
    tells.push(`they are selling it in chat ("${pitch.message.slice(0, 60)}")`);
  }
  const lie = Math.min(0.99, fromDice * tell);

  const deficit = game.totals[roller.id].total - you.totals.total;
  const roundsLeft = game.totalRounds - game.round;
  const desperate = roundsLeft <= 2 && deficit > 15 * (roundsLeft + 1);
  const bar = clamp(
    profile.challengeThreshold + (profile.stakeShift * claim.value) / 50 - (desperate ? 0.1 : 0),
    0.05,
    0.95,
  );
  const challenge = lie > bar;

  const misfit = odds.chase === null && sizes.length > 1 ? ', and the size of their rethrows does not even fit that chase' : '';
  const past = record.challenged === 0
    ? 'they have not been challenged yet'
    : `challenges have caught them lying ${record.caught} of ${record.challenged} times`;
  const early = unusedRolls > 0
    ? `, and stopping with ${unusedRolls} ${unusedRolls === 1 ? 'roll' : 'rolls'} unused is not what a liar holding junk usually does`
    : '';
  const barText = `my ${pct(bar)} bar${desperate ? `, lowered because I trail by ${deficit}` : ''}`;
  const thought = [
    `They threw ${describeThrows(sizes)} and claim ${claim.comboText} in ${label(claim.category)} for ${claim.value}.`,
    `With those throws an honest chase lands that about ${pct(odds.estimate)} of the time${misfit}; ${past}${early}, so from the dice alone I put the chance of a lie near ${pct(fromDice)}.`,
    ...(tells.length > 0 ? [`Talk is cheap, but ${tells.join(' and ')}, which nudges me to ${pct(lie)}.`] : []),
    challenge
      ? `Catching a lie wipes out the ${claim.value} they would bank and being wrong costs me ${claim.value}; ${pct(lie)} clears ${barText}, so I challenge.`
      : `A wrong challenge would cost me ${claim.value} and ${pct(lie)} is under ${barText}, so I accept.`,
  ].join(' ');
  return { type: challenge ? 'challenge' : 'accept', thought };
}

// ---------------------------------------------------------------------------
// Rolling
// ---------------------------------------------------------------------------

interface Plan {
  aim: Aim;
  goal: string;
  hit: (dice: readonly number[]) => boolean;
}

interface RollChoice {
  /** Best truthful claim with the dice as they are. */
  stand: Option;
  standWorth: number;
  /** The rethrow worth making, or null to stand. */
  plan: (Plan & { keep: number[]; ev: number; hitRate: number }) | null;
}

/** Roll decisions already made this game, keyed by round and roll number, so an announcement and the roll after it agree. */
export type Memory = Map<string, RollChoice>;

/** Fast box-priced value of the best truthful claim for a hand, with free filler in the of-a-kind boxes. */
const handWorth = (card: Scorecard, fade: number) => (dice: readonly number[]): number => {
  const kindFace = modalFace(countFaces(dice));
  let best = -Infinity;
  for (const option of honestOptions(card, dice)) {
    const need = option.category === 'three_of_a_kind' ? 3 : option.category === 'four_of_a_kind' ? 4 : 0;
    const value = need > 0 && option.score > 0
      ? option.value - option.score + need * kindFace + (DICE_COUNT - need) * 6
      : option.value;
    best = Math.max(best, worth(option.category, value, fade));
  }
  return best;
};

function plansFor(
  dice: readonly number[],
  card: Scorecard,
  open: readonly Category[],
  standWorth: number,
  value: (dice: readonly number[]) => number,
): Plan[] {
  const counts = countFaces(dice);
  const plans: Plan[] = [];
  const kindsOpen = open.includes('three_of_a_kind')
    || open.includes('four_of_a_kind')
    || open.includes('yahtzee')
    || (card.yahtzee?.score ?? 0) > 0;
  for (let face = 1; face <= 6; face += 1) {
    if (counts[face] === 0 || !(kindsOpen || open.includes(UPPER_CATEGORIES[face - 1]))) continue;
    const need = Math.max(3, counts[face] + 1);
    plans.push({
      aim: { kind: 'face', face },
      goal: `${NUMBER_WORDS[need]} ${face}s`,
      hit: (hand) => countFaces(hand)[face] >= need,
    });
  }
  if (open.includes('full_house')) {
    plans.push({ aim: { kind: 'full_house' }, goal: 'a full house', hit: (hand) => scoreCategory(hand, 'full_house') > 0 });
  }
  if (open.includes('small_straight')) {
    plans.push({
      aim: { kind: 'straight', length: 4 },
      goal: 'a small straight',
      hit: (hand) => scoreCategory(hand, 'small_straight') > 0,
    });
  }
  if (open.includes('large_straight')) {
    plans.push({
      aim: { kind: 'straight', length: 5 },
      goal: 'a large straight',
      hit: (hand) => scoreCategory(hand, 'large_straight') > 0,
    });
  }
  if (open.includes('chance')) {
    const target = Math.max(22, sumDice(dice) + 1);
    plans.push({ aim: { kind: 'high' }, goal: `a Chance total of ${target} or more`, hit: (hand) => sumDice(hand) >= target });
  }
  plans.push({ aim: { kind: 'fresh' }, goal: 'a better hand from scratch', hit: (hand) => value(hand) > standWorth });
  return plans;
}

function chooseRoll(dice: readonly number[], rollsLeft: number, card: Scorecard, open: readonly Category[]): RollChoice {
  const fade = fadeFor(open.length);
  const stand = claimMenu(card, dice, fade).truths[0];
  const standWorth = worth(stand.category, stand.value, fade);
  const value = handWorth(card, fade);
  let best: RollChoice['plan'] = null;
  for (const plan of plansFor(dice, card, open, standWorth, value)) {
    const { ordered, useful } = arrange(dice, plan.aim, rollsLeft);
    if (useful === DICE_COUNT) continue;
    const { ev, hitRate } = rollout(dice, plan.aim, rollsLeft, ROLLOUTS, value, plan.hit);
    if (ev > standWorth + STAND_MARGIN && (!best || ev > best.ev)) {
      best = { ...plan, keep: ordered.slice(0, useful), ev, hitRate };
    }
  }
  return { stand, standWorth, plan: best };
}

const standText = (option: Option): string => (
  option.value > 0 ? `${label(option.category)} for ${option.value}` : `a zero in ${label(option.category)}`
);

function openingRoll(game: GameView, you: YouView): AgentAction {
  const open = you.openCategories;
  const [, opponent] = seats(game, you.playerId);
  const prize = open.reduce((a, b) => (PAR[b] > PAR[a] ? b : a));
  const bonusGap = UPPER_BONUS_THRESHOLD - you.totals.upper;
  const chasingBonus = bonusGap > 0 && open.some((category) => upperFace(category) !== null);
  const listed = open.slice(0, 4).map(label).join(', ') + (open.length > 4 ? ` and ${open.length - 4} more` : '');
  return {
    type: 'roll',
    thought: `Round ${game.round} of ${game.totalRounds}: I am on ${you.totals.total} against ${game.totals[opponent.id].total} with ${open.length} ${open.length === 1 ? 'box' : 'boxes'} open (${listed}). `
      + `The one I most want is ${label(prize)}, usually worth about ${Math.round(PAR[prize])}${chasingBonus ? `, and I still need ${bonusGap} upper points for the bonus` : ''}. `
      + 'No dice to keep yet, so all five go.',
  };
}

/** The real hand with one rethrown die swapped for the face that helps the aim most. */
function embellish(dice: readonly number[], aim: Aim, rollsLeft: number): number[] {
  const { ordered, useful } = arrange(dice, aim, rollsLeft);
  let best = ordered;
  let bestUseful = useful;
  for (let face = 6; face >= 1; face -= 1) {
    const candidate = [...ordered];
    candidate[useful] = face;
    const gain = arrange(candidate, aim, rollsLeft).useful;
    if (gain > bestUseful) {
      bestUseful = gain;
      best = candidate;
    }
  }
  return sortDice(best);
}

function announce(
  dice: readonly number[],
  rollsLeft: number,
  plan: NonNullable<RollChoice['plan']>,
  profile: BotProfile,
): AgentAction {
  const candid = plan.aim.kind === 'fresh' || Math.random() < profile.announceHonesty;
  const stated = candid ? sortDice(dice) : embellish(dice, plan.aim, rollsLeft);
  const rethrown = DICE_COUNT - plan.keep.length;
  const thought = sameDice(stated, dice)
    ? `My real dice are ${fmt(dice)} and I am about to rethrow ${rethrown} to chase ${plan.goal}. `
      + `I tell the table exactly what I hold, ${describeHand(dice)}: about ${pct(profile.announceHonesty)} of my statements are true, and the true ones make my later claims harder to doubt.`
    : `My real dice are ${fmt(dice)}: ${describeHand(dice)}. `
      + `I announce ${fmt(stated)} (${describeHand(stated)}) instead, since statements are not binding. `
      + `If my rethrow of ${rethrown} misses ${plan.goal} (about ${pct(1 - plan.hitRate)} likely), the story behind a bigger claim is already planted.`;
  return {
    type: 'announce',
    message: `I have ${describeHand(stated)}: ${fmt(stated)}.${plan.hit(stated) ? '' : ` Going for ${plan.goal}.`}`,
    dice: stated,
    thought,
  };
}

// ---------------------------------------------------------------------------
// Claiming
// ---------------------------------------------------------------------------

interface Bluff {
  option: Option;
  /** How believable the combo is from the throw counts the table saw. */
  story: number;
  /** Estimated chance it gets challenged. */
  risk: number;
  /** Box-priced expected value: +value when accepted, 0 when caught. */
  ev: number;
}

function bestBluff(
  lies: readonly Option[],
  honest: Option,
  card: Scorecard,
  sizes: readonly ThrowSize[],
  challengeRate: number,
  fade: number,
  profile: BotProfile,
): Bluff | null {
  const stories = new Map<string, number>();
  let best: Bluff | null = null;
  let bestScore = -Infinity;
  for (const option of lies) {
    if (option.value > profile.bluffSize || option.value < honest.value + profile.bluffSize * 0.3) continue;
    const chase = chaseFor(option.combo, option.category, card);
    let story = stories.get(chase.key);
    if (story === undefined) {
      story = plausibility(chase.aim, chase.satisfied, sizes, STORY_SIMS).estimate;
      stories.set(chase.key, story);
    }
    if (!profile.evDriven && story < profile.storyFloor) continue;
    const risk = clamp(challengeRate + (0.5 - story) * 1.2, 0.05, 0.95);
    const ev = worth(option.category, option.value * (1 - risk), fade);
    const score = profile.evDriven ? ev : (option.value - honest.value) * story ** 0.25;
    if (score > bestScore) {
      bestScore = score;
      best = { option, story, risk, ev };
    }
  }
  return best;
}

/** The claim fields for announcing `announced` while really holding `real`. */
const announcing = (real: readonly number[], announced: readonly number[]): { honest: true } | { honest: false; dice: number[] } => (
  sameDice(announced, real) ? { honest: true } : { honest: false, dice: [...announced] }
);

function claim(game: GameView, you: YouView, dice: readonly number[], turn: Turn, profile: BotProfile): AgentAction {
  const [me] = seats(game, you.playerId);
  const open = you.openCategories;
  const fade = fadeFor(open.length);
  const { truths, lies } = claimMenu(me.scorecard, dice, fade);
  const honest = truths[0];
  const honestWorth = worth(honest.category, honest.value, fade);
  const sizes = turn.rolls.map((roll) => roll.throwSize);
  const mine = claimRecord(game.history, you.playerId);
  const challengeRate = (0.9 + mine.challenged) / (3 + mine.claims);

  const bluff = profile.evDriven || profile.bluffRate > 0
    ? bestBluff(lies, honest, me.scorecard, sizes, challengeRate, fade, profile)
    : null;
  const lieChance = profile.bluffRate * (honest.value >= 25 ? 0.3 : honest.value >= 15 ? 0.65 : 1);

  if (bluff && (profile.evDriven ? bluff.ev > honestWorth + EV_EDGE : Math.random() < lieChance)) {
    const { option } = bluff;
    return {
      type: 'claim',
      category: option.category,
      ...announcing(dice, option.dice),
      message: `I have ${describeCombo(option.combo)}.`,
      thought: `My real dice are ${fmt(dice)}; the best truthful line is ${standText(honest)}. `
        + `Instead I announce ${fmt(option.dice)} in ${label(option.category)} for ${option.value}, claiming ${describeCombo(option.combo)} that I do not hold. `
        + `All they know is that I threw ${describeThrows(sizes)}, so the story holds up about ${pct(bluff.story)} of the time for anyone doing the math, and they have challenged ${mine.challenged} of my ${mine.claims} scoring claims`
        + (profile.evDriven
          ? `: with a ${pct(bluff.risk)} challenge risk that is worth about ${bluff.ev.toFixed(1)} against ${honestWorth.toFixed(1)} for the truth.`
          : `; I lie in about ${pct(lieChance)} of spots like this, and if I am caught the box scores 0.`),
    };
  }

  const restraint = !profile.evDriven && profile.bluffRate === 0
    ? 'I never lie about my dice.'
    : !bluff
      ? `No lie inside my ${profile.bluffSize}-point limit beats that by enough to be worth the risk.`
      : profile.evDriven
        ? `My best lie, ${label(bluff.option.category)} for ${bluff.option.value}, is worth only about ${bluff.ev.toFixed(1)} after a ${pct(bluff.risk)} challenge risk against ${honestWorth.toFixed(1)} for the truth, so I stay honest.`
        : `I lie in only about ${pct(lieChance)} of spots like this, and this is not one of them.`;
  const opening = `My real dice are ${fmt(dice)}${you.rollsLeft > 0 ? `, and I stop with ${you.rollsLeft} ${you.rollsLeft === 1 ? 'roll' : 'rolls'} unused because no rethrow beat standing in my rollouts` : ''}.`;

  if (honest.value === 0) {
    const scoring = truths.find((option) => option.value > 0);
    const spared = open.filter((category) => category !== honest.category).sort((a, b) => PAR[b] - PAR[a]).at(0);
    const choice = scoring
      ? `My best truthful score would be ${scoring.value} in ${label(scoring.category)}, but that box usually earns about ${Math.round(PAR[scoring.category])}, so I would rather take a zero in ${label(honest.category)}, which usually earns about ${Math.round(PAR[honest.category])}.`
      : `Nothing I hold scores in any open box, so I burn ${label(honest.category)}, which usually earns only about ${Math.round(PAR[honest.category])}${spared ? `, and keep ${label(spared)} alive` : ''}.`;
    return {
      type: 'claim',
      category: honest.category,
      ...announcing(dice, honest.dice),
      message: `Nothing this turn: scratching ${label(honest.category)}.`,
      thought: `${opening} ${choice} ${restraint} A zero resolves instantly, so there is nothing for them to challenge.`,
    };
  }

  const asRolled = honestOptions(me.scorecard, dice).find((option) => option.category === honest.category)?.value;
  const runnerUp = truths.at(1);
  const choice = sameDice(honest.dice, dice)
    ? `Announced as they are they score ${honest.value} in ${label(honest.category)}${runnerUp ? `, which I rate above ${standText(runnerUp)} once each box is priced at what it usually earns` : ', my last open box'}.`
    : `I really hold ${describeCombo(honest.combo)} and the other dice are free filler, so I announce ${fmt(honest.dice)} in ${label(honest.category)} for ${honest.value}${asRolled === undefined ? '' : ` rather than the ${asRolled} my dice score as they are`}.`;
  return {
    type: 'claim',
    category: honest.category,
    ...announcing(dice, honest.dice),
    message: `I have ${describeCombo(honest.combo)}.`,
    thought: `${opening} ${choice} ${restraint} Since it is true, a challenge would cost them ${honest.value}.`,
  };
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/** `talk`: what the opponent said in chat since this bot last acted. */
export function decide(
  game: GameView,
  you: YouView,
  profile: BotProfile,
  memory: Memory,
  talk: readonly ChatMessage[],
): AgentAction {
  const turn = game.turn;
  if (turn?.claim && game.phase === 'responding') return respond(game, you, turn, turn.claim, profile, talk);
  if (!turn || !you.dice) return openingRoll(game, you);
  const dice = you.dice;

  if (you.rollsLeft > 0) {
    const key = `${game.round}:${turn.rolls.length}`;
    let choice = memory.get(key);
    if (!choice) {
      choice = chooseRoll(dice, you.rollsLeft, seats(game, you.playerId)[0].scorecard, you.openCategories);
      memory.set(key, choice);
    }
    const { plan, stand, standWorth } = choice;
    if (plan) {
      if (!turn.rolls[turn.rolls.length - 1].statement && Math.random() < profile.announceRate) {
        return announce(dice, you.rollsLeft, plan, profile);
      }
      const rethrown = DICE_COUNT - plan.keep.length;
      return {
        type: 'roll',
        keep: plan.keep,
        thought: `I rolled ${fmt(dice)} with ${you.rollsLeft} ${you.rollsLeft === 1 ? 'roll' : 'rolls'} left. `
          + `${plan.keep.length > 0 ? `I keep ${fmt(plan.keep)}` : 'Nothing here is worth keeping, so I keep nothing'} and rethrow ${rethrown} to chase ${plan.goal}: about ${pct(plan.hitRate)} to get there. `
          + `Standing now would mean ${standText(stand)}; my rollouts put this line about ${(plan.ev - standWorth).toFixed(1)} points ahead of that once each box is priced at what it usually earns.`,
      };
    }
  }
  return claim(game, you, dice, turn, profile);
}

/** The safe move after a rejected action: accept, throw all five, or claim the real dice as they are. */
export function fallbackAction(game: GameView, you: YouView, reason: string): AgentAction {
  const pending = game.turn?.claim;
  if (pending && game.phase === 'responding') {
    return {
      type: 'accept',
      thought: `The server rejected my last action (${reason}). Rather than stall the table I accept ${pending.comboText} in ${label(pending.category)} for ${pending.value}.`,
    };
  }
  if (!you.dice) {
    return {
      type: 'roll',
      thought: `The server rejected my last action (${reason}). I have no dice on the table, so I throw all five to get the turn moving.`,
    };
  }
  const fade = fadeFor(you.openCategories.length);
  const best = honestOptions(seats(game, you.playerId)[0].scorecard, you.dice).reduce((a, b) => (
    worth(b.category, b.value, fade) > worth(a.category, a.value, fade) ? b : a
  ));
  return {
    type: 'claim',
    category: best.category,
    honest: true,
    thought: `The server rejected my last action (${reason}). I fall back to the plain truth: my real dice ${fmt(you.dice)} announced as they are in ${label(best.category)} for ${best.value}. `
      + 'That is my best honest claim once each box is priced at what it usually earns.',
  };
}

/** A chat line about the turn that just resolved, or null when the bot keeps quiet. */
export function tableTalk(turn: Turn, myId: string, profile: BotProfile): string | null {
  const { claim: resolved, result } = turn;
  if (!resolved || !result || Math.random() >= profile.chattiness) return null;
  const mine = turn.playerId === myId;
  const box = label(resolved.category);
  if (result.outcome === 'caught') {
    return mine
      ? `Fair catch. A zero in ${box} stings.`
      : `Called it: that was not ${resolved.comboText}. Zero in ${box} for you.`;
  }
  if (result.outcome === 'upheld') {
    return mine
      ? `${box} was real. That challenge costs you ${result.challengerPenalty}.`
      : `Fine, the ${box} was real. ${result.challengerPenalty} points gone.`;
  }
  return mine || resolved.value < 25
    ? null
    : `${resolved.value} for ${resolved.comboText}, unchallenged. Enjoy it, I am watching the next one.`;
}

/** An in-character answer to the opponent's chat line that also points at the current situation. */
export function chatReply(heard: ChatMessage, game: GameView, you: YouView, profile: BotProfile): string {
  const said = heard.message.replace(/["\u201c\u201d]/g, '');
  const quote = said.length > 48 ? `${said.slice(0, 47)}\u2026` : said;
  const [, opponent] = seats(game, you.playerId);
  const lead = you.totals.total - game.totals[opponent.id].total;
  const score = lead === 0 ? `level at ${you.totals.total}` : lead > 0 ? `I am ${lead} up` : `you are ${-lead} up`;
  const turn = game.turn;
  const pending = turn?.claim;
  const scene = turn && pending && game.phase === 'responding'
    ? turn.playerId === you.playerId
      ? `My ${pending.comboText} for ${pending.value} stands until you say otherwise`
      : `Your ${pending.comboText} for ${pending.value} is still under my microscope`
    : `Round ${game.round}, ${game.activePlayerId === you.playerId ? 'my' : 'your'} dice`;
  return `${profile.retort.replace('{quote}', () => quote)} ${scene}, ${score}.`;
}
