// Real local Worker, SlowLeakRoom Durable Object and browser WebSockets. Three dev-login players (one on a
// touch phone) and a signed-out watcher play real shifts. Deals are random and the room has no debug door,
// so a test that needs a certain hand has the host deal again until it comes up.
const { test, expect: base } = require('@playwright/test');
const { startWorker } = require('./live-worker.cjs');
const { shift, state: viewState } = require('./slowleak-fixture.cjs');
// Four browsers and a Worker share the machine with whatever else is running, so be patient, not flaky.
const expect = base.configure({ timeout: 15_000 });
test.describe.configure({ timeout: 180_000 });
let worker;
test.beforeAll(async () => { test.setTimeout(120_000); worker = await startWorker(4266); });
test.afterAll(async () => { test.setTimeout(120_000); await worker?.stop(); });

const open = [];
const soon = (read) => expect.poll(read, { timeout: 15_000 });
const state = (c) => c.page.evaluate(() => view);
const press = (c, locator) => (c.mobile ? locator.tap() : locator.click());
const square = (c, cell) => c.page.locator(`.sl-cell[data-cell="${cell}"]`);

/** A page in `context`, recording its errors and every raw frame the room sends it. */
async function tab(context, path, details = {}) {
  const page = await context.newPage();
  const c = { context, page, errors: [], frames: [], ...details };
  page.on('pageerror', (error) => c.errors.push(error.message));
  page.on('websocket', (socket) => socket.on('framereceived', ({ payload }) => c.frames.push(String(payload))));
  open.push(c);
  await page.goto(worker.origin + path);
  return c;
}
async function client(browser, name, path = '/slowleak/', mobile = false) {
  const context = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 900 } });
  await context.route('**/*', (route) => new URL(route.request().url()).origin === worker.origin ? route.continue() : route.abort());
  let account = null;
  if (name) {
    const { token, telegramId } = await fetch(`${worker.origin}/api/auth/dev`, { method: 'POST', body: JSON.stringify({ displayName: name }) }).then((r) => r.json());
    await context.addInitScript((t) => localStorage.setItem('authToken', t), token);
    account = `tg_${telegramId}`;
  }
  return tab(context, path, { name, mobile, account });
}

/**
 * What anyone was sent, in any raw frame of a running shift, that they must not know. A frame is judged by the account
 * its browser signed in with, never by who the frame says it is for. A player's role is the one laid open when the shift
 * ended; if it was called off, it is the one role they were told all along, and no more may claim it than there are saboteurs.
 */
function leaks(clients) {
  const sent = clients.flatMap(({ frames, name, account = null }) => frames.filter((raw) => raw !== 'pong')
    .map((raw) => ({ raw, account, who: name ?? 'The guest', ...JSON.parse(raw) })).filter(({ game }) => game));
  const shifts = new Map();
  for (const { account, game } of sent) {
    if (!shifts.has(game.id)) shifts.set(game.id, { told: new Map(), cast: null });
    const known = shifts.get(game.id);
    if (game.phase === 'finished') known.cast = new Map(game.members.map((m) => [m.id, m.role]));
    else if (account && game.me) known.told.set(account, new Set([...known.told.get(account) ?? [], game.me.role]));
  }
  const roleOf = (id, account) => {
    const { told, cast } = shifts.get(id), roles = told.get(account);
    return cast ? cast.get(account) : roles?.size === 1 ? [...roles][0] : null;
  };
  const crowded = [...shifts].filter(([id, { told }]) => [...told.keys()].filter((account) => roleOf(id, account) === 'saboteur').length
    > sent.find(({ game }) => game.id === id).game.saboteurs).map(() => 'Too many players were told they are the saboteur');
  return crowded.concat(sent.flatMap(({ raw, account, who, you, game }) => {
    if (game.phase !== 'playing') return [];
    const role = game.members.some((m) => m.id === account) ? roleOf(game.id, account) : null;
    const wrong = [
      (account ? you.id !== account : !you.id.startsWith('guest_')) && 'a view meant for someone else',
      game.me && game.me.role !== role && 'a private view that is not theirs',
    ];
    return (role === 'saboteur' ? wrong : [
      ...wrong,
      raw.includes('"cracked"') && 'a cracked pipe', raw.includes('"deck"') && 'the deck',
      (raw.includes('"saboteur"') || game.members.some((m) => m.role !== null)) && 'a role',
      (raw.includes('"spring":true') || game.wells.some((well) => well.spring !== null && !well.opened)) && 'the spring',
    ]).filter(Boolean).map((secret) => `${who} was sent ${secret}`);
  }));
}
test.afterEach(async () => {
  const clients = open.splice(0);
  await Promise.all(clients.map((c) => c.context.close()));
  expect(clients.flatMap((c) => c.errors)).toEqual([]);
  expect([...new Set(leaks(clients))]).toEqual([]);
});

