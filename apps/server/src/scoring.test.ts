import { describe, expect, it } from 'vitest';
import {
  comboSatisfied,
  evaluateClaim,
  legalCategories,
  scoreCategory,
  scoreTotals,
  type Category,
  type Scorecard,
} from '@yahtzee/shared';

/** Whether announcing `claimed` in `category` is true while really holding `actual`. */
const truthful = (category: Category, claimed: number[], actual: number[], card: Scorecard = {}): boolean => (
  comboSatisfied(evaluateClaim(card, category, claimed).combo, actual)
);

describe('box scores', () => {
  it.each<[Category, number[], number]>([
    ['threes', [3, 3, 3, 5, 6], 9],
    ['three_of_a_kind', [5, 5, 5, 4, 4], 23],
    ['three_of_a_kind', [1, 2, 3, 4, 5], 0],
    ['four_of_a_kind', [2, 2, 2, 2, 6], 14],
    ['full_house', [2, 2, 3, 3, 3], 25],
    ['full_house', [4, 4, 4, 4, 4], 0],
    ['small_straight', [1, 3, 4, 5, 6], 30],
    ['large_straight', [2, 3, 4, 5, 6], 40],
    ['large_straight', [1, 2, 3, 4, 6], 0],
    ['yahtzee', [6, 6, 6, 6, 6], 50],
    ['chance', [1, 2, 3, 4, 6], 16],
  ])('%s with %j scores %i', (category, dice, expected) => {
    expect(scoreCategory(dice, category)).toBe(expected);
  });

  it('adds the upper bonus at 63 and subtracts penalties from the final total only', () => {
    const scorecard: Scorecard = {
      ones: { score: 3, round: 1, outcome: 'accepted' },
      twos: { score: 6, round: 2, outcome: 'accepted' },
      threes: { score: 9, round: 3, outcome: 'accepted' },
      fours: { score: 12, round: 4, outcome: 'accepted' },
      fives: { score: 15, round: 5, outcome: 'accepted' },
      sixes: { score: 18, round: 6, outcome: 'upheld' },
      yahtzee: { score: 0, round: 7, outcome: 'caught' },
    };
    expect(scoreTotals({ scorecard, yahtzeeBonus: 0, penalties: 40 })).toEqual({
      upper: 63, upperBonus: 35, lower: 0, yahtzeeBonus: 0, card: 98, penalties: 40, total: 58,
    });
  });
});

describe('what counts as a lie', () => {
  it.each<[Category, number[], number[]]>([
    ['three_of_a_kind', [4, 4, 5, 5, 5], [3, 3, 5, 5, 5]],
    ['four_of_a_kind', [2, 2, 2, 2, 6], [1, 2, 2, 2, 2]],
  ])('%s treats an inflated total as a lie even with the matching dice', (category, claimed, actual) => {
    expect(truthful(category, claimed, actual)).toBe(false);
  });

  it.each<[Category, number[], number[]]>([
    ['three_of_a_kind', [1, 1, 1, 1, 6], [1, 1, 1, 5, 6]],
    ['four_of_a_kind', [2, 2, 2, 2, 2], [2, 2, 2, 2, 6]],
    ['three_of_a_kind', [2, 4, 5, 5, 5], [3, 3, 6, 6, 6]],
  ])('%s treats a false matching count or face as a lie even with enough total points', (category, claimed, actual) => {
    expect(truthful(category, claimed, actual)).toBe(false);
  });

  it('allows different kickers with an equal or lower total', () => {
    const actual = [3, 3, 5, 5, 5];
    expect(truthful('three_of_a_kind', [2, 4, 5, 5, 5], actual)).toBe(true);
    expect(truthful('three_of_a_kind', [2, 3, 5, 5, 5], actual)).toBe(true);
    expect(truthful('four_of_a_kind', [2, 2, 2, 2, 4], [2, 2, 2, 2, 6])).toBe(true);
  });

  it('upper boxes need at least the announced count of that face', () => {
    expect(truthful('fives', [5, 5, 5, 1, 2], [5, 5, 5, 5, 6])).toBe(true);
    expect(truthful('fives', [5, 5, 5, 1, 2], [5, 5, 1, 2, 3])).toBe(false);
  });

  it('fixed-score boxes need the shape, not the faces', () => {
    expect(truthful('full_house', [6, 6, 6, 5, 5], [1, 1, 2, 2, 2])).toBe(true);
    expect(truthful('full_house', [6, 6, 6, 5, 5], [1, 1, 2, 2, 3])).toBe(false);
    expect(truthful('large_straight', [2, 3, 4, 5, 6], [1, 2, 3, 4, 5])).toBe(true);
    expect(truthful('small_straight', [1, 2, 3, 4, 6], [1, 2, 3, 5, 6])).toBe(false);
    expect(truthful('yahtzee', [6, 6, 6, 6, 6], [1, 1, 1, 1, 1])).toBe(true);
    expect(truthful('yahtzee', [6, 6, 6, 6, 6], [6, 6, 6, 6, 5])).toBe(false);
  });

  it('chance may be understated but not overstated', () => {
    expect(truthful('chance', [1, 2, 3, 4, 5], [6, 6, 6, 6, 6])).toBe(true);
    expect(truthful('chance', [6, 6, 6, 6, 6], [6, 6, 6, 6, 5])).toBe(false);
  });

  it('a scratch asserts nothing', () => {
    expect(truthful('yahtzee', [1, 2, 3, 4, 6], [2, 2, 3, 3, 5])).toBe(true);
  });
});

describe('extra Yahtzees', () => {
  const withYahtzee: Scorecard = { yahtzee: { score: 50, round: 1, outcome: 'accepted' } };

  it('forces the matching upper box, then any lower box, and pays the 100 bonus', () => {
    expect(legalCategories(withYahtzee, [4, 4, 4, 4, 4])).toEqual(['fours']);
    const foursUsed: Scorecard = { ...withYahtzee, fours: { score: 8, round: 2, outcome: 'accepted' } };
    expect(legalCategories(foursUsed, [4, 4, 4, 4, 4])).toEqual([
      'three_of_a_kind', 'four_of_a_kind', 'full_house', 'small_straight', 'large_straight', 'chance',
    ]);
    expect(evaluateClaim(foursUsed, 'large_straight', [4, 4, 4, 4, 4])).toMatchObject({ score: 40, yahtzeeBonus: 100, value: 140, joker: true });
  });

  it('a bonus claim is true only with that real five of a kind', () => {
    expect(truthful('fours', [4, 4, 4, 4, 4], [4, 4, 4, 4, 4], withYahtzee)).toBe(true);
    expect(truthful('fours', [4, 4, 4, 4, 4], [4, 4, 4, 4, 1], withYahtzee)).toBe(false);
    expect(truthful('fours', [4, 4, 4, 4, 4], [3, 3, 3, 3, 3], withYahtzee)).toBe(false);
  });

  it('pays no bonus when the Yahtzee box holds a scratch or a caught lie', () => {
    const scratched: Scorecard = { yahtzee: { score: 0, round: 1, outcome: 'accepted' } };
    const caught: Scorecard = { yahtzee: { score: 0, round: 1, outcome: 'caught' } };
    expect(evaluateClaim(scratched, 'fours', [4, 4, 4, 4, 4]).yahtzeeBonus).toBe(0);
    expect(evaluateClaim(caught, 'fours', [4, 4, 4, 4, 4]).yahtzeeBonus).toBe(0);
  });
});
