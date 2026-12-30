// Values a client sends to Bridge are checked before the room or a route uses them. The room
// runs in local workerd/SQLite; routes run through the real Worker fetch handler with spies.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { connect, createBridgeHarness, readRoom, writeRoom } from './bridge-persistence-harness';
import { nearFinalState } from './bridge-fixtures';
import { signJwt } from '../src/auth';
import { getBidFromNum, isCard } from '../src/bridge';
import type { Env, GameState } from '../src/types';

vi.mock('../src/game-room', () => ({ GameRoom: class {} }));
vi.mock('../src/regicide/room', () => ({ RegicideRoom: class {} }));
vi.mock('../src/taidi/room', () => ({ TaiDiRoom: class {} }));
vi.mock('../src/connect4/room', () => ({ Connect4Room: class {} }));
vi.mock('../src/omok/room', () => ({ OmokRoom: class {} }));
vi.mock('../src/wordagents/room', () => ({ WordAgentsRoom: class {} }));
vi.mock('../src/flip7/room', () => ({ Flip7Room: class {} }));
vi.mock('../src/mahjong/room', () => ({ MahjongRoom: class {} }));
vi.mock('../src/sixnimmt/room', () => ({ SixNimmtRoom: class {} }));
vi.mock('../src/slowleak/room', () => ({ SlowLeakRoom: class {} }));

import worker from '../src/index';

let harness: Awaited<ReturnType<typeof createBridgeHarness>>;
beforeAll(async () => { harness = await createBridgeHarness(); }, 60_000);
afterAll(async () => { await harness?.stop(); });

const deal = () => ({ hands: nearFinalState().initialHands, sets: [0, 0, 0, 0], trickLog: [], playedCards: [null, null, null, null], currentSuit: null, groupId: null });
const bidding = (): GameState => nearFinalState({ ...deal(), phase: 'bidding', bidder: -1, bid: -1, turn: 0, bidHistory: [], trumpSuit: null, setsNeeded: -1, partner: -1, partnerCard: null });
const partner = (): GameState => nearFinalState({ ...deal(), phase: 'partner', turn: 0, partner: -1, partnerCard: null });

/** Opens a room in `state` and returns a sender that resolves once the room has handled the message. */
async function table(name: string, state: GameState, playerId = 'tg_101') {
  const room = await harness.room(name);
  await writeRoom(room, { state });
  const ws = await connect(room, playerId);
  let requestId = 0;
  const synced = new Map<number, () => void>();
  ws.addEventListener('message', (event) => { const m = JSON.parse(String(event.data)); if (m.type === 'state') synced.get(m.requestId)?.(); });
  // Messages are handled in order, so an answered sync proves the one before it is done and the socket still works.
  const send = async (message: unknown) => {
    const id = ++requestId;
    const done = new Promise<void>((resolve) => { synced.set(id, resolve); });
    ws.send(typeof message === 'string' ? message : JSON.stringify(message));
    ws.send(JSON.stringify({ type: 'sync', requestId: id }));
    await done;
    return (await readRoom(room)).state as GameState;
  };
  return { room, send, start: (await readRoom(room)).state as GameState, close: () => ws.close() };
}

describe('isCard', () => {
  it('accepts exactly the 52 cards', () => {
    const values = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
    for (const suit of ['♣', '♦', '♥', '♠']) for (const value of values) expect(isCard(`${value} ${suit}`)).toBe(true);
    for (const card of ['1 ♠', '11 ♠', 'Z ♠', 'a ♠', 'A 🚫', 'A  ♠', 'A♠', 'A ♠ ', 'A constructor', '', null, undefined, 7, ['A ♠'], {}]) expect(isCard(card)).toBe(false);
  });
});

