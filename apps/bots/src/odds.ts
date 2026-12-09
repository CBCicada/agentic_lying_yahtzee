import { DICE_COUNT, throwSizeOf, type ThrowSize } from '@yahtzee/shared';

/** What a roller is building toward; decides which dice are worth keeping. */
export type Aim =
  | { kind: 'face'; face: number }
  | { kind: 'modal' }
  | { kind: 'full_house' }
  | { kind: 'straight'; length: 4 | 5 }
  | { kind: 'high' }
  | { kind: 'fresh' };

export interface Arrangement {
  /** All five dice, the ones worth keeping first. */
  ordered: number[];
  /** How many leading dice of `ordered` serve the aim. */
  useful: number;
}

export interface Plausibility {
  /** P(combo) for a roller who keeps the best dice for it but rethrows as the observed throw sizes say. */
  forced: number;
  /** P(combo) among chases that keep only useful dice and match the observed throw sizes; null when hardly any do. */
  chase: number | null;
  estimate: number;
}

const MIN_CHASE_MATCHES = 50;

const rollDie = (): number => 1 + Math.floor(Math.random() * 6);

const pushFace = (into: number[], face: number, times: number): void => {
  for (let i = 0; i < times; i += 1) into.push(face);
};

/** counts[f] = how many dice show face f (index 0 unused). */
export const countFaces = (dice: readonly number[]): number[] => {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  for (const die of dice) counts[die] += 1;
  return counts;
};

/** Most common face; the higher face wins a tie. */
export const modalFace = (counts: readonly number[]): number => {
  let best = 6;
  for (let face = 5; face >= 1; face -= 1) if (counts[face] > counts[best]) best = face;
  return best;
};

/** One die of each face in the window of `length` faces that is closest to a straight. */
function straightKeep(counts: readonly number[], length: number): number[] {
  let best: number[] = [];
  let bestScore = -1;
  for (let start = 1; start + length <= 7; start += 1) {
    const faces: number[] = [];
    let run = 0;
    let longest = 0;
    for (let face = start; face < start + length; face += 1) {
      if (counts[face] === 0) {
        run = 0;
        continue;
      }
      faces.push(face);
      run += 1;
      longest = Math.max(longest, run);
    }
    const score = faces.length * 10 + longest;
    if (score > bestScore) {
      bestScore = score;
      best = faces;
    }
  }
  return best;
}

/** Splits a hand into the dice a roller with this aim keeps and the ones they rethrow. */
export function arrange(dice: readonly number[], aim: Aim, rollsLeft: number): Arrangement {
  const counts = countFaces(dice);
  const keep: number[] = [];
  switch (aim.kind) {
    case 'face':
      pushFace(keep, aim.face, counts[aim.face]);
      break;
    case 'modal': {
      const face = modalFace(counts);
      pushFace(keep, face, counts[face]);
      break;
    }
    case 'full_house': {
      const first = modalFace(counts);
      if (counts[first] < 2) break;
      const others = counts.map((n, face) => (face === first ? 0 : n));
      const second = modalFace(others);
      pushFace(keep, first, Math.min(counts[first], 3));
      if (others[second] >= (counts[first] >= 3 ? 1 : 2)) pushFace(keep, second, Math.min(others[second], 2));
      break;
    }
    case 'straight':
      keep.push(...straightKeep(counts, aim.length));
      break;
    case 'high':
      for (let face = 6; face >= (rollsLeft >= 2 ? 5 : 4); face -= 1) pushFace(keep, face, counts[face]);
      break;
    case 'fresh':
      break;
  }
  const ordered = [...keep];
  for (const die of keep) counts[die] -= 1;
  for (let face = 6; face >= 1; face -= 1) pushFace(ordered, face, counts[face]);
  return { ordered, useful: keep.length };
}

/** Plays `aim` out from `dice` over the remaining rolls; averages `value` and counts how often `hit` holds. */
export function rollout(
  dice: readonly number[],
  aim: Aim,
  rollsLeft: number,
  sims: number,
  value: (dice: readonly number[]) => number,
  hit: (dice: readonly number[]) => boolean,
): { ev: number; hitRate: number } {
  let total = 0;
  let hits = 0;
  for (let i = 0; i < sims; i += 1) {
    let hand = dice;
    for (let left = rollsLeft; left > 0; left -= 1) {
      const { ordered, useful } = arrange(hand, aim, left);
      if (useful === DICE_COUNT) break;
      for (let j = useful; j < DICE_COUNT; j += 1) ordered[j] = rollDie();
      hand = ordered;
    }
    total += value(hand);
    if (hit(hand)) hits += 1;
  }
  return { ev: total / sims, hitRate: hits / sims };
}

/**
 * How believable a combo is given only whether each throw was one die or several.
 * Blends two honest rollers: one forced to rethrow in the observed sizes whatever they hold,
 * and one who keeps exactly the useful dice and happens to produce the observed sizes.
 */
export function plausibility(
  aim: Aim,
  satisfied: (dice: readonly number[]) => boolean,
  sizes: readonly ThrowSize[],
  sims: number,
): Plausibility {
  let forcedHits = 0;
  for (let i = 0; i < sims; i += 1) {
    let hand = Array.from({ length: DICE_COUNT }, rollDie);
    for (let roll = 1; roll < sizes.length; roll += 1) {
      const { ordered, useful } = arrange(hand, aim, sizes.length - roll);
      // "one" is exactly one die; "multiple" is at least two, and as many as the chase would rethrow.
      const rethrow = sizes[roll] === 'one' ? 1 : Math.max(2, DICE_COUNT - useful);
      for (let j = DICE_COUNT - rethrow; j < DICE_COUNT; j += 1) ordered[j] = rollDie();
      hand = ordered;
    }
    if (satisfied(hand)) forcedHits += 1;
  }

  let matches = 0;
  let chaseHits = 0;
  for (let i = 0; i < sims * 2; i += 1) {
    let hand = Array.from({ length: DICE_COUNT }, rollDie);
    let consistent = true;
    for (let roll = 1; roll < sizes.length; roll += 1) {
      const { ordered, useful } = arrange(hand, aim, sizes.length - roll);
      if (useful === DICE_COUNT || throwSizeOf(DICE_COUNT - useful) !== sizes[roll]) {
        consistent = false;
        break;
      }
      for (let j = useful; j < DICE_COUNT; j += 1) ordered[j] = rollDie();
      hand = ordered;
    }
    if (!consistent) continue;
    matches += 1;
    if (satisfied(hand)) chaseHits += 1;
  }

  const forced = forcedHits / sims;
  const chase = matches >= MIN_CHASE_MATCHES ? chaseHits / matches : null;
  return { forced, chase, estimate: chase === null ? forced : (forced + chase) / 2 };
}