test('the check on every frame knows who each one was sent to', () => {
  const game = shift({ players: 3, saboteurs: ['tg_2'], hand: ['tee', { kind: 'bend', cracked: true }] });
  const over = { ...structuredClone(game), phase: 'finished', winner: 'crew' };
  const frame = (viewer, of = game) => JSON.stringify(viewState(of, { viewer }));
  /** An honest shift, told to its three players and a guest, with some frames more. */
  const found = (extra = {}, ended = false) => leaks([['Crew', 'me'], ['Other', 'tg_1'], ['Saboteur', 'tg_2'], [null, null]].map(([name, account]) => ({
    name, account, frames: ['pong', frame(account ?? 'guest_1'), ...(extra[name ?? 'Guest'] ?? []), ...(ended ? [frame(account ?? 'guest_1', over)] : [])],
  })));
  /** Their own envelope, with somebody else's secrets inside. */
  const slipped = (viewer, from) => JSON.stringify({ ...JSON.parse(frame(from)), you: { id: viewer, removed: false } });
  for (const ended of [false, true]) {
    expect(found({}, ended)).toEqual([]);
    expect(found({ Guest: [frame('tg_2')] }, ended)).toContain('The guest was sent a view meant for someone else');
    expect(found({ Guest: [slipped('guest_1', 'tg_2')] }, ended)).toContain('The guest was sent a private view that is not theirs');
    expect(found({ Guest: [slipped('guest_1', 'me')] }, ended)).toContain('The guest was sent a private view that is not theirs');
    expect(found({ Crew: [slipped('me', 'tg_2')] }, ended)).toContain('Crew was sent a private view that is not theirs');
  }
  // A crew member told from the first frame to the last that they are the saboteur, in a shift that never ends.
  const lied = [['me', slipped('me', 'tg_2')], ['tg_2', frame('tg_2')]].map(([account, raw]) => ({ name: account, account, frames: [raw] }));
  expect(leaks(lied)).toEqual(['Too many players were told they are the saboteur']);
});

/** A lobby with three seated players, the host first, and a signed-out watcher unless told otherwise. */
async function table(browser, names, watched = true) {
  const host = await client(browser, names[0]);
  await host.page.locator('#btn-create').click();
  await soon(async () => (await state(host))?.players.length).toBe(1);
  const path = `/slowleak/#${(await state(host)).roomCode}`;
  const [second, third, guest] = await Promise.all([client(browser, names[1], path), client(browser, names[2], path, true), watched && client(browser, null, path, true)]);
  const players = [host, second, third], everyone = guest ? [...players, guest] : players;
  for (const c of everyone) await soon(async () => (await state(c))?.players.length).toBe(3);
  for (const c of players) c.id = (await state(c)).you.id;
  return { host, players, guest, everyone };
}

/** Start a shift, dealing again until `suits` accepts the hands. Returns who is who. */
async function deal(players, suits = () => true) {
  const [host] = players;
  for (let attempt = 0; attempt < 40; attempt++) {
    if ((await state(host)).game) {
      await host.page.evaluate(() => send('abandon'));
      await soon(async () => (await state(host)).game).toBeNull();
    }
    await host.page.evaluate(() => send('start'));
    await soon(async () => (await state(host)).game?.phase).toBe('playing');
    const { id } = (await state(host)).game;
    for (const c of players) {
      await soon(async () => (await state(c)).game?.id).toBe(id);
      const { me } = (await state(c)).game;
      Object.assign(c, { role: me.role, hand: me.hand });
    }
    const crew = players.filter((c) => c.role === 'crew'), [saboteur] = players.filter((c) => c.role === 'saboteur');
    expect(crew).toHaveLength(2);
    if (suits(crew, saboteur)) return { crew, saboteur };
  }
  throw new Error('No suitable deal in 40 shifts');
}
async function readRoleCards(players) {
  for (const c of players) {
    await expect(c.page.locator('#modal-role')).toBeVisible();
    await expect(c.page.locator('#role-title')).toContainText(c.role);
    await press(c, c.page.locator('#btn-role-ok'));
    await expect(c.page.locator('#modal-role')).toBeHidden();
  }
}

