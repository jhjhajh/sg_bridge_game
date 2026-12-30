import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The real room in workerd. Only this test's subclass can read or replace stored state; the shipped room has no such door.
const SOURCE = `
  import { SlowLeakRoom } from './src/slowleak/room';
  export class TestRoom extends SlowLeakRoom {
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === '/test/alarm') { await this.alarm(); return Response.json({ alarm: await this.ctx.storage.getAlarm() }); }
      if (pathname !== '/test/state') return super.fetch(request);
      if (request.method === 'POST') await this.ctx.storage.put('state', await request.json());
      return Response.json(await this.ctx.storage.get('state') ?? null);
    }
  }
  export default { fetch() { return new Response('test'); } };
`;
const T = 60_000;
let mf: Miniflare;
let script: string;
let storage: string;
let serial = 0;
type Namespace = Awaited<ReturnType<Miniflare['getDurableObjectNamespace']>>;
type Stub = ReturnType<Namespace['get']>;
type Client = Awaited<ReturnType<typeof connect>>;
const open: Client[] = [];

const boot = () => new Miniflare(convertV4MiniflareOptions({
  modules: true, script, compatibilityDate: '2024-12-01', compatibilityFlags: ['nodejs_compat'],
  durableObjects: { ROOM: { className: 'TestRoom', useSQLite: true } }, resourcePersistencePath: storage,
}));
beforeAll(async () => {
  storage = await mkdtemp(join(tmpdir(), 'slowleak-room-'));
  const { outputFiles } = await build({
    stdin: { contents: SOURCE, resolveDir: process.cwd() }, bundle: true, write: false, format: 'esm', platform: 'neutral', external: ['cloudflare:*'],
  });
  script = outputFiles[0].text;
  mf = boot();
  await mf.ready;
}, T);
afterEach(() => { for (const client of open.splice(0)) client.close(); });
afterAll(async () => {
  await mf?.dispose();
  await rm(storage, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}, T);

async function stub(code: string): Promise<Stub> {
  const ns = await mf.getDurableObjectNamespace('ROOM');
  return ns.get(ns.idFromName(code));
}
async function createRoom() {
  const code = `S${String(serial++).padStart(3, '0')}`;
  const room = await stub(code);
  const created = await room.fetch('https://test/create', { method: 'POST', body: JSON.stringify({ roomCode: code }) });
  expect(created.ok).toBe(true);
  return { code, room };
}
async function connect(room: Stub, id: string, name = `Name ${id}`) {
  const { webSocket: ws } = await room.fetch(`https://test/ws?playerId=${id}&name=${encodeURIComponent(name)}`, { headers: { Upgrade: 'websocket' } });
  if (!ws) throw new Error('Missing room websocket');
  const frames: any[] = [];
  let closed = 0;
  ws.addEventListener('message', event => frames.push(JSON.parse(String(event.data))));
  ws.addEventListener('close', event => { closed = event.code; });
  ws.accept();
  const client = {
    id, frames,
    closed: () => closed,
    send: (message: object) => ws.send(JSON.stringify(message)),
    raw: (text: string) => ws.send(text),
    state: () => frames.filter(frame => frame.type === 'state').at(-1),
    errors: () => frames.filter(frame => frame.type === 'error').map(frame => frame.message as string),
    close: () => { try { ws.close(); } catch { /* already closed */ } },
  };
  open.push(client);
  return client;
}
const soon = (read: () => unknown) => expect.poll(read, { timeout: 15_000, interval: 15 });
const refused = (client: Client, pattern: RegExp) => soon(() => client.errors().some(message => pattern.test(message))).toBe(true);

/** A room with this many seated players; the first is the host. */
async function lobby(count: number) {
  const { code, room } = await createRoom();
  const seats: Client[] = [];
  for (let i = 1; i <= count; i++) {
    const seat = await connect(room, `tg_${i}`);
    seat.send({ type: 'join' });
    await soon(() => seat.state()?.players.length).toBe(i);
    seats.push(seat);
  }
  return { code, room, seats };
}
async function shift(count = 3) {
  const table = await lobby(count);
  table.seats[0].send({ type: 'start' });
  for (const seat of table.seats) await soon(() => seat.state()?.game?.phase).toBe('playing');
  return table;
}
const stored = async (room: Stub) => await (await room.fetch('https://test/test/state')).json() as any;
/** Change the stored state directly, then have every client read it. */
async function arrange(room: Stub, seats: Client[], change: (state: any) => void) {
  const state = await stored(room);
  change(state);
  await room.fetch('https://test/test/state', { method: 'POST', body: JSON.stringify(state) });
  for (const seat of seats) {
    const seen = seat.frames.length;
    seat.send({ type: 'sync' });
    await soon(() => seat.frames.length).toBeGreaterThan(seen);
  }
}
const stamp = (client: Client) => ({ gameId: client.state().game.id, revision: client.state().revision });
const onTurn = (seats: Client[]) => seats.find(seat => seat.id === seats[0].state().game.turnId)!;
const offTurn = (seats: Client[]) => seats.filter(seat => seat.id !== seats[0].state().game.turnId);
const bin = (client: Client) => ({ type: 'bin', cards: [client.state().game.me.hand[0].id], ...stamp(client) });

/** One straight pipe short of the middle well, with the spring there. The player on turn is crew and holds the pipe. */
function brink(state: any, spring = 1) {
  const { game } = state;
  for (const cell of [10, 17, 24, 31]) game.board[cell] = { kind: 'straight', turn: 0, by: game.members[0].id };
  game.wells.forEach((well: any, i: number) => { well.spring = i === spring; });
  const saboteur = (game.turn + 1) % game.members.length;
  game.members.forEach((member: any, i: number) => { member.role = i === saboteur ? 'saboteur' : 'crew'; });
  game.members[game.turn].hand[0] = { id: 900, kind: 'straight' };
}
const winning = (client: Client) => ({ type: 'lay', card: 900, cell: 38, turn: 0, ...stamp(client) });

describe('Slow Leak rooms', () => {
  it('seat signed-in players, give the first the host role and let guests watch', async () => {
    const { room, seats: [host, second] } = await lobby(2);
    const guest = await connect(room, 'guest_abc');
    guest.send({ type: 'join' });
    await refused(guest, /sign in/i);
    second.send({ type: 'start' });
    await refused(second, /only the host/i);
    host.send({ type: 'start' });
    await refused(host, /at least 3 players/i);
    const third = await connect(room, 'tg_3', '  Zoë\u202e  Lim ');
    third.send({ type: 'join' });
    await soon(() => host.state().players.length).toBe(3);
    expect(host.state()).toMatchObject({ hostId: 'tg_1', watchers: 1, minPlayers: 3, maxPlayers: 10, shift: 0, game: null, skipIn: null, you: { id: 'tg_1', removed: false } });
    expect(host.state().players[2]).toEqual({ id: 'tg_3', name: 'Zoë Lim', connected: true, points: 0 });
    third.close();
    await soon(() => host.state().players[2].connected).toBe(false);
    host.send({ type: 'start' });
    await refused(host, /reconnect/i);
  }, T);

  it('let the host remove a player, who can watch but not come back', async () => {
    const { room, seats: [host, second, third] } = await lobby(3);
    second.send({ type: 'kick', playerId: 'tg_3' });
    await refused(second, /only the host/i);
    host.send({ type: 'kick', playerId: 'tg_1' });
    await refused(host, /use leave/i);
    host.send({ type: 'kick', playerId: 'tg_3' });
    await soon(() => third.state().you.removed).toBe(true);
    third.send({ type: 'join' });
    await refused(third, /removed you/i);
    expect(third.state().watchers).toBe(1);
    // The seat of a host who goes away passes on, and leaving hands it over for good.
    host.send({ type: 'leave' });
    await soon(() => second.state().hostId).toBe('tg_2');
    expect(second.state().players.map((p: any) => p.id)).toEqual(['tg_2']);
    expect((await stored(room)).hostId).toBe('tg_2');
  }, T);

  it('hold at most ten players', async () => {
    const { room } = await lobby(10);
    const late = await connect(room, 'tg_11');
    late.send({ type: 'join' });
    await refused(late, /room is full/i);
  }, T);

  it('only exist once created, and only by a valid code', async () => {
    const { code, room } = await createRoom();
    expect((await room.fetch('https://test/create', { method: 'POST', body: JSON.stringify({ roomCode: code }) })).status).toBe(409);
    const other = await stub('NOPE');
    expect((await other.fetch('https://test/create', { method: 'POST', body: JSON.stringify({ roomCode: 'no' }) })).status).toBe(400);
    expect((await other.fetch('https://test/ws')).status).toBe(404);
    const lost = await connect(other, 'tg_1');
    await soon(() => lost.closed()).toBe(4404);
    for (const id of ['', 'tg_x', 'admin', 'guest_<b>']) {
      const response = await room.fetch(`https://test/ws?playerId=${encodeURIComponent(id)}`, { headers: { Upgrade: 'websocket' } });
      expect(response.status, id).toBe(401);
    }
  }, T);
});

describe('Slow Leak idle rooms', () => {
  it('are cleared once empty, never while someone is there', async () => {
    const { room, seats } = await lobby(2);
    const ring = async () => await (await room.fetch('https://test/test/alarm')).json() as { alarm: number | null };
    // Connecting must not disarm it, or a crash would leave the room behind for good.
    expect((await ring()).alarm).toBeGreaterThan(Date.now() + 25 * 60_000);
    expect((await stored(room)).players).toHaveLength(2);
    for (const seat of seats) seat.close();
    await expect.poll(async () => (await stored(room)).players.some((p: any) => p.connected), { timeout: 15_000 }).toBe(false);
    await expect.poll(async () => { await ring(); return stored(room); }, { timeout: 15_000 }).toBeNull();
    const lost = await connect(room, 'tg_1');
    await soon(() => lost.closed()).toBe(4404);
  }, T);
});

describe('Slow Leak shifts', () => {
  it('send each player only what they may know', async () => {
    const { room, seats } = await shift(5);
    const guest = await connect(room, 'guest_eyes');
    const cast = (await stored(room)).game;
    // Play a few turns so the claim covers changing hands and boards, not just the deal.
    for (let i = 0; i < 6; i++) {
      const actor = onTurn(seats), { revision } = actor.state();
      const pipe = actor.state().game.me.hand.find((card: any) => card.spots?.length);
      actor.send(pipe ? { type: 'lay', card: pipe.id, cell: pipe.spots[0].cell, turn: pipe.spots[0].turns[0], ...stamp(actor) } : bin(actor));
      for (const client of [...seats, guest]) await soon(() => client.state().revision).toBe(revision + 1);
      if (actor.state().game.phase !== 'playing') break;
    }
    for (const client of [...seats, guest]) {
      const role = cast.members.find((m: any) => m.id === client.id)?.role;
      const during = client.frames.filter(frame => frame.type === 'state' && frame.game?.phase === 'playing');
      expect(during.length).toBeGreaterThan(0);
      for (const { game } of during) {
        expect(game.members.every((m: any) => m.role === null && m.award === null && !('hand' in m) && !('intel' in m))).toBe(true);
        expect(game).not.toHaveProperty('deck');
        expect(game.wells.every((well: any) => well.opened || well.spring === null)).toBe(true);
        expect(game.me?.role).toBe(role);
        if (role !== 'saboteur') expect(JSON.stringify(game)).not.toMatch(/crack/);
      }
      if (role === 'saboteur') {
        const mates = cast.members.filter((m: any) => m.role === 'saboteur' && m.id !== client.id).map((m: any) => m.id);
        expect(client.state().game.me.mates).toEqual(mates);
        expect(mates).toHaveLength(1);
      } else expect(client.state().game.me?.mates ?? []).toEqual([]);
    }
    expect(guest.state().game.me).toBeNull();
  }, T);

  it('accept one move per turn, from the right player, on the board they saw', async () => {
    const { room, seats } = await shift();
    const actor = onTurn(seats), [other] = offTurn(seats);
    const guest = await connect(room, 'guest_hands');
    await soon(() => guest.state()?.game?.id).toBe(actor.state().game.id);
    guest.send({ type: 'bin', cards: [0], ...stamp(guest) });
    await refused(guest, /must be seated/i);
    other.send(bin(other));
    await refused(other, /not your turn/i);
    actor.send({ ...bin(actor), gameId: 'another-shift' });
    await refused(actor, /shift changed/i);
    const move = bin(actor), before = actor.state().revision;
    actor.send(move);
    actor.send(move);
    await refused(actor, /site changed/i);
    await soon(() => other.state().revision).toBe(before + 1);
    expect(other.state().game.log.filter((event: any) => event.t === 'bin')).toHaveLength(1);
    // Rubbish on the wire is ignored.
    for (const text of ['', 'null', '[]', '{"type":"unknown"}', '{', 'x'.repeat(3000)]) other.raw(text);
    other.send({ type: 'sync' });
    await soon(() => other.state().revision).toBe(before + 1);
    expect(other.closed()).toBe(0);
  }, T);

  it('let anyone point or report without spoiling the turn someone is taking', async () => {
    const { room, seats } = await shift();
    const actor = onTurn(seats), [a, b] = offTurn(seats);
    await arrange(room, seats, state => {
      state.game.members.find((m: any) => m.id === a.id).intel = [{ about: 'well', well: 0, good: false, said: null }];
    });
    const move = bin(actor);
    a.send({ type: 'point', target: b.id, gameId: move.gameId });
    a.send({ type: 'say', index: 0, good: true, gameId: move.gameId });
    await soon(() => actor.state().game.wells[0].says).toEqual([{ by: a.id, good: true }]);
    expect(actor.state().game.members.find((m: any) => m.id === a.id).pointing).toBe(b.id);
    expect(actor.state().revision).toBe(move.revision);
    expect(JSON.stringify(actor.state().game)).not.toContain('"said"');
    actor.send(move);
    await soon(() => b.state().revision).toBe(move.revision + 1);
    a.send({ type: 'point', target: a.id, gameId: move.gameId });
    await refused(a, /another player/i);
    const guest = await connect(room, 'guest_point');
    guest.send({ type: 'point', target: a.id, gameId: move.gameId });
    await refused(guest, /not on this shift/i);
  }, T);

  it('lock seats until the shift ends, then bank points once and play on', async () => {
    const { room, seats } = await shift();
    const actor = onTurn(seats);
    const late = await connect(room, 'tg_9');
    late.send({ type: 'join' });
    await refused(late, /under way/i);
    seats[1].send({ type: 'leave' });
    await refused(seats[1], /seats are locked/i);
    for (const type of ['start', 'lobby']) seats[0].send({ type });
    seats[0].send({ type: 'kick', playerId: 'tg_2' });
    await soon(() => seats[0].errors().filter(message => /finish or end the shift/i.test(message)).length).toBe(3);

    await arrange(room, seats, state => brink(state));
    const saboteur = (await stored(room)).game.members.find((m: any) => m.role === 'saboteur').id;
    actor.send({ type: 'point', target: saboteur, gameId: actor.state().game.id });
    await soon(() => actor.state().game.members.some((m: any) => m.pointing === saboteur)).toBe(true);
    const first = actor.state().game.id;
    actor.send(winning(actor));
    await soon(() => late.state().game.phase).toBe('finished');
    const over = late.state();
    expect(over.game).toMatchObject({ winner: 'crew', turnId: null });
    expect(over.skipIn).toBeNull();
    const pointsOf = (state: any) => Object.fromEntries(state.players.map((p: any) => [p.id, p.points]));
    const banked = Object.fromEntries(seats.map(seat => [seat.id, seat.id === saboteur ? 0 : seat.id === actor.id ? 3 : 2]));
    expect(pointsOf(over)).toEqual(banked);
    expect(over.game.members.map((m: any) => m.role).sort()).toEqual(['crew', 'crew', 'saboteur']);
    actor.send(winning(actor));
    await refused(actor, /shift is over/i);
    expect(Object.fromEntries(seats.map(seat => [seat.id, seat.state().players.find((p: any) => p.id === seat.id).points]))).toEqual(banked);

    // Results are open season for seats: a newcomer joins, someone leaves, and their name still reads.
    late.send({ type: 'join' });
    seats[2].send({ type: 'leave' });
    await soon(() => late.state().players.map((p: any) => p.id)).toEqual(['tg_1', 'tg_2', 'tg_9']);
    expect(late.state().names.tg_3).toBe('Name tg_3');
    seats[0].send({ type: 'start' });
    await soon(() => late.state().game.phase).toBe('playing');
    expect(late.state()).toMatchObject({ shift: 2 });
    expect(late.state().game.id).not.toBe(first);
    expect(late.state().game.me.hand).toHaveLength(5);
    expect(pointsOf(late.state())).toEqual({ tg_1: banked.tg_1, tg_2: banked.tg_2, tg_9: 0 });
    // Leaving gives up the seat, not the points.
    seats[0].send({ type: 'abandon', ...stamp(seats[0]) });
    await soon(() => late.state().game).toBeNull();
    seats[2].send({ type: 'join' });
    await soon(() => late.state().players.find((p: any) => p.id === 'tg_3')?.points).toBe(banked.tg_3);
  }, T);

  it('bank points when the last turn is skipped, then go back to the lobby', async () => {
    const { room, seats } = await shift();
    const [other] = offTurn(seats);
    await arrange(room, seats, state => {
      Object.assign(state.game, { deck: [], lastTurns: 1 });
      state.game.members.forEach((member: any, i: number) => { member.role = i ? 'crew' : 'saboteur'; });
      state.turnStartedAt = Date.now() - 121_000;
    });
    other.send({ type: 'skip', ...stamp(other) });
    await soon(() => other.state().game.phase).toBe('finished');
    expect(other.state().players.map((p: any) => p.points)).toEqual([3, 0, 0]);
    seats[1].send({ type: 'lobby' });
    await refused(seats[1], /only the host/i);
    seats[0].send({ type: 'lobby' });
    await soon(() => other.state().game).toBeNull();
  }, T);

  it('lend the host role while the host is away, and time an absence from when it began', async () => {
    const { room, seats: [host, second, third] } = await shift();
    host.close();
    await soon(() => second.state().hostId).toBe('tg_2');
    const { awaySince } = (await stored(room)).players[0];
    expect(awaySince).toBeGreaterThan(0);
    third.send({ type: 'point', target: 'tg_2', gameId: third.state().game.id });
    await soon(() => second.state().game.members[2].pointing).toBe('tg_2');
    expect((await stored(room)).players[0].awaySince).toBe(awaySince);
    second.send({ type: 'abandon', ...stamp(second) });
    await soon(() => third.state().game).toBeNull();
    // Removing the absent host makes the stand-in the host for good.
    second.send({ type: 'kick', playerId: 'tg_1' });
    await soon(() => third.state().players.length).toBe(2);
    expect((await stored(room)).hostId).toBe('tg_2');
  }, T);

  it('let the host call a shift off without points', async () => {
    const { seats } = await shift();
    const [host, second] = seats;
    second.send({ type: 'abandon', ...stamp(second) });
    await refused(second, /only the host/i);
    host.send({ type: 'abandon', ...stamp(host) });
    await soon(() => second.state().game).toBeNull();
    expect(second.state().players.map((p: any) => p.points)).toEqual([0, 0, 0]);
  }, T);

  it('let others skip a stalled turn, but not a player who only refreshed', async () => {
    const { room, seats } = await shift();
    const actor = onTurn(seats), [other] = offTurn(seats);
    expect(other.state().skipIn).toBeGreaterThan(115_000);
    other.send({ type: 'skip', ...stamp(other) });
    await refused(other, /you can skip this turn in 1[12]\d s/i);
    actor.send({ type: 'skip', ...stamp(actor) });
    await refused(actor, /it is your turn/i);

    // Sixty seconds in, a dropped connection still buys the player thirty more.
    await arrange(room, seats, state => { state.turnStartedAt = Date.now() - 60_000; });
    actor.close();
    await soon(() => other.state().players.find((p: any) => p.id === actor.id).connected).toBe(false);
    expect(other.state().skipIn).toBeGreaterThan(25_000);
    expect(other.state().skipIn).toBeLessThanOrEqual(30_000);
    const back = await connect(room, actor.id);
    await soon(() => other.state().players.find((p: any) => p.id === actor.id).connected).toBe(true);
    expect(other.state().skipIn).toBeGreaterThan(50_000);

    await arrange(room, [other, back], state => { state.turnStartedAt = Date.now() - 121_000; });
    expect(other.state().skipIn).toBe(0);
    const { revision } = other.state();
    other.send({ type: 'skip', ...stamp(other) });
    await soon(() => other.state().revision).toBe(revision + 1);
    expect(other.state().game.turnId).not.toBe(actor.id);
    expect(other.state().game.log.at(-1)).toEqual({ t: 'skip', by: actor.id });
    expect(other.state().skipIn).toBeGreaterThan(115_000);
  }, T);

  it('time an absent player from when they dropped, not from when their turn came', async () => {
    const { room, seats } = await shift();
    const order = seats[0].state().game.members.map((m: any) => m.id);
    const actor = onTurn(seats), nextId = order[(order.indexOf(actor.id) + 1) % 3];
    const away = seats.find(seat => seat.id === nextId)!, here = seats.filter(seat => seat !== away);
    const other = here.find(seat => seat !== actor)!;
    away.close();
    await soon(() => other.state().players.find((p: any) => p.id === nextId).connected).toBe(false);
    const dropped = (ago: number) => arrange(room, here, state => { state.players.find((p: any) => p.id === nextId).awaySince = Date.now() - ago; });

    // Ten seconds gone before their turn leaves twenty of the thirty.
    await dropped(10_000);
    actor.send(bin(actor));
    await soon(() => other.state().game.turnId).toBe(nextId);
    expect(other.state().skipIn).toBeGreaterThan(10_000);
    expect(other.state().skipIn).toBeLessThanOrEqual(20_000);
    other.send({ type: 'skip', ...stamp(other) });
    await refused(other, /you can skip this turn in/i);

    // Once the thirty are up nobody waits again, this lap or the next.
    await dropped(31_000);
    for (let lap = 0; lap < 2; lap++) {
      expect(other.state().skipIn).toBe(0);
      const { revision } = other.state();
      other.send({ type: 'skip', ...stamp(other) });
      await soon(() => other.state().revision).toBe(revision + 1);
      expect(other.state().game.log.at(-1)).toEqual({ t: 'skip', by: nextId });
      for (const seat of [other, actor]) {
        await soon(() => seat.state().game.turnId).toBe(seat.id);
        seat.send(bin(seat));
        await soon(() => seat.state().game.turnId).not.toBe(seat.id);
      }
      await soon(() => other.state().game.turnId).toBe(nextId);
    }
  }, T);

  it('come back whole after a reconnect and a cold restart', async () => {
    const { code, seats } = await shift();
    const actor = onTurn(seats), { revision } = actor.state();
    actor.send(bin(actor));
    await soon(() => actor.state().revision).toBe(revision + 1);
    const before = actor.state();
    const second = await connect(await stub(code), actor.id);
    await soon(() => actor.closed()).toBe(4409);
    await soon(() => second.state()?.game).toEqual(before.game);

    for (const client of open.splice(0)) client.close();
    await mf.dispose();
    mf = boot();
    await mf.ready;
    const again = await connect(await stub(code), actor.id);
    await soon(() => again.state()?.game).toEqual(before.game);
    expect(again.state()).toMatchObject({ revision: before.revision, shift: 1, names: before.names });
    expect(again.state().players.filter((p: any) => p.connected).map((p: any) => p.id)).toEqual([actor.id]);
  }, T);
});
