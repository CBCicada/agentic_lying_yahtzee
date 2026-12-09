import { memo, type ReactNode } from 'react';
import {
  CATEGORIES,
  CATEGORY_LABELS,
  isValidDice,
  type BoxOutcome,
  type GameEvent,
  type GameEventType,
  type PlayerState,
} from '@yahtzee/shared';
import { DiceRow } from './Dice';
import { SeatBadge, TruthStamp, signed, useStickToBottom } from './ui';

/** The parts of an event's `claim` payload the stream prints. */
function readClaim(value: unknown): { label: string; stake: number; message: string | null } | null {
  if (typeof value !== 'object' || value === null || !('category' in value) || !('value' in value)) return null;
  const category = CATEGORIES.find((c) => c === value.category);
  if (!category || typeof value.value !== 'number') return null;
  return {
    label: CATEGORY_LABELS[category],
    stake: value.value,
    message: 'message' in value && typeof value.message === 'string' ? value.message : null,
  };
}

/** The parts of a `turn_resolved` result payload the stream prints. */
function readResult(value: unknown): { outcome: BoxOutcome; rollerDelta: number; penalty: number } | null {
  if (
    typeof value !== 'object' || value === null
    || !('outcome' in value) || !('boxScore' in value) || !('bonusDelta' in value) || !('challengerPenalty' in value)
  ) return null;
  const { outcome, boxScore, bonusDelta, challengerPenalty } = value;
  if (outcome !== 'accepted' && outcome !== 'upheld' && outcome !== 'caught') return null;
  if (typeof boxScore !== 'number' || typeof bonusDelta !== 'number' || typeof challengerPenalty !== 'number') {
    return null;
  }
  return { outcome, rollerDelta: boxScore + bonusDelta, penalty: challengerPenalty };
}

const RESULT_LABELS: Record<BoxOutcome, string> = {
  accepted: 'Accepted',
  upheld: 'Upheld',
  caught: 'Caught lying',
};

function ResultLine({ event, roller, opponent }: { event: GameEvent; roller: string; opponent: string }) {
  const result = readResult(event.data?.result);
  if (!result) return <li className="stream-system">{event.text}</li>;
  const real = event.data?.actualDice;
  const truthful = event.data?.truthful;
  return (
    <li className={`stream-result result-${result.outcome}`}>
      {RESULT_LABELS[result.outcome]} {'\u00b7'} {roller} {signed(result.rollerDelta)}
      {result.penalty > 0 && `, ${opponent} ${signed(-result.penalty)} penalty`}
      {isValidDice(real) && <> {'\u00b7'} really held <DiceRow dice={real} size={18} /></>}
      {typeof truthful === 'boolean' && <> <TruthStamp truthful={truthful} /></>}
    </li>
  );
}

/** A list of die faces of any length, as found in a roll's hidden payload. */
const readFaces = (value: unknown): number[] | null => (
  Array.isArray(value) && value.every((d) => Number.isInteger(d) && d >= 1 && d <= 6) ? value as number[] : null
);

interface ActionParts {
  action: ReactNode;
  /** A second, quieter line under the action. */
  detail?: ReactNode;
  quote: string | null;
}

