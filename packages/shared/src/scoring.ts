import {
  CATEGORIES,
  DICE_COUNT,
  UPPER_BONUS,
  UPPER_BONUS_THRESHOLD,
  UPPER_CATEGORIES,
  YAHTZEE_BONUS,
  type Category,
  type ClaimCombo,
  type HonestOption,
  type PlayerState,
  type Scorecard,
  type ScoreTotals,
  type ThrowSize,
} from './types';

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five'];

/** counts[f] = how many dice show face f (index 0 unused). */
const faceCounts = (dice: readonly number[]): number[] => {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  for (const d of dice) counts[d] += 1;
  return counts;
};

const hasRun = (counts: readonly number[], length: number): boolean => {
  let run = 0;
  for (let face = 1; face <= 6; face += 1) {
    run = counts[face] > 0 ? run + 1 : 0;
    if (run >= length) return true;
  }
  return false;
};

const isFullHouse = (counts: readonly number[]): boolean => counts.includes(3) && counts.includes(2);

export const sumDice = (dice: readonly number[]): number => dice.reduce((a, b) => a + b, 0);

/** What the table learns about a throw of `diceRolled` dice. */
export const throwSizeOf = (diceRolled: number): ThrowSize => (diceRolled === 1 ? 'one' : 'multiple');

/** A turn's throws as the table sees them: "several dice, then one die". */
export const describeThrows = (sizes: readonly ThrowSize[]): string => (
  sizes.map((size) => (size === 'one' ? 'one die' : 'several dice')).join(', then ')
);

export const sortDice = (dice: readonly number[]): number[] => [...dice].sort((a, b) => a - b);

export const isValidDice = (value: unknown): value is number[] => (
  Array.isArray(value)
  && value.length === DICE_COUNT
  && value.every((d) => Number.isInteger(d) && d >= 1 && d <= 6)
);

/** Face of a five of a kind, or null. */
export const yahtzeeFace = (dice: readonly number[]): number | null => (
  dice.length === DICE_COUNT && dice.every((d) => d === dice[0]) ? dice[0] : null
);

/** 1..6 for an upper box, null for a lower box. */
export const upperFace = (category: Category): number | null => {
  const idx = (UPPER_CATEGORIES as readonly Category[]).indexOf(category);
  return idx === -1 ? null : idx + 1;
};

/** True when `sub` can be taken out of `dice` (multiset containment). */
export const isSubMultiset = (sub: readonly number[], dice: readonly number[]): boolean => {
  const counts = faceCounts(dice);
  for (const d of sub) {
    if (!Number.isInteger(d) || d < 1 || d > 6) return false;
    counts[d] -= 1;
    if (counts[d] < 0) return false;
  }
  return true;
};

export const sameDice = (a: readonly number[], b: readonly number[]): boolean => (
  a.length === b.length && isSubMultiset(a, b)
);

/** Standard Yahtzee box score. `joker` makes Full House and the straights score in full. */
export function scoreCategory(dice: readonly number[], category: Category, joker = false): number {
  const counts = faceCounts(dice);
  const face = upperFace(category);
  if (face !== null) return counts[face] * face;
  switch (category) {
    case 'three_of_a_kind':
      return counts.some((n) => n >= 3) ? sumDice(dice) : 0;
    case 'four_of_a_kind':
      return counts.some((n) => n >= 4) ? sumDice(dice) : 0;
    case 'full_house':
      return joker || isFullHouse(counts) ? 25 : 0;
    case 'small_straight':
      return joker || hasRun(counts, 4) ? 30 : 0;
    case 'large_straight':
      return joker || hasRun(counts, 5) ? 40 : 0;
    case 'yahtzee':
      return yahtzeeFace(dice) !== null ? 50 : 0;
    default:
      return sumDice(dice);
  }
}

/** Announced five of a kind while the Yahtzee box is already filled. */
export const isJokerClaim = (card: Scorecard, dice: readonly number[]): boolean => (
  yahtzeeFace(dice) !== null && card.yahtzee !== undefined
);

/**
 * Boxes the announced dice may be written into. Applies the forced-joker rule:
 * an extra Yahtzee must go in its matching upper box when open, else any open lower box,
 * else any open upper box.
 */
export function legalCategories(card: Scorecard, dice: readonly number[]): Category[] {
  const open = CATEGORIES.filter((c) => card[c] === undefined);
  const face = yahtzeeFace(dice);
  if (face === null || card.yahtzee === undefined) return open;
  const forced = UPPER_CATEGORIES[face - 1];
  if (card[forced] === undefined) return [forced];
  const lower = open.filter((c) => upperFace(c) === null);
  return lower.length > 0 ? lower : open;
}

