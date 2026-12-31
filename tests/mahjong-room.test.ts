import { afterAll, beforeAll, expect, it } from 'vitest';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build, type PluginBuild } from 'esbuild';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm, readFile } from 'node:fs/promises';

// Test-only workerd entry point. The production Worker exposes none of these
// controls. Timing and wall contents are deterministic for claim races.
const poll = <T>(read: () => T) => expect.poll(read, { timeout: 10_000 });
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
    if (path === '/test-rolls') {
      globalThis.rolls = await req.json();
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

// Lets one test choose a wall by supplying the shuffle's random numbers.
const chosenShuffle = {
  name: 'chosen-shuffle',
  setup(b: PluginBuild) {
    b.onResolve({ filter: /^\.\.\/random$/ }, () => ({ path: 'random', namespace: 'test' }));
    b.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ resolveDir: process.cwd(), contents: `
      import { secureRandom as real } from './src/random';
      export const secureRandom = () => globalThis.rolls?.length ? globalThis.rolls.shift() : real();
    ` }));
  },
};

/** Random numbers that shuffle a Singapore wall to start with these tiles, with no other bonus near the front. */
function rollsFor(front: number[]) {
  const wall = Array.from({ length: 148 }, (_, i) => i < 136 ? Math.floor(i / 4) : i - 102);
  const rest = [...wall];
  for (const t of front) rest.splice(rest.indexOf(t), 1);
  const plain = rest.filter(t => t < 34);
  const target = [...front, ...plain.slice(0, 40), ...rest.filter(t => t >= 34), ...plain.slice(40)];
  const rolls: number[] = [];
  for (let i = 147; i > 0; i--) {
    const j = wall.indexOf(target[i]);
    rolls.push((j + .5) / (i + 1));
    [wall[i], wall[j]] = [wall[j], wall[i]];
  }
  return rolls;
}

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
let rooms: Awaited<ReturnType<Miniflare['getDurableObjectNamespace']>>;
let storage: string;
// Bot API calls end here. A test can hold them open to stand in for a hung Telegram.
let telegram: (request: { url: string }) => any = () => Response.json({ ok: false });
async function boot() {
  const bundle = await build({ stdin: { contents: entry, resolveDir: process.cwd() }, bundle: true, write: false,
    format: 'esm', platform: 'neutral', external: ['cloudflare:*'], plugins: [chosenShuffle] });
  mf = new Miniflare(convertV4MiniflareOptions({
    resourcePersistencePath: storage, modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2024-12-01',
    compatibilityFlags: ['nodejs_compat'], d1Databases: ['DB'],
    bindings: { TELEGRAM_BOT_TOKEN: 'test-token' }, outboundService: (request: any) => telegram(request),
    durableObjects: { ROOM: { className: 'TestRoom', useSQLite: true } },
  }));
  await mf.ready;
  rooms = await mf.getDurableObjectNamespace('ROOM');
  db = await mf.getD1Database('DB');
}
beforeAll(async () => {
  storage = await mkdtemp(join(tmpdir(),'mahjong-room-'));
  await boot();
}, 60_000);
afterAll(async () => {
  await mf?.dispose();
  if (storage) await rm(storage,{recursive:true,force:true});
});