describe('Bridge room messages', () => {
  it('takes only whole bids from 0 to 34 that beat the current one', async () => {
    const { send, start, close } = await table('BIDS', bidding());
    for (const bidNum of [-0.5, 0.5, -1, 35, '10', [5], null, true, {}, undefined]) {
      expect(await send({ type: 'bid', bidNum }), JSON.stringify(bidNum)).toEqual(start);
    }
    const after = await send({ type: 'bid', bidNum: 7 });
    expect(after).toMatchObject({ bid: 7, bidder: 0, turn: 1, trumpSuit: getBidFromNum(7).split(' ')[1], setsNeeded: 8 });
    close();
  });

  it('lets the bidder call any real card, their own included, and nothing else', async () => {
    const { send, start, close } = await table('PARTNER', partner());
    for (const card of ['Z ♠', '1 ♣', 'A ♠ extra', 'A', '', 'A constructor', 'A __proto__', null, 7, ['A ♠'], {}, undefined]) {
      expect(await send({ type: 'selectPartner', card }), JSON.stringify(card)).toEqual(start);
    }
    expect(await send({ type: 'selectPartner', card: 'A ♦' })).toMatchObject({ phase: 'play', partnerCard: 'A ♦', partner: 2 });
    close();
    const alone = await table('ALONE', partner());
    expect(await alone.send({ type: 'selectPartner', card: 'A ♠' })).toMatchObject({ phase: 'play', partnerCard: 'A ♠', partner: 0 });
    alone.close();
  });

  it('ignores a played card that is not text', async () => {
    const { send, start, close } = await table('PLAY', nearFinalState({ ...deal(), turn: 0 }));
    for (const card of [null, 7, ['A ♠'], {}, undefined]) expect(await send({ type: 'playCard', card }), JSON.stringify(card)).toEqual(start);
    expect((await send({ type: 'playCard', card: 'A ♠' })).playedCards[0]).toBe('A ♠');
    close();
  });

  it('lets a spectator watch only a real seat or the full board', async () => {
    const { send, start, close } = await table('WATCH', { ...bidding(), spectators: [{ id: 'tg_105', name: 'Eve', watchingSeat: -1 }] }, 'tg_105');
    for (const seat of [0.5, '1', null, -3, 4, [1], {}, undefined]) expect(await send({ type: 'watchSeat', seat }), JSON.stringify(seat)).toEqual(start);
    for (const seat of [2, -2, -1]) expect((await send({ type: 'watchSeat', seat })).spectators[0].watchingSeat).toBe(seat);
    close();
  });

  it('adds bots only at a known level', async () => {
    const lobby = { ...bidding(), phase: 'lobby' as const }; lobby.players = lobby.players.slice(0, 1);
    const { send, start, close } = await table('BOTS', lobby);
    for (const level of ['cheater', '', 7, ['god'], { a: 1 }]) expect(await send({ type: 'addBot', level }), JSON.stringify(level)).toEqual(start);
    expect((await send({ type: 'addBot', level: 'advanced' })).players[1]).toMatchObject({ isBot: true, botLevel: 'advanced' });
    expect((await send({ type: 'addBot', level: 'god' })).players[2]).toMatchObject({ isBot: true, isGodBot: true });
    close();
  });

  it('survives frames that are not messages, and drops oversized ones', async () => {
    const { send, start, close } = await table('FRAMES', bidding());
    for (const frame of ['null', '7', 'true', '"text"', '[]', '{}', 'not json', '{"type":null}']) expect(await send(frame), frame).toEqual(start);
    expect(await send({ type: 'bid', bidNum: 3, padding: 'x'.repeat(3000) })).toEqual(start);
    expect(await send({ type: 'bid', bidNum: 3 })).toMatchObject({ bid: 3 });
    close();
  });

  it('tells the Worker whether a player belongs to the hand, even while a bot covers for them', async () => {
    const state = bidding();
    state.players[3] = { ...state.players[3], id: 'bot_replacement_1_3', isBot: true, originalPlayerId: 'tg_104' };
    const { room, close } = await table('PHASE', state);
    const seated = async (query: string) => (await (await room.fetch(`https://room.test/phase${query}`)).json() as { seated: boolean; phase: string }).seated;
    expect(await seated('?playerId=tg_101')).toBe(true);
    expect(await seated('?playerId=tg_104')).toBe(true);
    expect(await seated('?playerId=tg_105')).toBe(false);
    expect(await seated('')).toBe(false);
    close();
  });
});

describe('Bridge routes', () => {
  const JWT_SECRET = 'bridge-validation-test-only';
  async function call(path: string, { body, seated = false }: { body?: unknown; seated?: boolean } = {}) {
    const statements: { sql: string; binds: unknown[] }[] = [];
    const phaseUrls: string[] = [];
    const env = {
      JWT_SECRET,
      DB: { prepare: (sql: string) => ({ bind: (...binds: unknown[]) => {
        statements.push({ sql, binds });
        return { first: async () => null, all: async () => ({ results: [] }), run: async () => ({ meta: { changes: 1 } }) };
      } }) },
      GAME_ROOM: { getByName: () => ({ fetch: async (request: Request) => { phaseUrls.push(request.url); return Response.json({ phase: 'bidding', gameId: 'game-1', seated }); } }) },
    } as unknown as Env;
    const token = await signJwt({ sub: '42', name: 'Ana', exp: Math.floor(Date.now() / 1000) + 60 }, JWT_SECRET);
    const response = await (worker as unknown as { fetch(r: Request, e: Env, c: ExecutionContext): Promise<Response> }).fetch(
      new Request(`https://funcentral.test${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }),
      env, { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );
    return { status: response.status, statements, phaseUrls };
  }

  it('answers a malformed game id with not found, without a query', async () => {
    for (const id of ['%', '%E0%A4%A', '%zz']) expect(await call(`/api/games/${id}`)).toMatchObject({ status: 404, statements: [] });
    const real = await call('/api/games/3f0c%2D1');
    expect(real.status).toBe(404);
    expect(real.statements[0].binds).toContain('3f0c-1');
  });

  it('pages match history by whole numbers', async () => {
    expect((await call('/api/games/mine?limit=2.7')).statements[0].binds).toContain(2);
    expect((await call('/api/games/mine?limit=0.4')).statements[0].binds).toContain(1);
  });

  it('takes bets from spectators only', async () => {
    const bet = { room: 'abcd', prediction: 'win', watchedSeat: 2 };
    const player = await call('/api/betting/place', { body: bet, seated: true });
    expect(player).toMatchObject({ status: 403, statements: [], phaseUrls: ['https://internal/phase?playerId=tg_42'] });
    const spectator = await call('/api/betting/place', { body: bet });
    expect(spectator.status).toBe(200);
    expect(spectator.statements[0].binds.slice(0, 5)).toEqual(['game-1', 'tg_42', 'Ana', 2, 'win']);
  });

  it('checks the fields of a bet', async () => {
    for (const body of [null, 7, {}, { room: 7, prediction: 'win' }, { room: '', prediction: 'win' }, { room: 'ABCD' }, { room: 'ABCD', prediction: 'maybe' }, { room: 'ABCD', prediction: ['win'] }]) {
      expect(await call('/api/betting/place', { body }), JSON.stringify(body)).toMatchObject({ status: 400, statements: [] });
    }
    for (const watchedSeat of ['2', 1.5, {}, undefined]) {
      expect((await call('/api/betting/place', { body: { room: 'ABCD', prediction: 'lose', watchedSeat } })).statements[0].binds[3]).toBe(-1);
    }
  });
});
