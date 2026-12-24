// Bridge rooms linked to a Telegram group, end to end on a local Worker: the home button and
// lobby invite in a real browser, with every outbound Bot API call captured. Also proves the
// announcement is really delivered by workerd after the response has been returned.
const { test, expect } = require('@playwright/test');
const { Response: MfResponse } = require('miniflare');
const { startWorker } = require('./live-worker.cjs');
test.setTimeout(60000);

const GROUP = '-100888';
const sent = [];
const members = new Set();
let worker;

test.beforeAll(async () => {
  worker = await startWorker(4236, { TELEGRAM_BOT_TOKEN: 'test-token' }, {
    outboundService: async (request) => {
      const url = new URL(request.url);
      if (url.hostname !== 'api.telegram.org') return new MfResponse('blocked in tests', { status: 502 });
      const body = await request.json().catch(() => ({}));
      const method = url.pathname.split('/').pop();
      if (method === 'getChatMember') return MfResponse.json({ ok: true, result: { status: members.has(body.user_id) ? 'member' : 'left' } });
      sent.push({ method, body });
      return MfResponse.json({ ok: true, result: true });
    },
  });
});
test.afterAll(async () => { await worker?.stop(); });
test.beforeEach(() => { sent.length = 0; });

const posts = (text) => sent.filter((c) => c.method === 'sendMessage' && c.body.text.includes(text));
const post = (path, body, token) => fetch(`${worker.origin}${path}`, {
  method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body),
});

/** A signed-in player on Bridge's home screen who was last in the test group. */
async function home(page, name, member) {
  const auth = await (await post('/api/auth/dev', { displayName: name })).json();
  if (member) members.add(auth.telegramId);
  await page.route('**/*', (route) => (new URL(route.request().url()).origin === worker.origin ? route.continue() : route.abort()));
  await page.addInitScript(({ token, group }) => {
    localStorage.setItem('authToken', token);
    localStorage.setItem('lastGroup', JSON.stringify({ groupId: group, groupName: 'Card Club' }));
  }, { token: auth.token, group: GROUP });
  await page.goto(`${worker.origin}/bridge/`);
  await expect(page.locator('#btn-create-group')).toHaveText('Create game for Card Club');
  return auth;
}

test('a group member starts a game for the group and invites it from the lobby', async ({ page }) => {
  await home(page, 'Ana <3', true);
  await page.locator('#btn-create-group').click();
  await expect(page.locator('#screen-lobby')).toBeVisible();
  const code = await page.locator('#lobby-room-code').textContent();
  await expect.poll(() => posts('started a new game').length).toBe(1);
  expect(posts('started a new game')[0].body).toMatchObject({
    chat_id: GROUP, text: `🃏 <b>Ana &lt;3</b> started a new game!\nJoin → ${worker.origin}/bridge/#${code}`,
  });
  await expect.poll(() => posts('joined the lobby').map((c) => c.body.text)).toEqual([
    `👤 <b>Ana &lt;3</b> joined the lobby! (1/4)\nPlayers: Ana &lt;3\n🃏 Join → ${worker.origin}/bridge/#${code}`,
  ]);

  const invite = page.locator('#btn-send-tg');
  await invite.click();
  await expect(invite).toHaveText('Sent!');
  await expect.poll(() => posts('Join the game').length).toBe(1);
  await expect(invite).toHaveText('Card Club'); // usable again, but the group is not spammed
  await invite.click();
  await expect(page.getByText(/The group was just invited\. Please wait \d+s\./)).toBeVisible();
  await expect(invite).toBeEnabled();
  expect(posts('Join the game').length).toBe(1);
});

test('someone outside the group is told why, stays on the home screen and can still play', async ({ page }) => {
  await home(page, 'Olly Outsider', false);
  await page.locator('#btn-create-group').click();
  await expect(page.getByText('Only members of this Telegram group can create a game for it.')).toBeVisible();
  await expect(page.locator('#screen-lobby')).toBeHidden();
  await expect(page.locator('#btn-create-group')).toBeEnabled();
  await page.locator('#btn-create').click();
  await expect(page.locator('#screen-lobby')).toBeVisible();
  await expect(page.locator('#btn-send-tg')).toBeHidden();
  expect(sent).toEqual([]);
});

test('without a sign-in nothing is posted to a group', async () => {
  const linked = await post('/api/create', { groupId: GROUP, groupName: 'Card Club', sendInvite: true, fromName: 'Nobody' });
  expect(linked.status).toBe(401);
  const { roomCode } = await (await post('/api/create', {})).json();
  expect((await post('/api/send-group-invite', { room: roomCode })).status).toBe(401);
  expect(sent).toEqual([]);
});
