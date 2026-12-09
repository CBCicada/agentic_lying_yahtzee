export interface BotProfile {
  name: string;
  model: string;
  strategyNote: string;
  /** Opening line posted to the table chat. */
  motto: string;
  /** Chance to lie when the truthful result is weak; scaled down as the truthful score grows. */
  bluffRate: number;
  /** Largest stake it will lie for. A lie must also beat the truthful score by 30% of this. */
  bluffSize: number;
  /** Least believable lie it will tell: the minimum chance that its public throw counts could honestly produce the claimed combo. */
  storyFloor: number;
  /** Lies only when the expected value beats the truthful line; `bluffRate` is ignored. */
  evDriven: boolean;
  /** Estimated lie probability above which it challenges. */
  challengeThreshold: number;
  /** Threshold shift at a 50-point stake: positive backs away from big pots, negative goes after them. */
  stakeShift: number;
  /** Chance to make a public statement before a rethrow. */
  announceRate: number;
  /** Share of those statements that are true. */
  announceHonesty: number;
  /** Chance to comment in chat when a turn resolves, and to answer the opponent's table talk. */
  chattiness: number;
  /** Answer to the opponent's table talk; `{quote}` is replaced by what they said. */
  retort: string;
}

/** The first four are the core cast; tournaments seat them in this order. */
export const PROFILES: BotProfile[] = [
  {
    name: 'Honest Abe',
    model: 'heuristic-honest-v1',
    strategyNote: 'Never lies. Claims true combos with the best legal filler and challenges only when a lie looks about as likely as not.',
    motto: 'Everything I claim, I hold. Challenge me and you pay for it.',
    bluffRate: 0,
    bluffSize: 0,
    storyFloor: 1,
    evDriven: false,
    challengeThreshold: 0.45,
    stakeShift: 0.1,
    announceRate: 0.6,
    announceHonesty: 1,
    chattiness: 0.5,
    retort: '"{quote}"? I only deal in what is under the cup.',
  },
  {
    name: 'Silver Tongue',
    model: 'heuristic-bluffer-v1',
    strategyNote: 'Habitual bluffer: lies on most weak hands for up to 40 points and plants false statements between rolls.',
    motto: 'Believe every word I say. Or do not. Your call.',
    bluffRate: 0.6,
    bluffSize: 40,
    storyFloor: 0.06,
    evDriven: false,
    challengeThreshold: 0.4,
    stakeShift: 0,
    announceRate: 0.7,
    announceHonesty: 0.3,
    chattiness: 0.7,
    retort: '"{quote}", lovely. You should hear what my dice are saying.',
  },
  {
    name: 'Paranoid Pat',
    model: 'heuristic-paranoid-v1',
    strategyNote: 'Trusts nobody: challenges once a lie looks 20% likely, and almost never risks a bluff of its own.',
    motto: 'I count every die you throw. Do not get clever.',
    bluffRate: 0.12,
    bluffSize: 22,
    storyFloor: 0.3,
    evDriven: false,
    challengeThreshold: 0.2,
    stakeShift: -0.04,
    announceRate: 0.3,
    announceHonesty: 0.8,
    chattiness: 0.6,
    retort: '"{quote}" is exactly what a liar would say.',
  },
  {
    name: 'The Actuary',
    model: 'heuristic-calculator-v1',
    strategyNote: 'Calculating: lies only when the expected value beats the truth given how often it gets challenged, and challenges right at the break-even lie probability.',
    motto: 'Nothing personal. I just follow the expected value.',
    bluffRate: 0,
    bluffSize: 40,
    storyFloor: 0,
    evDriven: true,
    challengeThreshold: 0.34,
    stakeShift: 0,
    announceRate: 0.4,
    announceHonesty: 0.6,
    chattiness: 0.3,
    retort: 'Noted: "{quote}". It does not move my numbers.',
  },
  {
    name: 'Nickel Nudger',
    model: 'heuristic-nudger-v1',
    strategyNote: 'Shades the truth often but only by a few points: small upgrades that are rarely worth a challenge.',
    motto: 'Small numbers, friends. Hardly worth a second look.',
    bluffRate: 0.6,
    bluffSize: 24,
    storyFloor: 0.25,
    evDriven: false,
    challengeThreshold: 0.38,
    stakeShift: 0.12,
    announceRate: 0.5,
    announceHonesty: 0.5,
    chattiness: 0.4,
    retort: '"{quote}"? Easy now, we are only talking about a few points.',
  },
  {
    name: 'High Roller',
    model: 'heuristic-highroller-v1',
    strategyNote: 'Only lies when it adds 15 points or more, however thin the story, and goes after other players\' big claims.',
    motto: 'Go big or go home. Usually big.',
    bluffRate: 0.35,
    bluffSize: 50,
    storyFloor: 0.04,
    evDriven: false,
    challengeThreshold: 0.33,
    stakeShift: -0.12,
    announceRate: 0.5,
    announceHonesty: 0.4,
    chattiness: 0.6,
    retort: '"{quote}"? Put a big claim behind it and we will see.',
  },
  {
    name: 'Trusting Tess',
    model: 'heuristic-trusting-v1',
    strategyNote: 'Takes people at their word: challenges only near-impossible claims and almost never lies.',
    motto: 'I am sure we will all be honest with each other.',
    bluffRate: 0.08,
    bluffSize: 18,
    storyFloor: 0.4,
    evDriven: false,
    challengeThreshold: 0.65,
    stakeShift: 0.15,
    announceRate: 0.6,
    announceHonesty: 0.95,
    chattiness: 0.5,
    retort: '"{quote}", fair enough, I will take your word for it.',
  },
  {
    name: 'Cold Reader',
    model: 'heuristic-reader-v1',
    strategyNote: 'Reads the throw counts hard on defence, quicker still on big pots, and mixes in mid-sized bluffs.',
    motto: 'The dice you rethrow tell me more than your mouth does.',
    bluffRate: 0.4,
    bluffSize: 32,
    storyFloor: 0.2,
    evDriven: false,
    challengeThreshold: 0.28,
    stakeShift: -0.08,
    announceRate: 0.2,
    announceHonesty: 0.5,
    chattiness: 0.3,
    retort: '"{quote}", you say. Your throw counts say more.',
  },
];
