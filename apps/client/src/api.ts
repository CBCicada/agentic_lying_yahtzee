import type { Socket } from 'socket.io-client';
import type {
  ClientToServerEvents,
  CreateGameRequest,
  CreateTournamentRequest,
  GameStateResponse,
  GamesListResponse,
  GameView,
  ServerToClientEvents,
  TournamentState,
} from '@yahtzee/shared';

export type ArenaSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export const GM_TOKEN_STORAGE = 'yahtzee_gm_token';
export const SPECTATOR_KEY_STORAGE = 'yahtzee_spectator_key';

export type GameCommand = 'start' | 'pause' | 'resume' | 'end' | 'archive';
export type TournamentCommand = 'start' | 'cancel';

export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/v1${path}`, init);
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message = typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string'
      ? data.error
      : `Request failed (${res.status})`;
    throw new Error(message);
  }
  return data as T;
}

const gmPost = <T>(token: string, path: string, body?: unknown): Promise<T> => request<T>(`/gm${path}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-GM-Token': token },
  body: body === undefined ? undefined : JSON.stringify(body),
});

export const api = {
  listGames: () => request<GamesListResponse>('/games'),

  gameState: (gameId: string, spectatorKey: string) => request<GameStateResponse>(
    `/games/${encodeURIComponent(gameId)}/state`,
    spectatorKey ? { headers: { 'X-Spectator-Key': spectatorKey } } : undefined,
  ),

  tournament: (tournamentId: string) => request<{ tournament: TournamentState }>(
    `/tournaments/${encodeURIComponent(tournamentId)}`,
  ),

  verifyGm: (token: string) => gmPost<{ ok: true; gmActor: string }>(token, '/auth/verify'),

  createGame: (token: string, body: CreateGameRequest) => gmPost<{ game: GameView }>(token, '/games', body),

  gameCommand: (token: string, gameId: string, command: GameCommand) => gmPost<{ game: GameView }>(
    token,
    `/games/${encodeURIComponent(gameId)}/${command}`,
  ),

  broadcast: (token: string, gameId: string, message: string) => gmPost<{ ok: true }>(
    token,
    `/games/${encodeURIComponent(gameId)}/broadcast`,
    { message },
  ),

  createTournament: (token: string, body: CreateTournamentRequest) => gmPost<{ tournament: TournamentState }>(
    token,
    '/tournaments',
    body,
  ),

  tournamentCommand: (token: string, tournamentId: string, command: TournamentCommand) => (
    gmPost<{ tournament: TournamentState }>(token, `/tournaments/${encodeURIComponent(tournamentId)}/${command}`)
  ),
};
