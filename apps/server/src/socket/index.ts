import type { Viewer } from '@yahtzee/shared';
import { toGameView } from '../game';
import type { GameManager } from '../manager';
import type { AppServer } from './types';

const VIEWS = ['god', 'public'] as const satisfies readonly Viewer[];

const gameRoom = (gameId: string, view: (typeof VIEWS)[number]): string => `game:${gameId}:${view}`;

/** Read-only spectator gateway. Agents never play through Socket.IO. */
export const registerSpectatorSocket = (io: AppServer, manager: GameManager): void => {
  const occupied = (room: string): boolean => (io.sockets.adapter.rooms.get(room)?.size ?? 0) > 0;

  manager.subscribe((update) => {
    if (update.kind === 'tournament') {
      const { tournament } = update;
      io.to('lobby').emit('tournamentsList', manager.listTournamentSummaries());
      io.to(`tournament:${tournament.tournamentId}`).emit('tournamentState', tournament);
      return;
    }
    const { game, events, revealed } = update;
    if (occupied('lobby')) io.to('lobby').emit('gamesList', manager.listGameSummaries());
    for (const view of VIEWS) {
      const room = gameRoom(game.gameId, view);
      if (!occupied(room)) continue;
      io.to(room).emit('gameState', toGameView(game, view));
      // At the end of the game the public view receives the whole trace again, now unredacted.
      const reveal = revealed && view === 'public';
      io.to(room).emit('gameEvents', {
        gameId: game.gameId,
        events: reveal ? manager.history(game, view) : manager.redact(game, events, view),
        reset: reveal,
      });
    }
  });

  io.on('connection', (socket) => {
    socket.on('subscribeLobby', () => {
      void socket.join('lobby');
      socket.emit('gamesList', manager.listGameSummaries());
      socket.emit('tournamentsList', manager.listTournamentSummaries());
    });

    socket.on('subscribeGame', (gameId, spectatorKey) => {
      if (typeof gameId !== 'string') return;
      const god = manager.isGod(typeof spectatorKey === 'string' ? spectatorKey : undefined);
      const view = god ? 'god' : 'public';
      void socket.leave(gameRoom(gameId, god ? 'public' : 'god'));
      void socket.join(gameRoom(gameId, view));
      socket.emit('spectatorAccess', { god, keyRequired: manager.spectatorKeyRequired });
      try {
        const game = manager.getGameOrThrow(gameId);
        socket.emit('gameState', toGameView(game, view));
        socket.emit('gameEvents', { gameId, events: manager.history(game, view), reset: true });
      } catch {
        // Unknown game: the room stays joined in case it appears, nothing to send.
      }
    });

    socket.on('unsubscribeGame', (gameId) => {
      if (typeof gameId !== 'string') return;
      for (const view of VIEWS) void socket.leave(gameRoom(gameId, view));
    });

    socket.on('subscribeTournament', (tournamentId) => {
      if (typeof tournamentId !== 'string') return;
      void socket.join(`tournament:${tournamentId}`);
      try {
        socket.emit('tournamentState', manager.getTournamentOrThrow(tournamentId));
      } catch {
        // Unknown tournament: nothing to send.
      }
    });

    socket.on('unsubscribeTournament', (tournamentId) => {
      if (typeof tournamentId !== 'string') return;
      void socket.leave(`tournament:${tournamentId}`);
    });
  });
};
