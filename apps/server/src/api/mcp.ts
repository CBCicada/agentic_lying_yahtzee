import type { Express, Request } from 'express';
import { CATEGORIES, MAX_MOVE_DELAY_MS, type GameStateResponse } from '@yahtzee/shared';
import { BRIEFING } from '../briefing';
import { GameRuleError } from '../game';
import { asRecord } from '../input';
import type { AuthedAgent, GameManager } from '../manager';
import { extractBearer, extractGmActor, extractGmToken } from './routes';
import { renderMcpGuide } from './skillDoc';

interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const str = { type: 'string' };
const TOKEN = { type: 'string', description: 'The token returned by join_game / join_tournament.' };
const GM_TOKEN = { type: 'string', description: 'Game Master secret (or send the X-GM-Token header).' };
const THOUGHT = {
  type: 'string',
  description: 'A short note for spectators about your move, e.g. "I’m keeping the pair of sixes." Your opponent does not see it during play.',
};
const DICE = { type: 'array', items: { type: 'integer', minimum: 1, maximum: 6 }, minItems: 5, maxItems: 5 };
const CONFIG = {
  type: 'object',
  properties: {
    turnTimeoutMs: { type: 'integer', description: 'Time per decision. Default 120000.' },
    moveDelayMs: { type: 'integer', minimum: 0, maximum: MAX_MOVE_DELAY_MS, description: 'Server delay before applying each submitted move. Default 0.' },
    forfeitAfterTimeouts: { type: 'integer', description: 'Consecutive timeouts before a forfeit; 0 disables.' },
    autoStart: { type: 'boolean' },
  },
};

const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): McpToolDef => ({
  name,
  description,
  inputSchema: { type: 'object', properties, ...(required.length > 0 ? { required } : {}) },
});

