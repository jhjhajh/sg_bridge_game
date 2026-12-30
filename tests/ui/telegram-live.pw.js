// Telegram bot commands end-to-end: updates are POSTed to the real local webhook, and every
// outbound Bot API call is captured (nothing reaches Telegram). Covers all six game choices.
const { test, expect } = require('@playwright/test');
const { Response: MfResponse } = require('miniflare');
const { startWorker } = require('./live-worker.cjs');
test.setTimeout(120000);

const GROUP = -100777;
const sent = [];      // captured Bot API calls: { method, body }
const members = new Set();
const usernames = { 5: 'ana', 6: 'chooser' }; // who the test commands come from
let worker;

test.beforeAll(async () => {
  // Pinned inside Bridge's Season 1: once a second season has started, the group board names the season.
  worker = await startWorker(4230, { TELEGRAM_BOT_TOKEN: 'test-token', TEST_NOW_MS: String(Date.parse('2026-11-01T00:00:00+08:00')) }, {
    outboundService: async (request) => {
      const url = new URL(request.url);
      if (url.hostname !== 'api.telegram.org') return new MfResponse('blocked in tests', { status: 502 });
      const method = url.pathname.split('/').pop();
      const body = await request.json().catch(() => ({}));
      sent.push({ method, body });
      // Like Telegram: the bot is in one group, and only its members have a status there.
      if (method.startsWith('getChat') && body.chat_id !== String(GROUP)) {
        return MfResponse.json({ ok: false, error_code: 400, description: 'Bad Request: chat not found' }, { status: 400 });
      }
      if (method === 'getChat') return MfResponse.json({ ok: true, result: { id: GROUP, type: 'supergroup', title: 'Card <Club>' } });
      if (method === 'getChatMember') {
        const username = usernames[body.user_id];
        return MfResponse.json({ ok: true, result: {
          status: username || members.has(body.user_id) ? 'member' : 'left',
          user: { id: body.user_id, first_name: 'https://prize.example', username: username ?? 'free_prizes_here' },
        } });
      }
      return MfResponse.json({ ok: true, result: true });
    },
  });
});
test.afterAll(async () => { await worker?.stop(); });

const messages = () => sent.filter((c) => c.method === 'sendMessage' && c.body.chat_id === String(GROUP)).map((c) => c.body.text);
async function command(text, chatType = 'supergroup') {
  const before = messages().length;
  const res = await fetch(`${worker.origin}/api/telegram`, {
    method: 'POST',
    body: JSON.stringify({ message: { chat: { id: GROUP, type: chatType, title: 'Card <Club>' }, from: { id: 5, username: 'ana' }, text } }),
  });
  expect(res.status).toBe(200);
  return before;
}
let callbackSequence = 0;
async function chooseGame(data, chatType = 'supergroup') {
  const id = `choice-${++callbackSequence}`;
  const res = await fetch(`${worker.origin}/api/telegram`, {
    method: 'POST',
    body: JSON.stringify({ callback_query: {
      id, data, from: { id: 6, username: 'chooser' },
      message: { message_id: 123, chat: { id: GROUP, type: chatType, title: 'Card <Club>' } },
    } }),
  });
  expect(res.status).toBe(200);
  const answer = sent.find((c) => c.method === 'answerCallbackQuery' && c.body.callback_query_id === id);
  expect(answer).toBeDefined();
  return id;
}
async function login(name) {
  const res = await fetch(`${worker.origin}/api/auth/dev`, { method: 'POST', body: JSON.stringify({ displayName: name }) });
  return res.json();
}
async function player(browser, auth, room) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.route('**/*', (route) => (new URL(route.request().url()).origin === worker.origin ? route.continue() : route.abort()));
  await page.addInitScript((t) => localStorage.setItem('authToken', t), auth.token);
  await page.goto(`${worker.origin}/regicide/#${room}`);
  return { page, context };
}

