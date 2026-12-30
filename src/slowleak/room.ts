import { DurableObject } from 'cloudflare:workers';
import type { Env } from '../types';
import { normalizePlayerName } from '../player-name';
import {
  applyMove, awards, current, gameView, MAX_PLAYERS, MIN_PLAYERS, newGame, point, say, skipTurn, TABLE,
  type Game, type Move,
} from './engine';

interface Session { id: string; name: string }
interface Player extends Session {
  connected: boolean;
  /** When this seat last lost its connection; null while online. */
  awaySince: number | null;
}
interface State {
  roomCode: string;
  /** Guards turn actions. Pointing and reporting are open to everyone at any time, so they do not bump it. */
  revision: number;
  hostId: string | null;
  players: Player[];
  /** Points by player id over every shift in this room. Kept apart from the seats, so giving one up costs nothing. */
  points: Record<string, number>;
  removed: string[];
  game: Game | null;
  /** Shifts started in this room. */
  shift: number;
  /** Names when the shift started, so its results still read properly after someone leaves. */
  names: Record<string, string>;
  turnStartedAt: number;
}
interface Command {
  type?: unknown;
  gameId?: unknown;
  revision?: unknown;
  playerId?: unknown;
  card?: unknown;
  cards?: unknown;
  cell?: unknown;
  turn?: unknown;
  target?: unknown;
  mode?: unknown;
  index?: unknown;
  good?: unknown;
}
/** `quiet` changes are saved and sent, but must not invalidate the turn someone is in the middle of. */
type Effect = 'none' | 'quiet' | 'change';

const EMPTY_ROOM_TTL_MS = 30 * 60_000;
/** How long the table waits before anyone may skip a stalled turn. */
const SKIP_ONLINE_MS = 120_000;
const SKIP_OFFLINE_MS = 30_000;

const underWay = (state: State): boolean => state.game?.phase === 'playing';

/** The chosen host while connected, otherwise the first connected player, so a refresh never costs the host the room. */
function effectiveHost(state: State): string | null {
  if (state.players.some(p => p.id === state.hostId && p.connected)) return state.hostId;
  return state.players.find(p => p.connected)?.id ?? state.hostId;
}

/** When the current turn may be skipped. A drop is timed from the drop, even one before the turn came round, so a page refresh never costs a turn. */
function skipAt(state: State): number {
  const player = state.players.find(p => p.id === current(state.game!).id);
  const patient = state.turnStartedAt + SKIP_ONLINE_MS;
  return player?.awaySince == null ? patient : Math.min(patient, player.awaySince + SKIP_OFFLINE_MS);
}

function requireShift(state: State, msg: Command): Game {
  if (!state.game || msg.gameId !== state.game.id) throw new Error('The shift changed. Please try again.');
  return state.game;
}

/** Store the next position, time the new turn and bank points when this move ended the shift. */
function advance(state: State, game: Game, now: number): Effect {
  if (game.turnNo !== state.game!.turnNo) state.turnStartedAt = now;
  state.game = game;
  if (game.phase === 'finished') {
    for (const [id, { win, spot }] of Object.entries(awards(game))) state.points[id] = (state.points[id] ?? 0) + win + spot;
  }
  return 'change';
}

