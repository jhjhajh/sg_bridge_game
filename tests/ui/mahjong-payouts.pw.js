// Singapore instant payouts and shooter-pays settlement in a real local room:
// two browsers, two signed-in WebSockets, the shipped engine and D1. Only the
// wall shuffle has a test-specific input.
const { test, expect } = require('@playwright/test');
const { startWorker } = require('./live-worker.cjs');

const players = ['Lin', 'Ana', 'Ravi', 'Min'];
// East is dealt the cat (42) and mouse (43). Two red dragons replace them.
const hands = [
  [0, 1, 2, 2, 3, 4, 6, 7, 8, 4, 4, 42, 43],
  [9, 9, 9, 18, 19, 20, 21, 22, 23, 24, 25, 18, 31],
  [10, 11, 12, 13, 14, 15, 16, 17, 27, 28, 29, 30, 33],
  [1, 2, 3, 6, 7, 8, 11, 12, 13, 16, 17, 32, 33],
];
const front = Array.from({ length: 52 }, (_, i) => hands[i % 4][Math.floor(i / 4)]).concat(9);
const back = [26, 31, 31]; // Replacements are taken from the end

// The Fisher-Yates choices that leave a legal wall in this order.
const wall = Array.from({ length: 148 }, (_, i) => i < 136 ? Math.floor(i / 4) : i - 102);
const rest = wall.slice();
for (const tile of [...front, ...back]) {
  if (!rest.includes(tile)) throw Error('Impossible Mahjong fixture');
  rest.splice(rest.indexOf(tile), 1);
}
const target = [...front, ...rest, ...back];
const choices = [];
for (let i = wall.length - 1; i > 0; i--) {
  const j = wall.indexOf(target[i]);
  choices.push((j + 0.5) / (i + 1));
  [wall[i], wall[j]] = [wall[j], wall[i]];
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
        const choices = ${JSON.stringify(choices)};
        export function createGame(rules, dealer, wind) {
          const rng = choices.values();
          return deal(rules, dealer, wind, () => rng.next().value);
        }`,
    }));
  },
};

let worker;
test.setTimeout(180000);
test.beforeAll(async () => {
  test.setTimeout(240000);
  worker = await startWorker(4297, {}, { plugins: [fixture] });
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

test('pays a dealt pair and a kong at once, then charges the whole win to the shooter', async ({ browser }) => {
  const clients = [];
  try {
    const east = await openBrowser(browser, 0);
    clients.push(east);
    const { page } = east;
    await page.goto(worker.origin + '/mahjong/');
    await check(page.locator('#profile')).toContainText(players[0]);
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
    const scores = async expected => {
      await check.poll(() => clients.map(c => c.state.seats.map(s => s.score))).toEqual(clients.map(() => expected));
    };
    const capture = (p, name) => p.screenshot({ path: test.info().outputPath(name + '.png') });

    // A pair dealt in the first thirteen tiles pays four from each player.
    await page.getByRole('button', { name: 'Deal tiles' }).click();
    await check(phone.locator('.mj-paid')).toHaveText('East · Cat and mouse +12');
    await scores([12, -4, -4, -4]);
    await check(phone.locator('.mj-badge[data-inspect="0"]')).toContainText('+12');

    // The called kong pays two from each player, East included.
    await discard(page, 9);
    await phone.locator('.mj-kong').tap();
    await check(phone.locator('.mj-paid')).toHaveText('South · Kong +6');
    await capture(phone, 'payout-phone');
    await scores([10, 2, -6, -6]);

    // A refresh neither loses nor repeats a payout, and the detail stays available.
    await phone.reload();
    await check(phone.locator('.mj-discard')).toBeVisible();
    await scores([10, 2, -6, -6]);
    await phone.locator('.mj-badge[data-inspect="0"]').tap();
    await check(phone.locator('.mj-inspect')).toContainText('Cat and mouse · 4 from each player');
    await phone.locator('.mj-close').tap();

    // Five tai is worth 128. South threw it, so West and North owe only the payouts.
    await discard(phone, 31, true);
    await page.locator('.mj-win').click();
    await check(page.locator('#hand-result')).toBeVisible();
    const deltas = [138, -126, -6, -6];
    await scores(deltas);
    for (const c of clients) expect(c.state.game.result).toMatchObject({ winner: 0, from: 1, tai: 5, deltas });
    await check(page.locator('#scores')).toContainText('Ana pays for the table · 5 tai');
    await check(page.locator('#scores')).toContainText('Lin · Cat and mouse +12, Ana · Kong +6');
    await check(phone.locator('#hand-result')).toBeVisible();
    expect(await phone.locator('#hand-result').evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true);
    await capture(page, 'settlement-desktop');
    await capture(phone, 'settlement-phone');
    await check.poll(async () => {
      const board = await (await fetch(worker.origin + '/api/mahjong/leaderboard?profile=sg')).json();
      return players.map(name => board.top.find(row => row.displayName === name)?.points);
    }).toEqual(deltas);

    // The next hand starts from the banked total, with its own payout on top.
    await page.locator('#next').click();
    await scores([150, -130, -10, -10]);
    for (const c of clients) expect(c.errors).toEqual([]);
  } finally {
    for (const c of clients) c.ws?.close();
    await Promise.all(clients.map(c => c.context?.close()));
  }
});
