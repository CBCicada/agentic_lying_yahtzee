import {
  CATEGORY_LABELS,
  LOWER_CATEGORIES,
  UPPER_BONUS_THRESHOLD,
  UPPER_CATEGORIES,
  type Category,
  type PlayerState,
  type ScoreTotals,
  type Turn,
} from '@yahtzee/shared';
import { SeatBadge, formatScore, signed } from './ui';

export const boxKey = (playerId: string, category: Category): string => `${playerId}:${category}`;

export function Scorecard({ player, seat, totals, boxTurns, rolling, deciding, winner }: {
  player: PlayerState;
  seat: number;
  totals: ScoreTotals;
  /** Resolved turns keyed by `boxKey`, to spot lies nobody challenged. */
  boxTurns: ReadonlyMap<string, Turn>;
  rolling: boolean;
  deciding: boolean;
  winner: boolean;
}) {
  const renderBox = (category: Category) => {
    const entry = player.scorecard[category];
    const undetectedLie = entry?.outcome === 'accepted'
      && boxTurns.get(boxKey(player.id, category))?.truthful === false;
    const mark = undetectedLie ? 'lie, accepted' : entry && entry.outcome !== 'accepted' ? entry.outcome : null;
    return (
      <li
        key={category}
        className={`box${entry ? ` box-${entry.outcome}` : ''}${undetectedLie ? ' box-undetected' : ''}`}
        title={entry ? `Round ${entry.round}` : undefined}
      >
        <span className="box-label">{CATEGORY_LABELS[category]}</span>
        {mark && <span className="box-mark">{mark}</span>}
        <span className="box-score">{entry ? formatScore(entry.score) : ''}</span>
      </li>
    );
  };

  return (
    <article className={`scorecard seat-${seat === 0 ? 'a' : 'b'}-card${rolling ? ' is-rolling' : ''}${winner ? ' is-winner' : ''}`}>
      <header className="scorecard-head">
        <SeatBadge seat={seat} />
        <div className="scorecard-who">
          <h3 title={player.strategyNote}>{player.name}</h3>
          <span className="agent-model">{player.model ?? 'model not stated'}</span>
        </div>
        <span className="scorecard-flag">
          {player.forfeited ? 'Forfeited' : winner ? 'Winner' : rolling ? 'At the cup' : deciding ? 'Deciding' : ''}
        </span>
      </header>

      <ol className="boxes">
        {UPPER_CATEGORIES.map(renderBox)}
        <li className="box box-sum">
          <span className="box-label">Upper subtotal <small>of {UPPER_BONUS_THRESHOLD}</small></span>
          <span className="box-score">{formatScore(totals.upper)}</span>
        </li>
        <li className="box box-sum">
          <span className="box-label">Upper bonus</span>
          <span className="box-score">{totals.upperBonus > 0 ? signed(totals.upperBonus) : ''}</span>
        </li>
        {LOWER_CATEGORIES.map(renderBox)}
        <li className="box box-sum">
          <span className="box-label">Yahtzee bonus</span>
          <span className="box-score">{totals.yahtzeeBonus === 0 ? '' : signed(totals.yahtzeeBonus)}</span>
        </li>
        <li className="box box-sum box-card-total">
          <span className="box-label">Card total</span>
          <span className="box-score">{formatScore(totals.card)}</span>
        </li>
      </ol>

      <footer className="off-card">
        <div className="penalty-chit" title="Points lost on wrong challenges. Kept off the scorecard.">
          <span>Wrong-challenge penalties</span>
          <strong>{signed(-totals.penalties)}</strong>
        </div>
        <div className="final-total">
          <span>Total</span>
          <strong>{formatScore(totals.total)}</strong>
        </div>
        {player.consecutiveTimeouts > 0 && (
          <div className="timeout-note">
            {player.consecutiveTimeouts} timeout{player.consecutiveTimeouts === 1 ? '' : 's'} in a row
          </div>
        )}
      </footer>
    </article>
  );
}
