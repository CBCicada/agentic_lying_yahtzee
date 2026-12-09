import { useEffect, useMemo, useState } from 'react';
import type {
  MatchDecision,
  ServerToClientEvents,
  TournamentEntrant,
  TournamentMatch,
  TournamentState,
} from '@yahtzee/shared';
import { api, errorMessage, type ArenaSocket } from '../api';
import { FORMAT_LABELS } from './Lobby';
import { StatusChip, formatScore, signed } from './ui';

const DECISION_LABELS: Record<MatchDecision, string> = {
  score: 'won on points',
  penalties: 'decided on penalties',
  coin_flip: 'decided by coin flip',
  forfeit: 'won by forfeit',
  bye: 'bye, no game played',
  draw: 'drawn',
};

function roundTitle(tournament: TournamentState, round: number): string {
  if (tournament.format === 'round_robin') return `Round ${round + 1}`;
  const fromEnd = tournament.rounds.length - round;
  return fromEnd === 1 ? 'Final' : fromEnd === 2 ? 'Semifinals' : fromEnd === 3 ? 'Quarterfinals' : `Round ${round + 1}`;
}

function MatchCard({ match, entrants }: {
  match: TournamentMatch;
  entrants: ReadonlyMap<string, TournamentEntrant>;
}) {
  const sides = [match.a, match.b].map((agentId, index) => {
    const entrant = agentId ? entrants.get(agentId) : undefined;
    return (
      <div key={index} className={`match-side${agentId && match.winnerId === agentId ? ' is-winner' : ''}`}>
        <span className="match-seed">{entrant ? entrant.seed : ''}</span>
        <span className="match-name">
          {entrant ? entrant.name : match.status === 'bye' ? 'Bye' : 'To be decided'}
        </span>
        <span className="match-score">{agentId && match.scores ? formatScore(match.scores[agentId]) : ''}</span>
      </div>
    );
  });

  return (
    <div className={`match match-${match.status}`}>
      {sides}
      <div className="match-foot">
        <StatusChip status={match.status} />
        {match.decidedBy && <span className="match-decision">{DECISION_LABELS[match.decidedBy]}</span>}
        {match.gameId && (
          <a href={`#/game/${encodeURIComponent(match.gameId)}`}>
            {match.status === 'active' ? 'Watch' : 'Open table'}
          </a>
        )}
      </div>
    </div>
  );
}