async function start(code: string) {
  let stub = rooms.get(rooms.idFromName(code));
  async function restart() {
    await mf.dispose();
    await boot();
    stub = rooms.get(rooms.idFromName(code));
  }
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
    await poll(view).toBeDefined();
    return { ws, frames, view, send };
  }
  const players = await Promise.all([1, 2, 3, 4].map(n => open('tg_' + n)));
  for (const [i, p] of players.entries()) {
    p.send('join');
    await poll(() => p.view().seat).toBe(i);
  }
  const host = players[0];
  await poll(() => host.view().seats.length).toBe(4);
  host.send('start');
  await poll(() => host.view().game?.phase).toBe('turn');
  return { players, state, patch, open, restart, tick: () => post('test-tick'), rolls: (front: number[]) => post('test-rolls', rollsFor(front)) };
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
    await poll(() => p.frames.some(f => f.type === 'error')).toBe(true);
  }
  expect((await state()).revision).toBe(first.revision);
  east.send('play', move);
  east.send('play', move);
  await poll(() => east.frames.some(f => f.type === 'error')).toBe(true);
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
  vote(east,'proposeYes');
  await poll(() => south.view().voting?.poll?.yes).toBe(1);
  vote(south,'yes');
  await poll(() => west.view().voting?.poll?.yes).toBe(2);
  const token = west.view().voting.token;
  east.send('play', { type: 'discard', tile: 4 });
  await poll(() => west.view().game.phase).toBe('claim');
  const framesBefore = west.frames.length;
  south.send('play', { type: 'chi', start: 2 }, revision + 1);
  await poll(() => south.view().game.actions).toEqual([]);
  expect(west.frames.length).toBe(framesBefore);
  west.send('play', { type: 'win' }, revision + 1);
  await poll(() => west.view().game.actions).toEqual([]);
  // A third vote must never steal a win while the claim window resolves.
  vote(west,'yes',token);
  await poll(() => west.frames.some(f => f.type === 'error')).toBe(true);
  expect((await state()).voting.poll.replies).toEqual([true,true,null,null]);
  await patch({ claimUntil: Date.now() - 100 });
  await tick();
  await poll(() => east.view().game.phase).toBe('finished');
  expect(east.view().game.result.winner).toBe(2);
  expect(east.view().voting).toBeUndefined();
  vote(east,'yes',token);
  await poll(() => east.frames.some(f => f.type === 'error')).toBe(true);
  expect(east.view().game.result.winner).toBe(2);
  expect(east.view().game.players.map((p: any) => !!p.hand)).toEqual([false, false, true, false]);
  expect((await state()).pending).toHaveLength(1);
  east.send('start');
  await poll(() => east.view().game.handNumber).toBe(2);
  expect(east.view().game.dealer).toBe(1);
  expect(east.view().voting.poll).toBeUndefined();
  vote(south,'yes',token,east.view().revision);
  await poll(() => south.frames.some(f => f.type === 'error')).toBe(true);
  const before = await state();
  for (const file of ['0001_users', '0017_mahjong', '0018_mahjong_ratings']) {
    const sql = await readFile('migrations/' + file + '.sql', 'utf8');
    for (const s of sql.replace(/--[^\n]*/g, '').split(';').map(x => x.trim()).filter(Boolean)) await db.prepare(s).run();
  }
  for (const id of [1,2,3,4]) await db.prepare('INSERT INTO users (telegram_id, display_name, created_at) VALUES (?, ?, 0)').bind(id, 'Player').run();
  await patch({ retryAt: Date.now() - 100 });
  await tick();
  await poll(async () => (await state()).pending).toEqual([]);
  expect((await state()).game).toEqual(before.game);
  expect(await db.prepare('SELECT COUNT(*) n FROM mahjong_rating_history').first('n')).toBe(4);
  expect(await db.prepare('SELECT SUM(games_played) FROM mahjong_stats').first('SUM(games_played)')).toBe(4);
  players.forEach(p => p.ws.close());
}, 60_000);