/** The dice requirements behind the points of an announced claim. */
export function claimCombo(
  category: Category,
  dice: readonly number[],
  joker: boolean,
  yahtzeeBonus: number,
): ClaimCombo {
  const five = yahtzeeFace(dice);
  const jokerScored = category === 'full_house' || category === 'small_straight' || category === 'large_straight';
  if (joker && five !== null && (yahtzeeBonus > 0 || jokerScored)) {
    return { kind: 'yahtzee', face: five };
  }
  const counts = faceCounts(dice);
  const face = upperFace(category);
  if (face !== null) {
    return counts[face] > 0 ? { kind: 'face_count', face, count: counts[face] } : { kind: 'none' };
  }
  switch (category) {
    case 'three_of_a_kind':
    case 'four_of_a_kind': {
      const need = category === 'three_of_a_kind' ? 3 : 4;
      const kindFace = counts.findIndex((n) => n >= need);
      return kindFace > 0
        ? { kind: 'kind_total', face: kindFace, count: counts[kindFace], sum: sumDice(dice) }
        : { kind: 'none' };
    }
    case 'full_house':
      return isFullHouse(counts) ? { kind: 'full_house' } : { kind: 'none' };
    case 'small_straight':
      return hasRun(counts, 4) ? { kind: 'small_straight' } : { kind: 'none' };
    case 'large_straight':
      return hasRun(counts, 5) ? { kind: 'large_straight' } : { kind: 'none' };
    case 'yahtzee':
      return five !== null ? { kind: 'yahtzee', face: null } : { kind: 'none' };
    default:
      return { kind: 'sum_at_least', sum: sumDice(dice) };
  }
}

/** A claim is a lie exactly when the real dice do not satisfy its combo. */
export function comboSatisfied(combo: ClaimCombo, actual: readonly number[]): boolean {
  const counts = faceCounts(actual);
  switch (combo.kind) {
    case 'none':
      return true;
    case 'face_count':
      return counts[combo.face] >= combo.count;
    case 'kind_total':
      return counts[combo.face] >= combo.count && sumDice(actual) >= combo.sum;
    case 'full_house':
      return isFullHouse(counts);
    case 'small_straight':
      return hasRun(counts, 4);
    case 'large_straight':
      return hasRun(counts, 5);
    case 'yahtzee': {
      const face = yahtzeeFace(actual);
      return face !== null && (combo.face === null || combo.face === face);
    }
    case 'sum_at_least':
      return sumDice(actual) >= combo.sum;
  }
}

export function describeCombo(combo: ClaimCombo): string {
  switch (combo.kind) {
    case 'none':
      return 'nothing (scratch)';
    case 'face_count':
    case 'kind_total': {
      const matches = `at least ${NUMBER_WORDS[combo.count]} ${combo.face}${combo.count === 1 ? '' : 's'}`;
      return combo.kind === 'kind_total' ? `${matches} and a total of at least ${combo.sum}` : matches;
    }
    case 'full_house':
      return 'a full house';
    case 'small_straight':
      return 'a small straight';
    case 'large_straight':
      return 'a large straight';
    case 'yahtzee':
      return combo.face === null ? 'five of a kind' : `five ${combo.face}s`;
    case 'sum_at_least':
      return `dice totalling at least ${combo.sum}`;
  }
}

export interface ClaimEvaluation {
  score: number;
  yahtzeeBonus: number;
  value: number;
  joker: boolean;
  combo: ClaimCombo;
}

/** Score and stake of announcing `dice` in `category` on this scorecard. Does not check legality. */
export function evaluateClaim(card: Scorecard, category: Category, dice: readonly number[]): ClaimEvaluation {
  const joker = isJokerClaim(card, dice);
  const yahtzeeBonus = joker && (card.yahtzee?.score ?? 0) > 0 ? YAHTZEE_BONUS : 0;
  const combo = claimCombo(category, dice, joker, yahtzeeBonus);
  const score = combo.kind === 'kind_total' || combo.kind === 'sum_at_least' ? combo.sum : scoreCategory(dice, category, joker);
  return {
    score,
    yahtzeeBonus,
    value: score + yahtzeeBonus,
    joker,
    combo,
  };
}

/** Every legal box with what it scores when the real dice are announced as they are. */
export function honestOptions(card: Scorecard, dice: readonly number[]): HonestOption[] {
  return legalCategories(card, dice).map((category) => {
    const { score, yahtzeeBonus, value } = evaluateClaim(card, category, dice);
    return { category, score, yahtzeeBonus, value };
  });
}

export function scoreTotals(player: Pick<PlayerState, 'scorecard' | 'yahtzeeBonus' | 'penalties'>): ScoreTotals {
  let upper = 0;
  let lower = 0;
  for (const category of CATEGORIES) {
    const score = player.scorecard[category]?.score ?? 0;
    if (upperFace(category) !== null) upper += score;
    else lower += score;
  }
  const upperBonus = upper >= UPPER_BONUS_THRESHOLD ? UPPER_BONUS : 0;
  const card = upper + upperBonus + lower + player.yahtzeeBonus;
  return {
    upper,
    upperBonus,
    lower,
    yahtzeeBonus: player.yahtzeeBonus,
    card,
    penalties: player.penalties,
    total: card - player.penalties,
  };
}