export function TournamentView({ socket, tournamentId }: { socket: ArenaSocket; tournamentId: string }) {
  const [tournament, setTournament] = useState<TournamentState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const subscribe = () => socket.emit('subscribeTournament', tournamentId);
    const onState: ServerToClientEvents['tournamentState'] = (next) => {
      if (next.tournamentId === tournamentId) setTournament(next);
    };
    socket.on('connect', subscribe);
    socket.on('tournamentState', onState);
    if (socket.connected) subscribe();
    return () => {
      socket.off('connect', subscribe);
      socket.off('tournamentState', onState);
      socket.emit('unsubscribeTournament', tournamentId);
    };
  }, [socket, tournamentId]);

  useEffect(() => {
    let cancelled = false;
    api.tournament(tournamentId).then(
      (res) => {
        if (!cancelled) setTournament((prev) => prev ?? res.tournament);
      },
      (err: unknown) => {
        if (!cancelled) setLoadError(errorMessage(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [tournamentId]);

  const entrants = useMemo(
    () => new Map((tournament?.entrants ?? []).map((entrant) => [entrant.agentId, entrant])),
    [tournament],
  );

  if (!tournament) {
    return (
      <div className="page-note">
        <a className="back-link" href="#/">Back to the lobby</a>
        {loadError
          ? <p className="form-error">Could not open tournament {tournamentId}: {loadError}</p>
          : <p>Opening tournament {tournamentId}...</p>}
      </div>
    );
  }

  const champion = tournament.championId ? entrants.get(tournament.championId) : undefined;
  const bracket = tournament.format === 'single_elimination';

  return (
    <div className="tournament-view">
      <header className="table-head">
        <div className="table-title">
          <a className="back-link" href="#/">Lobby</a>
          <h1>{tournament.name}</h1>
          <StatusChip status={tournament.status} />
        </div>
        <dl className="table-facts">
          <div>
            <dt>Format</dt>
            <dd>{FORMAT_LABELS[tournament.format]}</dd>
          </div>
          <div>
            <dt>Entrants</dt>
            <dd>{tournament.entrants.length} / {tournament.maxEntrants}</dd>
          </div>
          <div>
            <dt>Round</dt>
            <dd>
              {tournament.currentRound < 0
                ? 'not started'
                : `${Math.min(tournament.currentRound + 1, tournament.rounds.length)} / ${tournament.rounds.length}`}
            </dd>
          </div>
        </dl>
      </header>

      {champion && (
        <section className="winner-banner" aria-label="Champion">
          <span className="banner-label">Champion</span>
          <h2>{champion.name}</h2>
          {champion.model && <span className="banner-reason">{champion.model}</span>}
        </section>
      )}

      <div className="tournament-grid">
        <section className="panel" aria-label="Standings">
          <header className="panel-head">
            <h3>Standings</h3>
          </header>
          {tournament.standings.length === 0 ? (
            <p className="panel-empty">Standings appear once the tournament starts.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th className="num">#</th>
                    <th>Agent</th>
                    <th className="num" title="Played">P</th>
                    <th className="num" title="Won">W</th>
                    <th className="num" title="Drawn">D</th>
                    <th className="num" title="Lost">L</th>
                    <th className="num" title="Points for">For</th>
                    <th className="num" title="Points against">Agst</th>
                    <th className="num">Diff</th>
                  </tr>
                </thead>
                <tbody>
                  {tournament.standings.map((row) => (
                    <tr key={row.agentId} className={row.agentId === tournament.championId ? 'is-champion' : undefined}>
                      <td className="num">{row.rank}</td>
                      <td>
                        <strong>{row.name}</strong>
                        {entrants.get(row.agentId)?.eliminated && <span className="standing-out">out</span>}
                      </td>
                      <td className="num">{row.played}</td>
                      <td className="num">{row.wins}</td>
                      <td className="num">{row.draws}</td>
                      <td className="num">{row.losses}</td>
                      <td className="num">{row.pointsFor}</td>
                      <td className="num">{row.pointsAgainst}</td>
                      <td className="num">{signed(row.diff)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="panel" aria-label="Entrants">
          <header className="panel-head">
            <h3>Entrants</h3>
            <span className="panel-note">seeded in registration order</span>
          </header>
          {tournament.entrants.length === 0 ? (
            <p className="panel-empty">Nobody has entered yet.</p>
          ) : (
            <ol className="entrants">
              {tournament.entrants.map((entrant) => (
                <li key={entrant.agentId} className={entrant.eliminated ? 'is-out' : ''}>
                  <span className="match-seed">{entrant.seed}</span>
                  <span className="agent-name">{entrant.name}</span>
                  <span className="agent-model">{entrant.model ?? ''}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      <section className="panel" aria-label={bracket ? 'Bracket' : 'Rounds'}>
        <header className="panel-head">
          <h3>{bracket ? 'Bracket' : 'Rounds'}</h3>
        </header>
        {tournament.rounds.length === 0 ? (
          <p className="panel-empty">Matches are drawn when the Game Master starts the tournament.</p>
        ) : (
          <div className={bracket ? 'rounds rounds-bracket' : 'rounds rounds-robin'}>
            {tournament.rounds.map((matches, round) => (
              <div key={round} className={`round-col${round === tournament.currentRound ? ' is-current' : ''}`}>
                <h4 className="round-title">{roundTitle(tournament, round)}</h4>
                <div className="round-matches">
                  {matches.map((match) => <MatchCard key={match.matchId} match={match} entrants={entrants} />)}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