it('lets a claim time out, and still saves the last result, while a Telegram lookup hangs', async () => {
  const { players, open, patch, state } = await start('SLOW');
  const [east, south] = players;
  const sql = (await Promise.all(['0017_mahjong','0018_mahjong_ratings'].map(
    file => readFile('migrations/' + file + '.sql', 'utf8')
  ))).join('\n');
  for (const s of sql.replace(/--[^\n]*/g, '').split(';').map(x => x.trim()).filter(Boolean)) await db.prepare(s).run();
  const lookups: string[] = [];
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  telegram = async request => {
    lookups.push(request.url.split('/').pop()!);
    await held;
    return Response.json({ ok: true, result: { status: 'member' } });
  };
  try {
    // The previous hand's result is waiting. Joining saves, which arms the real alarm.
    const { game } = await state();
    game.players[0].hand = [4];
    game.players[1].hand = [2, 3, 8];
    game.players[2].hand = [27, 28, 29];
    game.players[3].hand = [30, 31, 32];
    const group = '-100777';
    await patch({ game, retryAt: Date.now(), pending: [{
      gameId: 'slow-telegram', profile: 'sg', telegramIds: [11, 12, 13, 14], winner: 0, deltas: [6, -2, -2, -2], groupId: group,
    }] });
    const guest = await open('guest_1');
    await poll(() => lookups.length).toBe(4);
    east.send('play', { type: 'discard', tile: 4 });
    await poll(() => south.view().game.phase).toBe('claim');
    await patch({ claimUntil: Date.now() + 500 });
    guest.ws.close();
    // Nobody answers. Telegram is still silent, yet play moves on.
    await poll(() => south.view().game.phase).toBe('turn');
    expect(south.view().game.turn).toBe(1);
    await poll(async () => (await state()).pending).toEqual([]);
    const { results } = await db.prepare('SELECT scope, points FROM mahjong_stats WHERE telegram_id = 11').all();
    expect(results).toEqual([{ scope: '', points: 6 }]);
    const ratings = await db.prepare('SELECT scope, rating_after FROM mahjong_rating_history WHERE telegram_id = 11').all();
    expect(ratings.results).toEqual([{ scope: '', rating_after: 1006 }]);
  } finally {
    release();
    telegram = () => Response.json({ ok: false });
    players.forEach(p => p.ws.close());
  }
}, 60_000);

for (const profile of ['sg','hk']) it(profile + ' permits one private nudge per idle turn and protects active hands', async () => {
  const {players, open, state, patch} = await start(profile === 'hk' ? 'QWRT' : 'QWRS');
  const [east, south, west, north] = players;
  const guest = await open('guest_2');
  const initial = await state();
  if (profile === 'hk') {
    const rules = { profile:'hk', minTai:3, cap:13 } as const;
    const { createGame } = await import('../src/mahjong/engine');
    await patch({rules, game:createGame(rules,0,0)});
  }
  const errors = (p: typeof east) => p.frames.filter(f => f.type === 'error').length;
  const nudges = (p: typeof east) => p.frames.filter(f => f.type === 'nudge').length;
  async function deny(p: typeof east, type='nudge', revision=initial.revision) {
    const n = errors(p);
    p.send(type,undefined,revision);
    await poll(() => errors(p)).toBe(n+1);
  }
  expect(initial.turnSince).toBeGreaterThan(0);
  await deny(south);
  await deny(east,'abandon');
  await deny(east,'lobby');
  await patch({turnSince: Date.now()-61000});
  await deny(east);
  await deny(guest);
  await deny(west,'nudge',initial.revision-1);
  expect(nudges(east)).toBe(0);
  const before = await state();
  const failures = errors(south)+errors(west);
  south.send('nudge');
  west.send('nudge');
  await poll(() => nudges(east)).toBe(1);
  await poll(() => errors(south)+errors(west)).toBe(failures+1);
  expect([south,west,north,guest].map(nudges)).toEqual([0,0,0,0]);
  expect(await state()).toMatchObject({game:before.game, revision:initial.revision, pending:[],nudged:true});
  const again = await open('tg_2');
  await deny(again);
  expect(nudges(east)).toBe(1);
  expect(again.view().game.nudgeAllowed).toBe(false);
  east.send('play',east.view().game.actions.find((a:any)=>a.type==='discard'));
  await poll(() => east.view().revision).toBe(initial.revision+1);
  await deny(again,'nudge',initial.revision);
  await deny(west);
  north.ws.close();
  await poll(() => east.view().seats[3].connected).toBe(false);
  await deny(again,'lobby',east.view().revision);
  await deny(east,'lobby',east.view().revision);
  expect((await state()).game).not.toBeNull();
  expect((await state()).pending).toEqual([]);
  for (const p of [east,again,west,guest]) p.ws.close();
}, 60000);