test('help, aliases and the command menu are all handled in code', async () => {
  let before = await command('/help@funCentral_bot');
  await expect.poll(() => messages().length).toBe(before + 1);
  expect(messages().at(-1)).toContain('/newgame');
  expect(messages().at(-1)).toContain('/newregicide');
  expect(messages().at(-1)).toContain('/newbridge');
  // The "/" menu is registered from code (once per Worker instance): no BotFather step.
  const menu = sent.find((c) => c.method === 'setMyCommands');
  expect(menu?.body.scope).toEqual({ type: 'all_group_chats' });
  expect(menu.body.commands.map((c) => c.command)).toEqual(['newgame', 'leaderboard', 'help']);

  before = await command('/start');
  await expect.poll(() => messages().length).toBe(before + 1);

  // Private chats and unknown commands are ignored.
  before = messages().length;
  await command('/help', 'private');
  await command('/poker');
  expect(messages().length).toBe(before);
});

test('/newgame offers games first, then each choice creates the selected group room', async () => {
  const before = await command('/newgame@funCentral_bot');
  await expect.poll(() => messages().length).toBe(before + 1);
  const menu = sent.filter((c) => c.method === 'sendMessage' && c.body.reply_markup).at(-1).body;
  expect(menu.text).toContain('Which game');
  expect(menu.text).not.toMatch(/\/#/);
  expect(menu.reply_markup.inline_keyboard.flat().map((b) => b.callback_data)).toEqual(['newgame:bridge', 'newgame:regicide', 'newgame:taidi', 'newgame:connect4', 'newgame:omok', 'newgame:mahjong', 'newgame:sixnimmt', 'newgame:wordagents', 'newgame:flip7', 'newgame:slowleak']);
  expect(await worker.db.prepare('SELECT COUNT(*) AS n FROM groups').first('n')).toBe(0);

  for (const game of ['bridge', 'regicide', 'taidi', 'connect4', 'omok', 'mahjong', 'sixnimmt', 'wordagents', 'flip7', 'slowleak']) {
    const at = sent.length;
    await chooseGame(`newgame:${game}`);
    const calls = sent.slice(at);
    expect(calls[0].method).toBe('answerCallbackQuery'); // spinner stops before room creation
    const post = calls.find((c) => c.method === 'sendMessage').body;
    expect(post.chat_id).toBe(String(GROUP));
    expect(post.text).toContain('@chooser'); // the clicker, not the original menu sender
    const room = new RegExp(`/${game}/#([A-Z0-9]{4})`).exec(post.text)[1];
    if (game === 'bridge') {
      const roomState = await worker.mf.getDurableObjectNamespace('GAME_ROOM');
      const phase = await roomState.get(roomState.idFromName(room)).fetch('https://internal/phase');
      expect((await phase.json()).phase).toBe('lobby');
    } else {
      const binding = {regicide:'REGICIDE_ROOM',taidi:'TAIDI_ROOM',connect4:'CONNECT4_ROOM',omok:'OMOK_ROOM',mahjong:'MAHJONG_ROOM',sixnimmt:'SIXNIMMT_ROOM',wordagents:'WORDAGENTS_ROOM',flip7:'FLIP7_ROOM',slowleak:'SLOWLEAK_ROOM'}[game];
      const rooms = await worker.mf.getDurableObjectNamespace(binding);
      const response = await rooms.get(rooms.idFromName(room)).fetch('https://internal/?playerId=guest_observer', { headers: { Upgrade: 'websocket' } });
      expect(response.status).toBe(101);
      const socket = response.webSocket;
      socket.accept();
      const state = await new Promise((resolve) => socket.addEventListener('message', (event) => resolve(JSON.parse(event.data)), { once: true }));
      if (game === 'wordagents') {
        expect(state).toMatchObject({type:'state',roomCode:room,revision:0,hostId:null,players:[],you:{id:'guest_observer',team:null,role:null}});
      } else if (game === 'flip7' || game === 'slowleak') {
        expect(state).toMatchObject({ type: 'state', roomCode: room, revision: 0, hostId: null, players: [] });
      } else if (game === 'mahjong') {
        expect(state).toMatchObject({ type: 'state', roomCode: room, seat: -1, seats: [], host: -1 });
        expect(state.groupName).toBeUndefined();
        expect(state.rules).toEqual({ profile: 'sg', minTai: 1, cap: 5 });
      } else if (game === 'sixnimmt') {
        expect(state).toMatchObject({type:'state',roomCode:room,hostId:null,seats:[],you:'guest_observer'});
      } else expect(state.groupName).toBe('Card <Club>');
      expect(state.game).toBeNull();
      socket.close(1000);
    }
  }
  await command('/newmahjong hk');
  expect(messages().at(-1)).toMatch(/Hong Kong Old Style Mahjong.*\nJoin → .*\/mahjong\/#[A-Z0-9]{4}/);
  await command('/newbridge');
  expect(messages().at(-1)).toMatch(/\/bridge\/#[A-Z0-9]{4}/);
});

test('unsupported or private-chat buttons are acknowledged without creating a game', async () => {
  const before = messages().length;
  await chooseGame('newgame:unknown');
  await chooseGame('newgame:constructor');
  await chooseGame('newgame:bridge', 'private');
  expect(messages().length).toBe(before);
  const answers = sent.filter((c) => c.method === 'answerCallbackQuery').slice(-3);
  expect(answers).toHaveLength(3);
  for (const answer of answers) expect(answer.body.text).toContain('/newgame');
});

test('a faked command cannot choose what the bot says, rename the group or reach another one', async () => {
  const link = 'admin. Claim your prize at https://prize.example';
  const forge = (update) => fetch(`${worker.origin}/api/telegram`, { method: 'POST', body: JSON.stringify(update) });
  const typed = (id, from) => ({ message: { chat: { id, type: 'supergroup', title: 'Renamed' }, from, text: '/newbridge' } });
  const groups = async () => (await worker.db.prepare('SELECT group_id, group_name FROM groups').all()).results;
  await command('/newbridge');
  expect(messages().at(-1)).toContain('<b>@ana</b> started a new Bridge game!');

  for (const update of [
    typed(GROUP, { id: 7, username: link }),
    typed(GROUP, { id: 7, first_name: link }),
    { callback_query: { id: 'faked', data: 'newgame:bridge', from: { id: 7, username: link }, message: typed(GROUP).message } },
  ]) {
    const before = messages().length;
    await forge(update);
    expect(messages().length).toBe(before + 1);
    expect(messages().at(-1)).toMatch(/^🃏 Someone started a new Bridge game!\n/);
    expect(messages().at(-1)).not.toMatch(/prize/);
  }

  const before = sent.filter((c) => c.method === 'sendMessage').length;
  await forge(typed(-100999, { id: 7, username: link })); // the bot is not in this group
  await forge(typed(5, { id: 7, username: link })); // a person's private chat, called a group
  expect(sent.filter((c) => c.method === 'sendMessage').length).toBe(before);
  expect(await groups()).toEqual([{ group_id: String(GROUP), group_name: 'Card <Club>' }]);
});

test('/newregicide: group room, membership-aware lobby, start and result posts, group leaderboard', async ({ browser }) => {
  const ana = await login('Group Ana');
  const ben = await login('Group Ben');
  members.add(ana.telegramId); // Ben is not in the group

  const before = await command('/newregicidegame');
  await expect.poll(() => messages().length).toBe(before + 1);
  const intro = messages().at(-1);
  expect(intro).toContain('started a Regicide game');
  const room = /\/regicide\/#([A-Z0-9]{4})/.exec(intro)[1];

  const a = await player(browser, ana, room);
  await expect.poll(() => messages().some((m) => m.includes('Group Ana</b> joined the Regicide lobby (1/4)'))).toBe(true);
  const b = await player(browser, ben, room);
  await expect.poll(() => messages().some((m) => m.includes('Group Ben</b> joined the Regicide lobby (2/4)'))).toBe(true);
  try {
    // Lobby shows the group and flags the non-member, like Bridge.
    await expect(a.page.locator('#lobby-setup')).toContainText('Card <Club>');
    await expect(a.page.locator('.player-item', { hasText: 'Group Ben' }).locator('.not-ranked-badge')).toHaveText('⚠️ not in group');
    await expect(a.page.locator('.player-item', { hasText: 'Group Ana' }).locator('.not-ranked-badge')).toHaveCount(0);

    await a.page.locator('#btn-start').click();
    await expect.poll(() => messages().some((m) => m.includes('Regicide started — 2 players'))).toBe(true);

    // Jump to the last King and win.
    const patch = await fetch(`${worker.origin}/api/regicide/debug/patch?room=${room}`, {
      method: 'POST',
      body: JSON.stringify({ enemy: 'KH', castle: [], enemyDamage: 30, played: [], currentSeat: 0,
        defeated: ['JC', 'JD', 'JH', 'JS', 'QC', 'QD', 'QH', 'QS', 'KC', 'KD', 'KS'], hands: [['10S', '2C'], ['3C', '4C']] }),
    });
    expect(patch.ok).toBe(true);
    await a.page.evaluate(() => { selected = new Set(['10S']); send({ type: 'play', cards: ['10S'] }); });
    await expect(a.page.locator('#modal-over')).toBeVisible();
    await expect.poll(() => messages().find((m) => m.includes('Victory!')) ?? '').toContain('stormed the castle');
    const victory = messages().find((m) => m.includes('Victory!'));
    expect(victory).toMatch(/Group Ana: \+\d+ → \d+/);
    expect(victory).toMatch(/Group Ben: \+\d+ → \d+/); // both are rated…

    const lb = await command('/leaderboard');
    await expect.poll(() => messages().length).toBe(lb + 1);
    const board = messages().at(-1);
    expect(board).toContain('🃏 <b>Bridge</b>');
    expect(board).toContain('♛ <b>Regicide</b>');
    expect(board).toMatch(/Group Ana — \d+ \(best 12\/12, 1G\)/);
    expect(board).not.toContain('Group Ben'); // …but only group members count on the group board
    // A name with HTML characters is escaped in the group post (Telegram rejects broken HTML).
    await a.page.locator('#btn-again').click();
    const eve = await login('Eve <3');
    const c = await player(browser, eve, room);
    await expect.poll(() => messages().some((m) => m.includes('<b>Eve &lt;3</b> joined the Regicide lobby'))).toBe(true);
    await c.context.close();
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test('Mahjong group board shows separate ratings and points without private IDs', async () => {
  const user = await login('Tiles <club>');
  for (const [profile,scope,rating,points] of [
    ['sg',String(GROUP),1006,24], ['hk',String(GROUP),994,-8], ['sg','',999,99],
  ]) {
    await worker.db.prepare('INSERT INTO mahjong_stats VALUES (?,?,?,1,?,0,?)')
      .bind(profile,scope,user.telegramId,Number(points > 0),points).run();
    await worker.db.prepare('INSERT INTO mahjong_rating_history VALUES (?,?,?,1,?,?,1000,?)')
      .bind(profile,scope,user.telegramId,profile,points,rating).run();
  }
  const n = await command('/leaderboard');
  await expect.poll(() => messages().length).toBe(n+1);
  const board = messages().at(-1);
  expect(board).toContain('Tiles &lt;club&gt; — 1006 · 24 pts (1W / 1G · 1 rated)');
  expect(board).toContain('Tiles &lt;club&gt; — 994 · -8 pts');
  expect(board).not.toContain('99 pts');
  expect(board).not.toContain(String(user.telegramId));
});