test('hub tile, new room, invite link, typed code, and a guest who can only watch until they sign in', async ({ browser }) => {
  const [host, visitor] = await Promise.all([client(browser, 'Ana Leak', '/'), client(browser, null)]);
  await host.page.getByRole('link', { name: /Play Slow Leak/ }).click();
  await expect(host.page).toHaveURL(`${worker.origin}/slowleak/`);

  // Signed out: the page offers a sign-in instead of a room, and the API refuses to make one.
  await expect(visitor.page.locator('#login-section')).toBeVisible();
  await expect(visitor.page.locator('#btn-create')).toBeHidden();
  for (const headers of [{}, { Authorization: 'Bearer forged' }]) {
    expect((await fetch(`${worker.origin}/api/slowleak/create`, { method: 'POST', headers })).status).toBe(401);
  }

  await host.page.locator('#btn-create').click();
  await soon(async () => (await state(host))?.players.length).toBe(1);
  const room = (await state(host)).roomCode;
  await expect(host.page.locator('#lobby-code')).toHaveText(room);
  await expect(host.page.locator('#lobby-wait')).toHaveText('You need 2 more players to start.');
  await expect(host.page.locator('#btn-start')).toBeDisabled();
  const invited = await client(browser, 'Ben Leak', `/slowleak/#${room}`);
  const typed = await client(browser, 'Cho Leak', '/slowleak/', true);
  await typed.page.locator('#input-code').pressSequentially(room.toLowerCase());
  await typed.page.locator('#btn-join').tap();
  const guest = await client(browser, null, `/slowleak/#${room}`, true);

  for (const c of [host, invited, typed, guest]) await expect(c.page.locator('#lobby-roster .sl-seat')).toHaveCount(3);
  await expect(host.page.locator('#lobby-roster')).toContainText('Cho Leak');
  await expect(host.page.locator('#lobby-roles')).toContainText('one of you is a saboteur');
  await expect(host.page.locator('#tb-watchers')).toHaveText('👁 1');
  await expect(host.page.locator('#btn-start')).toBeEnabled();
  await expect(invited.page.locator('#btn-start')).toBeHidden();
  await expect(invited.page.locator('#lobby-wait')).toHaveText('Waiting for Ana Leak to start.');

  await expect(guest.page.locator('#lobby-wait')).toContainText('Sign in with Telegram below to play');
  for (const id of ['#btn-start', '#btn-take-seat']) await expect(guest.page.locator(id)).toBeHidden();
  await guest.page.evaluate(() => send('join'));
  await expect(guest.page.locator('.sl-toast.error')).toHaveText('Sign in with Telegram to join.');
  expect((await state(host)).players).toHaveLength(3);

  // Signing in from the lobby keeps the invite: the guest lands in a seat in the same room.
  await guest.page.locator('#lobby-login #input-dev-name').fill('Dee Leak');
  await guest.page.locator('#lobby-login').getByRole('button', { name: 'Dev Login' }).tap();
  await expect(host.page.locator('#lobby-roster .sl-seat')).toHaveCount(4);
  await expect(guest.page.locator('#lobby-roster')).toContainText('Dee Leakyou');
  await expect(guest.page.locator('#login-section')).toBeHidden();
  await expect(host.page.locator('#tb-watchers')).toBeHidden();
  expect(await guest.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('pipes, bins and fingers reach every site, and only the saboteur is ever sent a crack', async ({ browser }) => {
  const { host, players, guest, everyone } = await table(browser, ['Eli Leak', 'Fay Leak', 'Gus Leak']);
  const turns = ({ kind }) => ['bend', 'tee', 'doubleBend'].includes(kind);
  const { crew: [layer, binner], saboteur } = await deal(players, ([first], traitor) => first.hand.some(turns) && traitor.hand.some((card) => card.cracked));
  await readRoleCards(players);
  await expect(guest.page.locator('#screen-game')).toHaveClass(/active/);
  await expect(guest.page.locator('#modal-role')).toBeHidden();
  await expect(guest.page.locator('.sl-card')).toHaveCount(0);
  await expect(saboteur.page.locator('.sl-card[aria-label*="cracked"]')).toHaveCount(saboteur.hand.filter((card) => card.cracked).length);

  // Anyone may point at any time. It must not spoil the turn someone is in the middle of.
  const { revision, game: { turnId } } = await state(host);
  await press(layer, layer.page.locator('#crew').getByRole('button', { name: new RegExp(`^${saboteur.name}`) }));
  await press(layer, layer.page.locator('#btn-point'));
  await expect(layer.page.locator('#modal-member')).toBeHidden();
  for (const c of everyone) {
    await expect(c.page.locator('#crew').getByRole('button', { name: new RegExp(`${saboteur.name}.*1 player pointing at ${c === saboteur ? 'you' : 'them'}`) })).toBeVisible();
    expect((await state(c)).revision).toBe(revision);
  }

  // Nobody can act for someone else, whatever their page sends.
  const idle = players.find((c) => c.id !== turnId);
  for (const [c, refusal] of [[idle, 'It is not your turn.'], [guest, 'You must be seated to play.']]) {
    for (const id of ['#btn-play', '#btn-bin']) await expect(c.page.locator(id)).toBeHidden();
    await c.page.evaluate(() => send('bin', { cards: [view.game.me?.hand[0].id ?? 0] }));
    await expect(c.page.locator('.sl-toast.error')).toHaveText(refusal);
  }
  expect((await state(host)).revision).toBe(revision);

  // One turn each, in whatever order the table drew.
  for (let turn = 0; turn < 3; turn++) {
    const { game } = await state(host);
    const actor = players.find((c) => c.id === game.turnId);
    await expect(actor.page.locator('#turn-text')).toHaveText('Your turn');
    const { hand } = (await state(actor)).game.me;
    const others = everyone.filter((c) => c !== actor);
    if (actor === binner) {
      await press(actor, actor.page.locator('#btn-bin'));
      for (const index of [0, 1]) await press(actor, actor.page.locator('.sl-card').nth(index));
      await expect(actor.page.locator('#btn-play')).toHaveText('Bin 2 cards');
      await press(actor, actor.page.locator('#btn-play'));
      for (const c of others) await expect(c.page.locator('#last-text')).toHaveText(`${actor.name} binned two cards.`);
      const after = (await state(actor)).game;
      expect(after.me.hand.map((card) => card.id).slice(0, 3)).toEqual(hand.slice(2).map((card) => card.id));
      expect(after.me.hand).toHaveLength(5);
      expect(after.tank).toBe(game.tank - 2);
    } else {
      // Touching only the pump, nothing can burst: water has nowhere to go past this pipe, or past anyone else's.
      const card = hand.find(actor === saboteur ? (held) => held.cracked : turns);
      const beside = (cell) => [game.pump - 1, game.pump + 1, game.pump + 7].includes(cell) && [cell - 1, cell + 1, cell + 7].every((next) => !game.board[next]);
      const { cell, turns: ways } = card.spots.find((spot) => beside(spot.cell));
      await press(actor, actor.page.locator('.sl-card').nth(hand.indexOf(card)));
      await expect(square(actor, cell)).toHaveAttribute('aria-label', /fits here$/);
      await press(actor, square(actor, cell));
      const first = await actor.page.evaluate(() => pick.turn);
      if (actor === layer) expect(ways.length).toBeGreaterThan(1);
      if (ways.length > 1) {
        await press(actor, actor.page.locator('#btn-turn'));
        expect(await actor.page.evaluate(() => pick.turn)).not.toBe(first);
      }
      const chosen = await actor.page.evaluate(() => pick.turn);
      await expect(actor.page.locator('#btn-play')).toHaveText(`Lay at ${'ABCDEFG'[cell % 7]}${Math.floor(cell / 7) + 1}`);
      await press(actor, actor.page.locator('#btn-play'));
      // The saboteur can also tell when an honest player lays a cracked pipe. That player, and everyone else, cannot.
      for (const c of everyone) {
        const label = `laid by ${c === actor ? 'you' : actor.name}, holds water, joins `;
        await expect(square(c, cell)).toHaveAttribute('aria-label', new RegExp(c === saboteur ? label : `${label}[a-z, ]+$`));
        const { cracked, ...pipe } = (await state(c)).game.board[cell];
        expect(pipe).toEqual({ kind: card.kind, turn: chosen, by: actor.id });
        if (c !== saboteur) expect(cracked).toBeUndefined();
        else if (actor === saboteur) await expect(square(c, cell)).toHaveAttribute('aria-label', /Cracked, but it hasn’t burst yet$/);
      }
    }
    const seat = game.members.findIndex((m) => m.id === actor.id);
    for (const c of everyone) await soon(async () => (await state(c)).game.turnId).toBe(game.members[(seat + 1) % 3].id);
    await expect(actor.page.locator('#btn-bin')).toBeHidden();
  }
  await expect(host.page.locator('#log li')).toHaveCount(4);

  // The check after each test is only worth something if there were frames to read.
  const running = (c) => c.frames.filter((raw) => raw.includes('"phase":"playing"')).length;
  for (const c of [layer, binner, guest]) expect(running(c)).toBeGreaterThan(3);
  expect(saboteur.frames.some((raw) => raw.includes('"cracked":true'))).toBe(true);
});

test('a reload keeps the seat without dealing the role card again, and a second tab can take over and be taken back', async ({ browser }) => {
  const { host, players } = await table(browser, ['Hal Leak', 'Ivy Leak', 'Jo Leak'], false);
  await deal(players);
  await readRoleCards(players);
  for (const c of [host, players[2]]) {
    const before = await state(c);
    await c.page.reload();
    await expect(c.page.locator('.sl-card')).toHaveCount(5);
    await expect(c.page.locator('#btn-role')).toContainText(c.role, { ignoreCase: true });
    await expect(c.page.locator('#modal-role')).toBeHidden();
    const after = await state(c);
    expect(after.game.id).toBe(before.game.id);
    expect(after.game.me.hand).toEqual(before.game.me.hand);
    expect(after.hostId).toBe(host.id);
    expect(after.players).toEqual(before.players);
  }

  const second = await tab(host.context, `/slowleak/#${(await state(host)).roomCode}`, { name: host.name, account: host.account });
  await expect(second.page.locator('#modal-role')).toBeVisible();
  await expect(host.page.locator('#overlay-reconnect')).toBeVisible();
  await expect(host.page.locator('#reconnect-message')).toContainText('open in another tab');
  await host.page.getByRole('button', { name: 'Use this tab' }).click();
  await expect(host.page.locator('#overlay-reconnect')).toBeHidden();
  await expect(second.page.locator('#overlay-reconnect')).toBeVisible();
  await soon(() => host.page.evaluate(() => connected())).toBe(true);
  await expect(host.page.locator('#modal-role')).toBeHidden();
  await soon(async () => (await state(players[1])).players.map((p) => p.connected)).toEqual([true, true, true]);
  await second.page.locator('#btn-reconnect-home').click();
  await expect(second.page.locator('#screen-home')).toBeVisible();
  await expect(second.page.locator('#btn-create')).toBeVisible();
});

test('a whole shift ends with every role in the open, and its points outlast a next shift that is ended early', async ({ browser }) => {
  const { host, players, guest, everyone } = await table(browser, ['Kit Leak', 'Lou Leak', 'Max Leak']);
  await host.page.locator('#btn-start').click();
  for (const c of players) {
    await soon(async () => (await state(c)).game?.phase).toBe('playing');
    c.role = (await state(c)).game.me.role;
  }
  await readRoleCards(players);
  const crew = players.filter((c) => c.role === 'crew'), saboteur = players.find((c) => c.role === 'saboteur');
  await crew[0].page.evaluate((target) => send('point', { target }), saboteur.id);
  await soon(async () => (await state(host)).game.members.find((m) => m.id === crew[0].id).pointing).toBe(saboteur.id);

  // Each page plays its own turns: the pipe that gets furthest down, else a useful tool, else two cards in the bin.
  for (const c of players) await c.page.evaluate(() => {
    const timer = setInterval(() => {
      if (view.game?.phase !== 'playing') { clearInterval(timer); return; }
      if (!pending && !document.getElementById('modal-peek').classList.contains('hidden')) { document.getElementById('btn-say-bad').click(); return; }
      if (!canAct()) return;
      const { board, members, me: { hand } } = view.game;
      const lays = members.find((m) => m.id === view.you.id).locked ? [] : hand.flatMap((card) => (card.spots ?? []).map(({ cell, turns }) => ({ card: card.id, cell, turn: turns[0] })));
      const uses = hand.flatMap((card) => (card.targets ?? []).filter((target) => card.kind !== 'wrench' || board[target].burst).map((target) => ({ card: card.id, target, mode: 'fix' })));
      if (lays.length) send('lay', lays.reduce((best, lay) => (lay.cell > best.cell ? lay : best)));
      else if (uses.length) send('use', uses[0]);
      else send('bin', { cards: hand.slice(0, 2).map((card) => card.id) });
    }, 10);
  });
  for (const c of everyone) await expect(c.page.locator('#modal-over')).toBeVisible({ timeout: 60_000 });

  const over = await state(host);
  const crewWon = over.game.winner === 'crew';
  const earned = Object.fromEntries(players.map((c) => [c.id, c === saboteur ? (crewWon ? 0 : 3) : (crewWon ? 2 : 0) + (c === crew[0] ? 1 : 0)]));
  const points = (view) => Object.fromEntries(view.players.map((p) => [p.id, p.points]));
  for (const c of everyone) {
    const { game, ...rest } = await state(c);
    expect(Object.fromEntries(game.members.map((m) => [m.id, m.role]))).toEqual(Object.fromEntries(players.map((p) => [p.id, p.role])));
    expect(game.wells.filter((well) => well.spring)).toHaveLength(1);
    expect(points(rest)).toEqual(earned);
    await expect(c.page.locator('#over-title')).toContainText(crewWon ? 'crew struck water' : 'tank ran dry');
    for (const p of players) {
      const row = c.page.locator('#over-results .sl-result').filter({ has: c.page.getByText(new RegExp(`^${p.name}( \\(you\\))?$`)) });
      await expect(row).toContainText(p.role, { ignoreCase: true });
      await expect(row).toContainText(`+${earned[p.id]}`);
    }
  }
  await expect(players[1].page.locator('#btn-again')).toBeHidden();
  await expect(players[1].page.locator('#over-wait')).toHaveText('Waiting for Kit Leak to start the next shift.');

  await host.page.locator('#btn-again').click();
  for (const c of everyone) {
    await soon(async () => (await state(c)).game?.id).not.toBe(over.game.id);
    await expect(c.page.locator('#modal-over')).toBeHidden();
    const next = await state(c);
    expect(next).toMatchObject({ shift: 2, game: { phase: 'playing', winner: null } });
    expect(next.game.board.every((pipe) => pipe === null)).toBe(true);
    expect(points(next)).toEqual(earned);
  }
  for (const c of players) c.role = (await state(c)).game.me.role;
  await readRoleCards(players);

  // Only the host can call it off, after a second thought. Nobody gains or loses a point.
  await expect(players[1].page.locator('#btn-abandon')).toBeHidden();
  await expect(guest.page.locator('#btn-abandon')).toBeHidden();
  await host.page.locator('#btn-abandon').click();
  await host.page.locator('#confirm-cancel').click();
  expect((await state(host)).game.phase).toBe('playing');
  await host.page.locator('#btn-abandon').click();
  await host.page.locator('#confirm-ok').click();
  for (const c of everyone) {
    await expect(c.page.locator('#screen-lobby')).toHaveClass(/active/);
    expect(points(await state(c))).toEqual(earned);
    for (const p of players) await expect(c.page.locator('#lobby-roster .sl-seat').filter({ hasText: p.name })).toContainText(earned[p.id] === 1 ? '1 point' : `${earned[p.id]} points`);
  }
});
