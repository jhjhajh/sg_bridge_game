// Real local Worker, D1, SQLite-backed DO and independent Chromium contexts.
// All non-local requests are blocked. Sign-in uses only local dev identities.
const { test, expect } = require('@playwright/test');
const { startWorker } = require('./live-worker.cjs');
let worker;
test.setTimeout(240000);
test.beforeAll(async () => {
  test.setTimeout(180000);
  worker = await startWorker(4276);
});
test.afterAll(async () => { await worker?.stop(); });

async function client(browser, name, path, touch = false) {
  const context = await browser.newContext(touch
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
    : { viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  const errors = [], states = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('websocket', ws => ws.on('framereceived', ({ payload }) => {
    if (typeof payload === 'string' && payload.startsWith('{')) {
      const message = JSON.parse(payload);
      if (message.type === 'state') states.push(message);
    }
  }));
  await page.route('**/*', r => new URL(r.request().url()).origin === worker.origin ? r.continue() : r.abort());
  if (name) {
    const auth = await fetch(worker.origin + '/api/auth/dev', { method: 'POST', body: JSON.stringify({ displayName: name }) });
    expect(auth.ok).toBeTruthy();
    const { token } = await auth.json();
    await page.addInitScript(t => localStorage.setItem('authToken', t), token);
  }
  await page.goto(worker.origin + path);
  return { page, context, errors, state: () => states.at(-1) };
}
const capture = (page, name) => page.screenshot({ path: test.info().outputPath(name + '.png'), animations: 'disabled' });
async function fits(page) {
  expect(await page.evaluate(() => {
    const choices = [...document.querySelectorAll('.mj-choice')];
    return document.documentElement.scrollWidth <= innerWidth && choices.length > 0 && choices.every(b => {
      const r = b.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && r.width >= 28 && r.height >= 32;
    });
  })).toBe(true);
}

test('hub to a four-player game, room code, guest isolation, desktop discard, touch and reconnect', async ({ browser }) => {
  const clients = [];
  try {
    const east = await client(browser, 'Lin', '/');
    clients.push(east);
    const page = east.page;
    await page.getByRole('link', { name: /Play Mahjong/ }).click();
    await expect(page.locator('#profile')).toContainText('Lin');
    await capture(page, 'mahjong-lobby');
    await page.locator('#home summary').click();
    await page.locator('#min-tai').selectOption('2');
    await page.getByRole('button', { name: 'Play multiplayer' }).click();
    await expect(page.locator('#occupied')).toHaveText('1 of 4 seated');
    const code = east.state().roomCode;
    const path = '/mahjong/#' + code;
    const south = await client(browser, 'Ana', '/mahjong/', true);
    clients.push(south);
    await south.page.locator('#code').fill(code.toLowerCase());
    await south.page.getByRole('button', { name: 'Join room' }).tap();
    await south.page.getByRole('button', { name: 'Take a seat' }).tap();
    await expect(page.locator('#occupied')).toHaveText('2 of 4 seated');
    for (const name of ['Min', 'Ravi']) {
      const p = await client(browser, name, path);
      clients.push(p);
      await p.page.getByRole('button', { name: 'Take a seat' }).click();
      await expect(page.locator('#occupied')).toHaveText(clients.length + ' of 4 seated');
    }
    const guest = await client(browser, null, path);
    clients.push(guest);
    await expect(guest.page.locator('#controls')).toContainText('Watching');
    await expect(south.page.getByRole('button', { name: 'Deal tiles' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Deal tiles' }).click();
    await expect(page.locator('.mj-choice')).toHaveCount(14);
    await expect(south.page.locator('.mj-choice')).toHaveCount(13);
    await expect(guest.page.locator('.mj-tip')).toContainText('Watching');
    await expect(guest.page.locator('.mj-choice')).toHaveCount(0);
    await expect(guest.page.locator('#signin')).toBeVisible();
    expect(guest.state().game).toMatchObject({ seat: -1, hand: [], actions: [], drawn: null, rules: { minTai: 2, cap: 5 } });
    for (const c of clients) {
      expect(c.state().game.players.every(p => !p.hand)).toBe(true);
      expect(JSON.stringify(c.state())).not.toMatch(/tg_|guest_|"wall"|"responses"|"passed"/);
    }
    const hand = south.state().game.hand;
    const revision = east.state().revision;
    await expect(page.locator('#reset')).toBeHidden();
    await expect(south.page.locator('#nudge')).toBeHidden();
    await expect(page.locator('#turn-note')).toContainText('Your turn', {timeout:55000});
    await expect(page.locator('#turn-note')).toBeHidden({timeout:10000});
    await expect(south.page.locator('#nudge')).toBeVisible({timeout:20000});
    await expect(guest.page.locator('#nudge')).toBeHidden();
    await expect(page.locator('#nudge')).toBeHidden();
    await south.page.locator('#nudge').tap();
    await expect(page.locator('#turn-note')).toContainText('nudged');
    await expect(clients[2].page.locator('#nudge')).toBeHidden();
    expect(east.state().revision).toBe(revision);
    await south.page.reload();
    await expect(south.page.locator('.mj-choice')).toHaveCount(13);
    await expect(south.page.locator('#nudge')).toBeHidden();
    await fits(page);
    await fits(south.page);
    await page.locator('.mj-choice').first().focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.locator('.mj-discard').click();
    await expect.poll(() => south.state().game.players[0].discards.length).toBe(1);
    for (const c of clients.slice(1,4)) {
      if (c.state().game.phase === 'claim' && c.state().game.actions.length) await c.page.locator('.mj-pass').click();
    }
    await expect(south.page.locator('.mj-discard')).toBeVisible({ timeout: 22000 });
    expect(south.state().game.hand.length).toBe(14);
    for (const k of hand) expect(south.state().game.hand).toContain(k);
    const restored = south.state().game.hand;
    await south.page.reload();
    await expect(south.page.locator('.mj-choice')).toHaveCount(14);
    expect(south.state().game.hand).toEqual(restored);
    await south.page.locator('.mj-choice').first().tap();
    await south.page.locator('.mj-discard').tap();
    await expect.poll(() => east.state().game.players[1].discards.length).toBe(1);
    await capture(page, 'mahjong-live-desktop');
    await capture(south.page, 'mahjong-live-touch');
    // No host shortcut, even if a player is offline. Wait for a normal turn.
    for (const c of clients.slice(0,4)) {
      if (c.state().game.phase === 'claim' && c.state().game.actions.length) await c.page.locator('.mj-pass').click();
    }
    await expect.poll(() => east.state().game.phase, {timeout:22000}).toBe('turn');
    await clients[3].page.goto(worker.origin + '/');
    await expect.poll(() => east.state().seats[3].connected).toBe(false);
    await expect(page.locator('#reset')).toBeHidden();
    await expect(guest.page.locator('#vote-start')).toBeHidden();
    page.once('dialog', dialog => dialog.dismiss());
    await page.locator('#vote-start').click();
    await expect(page.locator('#ballot')).toBeHidden();
    await expect(page.locator('#table')).toBeVisible();
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#vote-start').click();
    await expect(south.page.locator('#vote-tally')).toContainText('1/3 Yes');
    await expect(guest.page.locator('#ballot')).toBeHidden();
    await south.page.locator('#vote-yes').tap();
    await expect(page.locator('#vote-tally')).toContainText('2/3 Yes');
    await expect(page.locator('#table')).toBeVisible();
    await clients[2].page.locator('#vote-yes').click();
    await expect(south.page.locator('#lobby')).toBeVisible();
    expect(east.state().seats).toHaveLength(4);
    expect(east.state().seats.every(s => !s.score)).toBe(true);
    expect(await worker.db.prepare('SELECT COUNT(*) AS n FROM mahjong_games').first('n')).toBe(0);
    for (const c of clients) expect(c.errors).toEqual([]);
  } finally { await Promise.all(clients.map(c => c.context.close())); }
});

test('private practice, untimed bot responses, guide, small touch layouts and forged credentials', async ({ browser }) => {
  const c = await client(browser, null, '/', true);
  const p = c.page;
  try {
    const create = body => fetch(worker.origin + '/api/mahjong/create', { method: 'POST', body: JSON.stringify(body) });
    expect((await create({ creator: { id: 'tg_1' } })).status).toBe(401);
    expect((await create({ practice: true, cap: 500 })).status).toBe(400);
    await p.getByRole('link', { name: /Play Mahjong/ }).tap();
    await p.locator('#practice').waitFor({state:'visible'});
    await p.locator('#guide').tap();
    await expect(p.locator('#help')).toBeVisible();
    await p.locator('#mj-no-motion').check();
    await p.locator('#help .close').tap();
    await p.locator('#practice').tap();
    await expect(p.locator('.mj-choice')).toHaveCount(14);
    await expect(p.locator('html')).toHaveClass(/mj-no-motion/);
    const room = c.state().roomCode;
    expect(c.state().seats.filter(s => s.bot)).toHaveLength(3);
    expect(JSON.stringify(c.state())).not.toContain('solo_');
    const closeCode = await p.evaluate(code => new Promise(resolve => {
      const ws = new WebSocket('ws://' + location.host + '/api/mahjong/ws?room=' + code + '&token=fake&playerId=tg_1&name=Eve');
      ws.onclose = e => resolve(e.code);
      ws.onmessage = () => resolve(0);
    }), room);
    expect(closeCode).toBe(4404);
    for (const [width, height] of [[320,568],[320,740],[568,320],[667,375],[844,390],[390,844]]) {
      await p.setViewportSize({ width, height });
      await fits(p);
      const box = await p.locator('.mj-choice').first().boundingBox();
      expect(box.width).toBeGreaterThanOrEqual(34);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    await p.locator('.mj-badge[data-inspect="2"]').tap();
    await expect(p.locator('.mj-inspect')).toContainText('concealed');
    await p.locator('.mj-close').tap();
    await p.locator('.mj-choice').last().tap();
    await p.locator('.mj-discard').tap();
    await expect.poll(() => c.state().revision, { timeout: 20000 }).toBeGreaterThan(1);
    await expect.poll(() => c.state().game.actions.length, { timeout: 25000 }).toBeGreaterThan(0);
    await capture(p, 'mahjong-practice');
    await p.reload();
    await expect(p.locator('.mj-choice').first()).toBeVisible();
    expect(c.state().game.deadline).toBeNull();
    expect(await worker.db.prepare('SELECT COUNT(*) AS n FROM mahjong_games').first('n')).toBe(0);
    expect(c.errors).toEqual([]);
  } finally { await c.context.close(); }
});
