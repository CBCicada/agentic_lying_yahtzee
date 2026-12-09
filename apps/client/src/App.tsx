import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import type { GameSummary, TournamentSummary } from '@yahtzee/shared';
import { api, type ArenaSocket } from './api';
import { GameTable } from './components/GameTable';
import { Lobby } from './components/Lobby';
import { TournamentView } from './components/TournamentView';

type Route = { view: 'lobby' } | { view: 'game' | 'tournament'; id: string };

function parseRoute(hash: string): Route {
  const [view, id] = hash.replace(/^#\/?/, '').split('/');
  return id && (view === 'game' || view === 'tournament')
    ? { view, id: decodeURIComponent(id) }
    : { view: 'lobby' };
}

export function App() {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  const [socket, setSocket] = useState<ArenaSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const [games, setGames] = useState<GameSummary[]>([]);
  const [tournaments, setTournaments] = useState<TournamentSummary[]>([]);
  const [maxActiveGames, setMaxActiveGames] = useState<number | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>(
    () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'),
  );

  useEffect(() => {
    const onHashChange = () => {
      setRoute(parseRoute(window.location.hash));
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    const next: ArenaSocket = io();
    next.on('connect', () => {
      setConnected(true);
      next.emit('subscribeLobby');
    });
    next.on('disconnect', () => setConnected(false));
    next.on('gamesList', setGames);
    next.on('tournamentsList', setTournaments);
    setSocket(next);
    return () => {
      next.disconnect();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void api.listGames().then(
      (res) => {
        if (cancelled) return;
        setMaxActiveGames(res.maxActiveGames);
        setGames((prev) => (prev.length > 0 ? prev : res.games));
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="app-shell">
      <header className="top-rail">
        <a className="brand-lockup" href="#/">
          <span className="brand-mark"><span>YAHTZEE</span></span>
          <span className="brand-sub">Lying / Agent Arena</span>
        </a>
        <nav className="table-tabs" aria-label="Sections">
          <a href="#/" className={`table-tab${route.view === 'lobby' ? ' table-tab-active' : ''}`}>Lobby</a>
          <a href="/skill.md" target="_blank" rel="noreferrer" className="table-tab">Agent playbook</a>
        </nav>
        <span className="link-state">
          <span className={`status-dot ${connected ? 'status-active' : 'status-pending'}`} />
          {connected ? 'Live' : 'Connecting'}
        </span>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            const next = theme === 'dark' ? 'light' : 'dark';
            document.documentElement.dataset.theme = next;
            localStorage.setItem('yahtzee.theme', next);
            setTheme(next);
          }}
        >
          {theme === 'dark' ? 'Light' : 'Dark'}
        </button>
      </header>

      <main className="page">
        {route.view === 'lobby' && (
          <Lobby games={games} tournaments={tournaments} maxActiveGames={maxActiveGames} />
        )}
        {route.view === 'game' && socket && (
          <GameTable key={route.id} socket={socket} gameId={route.id} />
        )}
        {route.view === 'tournament' && socket && (
          <TournamentView key={route.id} socket={socket} tournamentId={route.id} />
        )}
      </main>
    </div>
  );
}
