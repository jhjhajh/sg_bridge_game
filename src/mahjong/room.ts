import { DurableObject } from 'cloudflare:workers';
import { normalizePlayerName } from '../player-name';
import { isChatMember } from '../telegram';
import type { Env } from '../types';
import { applyAction, botAction, createGame, DEFAULT_RULES, ledger, legalActions, nextDeal, viewFor, type Game, type Rules } from './engine';
import { castVote, prepareVote, voteView, type Voting } from './vote';
import { recordResult, type Completion } from './stats';

type Person = { id: string; name: string };
type Seat = Person & { bot: boolean; score: number };
type Setup = {
  roomCode: string;
  creator?: Person;
  groupId?: string;
  groupName?: string;
  practice?: boolean;
  rules?: Rules;
};
type State = {
  roomCode: string;
  groupId?: string;
  groupName?: string;
  practice: boolean;
  seats: Seat[];
  rules: Rules;
  handNumber: number;
  revision: number;
  game: Game | null;
  // Optional for rooms saved before the reminder feature.
  turnSince?: number;
  turnRevision?: number;
  nudged?: boolean;
  voting?: Voting;
  nextProposalAt?: number;
  claimUntil: number | null;
  botAt: number | null;
  expires: number | null;
  pending: Completion[];
  retryAt: number | null;
};

const TTL = 30 * 60_000;
const CLAIM_MS = 15_000;
const NUDGE_MS = 60_000;
const BOT_MS = 850;
// Well inside the claim window, which shares the alarm that makes the lookup.
const LOOKUP_MS = 5_000;
const seatFor = (p: Person, bot = false): Seat => ({ ...p, bot, score: 0 });
/** Unknown after LOOKUP_MS counts as "not a member", like any other failed lookup. */
async function inGroup(token: string, group: string, id: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const late = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), LOOKUP_MS); });
  try { return await Promise.race([isChatMember(token, group, id), late]); }
  finally { clearTimeout(timer); }
}
const member = (id: string) => /^tg_[1-9]\d*$/.test(id);

function deal(state: State) {
  const { dealer, roundWind } = nextDeal(state.game);
  state.game = createGame(state.rules, dealer, roundWind);
  state.handNumber++;
  bank(state); // Flowers can win during the deal
}

// Add a finished hand to the table scores and queue its result. Call once per hand.
function bank(state: State) {
  const game = state.game;
  if (!game?.result) return;
  const { winner, deltas } = game.result;
  state.seats.forEach((seat, i) => { seat.score += deltas[i]; });
  if (state.practice || !state.seats.every(s => member(s.id))) return;
  state.pending.push({
    gameId: crypto.randomUUID(), telegramIds: state.seats.map(s => Number(s.id.slice(3))),
    winner, deltas, groupId: state.groupId, profile: game.rules.profile ?? 'sg',
  });
  state.retryAt ??= Date.now();
}

function returnToLobby(state: State) {
  state.game = null;
  state.handNumber = 0;
  state.claimUntil = null;
  state.seats.forEach(s => { s.score = 0; });
}

function botSeat(state: State) {
  const game = state.game;
  return game ? state.seats.findIndex((s, i) => s.bot && legalActions(game, i).length) : -1;
}

// A still-open claim is private. Keep the same revision until resolution so
// simultaneous claims work in either arrival order. The engine locks each reply.
function moved(state: State, wasClaim: boolean) {
  const game = state.game!;
  if (wasClaim && game.phase === 'claim') return;
  state.revision++;
  state.claimUntil = game.phase === 'claim' && !state.practice ? Date.now() + CLAIM_MS : null;
  bank(state);
}

export class MahjongRoom extends DurableObject<Env> {
  private sessions = new Map<WebSocket, Person>();
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    for (const socket of ctx.getWebSockets()) {
      const person = socket.deserializeAttachment() as Person | null;
      if (person) this.sessions.set(socket, person);
    }
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private live() { return new Set([...this.sessions.values()].map(p => p.id)); }
  private send(ws: WebSocket, data: object) {
    try { ws.send(JSON.stringify(data)); } catch { /* closing */ }
  }

