// What Bridge's stats screen tells a visitor, on a real local Worker and D1: the group filter
// lists only the signed-in player's own groups, and no Telegram id is published.
const { test, expect } = require('@playwright/test');
const { startWorker } = require('./live-worker.cjs');
test.setTimeout(30000);

const CARD_CLUB = '-1001', OTHER_CLUB = '-1002';
const players = {};
let worker;

test.beforeAll(async () => {
  // Pinned inside Season 1, where a hand needs no season ledger row to count.
  worker = await startWorker(4221, { TEST_NOW_MS: String(Date.parse('2026-11-01T00:00:00+08:00')) });
  const run = (sql, ...binds) => worker.db.prepare(sql).bind(...binds).run();
  for (const name of ['Ana', 'Ben', 'Cat']) {
    players[name] = await (await fetch(`${worker.origin}/api/auth/dev`, { method: 'POST', body: JSON.stringify({ displayName: name }) })).json();
  }
  await run('INSERT INTO groups (group_id, group_name, created_at) VALUES (?, ?, 0), (?, ?, 0)', CARD_CLUB, 'Card Club', OTHER_CLUB, 'Other Club');
  // Ana has rated hands in Card Club, Ben in Other Club; Cat has none.
  for (const [name, group] of [['Ana', CARD_CLUB], ['Ben', OTHER_CLUB]]) {
    await run('UPDATE users SET games_played = 10, wins = 10 WHERE telegram_id = ?', players[name].telegramId);
    for (let hand = 1; hand <= 10; hand++) {
      await run("INSERT INTO game_records (game_id, group_id, played_at, telegram_id, role, won, bid_level, bid_suit, tricks_won, partner_telegram_id) VALUES (?, ?, 1, ?, 'bidder', 1, 1, '♠', 7, NULL)", `${name}-${hand}`, group, players[name].telegramId);
    }
  }
});
test.afterAll(async () => { await worker?.stop(); });

test('groups are listed only to players with rated hands in them, and stats carry no Telegram ids', async () => {
  const groups = async (token) => (await fetch(`${worker.origin}/api/groups`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })).json();
  expect(await groups()).toEqual([]);
  expect(await groups('not-a-token')).toEqual([]);
  expect(await groups(players.Cat.token)).toEqual([]);
  expect(await groups(players.Ana.token)).toEqual([{ groupId: CARD_CLUB, groupName: 'Card Club' }]);
  expect(await groups(players.Ben.token)).toEqual([{ groupId: OTHER_CLUB, groupName: 'Other Club' }]);

  for (const query of ['', `?groupId=${CARD_CLUB}`]) {
    const response = await fetch(`${worker.origin}/api/stats${query}`);
    const text = await response.text();
    expect(JSON.parse(text).map((row) => row.displayName).sort()).toEqual(query ? ['Ana'] : ['Ana', 'Ben']);
    for (const name of ['Ana', 'Ben']) expect(text).not.toContain(String(players[name].telegramId));
  }
});

test('a group filter works while signed in and does not outlive it', async ({ page }) => {
  await page.route('**/*', (route) => (new URL(route.request().url()).origin === worker.origin ? route.continue() : route.abort()));
  await page.goto(`${worker.origin}/bridge/`);
  await page.evaluate((token) => localStorage.setItem('authToken', token), players.Ana.token);
  await page.reload();
  const openStats = () => page.locator('#leaderboard-section').getByRole('button', { name: /Full stats/ }).click();
  const filter = page.locator('#stats-group-select'), table = page.locator('#stats-content');

  await openStats();
  await expect(filter.locator('option')).toHaveText(['🌐 Global', 'Card Club']);
  await expect(table).toContainText('Ben');
  await filter.selectOption({ label: 'Card Club' });
  await expect(table).not.toContainText('Ben');
  await expect(table).toContainText('Ana');

  await page.evaluate(() => showScreen('screen-home'));
  await page.locator('#btn-logout').click();
  await openStats();
  await expect(table).toContainText('Ben');
  await expect(filter).toBeHidden();
});