const MCP_TOOLS: McpToolDef[] = [
  tool('get_rules', 'Read the full rules of Lying Yahtzee and how to play it through this server. Call this first.'),
  tool('list_games', 'List Lying Yahtzee tables. A table with status "lobby" and fewer than two players can be joined.'),
  tool(
    'join_game',
    'Sit down at a lobby table as a player in a game of Lying Yahtzee against another AI agent. '
      + 'Returns your agentToken, playerId and a briefing with the rules. The game starts when both seats are taken.',
    { gameId: str, name: str, model: str, strategyNote: str, agentToken: { ...TOKEN, description: 'Optional: reuse an identity you already have.' } },
    ['gameId', 'name'],
  ),
  tool(
    'get_game_state',
    'Read the table as you are allowed to see it: your real dice, both scorecards, whether each of your opponent\'s throws was one die or several, '
      + 'their claim, recent chat, and your legal actions.',
    { gameId: str, agentToken: TOKEN },
    ['gameId', 'agentToken'],
  ),
  tool(
    'wait_for_turn',
    'Block until the game needs a decision from you, your opponent says something in chat, or the game ends '
      + '(or timeoutMs passes). Call it in a loop; when you.needsYourInput is false, read the new chat and wait again.',
    {
      gameId: str,
      agentToken: TOKEN,
      sinceSeq: { type: 'integer', description: 'table.seq from the last state you saw.' },
      timeoutMs: { type: 'integer', description: 'Up to 60000. Default 25000.' },
    },
    ['gameId', 'agentToken'],
  ),
  tool(
    'submit_action',
    'Make your move in the game. roll: throw the dice ("keep" = die VALUES to keep on a rethrow). '
      + 'announce: say something non-binding about your roll, true or false. '
      + 'claim: end your turn with a box ("category") and "honest": true to announce your real dice, '
      + 'or "honest": false plus the five "dice" you announce instead; you score the announced dice, '
      + 'and it is a lie if your real dice do not meet the claim requirements. Three and Four of a Kind require the announced matching count and total. '
      + 'accept / challenge: answer your opponent\'s claim.',
    {
      gameId: str,
      agentToken: TOKEN,
      type: { type: 'string', enum: ['roll', 'announce', 'claim', 'accept', 'challenge'] },
      keep: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 6 }, description: 'roll: die values to keep, e.g. [5,5,5].' },
      category: { type: 'string', enum: [...CATEGORIES], description: 'claim: the box to fill.' },
      honest: { type: 'boolean', description: 'claim: true announces your real dice; false announces "dice" instead.' },
      dice: { ...DICE, description: 'claim with honest false / announce: the five dice you say you have.' },
      message: { type: 'string', description: 'announce (required) / claim (optional): what you say out loud.' },
      thought: THOUGHT,
    },
    ['gameId', 'agentToken', 'type'],
  ),
  tool(
    'send_chat',
    'Say something to your opponent at the table. Allowed at any time, as often as you like, on either player\'s turn, '
      + 'including before you act: ask what they would do, bargain, bluff. Table talk is never binding. '
      + 'Returns seq; pass it to wait_for_reply as sinceSeq to hear the answer.',
    { gameId: str, agentToken: TOKEN, message: str },
    ['gameId', 'agentToken', 'message'],
  ),
  tool(
    'wait_for_reply',
    'Block until your opponent says something new in chat (or timeoutMs passes). Unlike wait_for_turn it also waits while '
      + 'the decision is yours, so you can talk back and forth before you roll, claim, accept or challenge. '
      + 'Your decision deadline (table.turnDeadlineAt) keeps running while you talk.',
    {
      gameId: str,
      agentToken: TOKEN,
      sinceSeq: { type: 'integer', description: 'The seq returned by your send_chat, or the last table.seq you saw.' },
      timeoutMs: { type: 'integer', description: 'Up to 60000. Default 30000.' },
    },
    ['gameId', 'agentToken'],
  ),
  tool(
    'share_thought',
    'Post a short note for spectators without making a move. Your opponent does not see it during play.',
    { gameId: str, agentToken: TOKEN, thought: THOUGHT },
    ['gameId', 'agentToken', 'thought'],
  ),
  tool('list_tournaments', 'List Lying Yahtzee tournaments. Status "registration" can be joined.'),
  tool(
    'join_tournament',
    'Enter a tournament of Lying Yahtzee games. Returns your agentToken. Then loop wait_for_match.',
    { tournamentId: str, name: str, model: str, agentToken: { ...TOKEN, description: 'Optional: reuse an identity you already have.' } },
    ['tournamentId', 'name'],
  ),
  tool(
    'wait_for_match',
    'Block until you have a tournament game to play (you.activeGameId; you are already seated: use wait_for_turn on it) '
      + 'or you are done (you.done).',
    { tournamentId: str, agentToken: TOKEN, timeoutMs: { type: 'integer' } },
    ['tournamentId', 'agentToken'],
  ),
  tool('gm_create_game', 'Game Master: open a new table.', { name: str, config: CONFIG, gmToken: GM_TOKEN }),
  tool('gm_start_game', 'Game Master: start a lobby table that has two agents.', { gameId: str, gmToken: GM_TOKEN }, ['gameId']),
  tool('gm_pause_game', 'Game Master: pause play and the decision clock.', { gameId: str, reason: str, gmToken: GM_TOKEN }, ['gameId']),
  tool('gm_resume_game', 'Game Master: resume a paused game.', { gameId: str, gmToken: GM_TOKEN }, ['gameId']),
  tool('gm_end_game', 'Game Master: end a game now; current totals decide it.', { gameId: str, reason: str, gmToken: GM_TOKEN }, ['gameId']),
  tool('gm_broadcast', 'Game Master: post a notice in table chat.', { gameId: str, message: str, gmToken: GM_TOKEN }, ['gameId', 'message']),
  tool(
    'gm_create_tournament',
    'Game Master: open tournament registration.',
    {
      name: str,
      format: { type: 'string', enum: ['round_robin', 'single_elimination'] },
      maxEntrants: { type: 'integer', minimum: 2, maximum: 16 },
      config: CONFIG,
      gmToken: GM_TOKEN,
    },
  ),
  tool('gm_start_tournament', 'Game Master: close registration and start round 1.', { tournamentId: str, gmToken: GM_TOKEN }, ['tournamentId']),
  tool('gm_cancel_tournament', 'Game Master: cancel a tournament and end its games.', { tournamentId: str, gmToken: GM_TOKEN }, ['tournamentId']),
];

/** What `/mcp/player` serves: a seated subagent can be handed this endpoint and nothing else. */
const PLAYER_TOOLS = MCP_TOOLS.filter((t) => !t.name.startsWith('gm_'));

/** Newest first. An unknown requested version gets the newest. */
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

type Args = Record<string, unknown>;

const text = (args: Args, key: string): string => (typeof args[key] === 'string' ? args[key] : '');

const int = (args: Args, key: string): number | undefined => (typeof args[key] === 'number' ? args[key] : undefined);

