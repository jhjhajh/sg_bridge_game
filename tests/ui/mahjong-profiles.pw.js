// Two browser seats plus two independent signed-in WebSockets, real local DO,
// D1 and bot alarms. Only the wall shuffle has a test-specific input.
const { test, expect } = require('@playwright/test');
const { startWorker } = require('./live-worker.cjs');

const players = ['Lin', 'Ana', 'Ravi', 'Min'];
const hands = [
  [0, 1, 2, 2, 3, 4, 6, 7, 8, 4, 4, 31, 31],
  [9, 9, 18, 19, 20, 21, 22, 23, 24, 25, 19, 18, 31],
  [10, 11, 12, 13, 14, 15, 16, 17, 27, 28, 29, 30, 33],
  [1, 2, 3, 6, 7, 8, 11, 12, 13, 16, 17, 32, 33],
];

// Produce the Fisher-Yates choices for a legal wall. The dealer draws one
// bamboo, South can pong it and then discard red dragon for East's win.
function choices(size) {
  const wall = Array.from({ length: size }, (_, i) => i < 136 ? Math.floor(i / 4) : i - 102);
  const first = Array.from({ length: 52 }, (_, i) => hands[i % 4][Math.floor(i / 4)]).concat(9);
  const rest = wall.slice();
  for (const tile of first) {
    if (!rest.includes(tile)) throw Error('Impossible Mahjong fixture');
    rest.splice(rest.indexOf(tile), 1);
  }
  const target = first.concat(rest);
  const sequence = [];
  for (let i = wall.length - 1; i > 0; i--) {
    const j = wall.indexOf(target[i]);
    if (j < 0 || j > i) throw Error('Unexpected wall order');
    sequence.push((j + 0.5) / (i + 1));
    [wall[i], wall[j]] = [wall[j], wall[i]];
  }
  return sequence;
}

// Supply the real engine's fourth (rng) parameter for each deal, including
// practice. The fixture is never included in the application or a route.
const fixture = {
  name: 'mahjong-test-deal',
  setup(build) {
    build.onResolve({ filter: /^\.\/engine$/ }, args => {
      if (/mahjong[\\/]room\.ts$/.test(args.importer)) return { path: 'deal', namespace: 'mahjong-fixture' };
    });
    build.onLoad({ filter: /.*/, namespace: 'mahjong-fixture' }, () => ({
      resolveDir: build.initialOptions.absWorkingDir,
      contents: `
        import { createGame as deal } from './src/mahjong/engine';
        export * from './src/mahjong/engine';
        const choices = ${JSON.stringify({ sg: choices(148), hk: choices(144) })};
        export function createGame(rules, dealer, wind) {
          const rng = choices[rules.profile ?? 'sg'].values();
          return deal(rules, dealer, wind, () => rng.next().value);
        }`,
    }));
  },
};

let worker;
test.setTimeout(300000);
test.beforeAll(async () => {
  test.setTimeout(240000);
  worker = await startWorker(4294, {}, { plugins: [fixture] });
});
test.afterAll(async () => { await worker?.stop(); });
const check = expect.configure({ timeout: 30000 });

async function login(seat) {
  const res = await fetch(worker.origin + '/api/auth/dev', {
    method: 'POST', body: JSON.stringify({ displayName: players[seat] }),
  });
  expect(res.ok).toBe(true);
  return (await res.json()).token;
}

