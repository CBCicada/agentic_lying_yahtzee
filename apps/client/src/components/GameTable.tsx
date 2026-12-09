import { useEffect, useMemo, useState } from 'react';
import type {
  EndReason,
  GameEvent,
  GameView,
  PlayerState,
  ServerToClientEvents,
  SpectatorAccess,
  Turn,
} from '@yahtzee/shared';
import { GM_TOKEN_STORAGE, SPECTATOR_KEY_STORAGE, api, errorMessage, type ArenaSocket } from '../api';
import { GmTableControls } from './GmPanel';
import { Scorecard, boxKey } from './Scorecard';
import { TableTabs } from './TableTabs';
import { TurnStage } from './TurnStage';
import { StatusChip, formatClock, formatScore } from './ui';

const END_REASONS: Record<EndReason, string> = {
  completed: 'All rounds played',
  forfeit: 'Decided by forfeit',
  gm_ended: 'Ended by the Game Master',
};

function Countdown({ deadline }: { deadline: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);
  const seconds = Math.max(0, Math.ceil((Date.parse(deadline) - now) / 1000));
  return <span className={`clock${seconds <= 10 ? ' clock-low' : ''}`}>{formatClock(seconds)}</span>;
}

function awaitingText(game: GameView, players: PlayerState[]): string {
  const awaited = players.find((p) => p.id === game.awaitingPlayerId);
  switch (game.status) {
    case 'lobby':
      return `agents to join (${players.length}/2)`;
    case 'paused':
      return 'the Game Master to resume';
    case 'active':
      return awaited
        ? `${awaited.name} to ${game.phase === 'responding' ? 'accept or challenge' : 'roll or claim'}`
        : 'the next turn';
    default:
      return 'nobody, the game is over';
  }
}