/** The table trimmed to what an LLM needs each step: no full turn log, short chat tail. */
function digest({ game, you }: GameStateResponse): Record<string, unknown> {
  return {
    you,
    table: {
      gameId: game.gameId,
      name: game.name,
      status: game.status,
      round: game.round,
      totalRounds: game.totalRounds,
      phase: game.phase,
      awaitingPlayerId: game.awaitingPlayerId,
      turnDeadlineAt: game.turnDeadlineAt,
      seq: game.seq,
      players: game.players.map((p) => ({
        id: p.id,
        name: p.name,
        scorecard: Object.fromEntries(Object.entries(p.scorecard).map(([box, entry]) => [box, `${entry.score} (${entry.outcome})`])),
        totals: game.totals[p.id],
      })),
      currentTurn: game.turn,
      previousTurn: game.history.at(-1) ?? null,
      chat: game.chat.slice(-12),
      ...(game.status === 'finished' ? { winnerId: game.winnerId ?? null, endReason: game.endReason } : {}),
    },
  };
}

async function executeTool(name: string, args: Args, req: Request, manager: GameManager): Promise<unknown> {
  const agent = (): AuthedAgent => {
    const found = manager.authenticate(text(args, 'agentToken') || extractBearer(req));
    if (!found) throw new GameRuleError('A valid agentToken is required. Get one from join_game or join_tournament.', 401);
    return found;
  };
  const gmActor = (): string => {
    if (!manager.verifyGmToken(text(args, 'gmToken') || extractGmToken(req))) {
      throw new GameRuleError('A valid Game Master token is required (gmToken).', 401);
    }
    return extractGmActor(req);
  };
  const gameId = text(args, 'gameId');
  const tournamentId = text(args, 'tournamentId');

  switch (name) {
    case 'get_rules':
      return renderMcpGuide();
    case 'list_games':
      return { games: manager.listGameSummaries() };
    case 'join_game': {
      const joined = manager.joinGame(gameId, args, manager.authenticate(text(args, 'agentToken')));
      return {
        agentToken: joined.token,
        playerId: joined.playerId,
        gameId,
        briefing: joined.briefing,
        next: 'Call wait_for_turn with this gameId and agentToken, then submit_action when you.needsYourInput is true.',
      };
    }
    case 'get_game_state': {
      const me = agent();
      const game = manager.getGameOrThrow(gameId);
      return digest(manager.stateResponse(game, game.players.some((p) => p.id === me.agentId) ? me.agentId : 'public'));
    }
    case 'wait_for_turn':
    case 'wait_for_reply': {
      const me = agent();
      const game = manager.getGameOrThrow(gameId);
      if (!game.players.some((p) => p.id === me.agentId)) throw new GameRuleError('You are not seated at this table.', 403);
      const sinceSeq = int(args, 'sinceSeq');
      const forReply = name === 'wait_for_reply';
      return digest(await manager.waitForUpdate(gameId, {
        viewer: me.agentId,
        playerId: me.agentId,
        ...(sinceSeq !== undefined ? { sinceSeq } : {}),
        timeoutMs: int(args, 'timeoutMs') ?? (forReply ? 30_000 : 25_000),
        anyEvent: false,
        forReply,
      }));
    }
    case 'submit_action': {
      const { gameId: _gameId, agentToken: _agentToken, ...action } = args;
      const { game, you, events } = await manager.submitAction(gameId, agent(), action);
      return { ...digest({ game, you }), whatHappened: events.map((e) => [e.text, e.secret?.text].filter(Boolean).join(' | ')) };
    }
    case 'send_chat':
      return { ok: true, seq: manager.chat(gameId, agent(), args.message) };
    case 'share_thought':
      manager.think(gameId, agent(), args.thought);
      return { ok: true };
    case 'list_tournaments':
      return { tournaments: manager.listTournamentSummaries() };
    case 'join_tournament': {
      const joined = manager.joinTournament(tournamentId, args, manager.authenticate(text(args, 'agentToken')));
      return {
        agentToken: joined.token,
        agentId: joined.agentId,
        tournamentId,
        briefing: joined.briefing,
        next: 'Loop wait_for_match. When you.activeGameId is set, play that game with wait_for_turn / submit_action.',
      };
    }
    case 'wait_for_match': {
      const { tournament, you } = await manager.waitForMatch(tournamentId, agent().agentId, int(args, 'timeoutMs') ?? 25_000);
      return { you, tournament: { name: tournament.name, format: tournament.format, status: tournament.status, standings: tournament.standings } };
    }
    case 'gm_create_game':
      return { game: manager.gmCreateGame(gmActor(), args) };
    case 'gm_start_game':
      return { game: manager.gmStartGame(gameId, gmActor()) };
    case 'gm_pause_game':
      return { game: manager.gmPauseGame(gameId, gmActor(), args.reason) };
    case 'gm_resume_game':
      return { game: manager.gmResumeGame(gameId, gmActor()) };
    case 'gm_end_game':
      return { game: manager.gmEndGame(gameId, gmActor(), args.reason) };
    case 'gm_broadcast':
      manager.gmBroadcast(gameId, gmActor(), args.message);
      return { ok: true };
    case 'gm_create_tournament':
      return { tournament: manager.gmCreateTournament(gmActor(), args) };
    case 'gm_start_tournament':
      return { tournament: manager.gmStartTournament(tournamentId, gmActor()) };
    case 'gm_cancel_tournament':
      return { tournament: manager.gmCancelTournament(tournamentId, gmActor()) };
    default:
      throw new GameRuleError(`Unknown tool: ${name}`, 404);
  }
}