type Client = Awaited<ReturnType<typeof start>>['players'][number];
function vote(p:Client, choice:string, token = p.view().voting?.token, revision = p.view().revision) {
  p.ws.send(JSON.stringify({type:'abandonVote', choice, token, revision}));
}
async function rejected(p:Client, choice:string, token?:string, revision?:number) {
  const errors = () => p.frames.filter(f => f.type==='error').length;
  const before = errors();
  vote(p,choice,token,revision);
  await poll(errors).toBe(before+1);
}

it('rejects forged, stale and duplicate votes, expires safely and rate-limits proposals', async () => {
  const {players, state, patch, open, tick} = await start('VOTE');
  const [a,b,c,d] = players;
  const guest = await open('tg_9');
  expect(guest.view().voting).toBeUndefined();
  const before = await state();
  const initial = before.voting.token;
  await rejected(guest,'proposeYes',initial);
  await rejected(a,'yes');
  await rejected(a,'proposeYes',initial,before.revision-1);
  vote(b,'proposeYes');
  await poll(() => a.view().voting?.poll?.yes).toBe(1);
  const token = a.view().voting.token;
  expect(token).not.toBe(initial);
  await rejected(guest,'yes',token);
  await rejected(b,'yes',token);
  await rejected(a,'cancel',token);
  await rejected(a,'yes',initial);
  await rejected(a,'yes',token,before.revision-1);
  await rejected(a,'proposeYes',token);
  vote(b,'cancel');
  await poll(() => a.view().voting.ended).toBe('cancelled');
  await rejected(a,'proposeYes');
  await patch({nextProposalAt:0});
  vote(a,'proposeYes');
  await poll(() => c.view().voting?.poll?.yes).toBe(1);
  vote(c,'no');
  await poll(() => d.view().voting?.poll?.no).toBe(1);
  await rejected(c,'yes');
  vote(d,'no');
  await poll(() => b.view().voting.ended).toBe('declined');
  await patch({nextProposalAt:0});
  vote(b,'proposeYes');
  await poll(() => a.view().voting?.poll?.yes).toBe(1);
  const {voting} = await state();
  voting.poll.expiresAt = Date.now()-100;
  await patch({voting});
  await rejected(a,'yes',voting.token);
  await tick();
  await poll(() => a.view().voting.ended).toBe('expired');
  await rejected(b,'proposeYes');
  expect(await state()).toMatchObject({revision:before.revision,game:before.game,pending:[],turnSince:before.turnSince});
  players.concat(guest).forEach(p=>p.ws.close());
},60000);

it('keeps explicit votes through a cold restart, requires three reachable seats and ends exactly once', async () => {
  const {players, state, open, restart} = await start('COLD');
  const [a,b,c,d] = players;
  const before = await state();
  c.ws.close();
  d.ws.close();
  await poll(() => a.view().seats.filter((s:any)=>s.connected).length).toBe(2);
  await rejected(a,'proposeYes');
  const back = await open('tg_3');
  vote(b,'proposeYes');
  await poll(() => a.view().voting?.poll?.yes).toBe(1);
  vote(a,'yes');
  await poll(() => back.view().voting?.poll?.yes).toBe(2);
  const saved = (await state()).voting;
  for (const p of [a,b,back]) p.ws.close();
  await restart();
  const east = await open('tg_1');
  const west = await open('tg_3');
  expect(east.view().voting.poll).toMatchObject({mine:true,yes:2,no:0});
  expect((await state()).voting).toEqual(saved);
  await rejected(west,'yes');
  expect((await state()).game).toEqual(before.game);
  const south = await open('tg_2');
  const north = await open('tg_4');
  await rejected(south,'yes');
  const errors = () => [west,north].flatMap(p => p.frames.filter(f => f.type === 'error')).length;
  const earlier = errors();
  expect(earlier).toBe(1); // West already tried with only two reachable seats.
  vote(west,'yes');
  vote(north,'yes');
  await poll(()=>east.view().game).toBeNull();
  await poll(errors).toBe(earlier+1);
  expect(await state()).toMatchObject({revision:before.revision+1,game:null,handNumber:0,pending:[]});
  expect(east.view().seats).toHaveLength(4);
  east.send('start');
  await poll(()=>north.view().game?.phase).toBe('turn');
  await rejected(north,'yes',saved.token);
  expect(north.view().voting.poll).toBeUndefined();
  for (const p of [east,south,west,north]) p.ws.close();
},60000);

