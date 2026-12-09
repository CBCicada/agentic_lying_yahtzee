import {
  CATEGORY_LABELS,
  DICE_COUNT,
  describeThrows,
  MAX_ROLLS,
  type GameView,
  type PlayerState,
  type Turn,
} from '@yahtzee/shared';
import { DiceRow, Die } from './Dice';
import { TruthStamp, signed } from './ui';

function turnSides(players: PlayerState[], turn: Turn): { roller: string; opponent: string } {
  const roller = players.find((p) => p.id === turn.playerId);
  const opponent = players.find((p) => p.id !== turn.playerId);
  return { roller: roller?.name ?? turn.playerId, opponent: opponent?.name ?? 'the opponent' };
}

function LiveTurn({ turn, roller, opponent, responding }: {
  turn: Turn;
  roller: string;
  opponent: string;
  responding: boolean;
}) {
  const { claim } = turn;
  const throws = turn.rolls.map((roll) => roll.diceRolled);
  // The god view has the exact counts; the table only ever sees one die or several.
  const thrownText = throws.every((count) => count !== undefined)
    ? `${throws.join(', then ')} ${throws.at(-1) === 1 ? 'die' : 'dice'}`
    : describeThrows(turn.rolls.map((roll) => roll.throwSize));
  const statement = turn.rolls.filter((roll) => roll.statement).at(-1)?.statement;

  return (
    <>
      <h2 className="stage-headline">
        <strong>{roller}</strong>
        {claim
          ? ' has claimed'
          : throws.length === 0
            ? ' is at the cup'
            : ` is rolling \u00b7 roll ${throws.length} of ${MAX_ROLLS}`}
      </h2>

      {turn.dice ? (
        <DiceRow dice={turn.dice} size={56} />
      ) : (
        <span className="dice-row">
          {Array.from({ length: DICE_COUNT }, (_, index) => <Die key={index} tone="down" size={56} />)}
        </span>
      )}

      {throws.length > 0 && (
        <p className="stage-quiet">
          Threw {thrownText}
          {!turn.dice && ' \u00b7 hidden under the cup'}
        </p>
      )}
      {statement && <q className="stage-statement">{statement.message}</q>}

      {claim && (
        <div className="stage-claim">
          <p className="claim-line">
            <span>Claims <strong>{CATEGORY_LABELS[claim.category]}</strong></span>
            <DiceRow dice={claim.dice} tone="said" size={30} />
            <span>
              for <strong>{claim.score}</strong>
              {claim.yahtzeeBonus > 0 && ` +${claim.yahtzeeBonus} bonus`}
            </span>
            {turn.truthful !== undefined && <TruthStamp truthful={turn.truthful} />}
          </p>
          <p className="stage-quiet">must really hold: {claim.comboText}</p>
          <p className={responding && !turn.response ? 'claim-response claim-pending' : 'claim-response'}>
            {turn.response
              ? `${opponent} ${turn.response === 'accept' ? 'accepted' : 'challenged'}`
              : responding
                ? `Waiting for ${opponent} to accept or challenge`
                : 'Worth nothing, so no answer is needed'}
          </p>
        </div>
      )}
    </>
  );
}

function LastResult({ turn, roller, opponent }: { turn: Turn; roller: string; opponent: string }) {
  const { claim, result } = turn;
  if (!claim || !result) return null;
  return (
    <p className="stage-last">
      Round {turn.round}: {roller} claimed {CATEGORY_LABELS[claim.category]} for {claim.value}
      {result.outcome === 'caught' && (
        <>, {opponent} challenged and <span className="is-lie">caught the lie ({signed(result.boxScore + result.bonusDelta)})</span></>
      )}
      {result.outcome === 'upheld' && (
        <>, {opponent} challenged and <span className="is-truth">it was true ({signed(-result.challengerPenalty)} penalty)</span></>
      )}
      {result.outcome === 'accepted' && (
        <>
          {turn.response ? ', accepted' : ', no answer needed'}
          {turn.truthful === true && <> {'\u00b7'} <span className="is-truth">it was true</span></>}
          {turn.truthful === false && <> {'\u00b7'} <span className="is-lie">it was a lie</span></>}
        </>
      )}
    </p>
  );
}

export function TurnStage({ game, players }: { game: GameView; players: PlayerState[] }) {
  const { turn } = game;
  const last = game.history.at(-1);

  return (
    <section className="stage" aria-label="Current turn">
      {turn ? (
        <LiveTurn turn={turn} {...turnSides(players, turn)} responding={game.phase === 'responding'} />
      ) : (
        <h2 className="stage-headline">
          {game.status === 'lobby'
            ? `Waiting for agents \u00b7 ${game.players.length} of 2 seated`
            : game.status === 'finished' || game.status === 'archived'
              ? 'The cup is down \u00b7 every die and thought is revealed'
              : 'Between turns'}
        </h2>
      )}
      {last && <LastResult turn={last} {...turnSides(players, last)} />}
    </section>
  );
}
