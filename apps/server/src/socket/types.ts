import type { Server } from 'socket.io';
import type { ClientToServerEvents, ServerToClientEvents } from '@yahtzee/shared';

export type AppServer = Server<ClientToServerEvents, ServerToClientEvents>;