async function openBrowser(browser, seat) {
  const context = await browser.newContext(seat === 1
    ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
    : { viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  const client = { page, context, errors: [] };
  page.on('pageerror', e => client.errors.push(e.message));
  page.on('websocket', ws => ws.on('framereceived', ({ payload }) => receive(client, payload)));
  await page.route('**/*', r => new URL(r.request().url()).origin === worker.origin ? r.continue() : r.abort());
  await page.addInitScript(token => localStorage.setItem('authToken', token), await login(seat));
  return client;
}

function receive(client, payload) {
  if (typeof payload !== 'string' || !payload.startsWith('{')) return;
  const msg = JSON.parse(payload);
  if (msg.type === 'state') client.state = msg;
  if (msg.type === 'error') client.errors.push(msg.message);
}

async function enterHub(page, profile) {
  await page.goto(worker.origin + '/');
  await page.getByRole('link', { name: /Play Mahjong/ }).click();
  await check(page.locator('#profile')).toContainText(players[0]);
  await page.locator('#profile-select').selectOption(profile);
  await check(page.locator('#settings-summary')).toContainText(profile === 'hk' ? '3 faan' : '1 tai');
}

async function discard(page, tile, touch = false) {
  const pick = page.locator('.mj-choice[data-tile="' + tile + '"]').first();
  const button = page.locator('.mj-discard');
  if (touch) {
    await pick.tap();
    await button.tap();
  } else {
    await pick.click();
    await button.click();
  }
}

for (const [profile, minTai, cap, tai, deltas] of [
  ['sg', 1, 5, 3, [32, -16, -8, -8]],
  ['hk', 3, 13, 5, [24, -24, 0, 0]],
]) {
  test(profile + ' · hub to settlement, reconnect, persisted scores and practice bot claims', async ({ browser }) => {
    const clients = [];
    try {
      const east = await openBrowser(browser, 0);
      clients.push(east);
      const page = east.page;
      const capture = (p, name) => p.screenshot({
        path: test.info().outputPath('mahjong-' + profile + '-' + name + '.png'), animations: 'disabled',
      });
      await enterHub(page, profile);
      await capture(page, 'home');
      await page.locator('#create').click();
      await check(page.locator('#occupied')).toHaveText('1 of 4 seated');
      const room = east.state.roomCode;
      const south = await openBrowser(browser, 1);
      clients.push(south);
      const phone = south.page;
      await phone.goto(worker.origin + '/mahjong/#' + room);
      await phone.getByRole('button', { name: 'Take a seat' }).tap();
      await check(page.locator('#occupied')).toHaveText('2 of 4 seated');
      for (const seat of [2, 3]) {
        const ws = new WebSocket(worker.origin.replace('http:', 'ws:') +
          '/api/mahjong/ws?room=' + room + '&token=' + encodeURIComponent(await login(seat)));
        const client = { ws, errors: [] };
        clients.push(client);
        ws.onmessage = e => receive(client, e.data);
        await check.poll(() => client.state?.seat).toBe(-1);
        ws.send(JSON.stringify({ type: 'join' }));
        await check.poll(() => client.state?.seat).toBe(seat);
      }
      await page.getByRole('button', { name: 'Deal tiles' }).click();
      await check.poll(() => clients.every(c => c.state?.game?.phase === 'turn')).toBe(true);
      const rules = { profile, minTai, cap };
      for (const [i, c] of clients.entries()) {
        const game = c.state.game;
        expect(game.rules).toMatchObject(rules);
        expect(game.hand).toEqual(hands[i].concat(i ? [] : [9]).sort((a, b) => a - b));
        expect(game.players.every(p => !p.hand)).toBe(true);
        expect(JSON.stringify(c.state)).not.toMatch(/tg_|"wall"|"responses"|"passed"/);
      }

      const west = clients[2];
      const revision = west.state.revision;
      west.ws.send(JSON.stringify({ type: 'play', revision, action: { type: 'win' } }));
      await check.poll(() => west.errors.length).toBe(1);
      expect(west.errors.pop()).toMatch(/unavailable/i);
      expect(east.state.revision).toBe(revision);

      await check(page.locator('.mj-choice')).toHaveCount(14);
      await capture(page, 'desktop');
      await discard(page, 9);
      await check(phone.locator('.mj-context strong')).toHaveText('1 Bamboo');
      await check(phone.locator('.mj-tip')).toHaveText('East discarded');
      await check(phone.locator('.mj-timer')).toBeVisible();
      await capture(phone, 'claim');
      await phone.locator('.mj-pong').tap();
      await check(phone.locator('.mj-discard')).toBeVisible();
      const saved = south.state.game;
      expect(saved.players[1].melds).toEqual([{ type: 'pong', tiles: [9, 9, 9], from: 0 }]);
      await phone.reload();
      await check(phone.locator('.mj-discard')).toBeVisible();
      expect(south.state.game).toMatchObject({ rules, seat: 1, turn: 1, hand: saved.hand });
      expect(south.state.game.players[1].melds).toEqual(saved.players[1].melds);
      await capture(phone, 'touch');
      await discard(phone, 31, true);
      await page.locator('.mj-win').click();
      await check(page.locator('#hand-result')).toBeVisible();
      await check(phone.locator('#hand-result')).toBeVisible();
      await check.poll(() => clients.every(c => c.state.game.phase === 'finished')).toBe(true);
      for (const c of clients) {
        expect(c.state.game.result).toMatchObject({ winner: 0, from: 1, tile: 31, tai, deltas });
        expect(c.state.game.players.map(p => !!p.hand)).toEqual([true, false, false, false]);
        expect(c.state.seats.map(s => s.score)).toEqual(deltas);
      }
      await check(page.locator('#scores')).toContainText(profile === 'hk' ? '5 faan' : '3 tai');
      await check.poll(() => worker.db.prepare(
        "SELECT SUM(games_played) AS n FROM mahjong_stats WHERE scope = '' AND profile = ?",
      ).bind(profile).first('n')).toBe(4);
      const board = await (await fetch(worker.origin + '/api/mahjong/leaderboard?profile=' + profile)).json();
      expect(board.top).toHaveLength(4);
      expect(board.top[0]).toMatchObject({displayName:'Lin',elo:1006,ratedHands:1});
      expect(JSON.stringify(board)).not.toMatch(/telegram_id|game_id|token|rating_before/);
      expect(players.map(name => board.top.find(row => row.displayName === name)?.points)).toEqual(deltas);
      await capture(page, 'settlement');
      await page.locator('#next').click();
      await check.poll(() => south.state.game.handNumber).toBe(2);
      expect(south.state.game.rules).toMatchObject(rules);

      // The same four authenticated people vote in hand two. The first
      // settlement must survive the vote, the reload and subsequent practice.
      phone.once('dialog', d => d.accept());
      await phone.locator('#vote-start').tap();
      await check(page.locator('#vote-tally')).toContainText('1/3 Yes');
      await check(page.locator('#table')).toBeVisible();
      await check(phone.locator('#vote-cancel')).toBeVisible();
      await discard(page,9);
      await check(phone.locator('.mj-pong')).toBeVisible();
      await check(page.locator('#vote-yes')).toBeDisabled();
      await phone.locator('.mj-pong').tap();
      await check(phone.locator('.mj-discard')).toBeVisible();
      await phone.reload();
      await check(phone.locator('#vote-info')).toContainText('You voted Yes');
      await check(phone.locator('#vote-yes')).toBeHidden();
      await page.locator('#vote-yes').click();
      await check(phone.locator('#vote-tally')).toContainText('2/3 Yes');
      const vote = (c,choice) => c.ws.send(JSON.stringify({
        type:'abandonVote', choice, token:c.state.voting.token, revision:c.state.revision,
      }));
      await check.poll(() => west.state.voting?.poll?.yes).toBe(2);
      vote(west,'no');
      await check(phone.locator('#vote-tally')).toContainText('1 No');
      await check(phone.locator('#table')).toBeVisible();
      for (const [width,height] of [[320,568],[568,320],[844,390],[390,844]]) {
        await phone.setViewportSize({width,height});
        await check.poll(() => phone.evaluate(() => {
          const bounds = ['#vote-cancel','.mj-discard','.mj-choice'].map(selector =>
            document.querySelector(selector).getBoundingClientRect());
          return document.documentElement.scrollWidth <= innerWidth && bounds.every(r =>
            r.width >= 34 && r.height >= 44 && r.bottom <= innerHeight + 1 && r.left >= 0 &&
            r.right <= innerWidth + 1);
        })).toBe(true);
      }
      await capture(phone, 'vote');
      await capture(page, 'vote-desktop');
      vote(clients[3],'yes');
      await check.poll(() => clients.every(c => c.state.game === null)).toBe(true);
      await check(phone.locator('#lobby')).toBeVisible();
      expect(east.state.seats.map(s => s.score)).toEqual([0,0,0,0]);
      expect(await worker.db.prepare(
        "SELECT SUM(games_played) AS n FROM mahjong_stats WHERE scope = '' AND profile = ?",
      ).bind(profile).first('n')).toBe(4);

      // Replay the deal with the actual alarm-driven practice opponents.
      await enterHub(page, profile);
      await page.locator('#board').click();
      await check(page.locator('#rankings')).toContainText('Lin');
      await check(page.locator('#rankings .lb-elo').first()).toHaveText('1006');
      await capture(page, 'ratings-desktop');
      await phone.goto(worker.origin+'/');
      await phone.getByRole('link',{name:/Play Mahjong/}).tap();
      await phone.selectOption('#profile-select',profile);
      await phone.locator('#board').tap();
      await check(phone.locator('#rankings .lb-elo').first()).toHaveText('1006');
      await check(phone.locator('#rankings .lb-stats').first()).toContainText(deltas[0]+' pts');
      await check(phone.locator('[data-mahjong-profile="'+profile+'"]')).toHaveAttribute('aria-pressed','true');
      expect(await phone.locator('#leaders').evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true);
      await check(phone.locator('#rankings .lb-row').first()).toContainText('1 rated');
      await capture(phone, 'ratings-phone');
      await page.locator('#leaders .close').click();
      await page.locator('#practice').click();
      await check(page.locator('.mj-discard')).toBeVisible();
      expect(east.state.practice).toBe(true);
      expect(east.state.seats.filter(p => p.bot)).toHaveLength(3);
      expect(east.state.game.rules).toMatchObject(rules);
      await discard(page, 9);
      await check(page.locator('.mj-win')).toBeVisible();
      expect(east.state.game.players[1].melds[0].type).toBe('pong');
      expect(east.state.game.lastDiscard).toMatchObject({ seat: 1, tile: 31 });
      await capture(page, 'practice-claim');
      await page.locator('.mj-win').click();
      await check(page.locator('#hand-result')).toBeVisible();
      expect(east.state.game.result).toMatchObject({ winner: 0, from: 1, tai, deltas });
      expect(await worker.db.prepare(
        "SELECT SUM(games_played) AS n FROM mahjong_stats WHERE scope = '' AND profile = ?",
      ).bind(profile).first('n')).toBe(4);
      await page.goto(worker.origin + '/connect4/');
      await page.locator('.lb-tab[data-game="mahjong"]').click();
      await page.locator('[data-mahjong-profile="' + profile + '"]').click();
      const lin = page.locator('.lb-row').filter({ hasText: players[0] });
      await check(lin.locator('.lb-elo')).toHaveText('1006');
      await check(lin.locator('.lb-stats')).toContainText(deltas[0]+' pts');
      expect(await worker.db.prepare('SELECT COUNT(*) n FROM mahjong_rating_history WHERE profile=?')
        .bind(profile).first('n')).toBe(4);
      for (const c of clients) expect(c.errors).toEqual([]);
    } finally {
      for (const c of clients) c.ws?.close();
      await Promise.all(clients.map(c => c.context?.close()));
    }
  });
}