/** What the agent did, in plain words, plus the hidden fact the god view knows about it. */
function describeAction(event: GameEvent): ActionParts {
  const { data, secret } = event;
  const message = typeof data?.message === 'string' ? data.message : null;
  switch (event.type) {
    case 'rolled': {
      const kept = readFaces(secret?.data?.kept);
      const rethrown = readFaces(secret?.data?.rethrown);
      const fresh = readFaces(secret?.data?.thrown);
      if (!kept || !rethrown || !fresh) {
        // The table's view: one die or several, never how many.
        const size = data?.throwSize;
        const action = data?.rollNumber === 1
          ? 'Threw the dice'
          : size === 'one' ? 'Rethrew one die' : size === 'multiple' ? 'Rethrew several dice' : event.text;
        return { action, quote: null };
      }
      if (kept.length === 0) {
        return { action: <>Threw {fresh.length} dice <DiceRow dice={fresh} size={20} /></>, quote: null };
      }
      return {
        action: `Kept ${kept.length}, rethrew ${rethrown.length}`,
        detail: (
          <span className="roll-steps">
            <span className="roll-step">kept <DiceRow dice={kept} size={20} /></span>
            <span className="roll-step roll-step-out">rethrew <DiceRow dice={rethrown} size={20} /></span>
            <span className="roll-step roll-step-new">got <DiceRow dice={fresh} size={20} /></span>
          </span>
        ),
        quote: null,
      };
    }
    case 'announced': {
      const said = data?.dice;
      return {
        action: isValidDice(said) ? <>Says the dice are <DiceRow dice={said} tone="said" size={22} /></> : null,
        quote: message,
      };
    }
    case 'claimed': {
      const claim = readClaim(data?.claim);
      const truthful = secret?.data?.truthful;
      return {
        action: (
          <>
            {claim ? `Claims ${claim.label} for ${claim.stake}` : event.text}
            {typeof truthful === 'boolean' && <TruthStamp truthful={truthful} />}
          </>
        ),
        quote: claim?.message ?? null,
      };
    }
    case 'accepted':
      return { action: 'Accepts', quote: null };
    case 'challenged':
      return { action: 'Challenges', quote: null };
    default:
      return { action: null, quote: message };
  }
}

const ENTRY_TYPES: Partial<Record<GameEventType, true>> = {
  rolled: true,
  announced: true,
  claimed: true,
  accepted: true,
  challenged: true,
  chat: true,
  thought: true,
  action_rejected: true,
};

const StreamRow = memo(function StreamRow({ event, seat, name, opponent }: {
  event: GameEvent;
  /** Seat index of `event.playerId`, or -1 for table events. */
  seat: number;
  name: string;
  opponent: string;
}) {
  if (event.type === 'turn_started') {
    return <li className="stream-divider">Round {event.round} {'\u00b7'} {name} at the cup</li>;
  }
  if (event.type === 'turn_resolved') {
    return <ResultLine event={event} roller={name} opponent={opponent} />;
  }
  if (seat < 0 || !ENTRY_TYPES[event.type]) {
    return <li className="stream-system">{event.text}</li>;
  }

  const { action, detail, quote } = describeAction(event);
  const error = event.data?.error;
  return (
    <li className={`entry entry-${seat === 0 ? 'a' : 'b'}`}>
      <div className="entry-who">
        <SeatBadge seat={seat} />
        <span>{name}</span>
      </div>
      {action && <p className="entry-action">{action}</p>}
      {detail}
      {event.type === 'action_rejected' && (
        <p className="entry-rejected">Action rejected: {typeof error === 'string' ? error : event.text}</p>
      )}
      {quote && <q className="entry-quote">{quote}</q>}
      {event.thought && (
        <p className="entry-thought">
          <span>thinking</span>
          {event.thought}
        </p>
      )}
    </li>
  );
});

export function PlayByPlay({ events, players, unlocked }: {
  events: readonly GameEvent[];
  players: PlayerState[];
  unlocked: boolean;
}) {
  const { ref, onScroll } = useStickToBottom<HTMLOListElement>(events);

  return (
    <ol className="tab-scroll stream" ref={ref} onScroll={onScroll}>
      {!unlocked && (
        <li className="stream-note">
          Thoughts, real dice and lies are hidden in the public view. They unlock with the spectator key,
          or for everyone when the game ends.
        </li>
      )}
      {events.map((event) => {
        const seat = event.playerId ? players.findIndex((p) => p.id === event.playerId) : -1;
        return (
          <StreamRow
            key={event.seq}
            event={event}
            seat={seat}
            name={seat >= 0 ? players[seat].name : ''}
            opponent={players.find((p) => p.id !== event.playerId)?.name ?? ''}
          />
        );
      })}
    </ol>
  );
}