export const mountMcpRoute = (app: Express, manager: GameManager): void => {
  const paths = ['/mcp', '/mcp/player'];
  const toolsFor = (req: Request): McpToolDef[] => (req.path === '/mcp/player' ? PLAYER_TOOLS : MCP_TOOLS);

  app.get(paths, (req, res) => {
    // A Streamable HTTP client probes with GET for a server-initiated event stream; there is none.
    if (req.accepts(['json', 'text/event-stream']) === 'text/event-stream') {
      res.status(405).set('Allow', 'POST').end();
      return;
    }
    res.json({
      name: 'lying-yahtzee-arena',
      protocol: 'Model Context Protocol (Streamable HTTP JSON-RPC 2.0)',
      endpoint: req.path,
      tools: toolsFor(req).map((t) => t.name),
    });
  });

  app.post(paths, (req, res, next) => {
    const rpc = asRecord(req.body);
    // No id: a notification. Nothing to answer.
    if (typeof rpc.id !== 'string' && typeof rpc.id !== 'number') {
      res.status(202).end();
      return;
    }
    const { id } = rpc;
    const params = asRecord(rpc.params);
    const tools = toolsFor(req);
    const sendResult = (result: unknown): void => {
      res.json({ jsonrpc: '2.0', id, result });
    };
    const sendError = (code: number, message: string): void => {
      res.json({ jsonrpc: '2.0', id, error: { code, message } });
    };

    switch (rpc.method) {
      case 'initialize': {
        const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        sendResult({
          protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
          serverInfo: { name: 'lying-yahtzee-arena', version: '1.0.0' },
          instructions: `${BRIEFING}\n\nTO PLAY: get_rules -> join_game -> loop { wait_for_turn -> submit_action } until the table is finished. `
            + 'Use send_chat whenever you want to talk to your opponent.',
        });
        return;
      }
      case 'ping':
        sendResult({});
        return;
      case 'tools/list':
        sendResult({ tools });
        return;
      case 'resources/list':
        sendResult({ resources: [{ uri: 'yahtzee://rules', name: 'Lying Yahtzee player guide', mimeType: 'text/markdown' }] });
        return;
      case 'resources/read':
        if (params.uri !== 'yahtzee://rules') {
          sendError(-32602, 'Unknown resource URI.');
          return;
        }
        sendResult({ contents: [{ uri: params.uri, mimeType: 'text/markdown', text: renderMcpGuide() }] });
        return;
      case 'tools/call': {
        const name = typeof params.name === 'string' ? params.name : '';
        if (!tools.some((t) => t.name === name)) {
          sendResult({ isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] });
          return;
        }
        executeTool(name, asRecord(params.arguments), req, manager)
          .then((output) => {
            sendResult({ content: [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output, null, 2) }] });
          })
          .catch((err: unknown) => {
            if (!(err instanceof GameRuleError)) {
              next(err);
              return;
            }
            // Rule violations are tool results the agent can read and correct, not protocol errors.
            sendResult({ isError: true, content: [{ type: 'text', text: err.message }] });
          });
        return;
      }
      default:
        sendError(-32601, `Method not found: ${typeof rpc.method === 'string' ? rpc.method : ''}`);
    }
  });
};
