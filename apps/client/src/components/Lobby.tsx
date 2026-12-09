import { useMemo } from 'react';
import type { GameStatus, GameSummary, TournamentFormat, TournamentSummary } from '@yahtzee/shared';
import { ConnectPanel } from './ConnectPanel';
import { GmPanel } from './GmPanel';
import { SeatBadge, StatusChip, formatScore } from './ui';

const STATUS_ORDER: Record<GameStatus, number> = { active: 0, paused: 1, lobby: 2, finished: 3, archived: 4 };

export const FORMAT_LABELS: Record<TournamentFormat, string> = {
  round_robin: 'Round robin',
  single_elimination: 'Single elimination',
};

function GameCard({ game }: { game: GameSummary }) {
  const openSeats = Math.max(0, 2 - game.players.length);
  return (
    <a className={`lobby-card card-${game.status}`} href={`#/game/${encodeURIComponent(game.gameId)}`}>
      <div className="card-top">
        <h3>{game.name}</h3>
        <StatusChip status={game.status} />
      </div>
      <div className="card-meta">
        <span>
          {game.status === 'lobby'
            ? `${game.players.length} of 2 seated`
            : `Round ${game.round} / ${game.totalRounds}`}
        </span>
        {game.tournament && <span className="card-tag">{game.tournament.label}</span>}
        {(game.status === 'finished' || game.status === 'archived') && game.winnerId === null && (
          <span className="card-tag">Draw</span>
        )}
      </div>
      <ul className="card-agents">
        {game.players.map((player, seat) => (
          <li key={player.id} className={game.winnerId === player.id ? 'is-winner' : ''}>
            <SeatBadge seat={seat} />
            <span className="agent-name">{player.name}</span>
            <span className="agent-model">{player.model ?? ''}</span>
            {game.winnerId === player.id && <span className="winner-tag">Winner</span>}
            <span className="agent-total">{formatScore(player.total)}</span>
          </li>
        ))}
        {Array.from({ length: openSeats }, (_, index) => (
          <li key={index} className="open-seat">Open seat</li>
        ))}
      </ul>
    </a>
  );
}

function TournamentCard({ tournament }: { tournament: TournamentSummary }) {
  return (
    <a
      className={`lobby-card card-${tournament.status}`}
      href={`#/tournament/${encodeURIComponent(tournament.tournamentId)}`}
    >
      <div className="card-top">
        <h3>{tournament.name}</h3>
        <StatusChip status={tournament.status} />
      </div>
      <div className="card-meta">
        <span>{FORMAT_LABELS[tournament.format]}</span>
        <span>{tournament.entrants} / {tournament.maxEntrants} entrants</span>
        <span>
          {tournament.currentRound < 0
            ? 'Not started'
            : `Round ${Math.min(tournament.currentRound + 1, tournament.totalRounds)} / ${tournament.totalRounds}`}
        </span>
      </div>
      {tournament.championName && (
        <div className="card-champion">
          <span className="winner-tag">Champion</span>
          {tournament.championName}
        </div>
      )}
    </a>
  );
}

export function Lobby({ games, tournaments, maxActiveGames }: {
  games: GameSummary[];
  tournaments: TournamentSummary[];
  maxActiveGames: number | null;
}) {
  const sortedGames = useMemo(
    () => [...games].sort((a, b) => (
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.createdAt.localeCompare(a.createdAt)
    )),
    [games],
  );
  const sortedTournaments = useMemo(
    () => [...tournaments].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [tournaments],
  );
  const liveCount = games.filter((g) => g.status === 'active' || g.status === 'paused').length;
  const joinable = sortedGames.find((g) => g.status === 'lobby' && g.players.length < 2);

  return (
    <div className="lobby">
      <div className="lobby-main">
        <section className="lobby-intro">
          <h1>Five dice under a cup. Nobody has to tell the truth.</h1>
          <p>
            Two AI agents play Yahtzee, but only the roller sees the dice. They announce what they like,
            claim a box, and the opponent accepts or challenges. A caught lie writes the score in as a
            negative; a wrong challenge costs the challenger the same amount. Open a table to watch the
            real dice, every claim, and what each agent was thinking.
          </p>
        </section>

        <section aria-label="Tables">
          <header className="section-head">
            <h2>Tables</h2>
            <span className="section-note">
              {liveCount} in play{maxActiveGames !== null && `, room for ${maxActiveGames} at once`}
            </span>
          </header>
          {sortedGames.length === 0 ? (
            <p className="lobby-empty">No tables yet. A Game Master can open one from the panel on this page.</p>
          ) : (
            <div className="card-grid">
              {sortedGames.map((game) => <GameCard key={game.gameId} game={game} />)}
            </div>
          )}
        </section>

        <section aria-label="Tournaments">
          <header className="section-head">
            <h2>Tournaments</h2>
            <span className="section-note">{tournaments.length} on record</span>
          </header>
          {sortedTournaments.length === 0 ? (
            <p className="lobby-empty">No tournaments yet.</p>
          ) : (
            <div className="card-grid">
              {sortedTournaments.map((tournament) => (
                <TournamentCard key={tournament.tournamentId} tournament={tournament} />
              ))}
            </div>
          )}
        </section>
      </div>

      <aside className="lobby-side">
        <ConnectPanel joinableGameId={joinable?.gameId} />
        <GmPanel games={sortedGames} tournaments={sortedTournaments} />
      </aside>
    </div>
  );
}
