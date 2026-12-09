import type {
  GameEvent,
  GameSummary,
  GameView,
  SpectatorAccess,
  TournamentState,
  TournamentSummary,
} from './types';

/** Read-only spectator gateway. Agents never play through Socket.IO. */
export interface ServerToClientEvents {
  gamesList: (games: GameSummary[]) => void;
  tournamentsList: (tournaments: TournamentSummary[]) => void;
  /** Sent after subscribeGame and whenever the spectator key changes the view. */
  spectatorAccess: (access: SpectatorAccess) => void;
  gameState: (game: GameView) => void;
  /** `reset` replaces the client's whole event list (initial backlog, or the full reveal at game end). */
  gameEvents: (payload: { gameId: string; events: GameEvent[]; reset: boolean }) => void;
  tournamentState: (tournament: TournamentState) => void;
}

export interface ClientToServerEvents {
  subscribeLobby: () => void;
  /** `spectatorKey` unlocks the god view when the server has SPECTATOR_KEY set. */
  subscribeGame: (gameId: string, spectatorKey?: string) => void;
  unsubscribeGame: (gameId: string) => void;
  subscribeTournament: (tournamentId: string) => void;
  unsubscribeTournament: (tournamentId: string) => void;
}