  private snapshot(ws: WebSocket, state: State, id: string, live = this.live()) {
    const seat = state.seats.findIndex(p => p.id === id);
    // Instant payouts show at once. bank() adds them with the final result.
    const instant = ledger(state.game?.result ? [] : state.game?.payouts);
    const seats = state.seats.map((s, i) => ({
      name: s.name, score: s.score + (instant[i] ?? 0), bot: s.bot, connected: s.bot || live.has(s.id),
    }));
    const host = seats.findIndex(s => s.connected && !s.bot);
    const game = state.game && viewFor(state.game, seat);
    this.send(ws, {
      type: 'state', roomCode: state.roomCode, groupName: seat >= 0 ? state.groupName : undefined, seat, host, seats,
      revision: state.revision, rules: state.rules, practice: state.practice, signedIn: member(id),
      voting: voteView(state, seat),
      game: game && { ...game, handNumber: state.handNumber, now: Date.now(), deadline: state.claimUntil,
        turnSince: game.phase === 'turn' ? state.turnSince : undefined,
        nudgeAllowed: game.phase === 'turn' && !state.practice && !state.nudged &&
          seat >= 0 && seat !== game.turn && seats[game.turn].connected,
        players: game.players.map((p, i) => ({ ...p, ...seats[i] })) },
    });
  }

  // Store the state and its next wake-up together. Activity, claims, retries
  // and bots share the DO's single alarm. Practice pauses while disconnected.
  private async save(state: State, notify = true) {
    if (state.game?.phase === 'turn' && state.turnRevision !== state.revision) {
      state.turnRevision = state.revision;
      state.turnSince = Date.now();
      state.nudged = false;
    }
    if (this.sessions.size) state.expires = null;
    else state.expires ??= Date.now() + TTL;
    if (state.practice && this.sessions.size && botSeat(state) >= 0) state.botAt ??= Date.now() + BOT_MS;
    else state.botAt = null;
    const active = !state.practice && !!state.game && state.game.phase !== 'finished';
    const expired = prepareVote(state, active, Date.now());
    const alarms = [state.voting?.poll?.expiresAt ?? null, state.retryAt, state.botAt, state.claimUntil, state.pending.length ? null : state.expires]
      .filter((a): a is number => a !== null);
    await this.ctx.storage.transaction(async txn => {
      await txn.put('room', state);
      if (alarms.length) await txn.setAlarm(Math.min(...alarms));
      else await txn.deleteAlarm();
    });
    if (notify || expired) {
      const live = this.live();
      for (const [ws, person] of this.sessions) this.snapshot(ws, state, person.id, live);
    }
  }

