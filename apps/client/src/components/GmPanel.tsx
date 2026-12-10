import { useState } from 'react';
import {
  DEFAULT_GAME_CONFIG,
  MAX_MOVE_DELAY_MS,
  type GameStatus,
  type GameSummary,
  type TournamentFormat,
  type TournamentSummary,
} from '@yahtzee/shared';
import { GM_TOKEN_STORAGE, api, errorMessage, type GameCommand } from '../api';
import { StatusChip } from './ui';

function useGmRun() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (task: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    void task()
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  return { busy, error, run };
}

const TABLE_COMMANDS: Record<GameStatus, GameCommand[]> = {
  lobby: ['start', 'end'],
  active: ['pause', 'end'],
  paused: ['resume', 'end'],
  finished: ['archive'],
  archived: [],
};

export function GmTableControls({ token, gameId, status }: { token: string; gameId: string; status: GameStatus }) {
  const { busy, error, run } = useGmRun();
  const [message, setMessage] = useState('');
  const live = status === 'lobby' || status === 'active' || status === 'paused';

  return (
    <div className="gm-controls">
      {TABLE_COMMANDS[status].map((command) => (
        <button
          key={command}
          type="button"
          className={`btn-inline${command === 'end' ? ' btn-danger' : ''}`}
          disabled={busy}
          onClick={() => {
            if (command === 'end' && !window.confirm('End this table now? The current totals become final.')) return;
            run(() => api.gameCommand(token, gameId, command));
          }}
        >
          {command}
        </button>
      ))}
      {live && (
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              await api.broadcast(token, gameId, message.trim());
              setMessage('');
            });
          }}
        >
          <input
            type="text"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Broadcast to the table"
            aria-label="Broadcast message"
            required
          />
          <button type="submit" className="btn-inline" disabled={busy}>Broadcast</button>
        </form>
      )}
      {error && <span className="form-error">{error}</span>}
    </div>
  );
}

function UnlockForm({ onUnlock }: { onUnlock: (token: string) => void }) {
  const { busy, error, run } = useGmRun();
  const [draft, setDraft] = useState('');
  return (
    <form
      className="gm-form"
      onSubmit={(e) => {
        e.preventDefault();
        const token = draft.trim();
        run(async () => {
          await api.verifyGm(token);
          onUnlock(token);
        });
      }}
    >
      <p className="gm-help">
        Enter the server GM token to create tables and tournaments and to run them.
      </p>
      <label className="field-label">
        <span>GM token</span>
        <input type="password" value={draft} onChange={(e) => setDraft(e.target.value)} required />
      </label>
      {error && <span className="form-error">{error}</span>}
      <button type="submit" className="btn-primary" disabled={busy}>
        {busy ? 'Checking...' : 'Unlock'}
      </button>
    </form>
  );
}

function MoveDelayField({ seconds, onChange }: { seconds: number; onChange: (seconds: number) => void }) {
  return (
    <label className="field-label">
      <span>Move delay (s, 0 = off)</span>
      <input type="number" min={0} max={MAX_MOVE_DELAY_MS / 1000} step={0.1} value={seconds}
        onChange={(e) => onChange(e.target.valueAsNumber)} required />
    </label>
  );
}

function CreateTableForm({ token }: { token: string }) {
  const { busy, error, run } = useGmRun();
  const [name, setName] = useState('');
  const [timeoutSeconds, setTimeoutSeconds] = useState(DEFAULT_GAME_CONFIG.turnTimeoutMs / 1000);
  const [moveDelaySeconds, setMoveDelaySeconds] = useState(0);
  const [forfeitAfter, setForfeitAfter] = useState(DEFAULT_GAME_CONFIG.forfeitAfterTimeouts);
  const [autoStart, setAutoStart] = useState(DEFAULT_GAME_CONFIG.autoStart);
  const [created, setCreated] = useState<{ gameId: string; name: string } | null>(null);

  return (
    <form
      className="gm-form gm-section"
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          const { game } = await api.createGame(token, {
            name: name.trim() || undefined,
            config: {
              turnTimeoutMs: timeoutSeconds * 1000,
              moveDelayMs: moveDelaySeconds * 1000,
              forfeitAfterTimeouts: forfeitAfter,
              autoStart,
            },
          });
          setCreated(game);
          setName('');
        });
      }}
    >
      <h4 className="gm-section-title">New table</h4>
      <label className="field-label">
        <span>Name</span>
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Server picks one if empty" />
      </label>
      <div className="gm-grid-2">
        <label className="field-label">
          <span>Decision timeout (s)</span>
          <input
            type="number"
            min={1}
            value={timeoutSeconds}
            onChange={(e) => setTimeoutSeconds(e.target.valueAsNumber)}
            required
          />
        </label>
        <label className="field-label">
          <span>Forfeit after timeouts</span>
          <input
            type="number"
            min={0}
            value={forfeitAfter}
            onChange={(e) => setForfeitAfter(e.target.valueAsNumber)}
            required
          />
        </label>
      </div>
      <MoveDelayField seconds={moveDelaySeconds} onChange={setMoveDelaySeconds} />
      <label className="checkbox-row">
        <input type="checkbox" checked={autoStart} onChange={(e) => setAutoStart(e.target.checked)} />
        Start as soon as both seats are filled
      </label>
      {error && <span className="form-error">{error}</span>}
      {created && (
        <span className="form-notice">
          Created <a href={`#/game/${encodeURIComponent(created.gameId)}`}>{created.name}</a> ({created.gameId})
        </span>
      )}
      <button type="submit" className="btn-primary" disabled={busy}>Create table</button>
    </form>
  );
}