it('banks and saves a hand won during the deal exactly once, through failed saves, a restart and a retry', async () => {
  for (const file of ['0001_users', '0017_mahjong', '0018_mahjong_ratings']) {
    const sql = await readFile('migrations/' + file + '.sql', 'utf8');
    for (const s of sql.replace(/--[^\n]*/g, '').split(';').map(x => x.trim()).filter(Boolean)) await db.prepare(s).run();
  }
  const totals = async () => (await db.prepare(
    "SELECT telegram_id, games_played, wins, points FROM mahjong_stats WHERE profile='sg' AND scope='' AND telegram_id < 5 ORDER BY telegram_id"
  ).all<any>()).results;
  const before = await totals();
  const { players, state, patch, open, restart, tick, rolls } = await start('DEAL');
  await db.prepare("CREATE TRIGGER d1_down BEFORE INSERT ON mahjong_games BEGIN SELECT RAISE(ABORT, 'down'); END").run();
  await patch({ game: null, handNumber: 0 });
  // South's first eight tiles are the flowers and seasons.
  await rolls(Array.from({ length: 30 }, (_, i) => i % 4 === 1 ? 34 + (i - 1) / 4 : Math.floor(i / 2)));
  players[0].send('start');
  const deltas = [-76, 228, -76, -76];
  await poll(() => players[3].view().game?.result).toMatchObject({ winner: 1, from: null, deltas });
  for (const p of players) {
    expect(p.view().seats.map((s: any) => s.score)).toEqual(deltas);
    expect(p.view().game.drawn).toBeNull();
  }
  // The first save fails and waits a minute for its retry.
  await poll(async () => (await state()).retryAt).toBeGreaterThan(Date.now() + 30_000);
  const saved = await state();
  expect(saved.pending).toMatchObject([{ telegramIds: [1, 2, 3, 4], winner: 1, deltas, profile: 'sg' }]);
  expect(await totals()).toEqual(before);

  players.forEach(p => p.ws.close());
  await restart();
  const east = await open('tg_1');
  expect((await state()).pending).toEqual(saved.pending);
  expect(east.view().seats.map((s: any) => s.score)).toEqual(deltas);
  await db.prepare('DROP TRIGGER d1_down').run();
  const expected = [1, 2, 3, 4].map((telegram_id, i) => {
    const old = before.find(r => r.telegram_id === telegram_id) ?? { games_played: 0, wins: 0, points: 0 };
    return { telegram_id, games_played: old.games_played + 1, wins: old.wins + Number(i === 1), points: old.points + deltas[i] };
  });
  // Send the same completion twice, as if the acknowledgement had been lost.
  for (let i = 0; i < 2; i++) {
    await patch({ pending: saved.pending, retryAt: Date.now() });
    await tick();
    await poll(async () => (await state()).pending).toEqual([]);
    expect(await totals()).toEqual(expected);
    expect(await db.prepare('SELECT COUNT(*) n FROM mahjong_rating_history WHERE game_id = ?')
      .bind(saved.pending[0].gameId).first('n')).toBe(4);
  }

  // The next deal starts from the banked scores and adds nothing.
  const others = await Promise.all([2, 3, 4].map(n => open('tg_' + n)));
  await poll(() => east.view().seats.every((s: any) => s.connected)).toBe(true);
  east.send('start');
  await poll(() => east.view().game.handNumber).toBe(2);
  expect((await state()).seats.map((s: any) => s.score)).toEqual(deltas);
  expect((await state()).pending).toEqual([]);
  [east, ...others].forEach(p => p.ws.close());
}, 60_000);
