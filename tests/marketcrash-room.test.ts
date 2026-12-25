// The real room in local workerd: seats, host controls, hidden news, bots and reconnects.
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'esbuild';

let mf: Miniflare;
type Namespace = Awaited<ReturnType<Miniflare['getDurableObjectNamespace']>>;
let ns: Namespace;
beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: { contents: `export {MarketCrashRoom} from './src/marketcrash/room'; export default {fetch(){return new Response('test')}}`, resolveDir: process.cwd() },
    bundle: true, write: false, format: 'esm', platform: 'neutral', external: ['cloudflare:*'],
  });
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: outputFiles[0].text, compatibilityDate: '2024-12-01',
    compatibilityFlags: ['nodejs_compat'], durableObjects: { ROOM: { className: 'MarketCrashRoom', useSQLite: true } },
  }));
  await mf.ready;
  ns = await mf.getDurableObjectNamespace('ROOM');
}, 30_000);
afterAll(async () => { await mf?.dispose(); });

const sockets: { close(): void }[] = [];
afterEach(() => { for (const socket of sockets.splice(0)) socket.close(); });

function get(code: string) { return ns.get(ns.idFromName(code)); }
async function createRoom(code: string) {
  return get(code).fetch('https://test/create', { method: 'POST', body: JSON.stringify({ roomCode: code }) });
}
async function connect(code: string, id: string) {
  const { webSocket: ws } = await get(code).fetch(`https://test/ws?playerId=${id}&name=Seat${id}`, { headers: { Upgrade: 'websocket' } });
  if (!ws) throw new Error('Missing room websocket');
  const frames: any[] = [];
  let closed: number | null = null, closing = false;
  ws.addEventListener('message', e => frames.push(JSON.parse(String(e.data))));
  ws.addEventListener('close', e => { closed = e.code; });
  ws.accept();
  const state = () => frames.filter(f => f.type === 'state').at(-1);
  const client = {
    id, ws, state, closed: () => closed,
    close: () => { if (!closing && closed === null) { closing = true; ws.close(); } },
    send: (message: object) => ws.send(JSON.stringify(message)),
    move: (type: string, extra: object = {}) => ws.send(JSON.stringify({ type, gameId: state().game?.id, revision: state().revision, ...extra })),
    error: (pattern: RegExp) => frames.some(f => f.type === 'error' && pattern.test(f.message)),
  };
  sockets.push(client);
  await expect.poll(state).toBeTruthy();
  return client;
}
/** A started game with these signed-in people; bots fill the seats up to `size`. */
async function table(code: string, people: number, size = 4) {
  expect((await createRoom(code)).ok).toBe(true);
  const seats: Awaited<ReturnType<typeof connect>>[] = [];
  for (let i = 1; i <= people; i++) {
    const c = await connect(code, `tg_${i}`);
    c.send({ type: 'join' });
    await expect.poll(() => c.state().players.length).toBe(i);
    seats.push(c);
  }
  for (let i = people + 1; i <= size; i++) {
    seats[0].send({ type: 'addBot' });
    await expect.poll(() => seats[0].state().players.length).toBe(i);
  }
  seats[0].send({ type: 'start' });
  for (const c of seats) await expect.poll(() => c.state().game?.phase).toBe('trading');
  return seats;
}

it('creates each room once with a valid code, and only opens rooms that exist', async () => {
  expect((await createRoom('MC01')).status).toBe(200);
  expect((await createRoom('MC01')).status).toBe(409);
  expect((await createRoom('bad!')).status).toBe(400);
  const { webSocket: ws } = await get('NONE').fetch('https://test/ws?playerId=tg_1', { headers: { Upgrade: 'websocket' } });
  const code = new Promise(resolve => ws!.addEventListener('close', e => resolve(e.code)));
  ws!.accept();
  expect(await code).toBe(4404);
  expect((await get('MC01').fetch('https://test/ws?playerId=bot_1', { headers: { Upgrade: 'websocket' } })).status).toBe(401);
});

