// Real Worker, authenticated WebSockets and separate browser contexts, played through the page.
const { test, expect } = require('@playwright/test');
const { startWorker } = require('./live-worker.cjs');
let worker;
test.beforeAll(async () => { worker = await startWorker(4270); });
test.afterAll(async () => { await worker?.stop(); });

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESKTOP = { viewport: { width: 1366, height: 900 } };
const state = p => p.evaluate(() => view);
const mine = (s) => s.game.traders.find(t => t.id === s.you.id);
const openClients = [];
test.afterEach(async () => {
  const clients = openClients.splice(0);
  await Promise.all(clients.map(c => c.ctx.close()));
  for (const c of clients) expect(c.errors).toEqual([]);
});

async function client(browser, displayName, path, options = DESKTOP) {
  const ctx = await browser.newContext(options);
  const p = await ctx.newPage(), errors = [];
  openClients.push({ ctx, errors });
  p.on('pageerror', error => errors.push(error.message));
  p.on('dialog', d => { errors.push(`native dialog: ${d.message()}`); d.dismiss(); });
  await p.route('**/*', r => new URL(r.request().url()).origin === worker.origin ? r.continue() : r.abort());
  if (displayName) {
    const auth = await fetch(worker.origin + '/api/auth/dev', { method: 'POST', body: JSON.stringify({ displayName }) });
    expect(auth.status).toBe(200);
    const { token } = await auth.json();
    await p.addInitScript(t => localStorage.setItem('authToken', t), token);
  }
  await p.goto(worker.origin + path);
  return p;
}
async function openRoom(browser, name, options) {
  const p = await client(browser, name, '/marketcrash/', options);
  await p.getByRole('button', { name: 'Create a room' }).click();
  await p.getByRole('button', { name: 'Take a seat' }).click();
  await expect(p.getByText(name)).toBeVisible();
  return { p, code: (await state(p)).roomCode };
}
/** Four people at a started table, plus the page for each player id. */
async function fourPlayers(browser, prefix) {
  const { p: host, code } = await openRoom(browser, `${prefix} Ana`);
  const pages = [host];
  for (const [i, name] of ['Ben', 'Cho', 'Dev'].entries()) {
    const p = await client(browser, `${prefix} ${name}`, `/marketcrash/#${code}`, i ? DESKTOP : PHONE);
    await p.getByRole('button', { name: 'Take a seat' }).click();
    await expect.poll(async () => (await state(host)).players.length).toBe(i + 2);
    pages.push(p);
  }
  await host.getByRole('button', { name: 'Start game' }).click();
  const byId = {};
  for (const p of pages) {
    await expect.poll(async () => (await state(p))?.game?.phase).toBe('trading');
    byId[(await state(p)).you.id] = p;
  }
  return { host, code, pages, byId };
}
async function settle(pages, day, turnsDone) {
  for (const p of pages) await expect.poll(async () => { const { game } = await state(p); return [game.day, game.turnsDone]; }).toEqual([day, turnsDone]);
}