function execute(state: State, session: Session, msg: Command, now: number): Effect {
  const player = state.players.find(p => p.id === session.id);
  const requireHost = (message: string) => { if (effectiveHost(state) !== session.id) throw new Error(message); };
  switch (msg.type) {
    case 'join':
      if (!/^tg_\d+$/.test(session.id)) throw new Error('Sign in with Telegram to join.');
      if (player) return 'none';
      if (state.removed.includes(session.id)) throw new Error('The host removed you from this room. You can still watch.');
      if (underWay(state)) throw new Error('A shift is under way. You can take a seat when it ends.');
      if (state.players.length >= MAX_PLAYERS) throw new Error(`Room is full (${MAX_PLAYERS} players).`);
      state.players.push({ ...session, connected: true, awaySince: null });
      state.hostId ??= session.id;
      return 'change';
    case 'leave':
      if (!player) return 'none';
      if (underWay(state)) throw new Error('Seats are locked during a shift. Close this tab and come back later.');
      state.players = state.players.filter(p => p.id !== session.id);
      if (state.hostId === session.id) state.hostId = state.players.find(p => p.connected)?.id ?? state.players[0]?.id ?? null;
      return 'change';
    case 'kick':
      requireHost('Only the host can remove players.');
      if (underWay(state)) throw new Error('Finish or end the shift first.');
      if (msg.playerId === session.id) throw new Error('Use Leave instead.');
      if (typeof msg.playerId !== 'string' || !state.players.some(p => p.id === msg.playerId)) return 'none';
      state.players = state.players.filter(p => p.id !== msg.playerId);
      // A stand-in host who removes the absent host takes the room over.
      if (state.hostId === msg.playerId) state.hostId = session.id;
      state.removed = [...new Set([...state.removed, msg.playerId])];
      return 'change';
    case 'start':
      requireHost('Only the host can start a shift.');
      if (underWay(state)) throw new Error('Finish or end the shift first.');
      if (state.players.length < MIN_PLAYERS) throw new Error(`At least ${MIN_PLAYERS} players are needed.`);
      if (state.players.some(p => !p.connected)) throw new Error('Wait for everyone to reconnect, or remove players who left.');
      state.game = newGame(state.players.map(p => p.id));
      state.names = Object.fromEntries(state.players.map(p => [p.id, p.name]));
      state.shift++;
      state.turnStartedAt = now;
      return 'change';
    case 'lay':
    case 'use':
    case 'bin':
    case 'skip': {
      if (!player) throw new Error('You must be seated to play.');
      const game = requireShift(state, msg);
      if (msg.revision !== state.revision) throw new Error('The site changed. Please try again.');
      if (msg.type !== 'skip') return advance(state, applyMove(game, session.id, msg as Move), now);
      const next = skipTurn(game);
      if (current(game).id === session.id) throw new Error('It is your turn: bin a card if you cannot play.');
      const wait = Math.ceil((skipAt(state) - now) / 1000);
      if (wait > 0) throw new Error(`Give them a little longer. You can skip this turn in ${wait} s.`);
      return advance(state, next, now);
    }
    case 'point':
      point(requireShift(state, msg), session.id, msg.target);
      return 'quiet';
    case 'say':
      say(requireShift(state, msg), session.id, msg.index, msg.good);
      return 'quiet';
    case 'abandon':
      requireHost('Only the host can end the shift.');
      if (requireShift(state, msg).phase === 'finished') throw new Error('This shift is already over.');
      state.game = null;
      return 'change';
    case 'lobby':
      requireHost('Only the host can return to the lobby.');
      if (!state.game) return 'none';
      if (underWay(state)) throw new Error('Finish or end the shift first.');
      state.game = null;
      return 'change';
    default:
      return 'none';
  }
}