  async fetch(request: Request): Promise<Response> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const url = new URL(request.url);
      const state = await this.ctx.storage.get<State>('room');
      if (url.pathname === '/create' && request.method === 'POST') {
        if (state) return new Response('Occupied', { status: 409 });
        const setup = await request.json<Setup>();
        const fresh: State = {
          roomCode: setup.roomCode, groupName: setup.groupName, groupId: setup.groupId,
          revision: 0, handNumber: 0, game: null, practice: !!setup.practice,
          rules: setup.rules ?? DEFAULT_RULES, seats: setup.creator ? [seatFor(setup.creator)] : [],
          claimUntil: null, botAt: null, expires: null, retryAt: null, pending: [],
        };
        if (fresh.practice) {
          for (const name of ['Mei', 'Kai', 'Jun']) fresh.seats.push(seatFor({ name, id: 'bot_' + name }, true));
          deal(fresh);
        }
        await this.save(fresh);
        return Response.json({ ok: true });
      }
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response(null, { status: 404 });
      const id = url.searchParams.get('playerId');
      if (!id) return new Response(null, { status: 401 });
      const [client, server] = Object.values(new WebSocketPair());
      if (!state || (state.practice && state.seats[0].id !== id)) {
        server.accept();
        server.close(4404, 'Room not found or expired');
      } else {
        const person = { id, name: normalizePlayerName(url.searchParams.get('name')) || 'Player' };
        for (const [old, p] of this.sessions) {
          if (p.id !== id) continue;
          this.sessions.delete(old);
          try { old.close(4409, 'Opened in another tab'); } catch { /* closed */ }
        }
        this.ctx.acceptWebSocket(server);
        server.serializeAttachment(person);
        this.sessions.set(server, person);
        await this.save(state);
      }
      return new Response(null, { status: 101, webSocket: client });
    });
  }

  private update(state: State, person: Person, msg: Record<string, unknown>): string | null {
    const { game, seats } = state;
    const seat = seats.findIndex(p => p.id === person.id);
    const live = this.live();
    const host = seat >= 0 && seat === seats.findIndex(p => live.has(p.id) && !p.bot);
    if (msg.type === 'join') {
      if (!member(person.id)) return 'Sign in with Telegram to play.';
      if (seat >= 0 || game || seats.length >= 4) return 'No open seat.';
      seats.push(seatFor(person));
    } else {
      if (seat < 0) return 'Take a seat first.';
      if (msg.revision !== state.revision) return 'The table changed. Try again.';
      if (msg.type === 'abandonVote') {
        // Do not let a vote overtake an unresolved (possibly winning) claim.
        if (state.practice || !member(person.id) || seats[seat].bot || seats.length !== 4 ||
            !game || game.phase !== 'turn' || game.result) return 'Voting is unavailable right now.';
        const online = seats.filter(s => !s.bot && live.has(s.id)).length;
        const outcome = castVote(state, seat, online, msg, Date.now());
        if (outcome === 'denied') return 'That vote is unavailable or already recorded.';
        if (outcome === 'passed') {
          returnToLobby(state);
          state.revision++;
        }
        return null;
      }
      if (msg.type === 'play') {
        if (!game || game.phase === 'finished') return 'No active hand.';
        const wasClaim = game.phase === 'claim';
        if (state.claimUntil !== null && Date.now() >= state.claimUntil) return 'Claim time is up.';
        if (!applyAction(game, seat, msg.action)) return 'That move is unavailable.';
        moved(state, wasClaim);
        return null;
      }
      if (msg.type === 'leave' && !game) seats.splice(seat, 1);
      else if (!host) return 'Only the host can do that.';
      else if (msg.type === 'remove' && !game && typeof msg.seat === 'number' && Number.isInteger(msg.seat)
        && seats[msg.seat] && !live.has(seats[msg.seat].id)) seats.splice(msg.seat, 1);
      else if (msg.type === 'start' && (!game || game.phase === 'finished')) {
        if (seats.length !== 4 || seats.some(s => !s.bot && !live.has(s.id))) return 'Wait for all four players.';
        deal(state);
      } else if (msg.type === 'lobby' && game?.phase === 'finished' && !state.practice) {
        returnToLobby(state);
      } else return 'This option is unavailable.';
    }
    state.revision++;
    return null;
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== 'string' || raw.length > 1024) return;
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    await this.ctx.blockConcurrencyWhile(async () => {
      const person = this.sessions.get(ws);
      if (!person) return;
      const state = await this.ctx.storage.get<State>('room');
      if (!state) return;
      if (msg.type === 'nudge') {
        // Resolve both identities here. The sender cannot specify a recipient,
        // message or timestamp. Persist before delivery, even across reconnects.
        const game = state.game;
        const seat = state.seats.findIndex(s => s.id === person.id && !s.bot);
        const target = game && state.seats[game.turn];
        const receiver = target && [...this.sessions].find(([,p]) => p.id === target.id);
        if (state.practice || !game || game.phase !== 'turn' || !receiver || !member(person.id) ||
            seat < 0 || seat === game.turn || msg.revision !== state.revision ||
            state.nudged || state.turnSince == null || Date.now() - state.turnSince < NUDGE_MS) {
          return this.send(ws, { type:'error', message:'Nudge unavailable for this turn.' });
        }
        state.nudged = true;
        await this.save(state);
        this.send(receiver[0], { type:'nudge', revision:state.revision });
        return;
      }
      if (msg.type === 'abandon' && state.practice && state.seats[0]?.id === person.id &&
          state.game && msg.revision === state.revision && !state.pending.length) {
        // Only a private bot room can be discarded. Live rooms require a
        // majority vote for active hands, preserving seats and queued results.
        await this.ctx.storage.transaction(async txn => {
          await txn.deleteAlarm();
          await txn.delete('room');
        });
        this.sessions.delete(ws);
        ws.close(4410, 'Practice ended');
        return;
      }
      if (msg.type === 'sync') return this.snapshot(ws, state, person.id);
      const revision = state.revision;
      const error = this.update(state, person, msg);
      const publish = revision !== state.revision || msg.type === 'abandonVote';
      if (error) this.send(ws, { type: 'error', message: error });
      else await this.save(state, publish);
      if (error || !publish) this.snapshot(ws, state, person.id);
    });
  }

  async webSocketClose(ws: WebSocket) { await this.disconnect(ws); }
  async webSocketError(ws: WebSocket) { await this.disconnect(ws); }
  private async disconnect(ws: WebSocket) {
    await this.ctx.blockConcurrencyWhile(async () => {
      if (!this.sessions.delete(ws)) return;
      const state = await this.ctx.storage.get<State>('room');
      if (state) await this.save(state);
    });
  }

  async alarm() {
    const completion = await this.ctx.blockConcurrencyWhile(async () => {
      const state = await this.ctx.storage.get<State>('room');
      if (!state) return;
      const now = Date.now();
      if (!this.sessions.size && state.expires && state.expires <= now && !state.pending.length) {
        await this.ctx.storage.deleteAll();
        return;
      }
      const { game } = state;
      const revision = state.revision;
      if (game && state.claimUntil && now >= state.claimUntil) {
        for (let i = 0; i < 4 && game.phase === 'claim'; i++) applyAction(game, i, { type: 'pass' });
        moved(state, true);
      } else if (game && state.botAt && now >= state.botAt && this.sessions.size) {
        state.botAt = null;
        const seat = botSeat(state);
        if (seat >= 0) {
          const wasClaim = game.phase === 'claim';
          const action = botAction(viewFor(game, seat));
          if (action && applyAction(game, seat, action)) moved(state, wasClaim);
        }
      }
      const job = state.retryAt !== null && state.retryAt <= now ? state.pending[0] : undefined;
      if (job) state.retryAt = now + 60_000;
      await this.save(state, revision !== state.revision);
      return job;
    });
    if (!completion) return;
    // Never hold the game lock across external I/O. A retry sees the same
    // completion key, and the acknowledgement only removes its own hand.
    // The alarm cannot fire again until this returns, so the lookup is bounded.
    try {
      const group = completion.groupId;
      if (group) {
        const verified = await Promise.all(completion.telegramIds.map(id =>
          inGroup(this.env.TELEGRAM_BOT_TOKEN, group, id)));
        completion.memberIds = completion.telegramIds.filter((_, i) => verified[i]);
      }
      await recordResult(this.env.DB, completion);
    } catch {
      console.warn('Mahjong result pending. Retrying in one minute.');
      return;
    }
    await this.ctx.blockConcurrencyWhile(async () => {
      const latest = await this.ctx.storage.get<State>('room');
      if (!latest) return;
      latest.pending = latest.pending.filter(c => c.gameId !== completion.gameId);
      latest.retryAt = latest.pending.length ? Date.now() : null;
      await this.save(latest, false);
    });
  }
}