test('four people play all ten days: orders, a deal, a bet, a report, hidden news, reload and the result', async ({ browser }) => {
  test.setTimeout(150_000);
  const hub = await client(browser, null, '/');
  await expect(hub.getByRole('link', { name: /Play Market Crash/ })).toHaveAttribute('href', '/marketcrash/');
  const { host, code, pages, byId } = await fourPlayers(browser, 'Full');
  const guest = await client(browser, null, `/marketcrash/#${code}`, PHONE);
  await expect.poll(async () => (await state(guest))?.game?.day).toBe(1);

  // Only one page shows the news, and no other page has even been sent it.
  const insiders = [];
  for (const p of pages) if ((await state(p)).game.tip) insiders.push(p);
  expect(insiders).toHaveLength(1);
  await expect(insiders[0].locator('#tip')).toContainText('Only you know');
  await expect(guest.locator('#tip')).toContainText('Somebody at the table');
  await expect(guest.locator('#actions')).toBeHidden();
  await expect(guest.locator('.mc-step')).toHaveCount(0);

  const { order } = (await state(host)).game;
  const [first, second, third] = order.map(id => byId[id]);
  await expect(first.locator('#turn')).toHaveText('Your turn');
  await expect(second.locator('#actions')).toBeHidden();

  // An order: buy two oil, sell one rice. Ending with an unplaced order is refused.
  await first.getByRole('button', { name: 'Buy one oil' }).click();
  await first.getByRole('button', { name: 'Buy one oil' }).click();
  await first.getByRole('button', { name: 'Sell one rice' }).click();
  await expect(first.locator('#order-text')).toHaveText('Costs $22, leaving $78. 2 more units after this.');
  await first.getByRole('button', { name: 'End turn' }).click();
  await expect(first.locator('#error')).toContainText('Place your order first');
  await first.getByRole('button', { name: 'Place order' }).click();
  await expect.poll(async () => mine(await state(first))).toMatchObject({ cash: 78, units: { oil: 4, rice: 1 } });
  await expect(guest.locator('#tape')).toContainText('bought 2 oil and sold 1 rice');

  // A private deal with the second player.
  await first.getByRole('button', { name: 'Offer a deal' }).click();
  const deal = first.getByRole('dialog', { name: 'Offer a deal' });
  await deal.getByLabel('Goods').selectOption('gold');
  await deal.getByLabel('Units').fill('2');
  await deal.getByLabel('Total price').fill('36');
  await deal.getByLabel('With', { exact: true }).selectOption(order[1]);
  await expect(deal.locator('#deal-hint')).toContainText('2 gold is worth $40');
  await deal.getByRole('button', { name: 'Make offer' }).click();
  await expect(third.locator('#offer')).toContainText('2 gold for $36');
  await expect(third.locator('#offer button')).toHaveCount(0);
  await second.getByRole('button', { name: 'Buy for $36' }).click();
  await expect.poll(async () => mine(await state(second))).toMatchObject({ cash: 64, units: { gold: 4 } });
  await expect.poll(async () => mine(await state(first))).toMatchObject({ cash: 114, units: { gold: 0 } });

  // A public bet, and a report whose target stays sealed.
  await first.getByRole('button', { name: 'Bet on a fall' }).click();
  await first.getByRole('button', { name: /Kopi, now/ }).click();
  await expect(second.locator('#players')).toContainText('bet on kopi falling');
  await expect(first.getByRole('button', { name: 'Bet on a fall' })).toBeDisabled();
  await first.getByRole('button', { name: 'Report the insider' }).click();
  await first.locator('#pick-options button').first().click();
  await expect(second.locator('#players')).toContainText('filed a report');
  expect((await state(first)).game.yourReport).toBe(order[1]);
  for (const p of [second, third, guest]) expect((await state(p)).game.yourReport).toBeNull();

  // Reloading mid-turn brings everything back.
  const before = (await state(first)).game;
  await first.reload();
  await expect.poll(async () => (await state(first))?.game).toEqual(before);
  await first.getByRole('button', { name: 'End turn' }).click();
  await settle([...pages, guest], 1, 1);

  let done = 1;
  for (let day = 1; day <= 10; day++) {
    for (; done < 4; done++) {
      const p = byId[order[(day - 1 + done) % 4]];
      if (day % 3 === 0) {
        const sell = p.locator('.mc-step[aria-label^="Sell"]:not(:disabled)').first();
        await sell.click();
        await p.getByRole('button', { name: 'Place order' }).click();
        await expect(p.locator('#order-text')).toContainText('can trade 4 more');
      }
      await p.getByRole('button', { name: 'End turn' }).click();
      if (done < 3) await settle(pages, day, done + 1);
    }
    done = 0;
    for (const p of [...pages, guest]) {
      const paper = p.locator('#close-dialog');
      await expect(paper).toBeVisible();
      const { results } = (await state(p)).game;
      expect(results).toHaveLength(day);
      await expect(paper.getByRole('heading')).toHaveText(results[day - 1].event.name);
      await expect(paper).toContainText('had the tip');
      if (day === 1) await expect(paper).toContainText('bet on kopi falling');
      await paper.getByRole('button').click();
      await expect(paper).toBeHidden();
    }
  }

  const { game } = await state(host);
  expect(game.phase).toBe('finished');
  const best = Math.max(...game.traders.map(t => t.worth));
  expect(game.winners.toSorted()).toEqual(game.traders.filter(t => t.worth === best).map(t => t.id).toSorted());
  for (const p of [...pages, guest]) {
    await expect(p.locator('#final li')).toHaveCount(4);
    await expect(p.locator('#final li').first()).toContainText(`$${best}`);
  }
  await expect(byId[order[1]].getByRole('button', { name: 'Return to lobby' })).toHaveCount(byId[order[1]] === host ? 1 : 0);
  await host.getByRole('button', { name: 'Return to lobby' }).click();
  await expect(host.getByRole('button', { name: 'Start game' })).toBeEnabled();
});