it('keeps seats for signed-in people and the lobby for its host', async () => {
  await createRoom('MC02');
  const guest = await connect('MC02', 'guest_x');
  guest.send({ type: 'join' });
  await expect.poll(() => guest.error(/sign in/i)).toBe(true);
  const host = await connect('MC02', 'tg_1'), other = await connect('MC02', 'tg_2');
  host.send({ type: 'join' });
  await expect.poll(() => host.state().hostId).toBe('tg_1');
  other.send({ type: 'join' });
  await expect.poll(() => host.state().players.length).toBe(2);
  host.send({ type: 'start' });
  await expect.poll(() => host.error(/needs 4 players/i)).toBe(true);
  other.send({ type: 'addBot' });
  await expect.poll(() => other.error(/only the host/i)).toBe(true);
  for (let i = 3; i <= 6; i++) { host.send({ type: 'addBot' }); await expect.poll(() => host.state().players.length).toBe(i); }
  expect(new Set(host.state().players.map((p: any) => p.name)).size).toBe(6);
  host.send({ type: 'addBot' });
  await expect.poll(() => host.error(/full/i)).toBe(true);
  host.send({ type: 'kick', playerId: 'bot_1' });
  await expect.poll(() => host.state().players.length).toBe(5);
  host.send({ type: 'addBot' }); // a removed bot's place can be filled again
  await expect.poll(() => host.state().players.length).toBe(6);
  host.send({ type: 'kick', playerId: 'tg_2' });
  await expect.poll(() => other.state().you.removed).toBe(true);
  other.send({ type: 'join' });
  await expect.poll(() => other.error(/removed you/i)).toBe(true);
  host.send({ type: 'leave' }); // bots never become host
  await expect.poll(() => host.state().hostId).toBeNull();
});

it('tells only the insider the news, and refuses stale, repeated and out-of-turn moves', async () => {
  const seats = await table('MC03', 4);
  const guest = await connect('MC03', 'guest_y');
  expect(seats.filter(c => c.state().game.tip)).toHaveLength(1);
  expect(guest.state().game.tip).toBeNull();
  expect(guest.state().watchers).toBe(1);
  for (const c of [...seats, guest]) expect(JSON.stringify(c.state())).not.toContain('insiders');
  guest.move('end');
  await expect.poll(() => guest.error(/seated/i)).toBe(true);
  const actor = seats.find(c => c.id === c.state().game.turnId)!, idle = seats.find(c => c !== actor)!;
  idle.move('end');
  await expect.poll(() => idle.error(/not your turn/i)).toBe(true);
  actor.move('trade', { orders: { oil: 1 } });
  actor.move('trade', { orders: { oil: 1 } }); // a double tap sends the same revision twice
  await expect.poll(() => actor.error(/market moved/i)).toBe(true);
  expect(actor.state().game.traders.find((t: any) => t.id === actor.id).units.oil).toBe(3);
  for (const raw of ['nope', '[]', 'null', '{"type":7}', JSON.stringify({ type: 'constructor' })]) actor.ws.send(raw);
  actor.move('end');
  await expect.poll(() => guest.state().game.turnsDone).toBe(1);
});

it('puts a returning player back in their seat, and lets the host skip only someone offline', async () => {
  const seats = await table('MC04', 4);
  const host = seats[0];
  let actor = seats.find(c => c.id === host.state().game.turnId)!;
  if (actor === host) {
    host.move('end');
    await expect.poll(() => host.state().game.turnsDone).toBe(1);
    actor = seats.find(c => c.id === host.state().game.turnId)!;
  }
  host.move('skip');
  await expect.poll(() => host.error(/offline/i)).toBe(true);
  const before = actor.state().game;
  const again = await connect('MC04', actor.id);
  await expect.poll(actor.closed).toBe(4409);
  expect(again.state().game).toEqual(before);
  again.close();
  await expect.poll(() => host.state().players.find((p: any) => p.id === actor.id).connected).toBe(false);
  const done = host.state().game.turnsDone;
  host.move('skip');
  await expect.poll(() => host.state().game.log.at(-1)).toMatchObject({ type: 'skip', by: actor.id });
  expect(host.state().game.turnsDone === done + 1 || host.state().game.day === 2).toBe(true);
  host.move('abandon');
  await expect.poll(() => host.state().game).toBeNull();
  expect(host.state().players).toHaveLength(4);
});

it('plays bots by itself, has them answer deals, and waits for people', async () => {
  const [me] = await table('MC05', 1);
  await expect.poll(() => me.state().game.turnId, { timeout: 20_000 }).toBe('tg_1');
  const { game } = me.state();
  me.move('offer', { side: 'sell', commodity: 'gold', units: 1, total: 1, playerId: null });
  await expect.poll(() => me.state().game.log.some((e: any) => e.type === 'deal' && e.by === 'tg_1'), { timeout: 10_000 }).toBe(true);
  expect(me.state().game.day).toBe(game.day);
  me.move('end');
  await expect.poll(() => me.state().game.day * 10 + me.state().game.turnsDone, { timeout: 15_000 }).toBeGreaterThan(game.day * 10 + game.turnsDone + 1);
}, 60_000);
