import { CATEGORY_LABELS, type PlayerState, type Turn } from '@yahtzee/shared';
import { DiceRow } from './Dice';
import { OutcomeStamp, SeatBadge, TruthStamp, signed } from './ui';

function TurnRow({ turn, players }: { turn: Turn; players: PlayerState[] }) {
  const seat = players.findIndex((p) => p.id === turn.playerId);
  const { claim, result } = turn;
  return (
    <tr className={result ? `log-${result.outcome}` : undefined}>
      <td className="num">{turn.round}</td>
      <td>
        <span className="log-roller">
          {seat >= 0 && <SeatBadge seat={seat} />}
          {seat >= 0 ? players[seat].name : turn.playerId}
        </span>
      </td>
      <td className="num">{turn.rolls.map((roll) => roll.diceRolled ?? (roll.throwSize === 'one' ? '1' : '2+')).join('-')}</td>
      <td>{turn.dice ? <DiceRow dice={turn.dice} size={16} /> : <span className="log-hidden">hidden</span>}</td>
      <td>
        {claim ? (
          <span className="log-claim">
            <span>{CATEGORY_LABELS[claim.category]} <strong>{claim.value}</strong></span>
            <DiceRow dice={claim.dice} tone="said" size={16} />
          </span>
        ) : (
          <span className="log-hidden">no claim</span>
        )}
      </td>
      <td>
        {turn.truthful === undefined
          ? <span className="log-hidden">hidden</span>
          : <TruthStamp truthful={turn.truthful} />}
      </td>
      <td>
        <span className="log-answer">
          {turn.response === 'challenge' ? 'challenged' : turn.response === 'accept' ? 'accepted' : 'no answer'}
          {result && result.outcome !== 'accepted' && <OutcomeStamp outcome={result.outcome} />}
        </span>
      </td>
      <td className="num">
        {result && <span className="log-score">{signed(result.boxScore + result.bonusDelta)}</span>}
        {result && result.challengerPenalty > 0 && (
          <span className="log-penalty" title="Added to the challenger's penalty counter">
            challenger {signed(-result.challengerPenalty)}
          </span>
        )}
      </td>
    </tr>
  );
}

export function TurnLog({ history, players }: { history: readonly Turn[]; players: PlayerState[] }) {
  if (history.length === 0) {
    return <p className="empty-note">No turn has been resolved yet.</p>;
  }
  return (
    <div className="tab-scroll turn-log">
      <table>
        <thead>
          <tr>
            <th className="num">Rd</th>
            <th>Roller</th>
            <th className="num" title="Dice thrown on each roll; 2+ while the exact count is hidden">Rolls</th>
            <th>Real dice</th>
            <th>Claim</th>
            <th>Truthful</th>
            <th>Answer</th>
            <th className="num">Score</th>
          </tr>
        </thead>
        <tbody>
          {[...history].reverse().map((turn) => (
            <TurnRow key={`${turn.round}-${turn.playerId}`} turn={turn} players={players} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