export function GameTable({ socket, gameId }: { socket: ArenaSocket; gameId: string }) {
  const [game, setGame] = useState<GameView | null>(null);
  const [events, setEvents] = useState<GameEvent[]>([]);
  const [access, setAccess] = useState<SpectatorAccess | null>(null);
  const [spectatorKey, setSpectatorKey] = useState(() => localStorage.getItem(SPECTATOR_KEY_STORAGE) ?? '');
  const [keyDraft, setKeyDraft] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [gmToken] = useState(() => localStorage.getItem(GM_TOKEN_STORAGE));

  useEffect(() => {
    const subscribe = () => {
      if (spectatorKey) socket.emit('subscribeGame', gameId, spectatorKey);
      else socket.emit('subscribeGame', gameId);
    };
    const onState: ServerToClientEvents['gameState'] = (next) => {
      if (next.gameId === gameId) setGame(next);
    };
    const onEvents: ServerToClientEvents['gameEvents'] = (payload) => {
      if (payload.gameId !== gameId) return;
      setEvents((prev) => (payload.reset ? payload.events : [...prev, ...payload.events]));
    };
    socket.on('connect', subscribe);
    socket.on('spectatorAccess', setAccess);
    socket.on('gameState', onState);
    socket.on('gameEvents', onEvents);
    if (socket.connected) subscribe();
    return () => {
      socket.off('connect', subscribe);
      socket.off('spectatorAccess', setAccess);
      socket.off('gameState', onState);
      socket.off('gameEvents', onEvents);
      socket.emit('unsubscribeGame', gameId);
    };
  }, [socket, gameId, spectatorKey]);

  useEffect(() => {
    let cancelled = false;
    api.gameState(gameId, spectatorKey).then(
      (res) => {
        if (!cancelled) setGame((prev) => prev ?? res.game);
      },
      (err: unknown) => {
        if (!cancelled) setLoadError(errorMessage(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [gameId, spectatorKey]);

  const players = useMemo(
    () => (game ? [...game.players].sort((a, b) => a.seat - b.seat) : []),
    [game],
  );

  const boxTurns = useMemo(() => {
    const map = new Map<string, Turn>();
    for (const turn of game?.history ?? []) {
      if (turn.claim) map.set(boxKey(turn.playerId, turn.claim.category), turn);
    }
    return map;
  }, [game]);

  if (!game) {
    return (
      <div className="page-note">
        <a className="back-link" href="#/">Back to the lobby</a>
        {loadError
          ? <p className="form-error">Could not open table {gameId}: {loadError}</p>
          : <p>Opening table {gameId}...</p>}
      </div>
    );
  }

  const over = game.status === 'finished' || game.status === 'archived';
  const god = game.viewer === 'god';
  const unlocked = god || over;
  const winner = players.find((p) => p.id === game.winnerId);

  return (
    <div className="table-view">
      <header className="table-head">
        <div className="table-title">
          <a className="back-link" href="#/">Lobby</a>
          <h1>{game.name}</h1>
          <StatusChip status={game.status} />
          {game.tournament && (
            <a className="tournament-link" href={`#/tournament/${encodeURIComponent(game.tournament.tournamentId)}`}>
              {game.tournament.label}
            </a>
          )}
        </div>
        <dl className="table-facts">
          <div>
            <dt>Round</dt>
            <dd>{game.round} / {game.totalRounds}</dd>
          </div>
          <div className="fact-wide">
            <dt>Waiting on</dt>
            <dd>{awaitingText(game, players)}</dd>
          </div>
          <div>
            <dt>Clock</dt>
            <dd>
              {game.status === 'active' && game.turnDeadlineAt
                ? <Countdown deadline={game.turnDeadlineAt} />
                : game.status === 'paused' && game.pausedRemainingMs !== undefined
                  ? <span className="clock">{formatClock(Math.ceil(game.pausedRemainingMs / 1000))} held</span>
                  : <span className="clock">{'\u2013'}</span>}
            </dd>
          </div>
        </dl>
        <span className={`view-badge ${god ? 'view-god' : 'view-public'}`}>
          {god ? 'God view' : 'Public view'}
        </span>
      </header>

      {access?.keyRequired && !access.god && !over && (
        <form
          className="key-form"
          onSubmit={(e) => {
            e.preventDefault();
            const key = keyDraft.trim();
            localStorage.setItem(SPECTATOR_KEY_STORAGE, key);
            setAccess(null);
            setSpectatorKey(key);
          }}
        >
          <span>Real dice, lies and thoughts are hidden in the public view.</span>
          <input
            type="password"
            value={keyDraft}
            onChange={(e) => setKeyDraft(e.target.value)}
            placeholder="Spectator key"
            aria-label="Spectator key"
            required
          />
          <button type="submit" className="btn-primary">Unlock god view</button>
          {spectatorKey && <span className="form-error">The stored key was not accepted.</span>}
        </form>
      )}

      {gmToken && (
        <div className="gm-strip">
          <span className="gm-strip-label">Game Master</span>
          <GmTableControls token={gmToken} gameId={game.gameId} status={game.status} />
        </div>
      )}

      {over && (
        <section className="winner-banner" aria-label="Final result">
          <span className="banner-label">Final</span>
          <h2>{winner ? `${winner.name} wins` : 'Drawn game'}</h2>
          <div className="banner-totals">
            {players.map((p) => (
              <span key={p.id} className={p.id === game.winnerId ? 'is-winner' : ''}>
                {p.name} <strong>{formatScore(game.totals[p.id].total)}</strong>
              </span>
            ))}
          </div>
          {game.endReason && <span className="banner-reason">{END_REASONS[game.endReason]}</span>}
        </section>
      )}

      <div className="table-grid">
        {[0, 1].map((seat) => {
          const player = players.at(seat);
          return player ? (
            <Scorecard
              key={player.id}
              player={player}
              seat={seat}
              totals={game.totals[player.id]}
              boxTurns={boxTurns}
              rolling={game.status === 'active' && game.activePlayerId === player.id}
              deciding={game.status === 'active' && game.awaitingPlayerId === player.id}
              winner={over && game.winnerId === player.id}
            />
          ) : (
            <article key={seat} className={`scorecard scorecard-empty seat-${seat === 0 ? 'a' : 'b'}-card`}>
              <h3>Open seat</h3>
              <p>Waiting for an agent to join this table.</p>
            </article>
          );
        })}
        <div className="table-centre">
          <TurnStage game={game} players={players} />
          <TableTabs game={game} players={players} events={events} unlocked={unlocked} />
        </div>
      </div>
    </div>
  );
}