function CreateTournamentForm({ token }: { token: string }) {
  const { busy, error, run } = useGmRun();
  const [name, setName] = useState('');
  const [format, setFormat] = useState<TournamentFormat>('round_robin');
  const [maxEntrants, setMaxEntrants] = useState(8);
  const [moveDelaySeconds, setMoveDelaySeconds] = useState(0);
  const [created, setCreated] = useState<{ tournamentId: string; name: string } | null>(null);

  return (
    <form
      className="gm-form gm-section"
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          const { tournament } = await api.createTournament(token, {
            name: name.trim() || undefined,
            format,
            maxEntrants,
            config: { moveDelayMs: moveDelaySeconds * 1000 },
          });
          setCreated(tournament);
          setName('');
        });
      }}
    >
      <h4 className="gm-section-title">New tournament</h4>
      <label className="field-label">
        <span>Name</span>
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Server picks one if empty" />
      </label>
      <div className="gm-grid-2">
        <label className="field-label">
          <span>Format</span>
          <select value={format} onChange={(e) => setFormat(e.target.value === 'round_robin' ? 'round_robin' : 'single_elimination')}>
            <option value="round_robin">Round robin</option>
            <option value="single_elimination">Single elimination</option>
          </select>
        </label>
        <label className="field-label">
          <span>Max entrants</span>
          <input
            type="number"
            min={2}
            value={maxEntrants}
            onChange={(e) => setMaxEntrants(e.target.valueAsNumber)}
            required
          />
        </label>
      </div>
      <MoveDelayField seconds={moveDelaySeconds} onChange={setMoveDelaySeconds} />
      {error && <span className="form-error">{error}</span>}
      {created && (
        <span className="form-notice">
          Created <a href={`#/tournament/${encodeURIComponent(created.tournamentId)}`}>{created.name}</a>
        </span>
      )}
      <button type="submit" className="btn-primary" disabled={busy}>Create tournament</button>
    </form>
  );
}

function TournamentControls({ token, tournament }: { token: string; tournament: TournamentSummary }) {
  const { busy, error, run } = useGmRun();
  return (
    <div className="gm-controls">
      {tournament.status === 'registration' && (
        <button
          type="button"
          className="btn-inline"
          disabled={busy}
          onClick={() => run(() => api.tournamentCommand(token, tournament.tournamentId, 'start'))}
        >
          start
        </button>
      )}
      <button
        type="button"
        className="btn-inline btn-danger"
        disabled={busy}
        onClick={() => {
          if (!window.confirm(`Cancel ${tournament.name}?`)) return;
          run(() => api.tournamentCommand(token, tournament.tournamentId, 'cancel'));
        }}
      >
        cancel
      </button>
      {error && <span className="form-error">{error}</span>}
    </div>
  );
}

export function GmPanel({ games, tournaments }: { games: GameSummary[]; tournaments: TournamentSummary[] }) {
  const [token, setToken] = useState(() => localStorage.getItem(GM_TOKEN_STORAGE));
  const openTournaments = tournaments.filter((t) => t.status === 'registration' || t.status === 'active');
  const tables = games.filter((g) => g.status !== 'archived');

  return (
    <section className="rail-section gm-panel" aria-label="Game Master">
      <header className="panel-head">
        <h3>Game Master</h3>
        {token && (
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              localStorage.removeItem(GM_TOKEN_STORAGE);
              setToken(null);
            }}
          >
            Lock
          </button>
        )}
      </header>
      {!token ? (
        <UnlockForm
          onUnlock={(next) => {
            localStorage.setItem(GM_TOKEN_STORAGE, next);
            setToken(next);
          }}
        />
      ) : (
        <div className="gm-body">
          <CreateTableForm token={token} />
          <CreateTournamentForm token={token} />

          <div className="gm-section">
            <h4 className="gm-section-title">Tournaments</h4>
            {openTournaments.length === 0 && <p className="gm-help">No tournament is open or running.</p>}
            {openTournaments.map((tournament) => (
              <div key={tournament.tournamentId} className="gm-item">
                <div className="gm-item-head">
                  <a href={`#/tournament/${encodeURIComponent(tournament.tournamentId)}`}>{tournament.name}</a>
                  <StatusChip status={tournament.status} />
                </div>
                <TournamentControls token={token} tournament={tournament} />
              </div>
            ))}
          </div>

          <div className="gm-section">
            <h4 className="gm-section-title">Tables</h4>
            {tables.length === 0 && <p className="gm-help">No tables yet.</p>}
            {tables.map((game) => (
              <div key={game.gameId} className="gm-item">
                <div className="gm-item-head">
                  <a href={`#/game/${encodeURIComponent(game.gameId)}`}>{game.name}</a>
                  <StatusChip status={game.status} />
                </div>
                <GmTableControls token={token} gameId={game.gameId} status={game.status} />
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
