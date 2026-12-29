import { afterAll, beforeAll, expect, it } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';

// Test-only workerd entry point. The production Worker exposes none of these
// controls. Timing and wall contents are deterministic for claim races.
const entry = `
import { MahjongRoom } from './src/mahjong/room';
export class TestRoom extends MahjongRoom {
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === '/test-state') return Response.json(await this.ctx.storage.get('room'));
    if (path === '/test-patch') {
      const state = await this.ctx.storage.get('room');
      Object.assign(state, await req.json());
      await this.ctx.storage.put('room', state);
      return new Response('done');
    }
    if (path === '/test-tick') {
      await this.alarm();
      return new Response('done');
    }
    return super.fetch(req);
  }
}
export default { fetch() { return new Response(); } };
`;

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
let rooms: Awaited<ReturnType<Miniflare['getDurableObjectNamespace']>>;
beforeAll(async () => {
  const bundle = await build({ stdin: { contents: entry, resolveDir: process.cwd() }, bundle: true, write: false,
    format: 'esm', platform: 'neutral', external: ['cloudflare:*'] });
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2024-12-01',
    compatibilityFlags: ['nodejs_compat'], d1Databases: ['DB'],
    durableObjects: { ROOM: { className: 'TestRoom', useSQLite: true } },
  }));
  await mf.ready;
  rooms = await mf.getDurableObjectNamespace('ROOM');
  db = await mf.getD1Database('DB');
}, 60_000);
afterAll(async () => { await mf?.dispose(); });

async function start(code: string) {
  const stub = rooms.get(rooms.idFromName(code));
  const post = (path: string, data = {}) => stub.fetch('https://local/' + path, { method: 'POST', body: JSON.stringify(data) });
  const state = async () => (await stub.fetch('https://local/test-state')).json<any>();
  const patch = (data: object) => post('test-patch', data);
  expect((await post('create', { roomCode: code })).status).toBe(200);
  expect((await post('create', { roomCode: code })).status).toBe(409);
  async function open(id: string) {
    const response = await stub.fetch('https://local/ws?playerId=' + id + '&name=Player', { headers: { Upgrade: 'websocket' } });
    const frames: any[] = [];
    const ws = response.webSocket!;
    ws.accept();
    ws.addEventListener('message', e => frames.push(JSON.parse(String(e.data))));
    const view = () => frames.filter(f => f.type === 'state').at(-1);
    const send = (type: string, action?: object, revision = view()?.revision) => ws.send(JSON.stringify({ type, revision, action }));
    await expect.poll(view, { timeout: 10000 }).toBeDefined();
    return { ws, frames, view, send };
  }
  const players = await Promise.all([1, 2, 3, 4].map(n => open('tg_' + n)));
  for (const [i, p] of players.entries()) {
    p.send('join');
    await expect.poll(() => p.view().seat, { timeout: 10000 }).toBe(i);
  }
  const host = players[0];
  await expect.poll(() => host.view().seats.length).toBe(4);
  host.send('start');
  await expect.poll(() => host.view().game?.phase).toBe('turn');
  return { players, state, patch, open, tick: () => post('test-tick') };
}

it('accepts one discard across duplicate requests, hides hands and rejects a stale or unauthorized play', async () => {
  const { players, open, state } = await start('ABCD');
  const guest = await open('guest_1');
  const [east, south] = players;
  const first = east.view();
  const move = first.game.actions.find((m: any) => m.type === 'discard');
  const spectator = guest.view();
  expect(spectator.game).toMatchObject({ seat: -1, hand: [], actions: [], drawn: null });
  expect(JSON.stringify(spectator)).not.toMatch(/tg_|guest_|"responses"|"wall"|"passed"/);
  expect(spectator.game.players.every((p: any) => !p.hand)).toBe(true);
  for (const p of [guest, south]) {
    p.ws.send('not valid json');
    p.ws.send('x'.repeat(2048));
    p.send('play', move);
    await expect.poll(() => p.frames.some(f => f.type === 'error')).toBe(true);
  }
  expect((await state()).revision).toBe(first.revision);
  east.send('play', move);
  east.send('play', move);
  await expect.poll(() => east.frames.some(f => f.type === 'error')).toBe(true);
  const saved = await state();
  expect(saved.revision).toBe(first.revision + 1);
  expect(saved.game.players[0].discards).toEqual([move.tile]);
  const closed = new Promise(resolve => east.ws.addEventListener('close', e => resolve(e.code), { once: true }));
  const other = await open('tg_1');
  expect(other.view().game.hand).toEqual(saved.game.players[0].hand);
  expect(other.view().seat).toBe(0);
  expect(await closed).toBe(4409);
  players.concat(guest, other).forEach(p => p.ws.close());
}, 60_000);

it('keeps simultaneous replies private, times out only missing replies and retries a failed result after the next deal', async () => {
  const { players, patch, state, tick } = await start('EFGH');
  const [east, south, west] = players;
  const { game, revision } = await state();
  game.players[0].hand = [4];
  game.players[1].hand = [2, 3, 8];
  game.players[2].hand = [0, 1, 2, 9, 10, 11, 18, 19, 20, 31, 31, 31, 4];
  game.players[3].hand = [4, 4, 7];
  await patch({ game });
  east.send('play', { type: 'discard', tile: 4 });
  await expect.poll(() => west.view().game.phase).toBe('claim');
  const framesBefore = west.frames.length;
  south.send('play', { type: 'chi', start: 2 }, revision + 1);
  await expect.poll(() => south.view().game.actions).toEqual([]);
  expect(west.frames.length).toBe(framesBefore);
  west.send('play', { type: 'win' }, revision + 1);
  await expect.poll(() => west.view().game.actions).toEqual([]);
  await patch({ claimUntil: Date.now() - 100 });
  await tick();
  await expect.poll(() => east.view().game.phase).toBe('finished');
  expect(east.view().game.result.winner).toBe(2);
  expect(east.view().game.players.map((p: any) => !!p.hand)).toEqual([false, false, true, false]);
  expect((await state()).pending).toHaveLength(1);
  east.send('start');
  await expect.poll(() => east.view().game.handNumber).toBe(2);
  expect(east.view().game.dealer).toBe(1);
  const before = await state();
  for (const file of ['0001_users', '0017_mahjong']) {
    const sql = await readFile('migrations/' + file + '.sql', 'utf8');
    for (const s of sql.replace(/--[^\n]*/g, '').split(';').map(x => x.trim()).filter(Boolean)) await db.prepare(s).run();
  }
  for (const id of [1,2,3,4]) await db.prepare('INSERT INTO users (telegram_id, display_name, created_at) VALUES (?, ?, 0)').bind(id, 'Player').run();
  await patch({ retryAt: Date.now() - 100 });
  await tick();
  await expect.poll(async () => (await state()).pending).toEqual([]);
  expect((await state()).game).toEqual(before.game);
  expect(await db.prepare('SELECT SUM(games_played) FROM mahjong_stats').first('SUM(games_played)')).toBe(4);
  players.forEach(p => p.ws.close());
}, 60_000);
