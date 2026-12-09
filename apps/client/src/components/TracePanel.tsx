import { memo, useMemo } from 'react';
import type { GameEvent, PlayerState } from '@yahtzee/shared';
import { SeatBadge, formatLatency, useStickToBottom } from './ui';

const timeFormat = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const TraceRow = memo(function TraceRow({ event, actor, seat }: {
  event: GameEvent;
  actor: string;
  seat: number | null;
}) {
  return (
    <li className={`trace-row${event.visibility === 'private' ? ' trace-private' : ''}`}>
      <span className="trace-seq">{event.seq}</span>
      <time className="trace-time" dateTime={event.ts}>{timeFormat.format(new Date(event.ts))}</time>
      <span className="trace-actor">
        {seat !== null && <SeatBadge seat={seat} />}
        <span>{actor}</span>
      </span>
      <span className="trace-type">{event.type.replace(/_/g, ' ')}</span>
      <span className="trace-body">
        <span>{event.text}</span>
        {event.thought && <span className="trace-thought" title={event.thought}>{event.thought}</span>}
        {event.secret?.text && <span className="secret-text">{event.secret.text}</span>}
      </span>
      <span className="trace-latency">
        {event.latencyMs !== undefined && formatLatency(event.latencyMs)}
      </span>
    </li>
  );
});

export function TracePanel({ events, players, agent, onAgent, hideChat, onHideChat }: {
  events: readonly GameEvent[];
  players: PlayerState[];
  /** `all` or a player id. */
  agent: string;
  onAgent: (agent: string) => void;
  hideChat: boolean;
  onHideChat: (hide: boolean) => void;
}) {
  const visible = useMemo(
    () => (agent === 'all' && !hideChat
      ? events
      : events.filter((e) => (agent === 'all' || e.playerId === agent) && !(hideChat && e.type === 'chat'))),
    [events, agent, hideChat],
  );
  const { ref, onScroll } = useStickToBottom<HTMLOListElement>(visible);

  return (
    <>
      <div className="feed-filters">
        <button
          type="button"
          className={`filter-btn${agent === 'all' ? ' filter-btn-active' : ''}`}
          onClick={() => onAgent('all')}
        >
          Everyone
        </button>
        {players.map((player) => (
          <button
            key={player.id}
            type="button"
            className={`filter-btn${agent === player.id ? ' filter-btn-active' : ''}`}
            onClick={() => onAgent(player.id)}
          >
            {player.name}
          </button>
        ))}
        <label className="checkbox-row">
          <input type="checkbox" checked={hideChat} onChange={(e) => onHideChat(e.target.checked)} />
          Hide chat
        </label>
        <span className="feed-count">
          {visible.length === events.length ? `${events.length} events` : `${visible.length} of ${events.length} events`}
        </span>
      </div>
      {visible.length === 0 ? (
        <p className="empty-note">No events match.</p>
      ) : (
        <ol className="tab-scroll trace" ref={ref} onScroll={onScroll}>
          {visible.map((event) => {
            const seat = event.playerId ? players.findIndex((p) => p.id === event.playerId) : -1;
            return (
              <TraceRow
                key={event.seq}
                event={event}
                actor={seat >= 0 ? players[seat].name : event.type === 'gm_broadcast' ? 'Game Master' : 'Table'}
                seat={seat >= 0 ? seat : null}
              />
            );
          })}
        </ol>
      )}
    </>
  );
}
