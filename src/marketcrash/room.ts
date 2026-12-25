import { DurableObject } from 'cloudflare:workers';
import type { Env } from '../types';
import { normalizePlayerName } from '../player-name';
import { botAnswer, botTurn } from './bot';
import { applyMove, gameView, newGame, turnId, MAX_PLAYERS, MIN_PLAYERS, type Game, type Move } from './engine';

interface Session { id: string; name: string }
interface Player extends Session { connected: boolean; bot?: true }
interface State {
  roomCode: string;
  revision: number;
  hostId: string | null;
  players: Player[];
  removed: string[];
  game: Game | null;
  /** When the last person left; the room is deleted once this is EMPTY_ROOM_TTL_MS ago. */
  emptySince: number | null;
}
interface Command extends Move { gameId?: unknown; revision?: unknown }

const EMPTY_ROOM_TTL_MS = 30 * 60_000;
const BOT_DELAY_MS = 1200;
/** Longer after the closing bell, so that people can read what happened. */
const BOT_NEW_DAY_DELAY_MS = 4000;
const BOT_NAMES = ['Penny', 'Ledger', 'Bullion', 'Ticker', 'Margin', 'Teabag'];
const MOVES = ['trade', 'offer', 'withdraw', 'accept', 'decline', 'bet', 'report', 'end'];

function effectiveHost(state: State): string | null {
  const people = state.players.filter(p => !p.bot);
  if (people.some(p => p.id === state.hostId && p.connected)) return state.hostId;
  return people.find(p => p.connected)?.id ?? state.hostId;
}

