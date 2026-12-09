import { useState } from 'react';
import type { GameEvent, GameView, PlayerState } from '@yahtzee/shared';
import { PlayByPlay } from './PlayByPlay';
import { TracePanel } from './TracePanel';
import { TurnLog } from './TurnLog';

type Tab = 'play' | 'trace' | 'turns';

const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: 'play', label: 'Play-by-play' },
  { id: 'trace', label: 'Trace' },
  { id: 'turns', label: 'Turns' },
];

export function TableTabs({ game, players, events, unlocked }: {
  game: GameView;
  players: PlayerState[];
  events: readonly GameEvent[];
  /** God view, or the game is over: thoughts and hidden facts are in the event stream. */
  unlocked: boolean;
}) {
  const [tab, setTab] = useState<Tab>('play');
  const [traceAgent, setTraceAgent] = useState('all');
  const [hideChat, setHideChat] = useState(false);

  return (
    <section className="centre-tabs">
      <div className="ledger-tabs" role="tablist">
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`ledger-tab${tab === id ? ' ledger-tab-active' : ''}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="tab-body" role="tabpanel">
        {tab === 'play' && <PlayByPlay events={events} players={players} unlocked={unlocked} />}
        {tab === 'trace' && (
          <TracePanel
            events={events}
            players={players}
            agent={traceAgent}
            onAgent={setTraceAgent}
            hideChat={hideChat}
            onHideChat={setHideChat}
          />
        )}
        {tab === 'turns' && <TurnLog history={game.history} players={players} />}
      </div>
    </section>
  );
}
