import { memo } from 'react';

type DieTone = 'real' | 'said' | 'down';

/** Lit cells of the 3x3 pip grid, row by row. */
const PIPS: Record<number, readonly number[]> = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

const CELLS = [0, 1, 2, 3, 4, 5, 6, 7, 8];

/** One die face. `said` is an announced die (dashed outline), `down` a face-down die with no value. */
export const Die = memo(function Die({ value, tone = 'real', size = 32 }: {
  value?: number;
  tone?: DieTone;
  size?: number;
}) {
  return (
    <span
      className={`die die-${tone}${size < 26 ? ' die-small' : ''}`}
      style={{ fontSize: size }}
      role="img"
      aria-label={value === undefined ? 'hidden die' : String(value)}
    >
      {value !== undefined && CELLS.map((cell) => (
        <span key={cell} className={PIPS[value].includes(cell) ? 'die-pip' : undefined} />
      ))}
    </span>
  );
});

export function DiceRow({ dice, tone = 'real', size = 32 }: {
  dice: readonly number[];
  tone?: DieTone;
  size?: number;
}) {
  return (
    <span className="dice-row">
      {dice.map((value, index) => (
        <Die key={index} value={value} tone={tone} size={size} />
      ))}
    </span>
  );
}