function must(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function dropPlayer(state: State, id: string): void {
  state.players = state.players.filter(p => p.id !== id);
  if (state.hostId !== id) return;
  const people = state.players.filter(p => !p.bot);
  state.hostId = (people.find(p => p.connected) ?? people[0])?.id ?? null;
}

/** Return false for an idempotent no-op rather than invalidating in-flight moves. */
function execute(state: State, session: Session, msg: Command): boolean {
  const player = state.players.find(p => p.id === session.id);
  const host = effectiveHost(state) === session.id;
  const current = (): Game => {
    must(state.game && msg.gameId === state.game.id && msg.revision === state.revision, 'The market moved. Please try again.');
    return state.game;
  };
  switch (msg.type) {
    case 'join':
      must(/^tg_\d+$/.test(session.id), 'Sign in with Telegram to join.');
      if (player) return false;
      must(!state.removed.includes(session.id), 'The host removed you from this room. You can still watch.');
      must(!state.game, 'You can take a seat when the host returns to the lobby.');
      must(state.players.length < MAX_PLAYERS, `Room is full (${MAX_PLAYERS} players).`);
      state.players.push({ ...session, connected: true });
      state.hostId ??= session.id;
      return true;
    case 'leave':
      if (!player) return false;
      must(!state.game || state.game.phase === 'finished', 'Seats are locked during a game. Close this tab and reconnect later.');
      dropPlayer(state, session.id);
      return true;
    case 'addBot': {
      must(host && !state.game, 'Only the host can add bots in the lobby.');
      must(state.players.length < MAX_PLAYERS, `Room is full (${MAX_PLAYERS} players).`);
      const n = BOT_NAMES.findIndex((_, i) => !state.players.some(p => p.id === `bot_${i + 1}`));
      state.players.push({ id: `bot_${n + 1}`, name: BOT_NAMES[n], connected: true, bot: true });
      return true;
    }
    case 'kick': {
      must(host && !state.game, 'Only the host can remove players in the lobby.');
      must(msg.playerId !== session.id, 'Use Leave instead.');
      const target = state.players.find(p => p.id === msg.playerId);
      if (!target) return false;
      dropPlayer(state, target.id);
      if (!target.bot) state.removed = [...new Set([...state.removed, target.id])].slice(-50);
      return true;
    }
    case 'start':
      must(host, 'Only the host can start the game.');
      must(!state.game, 'Return to the lobby before starting another game.');
      must(state.players.length >= MIN_PLAYERS, `Market Crash needs ${MIN_PLAYERS} players. Add bots to fill the table.`);
      must(state.players.every(p => p.connected), 'Wait for everyone to reconnect or remove offline players.');
      state.game = newGame(state.players.map(p => p.id));
      return true;
    case 'skip': {
      must(host, 'Only the host can skip a turn.');
      const game = current();
      const stuck = state.players.find(p => p.id === turnId(game));
      must(stuck && !stuck.connected, 'You can only skip a player who is offline.');
      state.game = applyMove(game, stuck.id, { type: 'skip' });
      return true;
    }
    case 'abandon':
      must(host, 'Only the host can end the current game.');
      must(current().phase !== 'finished', 'Use Return to lobby for a finished game.');
      state.game = null;
      return true;
    case 'lobby':
      must(host, 'Only the host can return to the lobby.');
      if (!state.game) return false;
      must(state.game.phase === 'finished', 'Finish or end the current game first.');
      state.game = null;
      return true;
    default:
      if (!MOVES.includes(msg.type)) return false;
      must(player, 'You must be seated to play.');
      state.game = applyMove(current(), session.id, msg);
      return true;
  }
}

/** Plays one bot move if a bot is wanted: open offers are answered before the turn goes on. */
function stepBot(state: State): boolean {
  const game = state.game;
  if (!game || game.phase !== 'trading') return false;
  for (const bot of state.players.filter(p => p.bot)) {
    const answer = botAnswer(gameView(game, bot.id), bot.id);
    if (answer) { state.game = applyMove(game, bot.id, answer); return true; }
  }
  const actor = state.players.find(p => p.id === turnId(game));
  if (!actor?.bot) return false;
  state.game = applyMove(game, actor.id, botTurn(gameView(game, actor.id), actor.id));
  return true;
}

function botWanted(state: State): boolean {
  const game = state.game;
  if (!game || game.phase !== 'trading') return false;
  const bots = state.players.filter(p => p.bot);
  return bots.some(b => b.id === turnId(game) || botAnswer(gameView(game, b.id), b.id) !== null);
}

export class MarketCrashRoom extends DurableObject {
  private readonly sessions = new Map<WebSocket, Session>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    for (const socket of ctx.getWebSockets()) {
      const session = socket.deserializeAttachment() as Session | null;
      if (session) this.sessions.set(socket, session);
    }
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request: Request): Promise<Response> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const url = new URL(request.url);
      const state = await this.ctx.storage.get<State>('state');
      if (url.pathname === '/create' && request.method === 'POST') {
        if (state) return new Response('Exists', { status: 409 });
        const { roomCode } = await request.json() as { roomCode?: string };
        if (typeof roomCode !== 'string' || !/^[A-Z0-9]{4}$/.test(roomCode)) {
          return new Response('Invalid room code', { status: 400 });
        }
        const created: State = { roomCode, revision: 0, hostId: null, players: [], removed: [], game: null, emptySince: Date.now() };
        await this.ctx.storage.put<State>('state', created);
        await this.schedule(created);
        return Response.json({ ok: true });
      }
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Not found', { status: 404 });
      if (!state) {
        const [client, server] = Object.values(new WebSocketPair());
        server.accept();
        server.close(4404, 'Room not found');
        return new Response(null, { status: 101, webSocket: client });
      }
      // These identifiers are created by the Worker router, never trusted from an external socket URL.
      const id = url.searchParams.get('playerId');
      if (!id || !/^(?:tg_\d+|guest_[A-Za-z0-9-]{1,64})$/.test(id)) return new Response('Identity required', { status: 401 });
      const [client, server] = Object.values(new WebSocketPair());
      for (const [socket, session] of this.sessions) {
        if (session.id !== id) continue;
        this.sessions.delete(socket);
        try { socket.close(4409, 'Opened in another tab'); } catch { /* already closing */ }
      }
      const session = { id, name: normalizePlayerName(url.searchParams.get('name')) || 'Player' };
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment(session);
      this.sessions.set(server, session);
      this.syncPresence(state);
      if (state.emptySince !== null) { // bots wait while nobody is here
        state.emptySince = null;
        await this.ctx.storage.put('state', state);
        await this.schedule(state);
      }
      this.broadcast(state);
      return new Response(null, { status: 101, webSocket: client });
    });
  }

  async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const session = this.sessions.get(socket);
    if (!session || typeof raw !== 'string' || raw.length > 2048) return;
    if (raw === 'ping') { socket.send('pong'); return; }
    let command: Command;
    try {
      command = JSON.parse(raw);
      if (!command || typeof command !== 'object' || Array.isArray(command)) return;
    } catch { return; }
    await this.ctx.blockConcurrencyWhile(async () => {
      if (this.sessions.get(socket) !== session) return;
      const state = await this.ctx.storage.get<State>('state');
      if (!state) return;
      this.syncPresence(state);
      if (command.type === 'sync') { this.send(socket, state, session.id); return; }
      try {
        const next = structuredClone(state);
        if (!execute(next, session, command)) return;
        await this.commit(state, next);
      } catch (error) {
        try { socket.send(JSON.stringify({ type: 'error', message: error instanceof Error ? error.message : 'Action failed.' })); } catch { /* socket closing */ }
        this.send(socket, state, session.id);
      }
    });
  }

  private async commit(before: State, next: State): Promise<void> {
    next.revision++;
    await this.ctx.storage.put('state', next);
    const newDay = (next.game?.results.length ?? 0) > (before.game?.results.length ?? 0);
    await this.schedule(next, newDay ? BOT_NEW_DAY_DELAY_MS : BOT_DELAY_MS);
    this.broadcast(next);
  }

  /** The one alarm either plays the next bot move or, once everyone has left, deletes the room. */
  private async schedule(state: State, botDelay = BOT_DELAY_MS): Promise<void> {
    if (state.emptySince !== null) await this.ctx.storage.setAlarm(state.emptySince + EMPTY_ROOM_TTL_MS);
    else if (botWanted(state)) await this.ctx.storage.setAlarm(Date.now() + botDelay);
    else await this.ctx.storage.deleteAlarm();
  }

  private syncPresence(state: State): void {
    const live = new Set([...this.sessions.values()].map(s => s.id));
    for (const player of state.players) player.connected = player.bot === true || live.has(player.id);
  }

  private playerView(state: State, id: string) {
    const seated = new Set(state.players.map(p => p.id));
    const watchers = new Set([...this.sessions.values()].filter(s => !seated.has(s.id)).map(s => s.id)).size;
    return {
      type: 'state', roomCode: state.roomCode, revision: state.revision, hostId: effectiveHost(state),
      players: state.players, watchers, minPlayers: MIN_PLAYERS, maxPlayers: MAX_PLAYERS,
      you: { id, removed: !seated.has(id) && state.removed.includes(id) },
      game: state.game ? gameView(state.game, id) : null,
    };
  }

  private send(socket: WebSocket, state: State, id: string): void {
    try { socket.send(JSON.stringify(this.playerView(state, id))); } catch { /* socket closing */ }
  }

  private broadcast(state: State): void {
    for (const [socket, session] of this.sessions) this.send(socket, state, session.id);
  }

  async webSocketClose(socket: WebSocket): Promise<void> { await this.disconnect(socket); }
  async webSocketError(socket: WebSocket): Promise<void> { await this.disconnect(socket); }

  private async disconnect(socket: WebSocket): Promise<void> {
    if (!this.sessions.delete(socket)) return;
    await this.ctx.blockConcurrencyWhile(async () => {
      const state = await this.ctx.storage.get<State>('state');
      if (!state) return;
      this.syncPresence(state);
      this.broadcast(state);
      if (this.sessions.size) return;
      state.emptySince = Date.now();
      await this.ctx.storage.put('state', state);
      await this.schedule(state);
    });
  }

  async alarm(): Promise<void> {
    await this.ctx.blockConcurrencyWhile(async () => {
      const state = await this.ctx.storage.get<State>('state');
      if (!state) return;
      if (!this.sessions.size) {
        // A bot's alarm can fire just as the last person leaves, so check the clock before deleting.
        if (state.emptySince !== null && Date.now() >= state.emptySince + EMPTY_ROOM_TTL_MS) {
          await this.ctx.storage.deleteAll();
          return;
        }
        if (state.emptySince === null) {
          state.emptySince = Date.now();
          await this.ctx.storage.put('state', state);
        }
        await this.schedule(state);
        return;
      }
      this.syncPresence(state);
      const next = structuredClone(state);
      if (stepBot(next)) await this.commit(state, next);
    });
  }
}