test('one person on a phone can fill the table with bots and trade through a close', async ({ browser }) => {
  test.setTimeout(90_000);
  const { p } = await openRoom(browser, 'Solo Sam', PHONE);
  await expect(p.getByRole('button', { name: 'Start game' })).toBeDisabled();
  for (let i = 2; i <= 4; i++) {
    await p.getByRole('button', { name: 'Add a bot' }).tap();
    await expect(p.locator('.mc-player')).toHaveCount(i);
  }
  await p.getByRole('button', { name: 'Start game' }).tap();
  for (let day = 1; day <= 2; day++) {
    await expect(p.locator('#turn')).toHaveText('Your turn', { timeout: 30_000 });
    if ((await state(p)).game.day !== day) throw new Error('A day passed without the person playing');
    await p.getByRole('button', { name: 'End turn' }).tap();
    await expect(p.locator('#close-dialog')).toBeVisible({ timeout: 30_000 });
    await p.locator('#close-dialog').getByRole('button').tap();
  }
  expect((await state(p)).game.log.some(e => e.by.startsWith('bot_') && e.type === 'trade')).toBe(true);
  await p.getByRole('button', { name: 'End game' }).tap();
  await p.getByRole('button', { name: 'End the game' }).tap();
  await expect(p.getByRole('button', { name: 'Start game' })).toBeVisible();
});

test('a dropped player can be skipped and comes back; a second tab takes over; dead rooms say so', async ({ browser }) => {
  test.setTimeout(60_000);
  const { host, code, byId } = await fourPlayers(browser, 'Drop');
  let { game } = await state(host);
  if (byId[game.turnId] === host) {
    await host.getByRole('button', { name: 'End turn' }).click();
    await expect.poll(async () => (await state(host)).game.turnsDone).toBe(1);
    ({ game } = await state(host));
  }
  const gone = byId[game.turnId];
  await gone.context().setOffline(true);
  await gone.evaluate(() => { ws?.close(); });
  await expect(gone.locator('#status')).toContainText(/Offline|Disconnected/);
  await host.getByRole('button', { name: /^Skip / }).click();
  await expect(host.locator('#tape')).toContainText('was skipped');
  await gone.context().setOffline(false);
  await gone.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(gone.locator('#tape')).toContainText('You were skipped', { timeout: 15_000 });

  const second = await host.context().newPage();
  await second.goto(`${worker.origin}/marketcrash/#${code}`);
  await expect(second.locator('#market li')).toHaveCount(4);
  await expect(host.locator('#status')).toContainText('another tab');
  await expect(host.getByRole('button', { name: 'Reconnect' })).toBeVisible();

  const lost = await client(browser, 'Lost Lee', '/marketcrash/#ZZZZ');
  await expect(lost.locator('#status')).toContainText('Room not found');
});

for (const [width, height] of [[320, 640], [390, 844], [844, 390], [1366, 900]]) {
  test(`fits ${width}×${height} with controls big enough to tap`, async ({ browser }) => {
    const { p } = await openRoom(browser, `Fit ${width}`, { viewport: { width, height } });
    const fits = async () => expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await fits();
    for (let i = 2; i <= 6; i++) { await p.getByRole('button', { name: 'Add a bot' }).click(); await expect(p.locator('.mc-player')).toHaveCount(i); }
    await p.getByRole('button', { name: 'Start game' }).click();
    await expect(p.locator('#turn')).toHaveText('Your turn', { timeout: 30_000 });
    await fits();
    for (const box of await p.locator('.mc-step, #actions button, #place').evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()))) {
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.right).toBeLessThanOrEqual(width);
    }
    await p.getByRole('button', { name: 'Offer a deal' }).click();
    const dialog = await p.locator('#deal-dialog').boundingBox();
    expect(dialog.x).toBeGreaterThanOrEqual(0);
    expect(dialog.y + dialog.height).toBeLessThanOrEqual(height);
    await p.keyboard.press('Escape');
    await expect(p.locator('#deal-dialog')).toBeHidden();
  });
}