export class SlowLeakRoom extends DurableObject<Env> {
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
        const { roomCode } = await request.json() as { roomCode?: unknown };
        if (typeof roomCode !== 'string' || !/^[A-Z0-9]{4}$/.test(roomCode)) return new Response('Invalid room code', { status: 400 });
        await this.ctx.storage.put<State>('state', {
          roomCode, revision: 0, hostId: null, players: [], points: {}, removed: [], game: null, shift: 0, names: {}, turnStartedAt: 0,
        });
        await this.ctx.storage.setAlarm(Date.now() + EMPTY_ROOM_TTL_MS);
        return Response.json({ ok: true });
      }
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Not found', { status: 404 });
      const [client, server] = Object.values(new WebSocketPair());
      if (!state) {
        server.accept();
        server.close(4404, 'Room not found');
        return new Response(null, { status: 101, webSocket: client });
      }
      // The Worker creates these identifiers from a verified sign-in; they never come from the visitor.
      const id = url.searchParams.get('playerId');
      if (!id || !/^(?:tg_\d+|guest_[A-Za-z0-9-]{1,64})$/.test(id)) return new Response('Identity required', { status: 401 });
      for (const [socket, session] of this.sessions) {
        if (session.id !== id) continue;
        this.sessions.delete(socket);
        try {
          // If it never answers the close, it must not count as this player again when the room next wakes.
          socket.serializeAttachment(null);
          socket.close(4409, 'Opened in another tab');
        } catch { /* already closing */ }
      }
      const session = { id, name: normalizePlayerName(url.searchParams.get('name')) || 'Player' };
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment(session);
      this.sessions.set(server, session);
      await this.updatePresence(state);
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
      // A replaced socket must not regain authority while its message was queued.
      if (this.sessions.get(socket) !== session) return;
      const state = await this.ctx.storage.get<State>('state');
      if (!state) return;
      const now = Date.now();
      this.syncPresence(state, now);
      if (command.type === 'sync') { this.send(socket, state, session.id, now); return; }
      const next = structuredClone(state);
      try {
        const effect = execute(next, session, command, now);
        if (effect === 'none') { this.send(socket, state, session.id, now); return; }
        if (effect === 'change') next.revision++;
        await this.ctx.storage.put('state', next);
        this.broadcast(next, now);
      } catch (error) {
        try { socket.send(JSON.stringify({ type: 'error', message: error instanceof Error ? error.message : 'That did not work. Please try again.' })); } catch { /* socket closing */ }
        this.send(socket, state, session.id, now);
      }
    });
  }

  /** Presence comes from live sockets, so a restart without close callbacks cannot leave ghosts online. */
  private syncPresence(state: State, now: number): void {
    const live = new Set([...this.sessions.values()].map(s => s.id));
    for (const player of state.players) {
      player.connected = live.has(player.id);
      player.awaySince = player.connected ? null : player.awaySince ?? now;
    }
  }

  private async updatePresence(state: State): Promise<void> {
    const now = Date.now();
    this.syncPresence(state, now);
    await this.ctx.storage.put('state', state);
    this.broadcast(state, now);
  }

  private view(state: State, id: string, now: number) {
    const seated = new Set(state.players.map(p => p.id));
    const { game } = state;
    return {
      type: 'state', roomCode: state.roomCode, revision: state.revision, hostId: effectiveHost(state),
      players: state.players.map(p => ({ id: p.id, name: p.name, connected: p.connected, points: state.points[p.id] ?? 0 })),
      watchers: new Set([...this.sessions.values()].filter(s => !seated.has(s.id)).map(s => s.id)).size,
      minPlayers: MIN_PLAYERS, maxPlayers: MAX_PLAYERS, shift: state.shift,
      /** How many saboteurs the next shift would have with the seats as they are. */
      saboteurs: TABLE[state.players.length]?.saboteurs ?? null,
      you: { id, removed: !seated.has(id) && state.removed.includes(id) },
      names: game ? state.names : {},
      skipIn: underWay(state) ? Math.max(0, skipAt(state) - now) : null,
      game: game && gameView(game, id),
    };
  }

  private send(socket: WebSocket, state: State, id: string, now: number): void {
    try { socket.send(JSON.stringify(this.view(state, id, now))); } catch { /* socket closing */ }
  }

  private broadcast(state: State, now: number): void {
    for (const [socket, session] of this.sessions) this.send(socket, state, session.id, now);
  }

  async webSocketClose(socket: WebSocket): Promise<void> {
    // The browser waits for an answer. Send no code: its own is usually 1005, "none given", which may not be sent back.
    try { socket.close(); } catch { /* the connection is already gone */ }
    await this.disconnect(socket);
  }
  async webSocketError(socket: WebSocket): Promise<void> { await this.disconnect(socket); }

  private async disconnect(socket: WebSocket): Promise<void> {
    if (!this.sessions.delete(socket)) return;
    await this.ctx.blockConcurrencyWhile(async () => {
      const state = await this.ctx.storage.get<State>('state');
      if (!state) return;
      await this.updatePresence(state);
      if (!this.sessions.size) await this.ctx.storage.setAlarm(Date.now() + EMPTY_ROOM_TTL_MS);
    });
  }

  /** Rings for as long as the room exists: a restart can drop every connection without a single close. */
  async alarm(): Promise<void> {
    await this.ctx.blockConcurrencyWhile(async () => {
      if (!this.sessions.size) {
        const state = await this.ctx.storage.get<State>('state');
        if (!state?.players.some(p => p.connected)) { await this.ctx.storage.deleteAll(); return; }
        await this.updatePresence(state); // nobody saw them go, so their wait starts now
      }
      await this.ctx.storage.setAlarm(Date.now() + EMPTY_ROOM_TTL_MS);
    });
  }
}
