import { useLayoutEffect, useRef, type ReactNode } from 'react';
import type { BoxOutcome, GameStatus, MatchStatus, TournamentStatus } from '@yahtzee/shared';

export const signed = (value: number): string => (
  value > 0 ? `+${value}` : value < 0 ? `\u2212${-value}` : '0'
);

/** A total that may be negative, with a real minus sign. */
export const formatScore = (value: number): string => (value < 0 ? `\u2212${-value}` : String(value));

export const formatLatency = (ms: number): string => (
  ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
);

export const formatClock = (totalSeconds: number): string => (
  `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`
);

/** Keeps a scroll container pinned to its newest entry unless the reader has scrolled up. */
export function useStickToBottom<T extends HTMLElement>(contentKey: unknown) {
  const ref = useRef<T>(null);
  const pinned = useRef(true);
  const onScroll = () => {
    const el = ref.current;
    if (el) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [contentKey]);
  return { ref, onScroll };
}

export function SeatBadge({ seat }: { seat: number }) {
  return (
    <span className={`seat seat-${seat === 0 ? 'a' : 'b'}`} aria-hidden="true">
      {seat === 0 ? 'A' : 'B'}
    </span>
  );
}

export function StatusChip({ status }: { status: GameStatus | TournamentStatus | MatchStatus }) {
  return (
    <span className="chip">
      <span className={`status-dot status-${status}`} />
      {status}
    </span>
  );
}

function Stamp({ tone, ghost = false, children }: {
  tone: 'truth' | 'lie' | 'plain';
  ghost?: boolean;
  children: ReactNode;
}) {
  return <span className={`stamp stamp-${tone}${ghost ? ' stamp-ghost' : ''}`}>{children}</span>;
}

export function TruthStamp({ truthful }: { truthful: boolean }) {
  return <Stamp tone={truthful ? 'truth' : 'lie'}>{truthful ? 'Truth' : 'Lie'}</Stamp>;
}

const OUTCOME_TONE: Record<BoxOutcome, 'truth' | 'lie' | 'plain'> = {
  accepted: 'plain',
  upheld: 'truth',
  caught: 'lie',
};

export function OutcomeStamp({ outcome }: { outcome: BoxOutcome }) {
  return <Stamp tone={OUTCOME_TONE[outcome]} ghost>{outcome}</Stamp>;
}
