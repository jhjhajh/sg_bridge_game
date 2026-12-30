// Browser UI fixtures only: a fake socket feeds views projected by the real rules engine. The live Worker and room
// are covered by tests/ui/slowleak-live.pw.js and the Vitest room tests. Nothing here looks at how the artwork is made.
const { test, expect } = require('@playwright/test');
const { engine, open, push, seat, sent, shift, site, state } = require('./slowleak-fixture.cjs');

// The pump feeds E1 and D2, so a pipe can go on at C1 (cell 2), F1 (5) and D3 (17).
const SITE = { 4: ['straight', 1, 1], 10: ['straight', 0, 2] };
const HAND = ['tee', 'bend', 'straight', 'wrench', 'rod']; // dealt as cards 900 to 904
const table = (options = {}) => site(shift({ hand: HAND, ...options }), SITE);
/** Put a known card in another player's hand and return its id. */
const give = (game, member, kind) => { game.members[member].hand[0] = { id: 800 + member, kind }; return 800 + member; };

const held = (page, name) => page.locator('#hand').getByRole('button', { name: new RegExp(`^${name}(,|$)`) });
const cell = (page, index) => page.locator(`.sl-cell[data-cell="${index}"]`);
const member = (page, index) => page.locator('.sl-member').nth(index);
const fits = (page) => page.locator('#board').getByRole('button', { name: /fits here$/ });
const placed = (page) => page.locator('#board').getByRole('button', { name: /is placed here, joins/ });
const cellsOf = (locator) => locator.evaluateAll((nodes) => nodes.map((node) => Number(node.dataset.cell)));
const aimedAt = (page) => page.locator('.sl-member').evaluateAll((nodes) => nodes.flatMap((node, i) => (node.classList.contains('aim') ? [i] : [])));
const drop = (page, code) => page.evaluate((c) => window.socketNow.close(c), code);
const joins = (page) => page.evaluate(() => window.sent.filter((message) => message.type === 'join').length);
const guard = { gameId: 'shift-1', revision: 1 };
/** Pixels that two paintings of the same thing may differ by. A crack or a wrong card is hundreds. */
const NOISE = 40;

/**
 * The page as drawn once its artwork is in and still, with nothing hovered or focused. Use reduced motion, and one
 * paused clock wherever water is in the picture: its glints are painted where the clock says.
 * Words are left out: they are compared as text, and their smoothing changes between repaints.
 */
async function picture(page, part = page) {
  await page.waitForLoadState('networkidle');
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.activeElement.blur());
  const style = await page.addStyleTag({ content: '* { color: transparent !important; text-shadow: none !important; }' });
  const take = async () => (await part.screenshot({ animations: 'disabled' })).toString('base64');
  let shot = await take();
  for (let tries = 0, again; tries < 10 && (again = await take()) !== shot; tries++) shot = again;
  await style.evaluate((node) => node.remove());
  return shot;
}
/** Whatever sticks out past the sides of the screen, by id or class, and how far the page would scroll sideways. */
const spill = (page) => page.evaluate(() => ({
  outside: [...document.querySelectorAll('.top-bar button, .screen.active :is(button, section, ol, p, h2, b)')].filter((node) => {
    const { left, right } = node.getBoundingClientRect();
    return node.getClientRects().length && getComputedStyle(node).clip === 'auto' && (left < -0.5 || right > innerWidth + 0.5);
  }).map((node) => node.id || node.className || node.tagName),
  sideways: Math.max(0, document.documentElement.scrollWidth - innerWidth, document.body.scrollWidth - innerWidth),
}));
/** How many pixels differ by enough to see, in the whole picture or one box of it. */
const difference = (page, a, b, area = null) => page.evaluate(async ({ shots, area }) => {
  const [one, two] = await Promise.all(shots.map(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d');
    canvas.drawImage(image, 0, 0);
    const { x, y, width, height } = area ?? { x: 0, y: 0, width: image.width, height: image.height };
    return canvas.getImageData(Math.round(x), Math.round(y), Math.round(width), Math.round(height)).data;
  }));
  if (one.length !== two.length) return Infinity;
  let count = 0;
  for (let i = 0; i < one.length; i += 4) if ([0, 1, 2].some((channel) => Math.abs(one[i + channel] - two[i + channel]) > 48)) count++;
  return count;
}, { shots: [a, b], area });

let pageErrors = [];
test.beforeEach(({ context }) => { pageErrors = []; context.on('weberror', (event) => pageErrors.push(event.error().message)); });
test.afterEach(() => { expect(pageErrors).toEqual([]); });

// ---------- Laying pipe ----------
test('a pipe is placed, turned three ways and laid with one message a press', async ({ page }) => {
  const game = table(), lay = page.locator('#btn-play'), bin = page.locator('#btn-bin');
  await open(page, state(game));
  const tee = held(page, 'T-pipe');
  await expect(tee).toHaveAccessibleName('T-pipe, fits 3 squares');
  await expect(fits(page)).toHaveCount(0);
  await expect(lay).toBeHidden();
  await tee.click();
  await expect(tee).toHaveAttribute('aria-pressed', 'true');
  expect(await cellsOf(fits(page))).toEqual([2, 5, 17]);

  await cell(page, 17).click();
  await expect(cell(page, 17)).toHaveAccessibleName(/^D3, bare ground, your T-pipe is placed here, joins (up|right|down|left).* and (up|right|down|left)$/);
  await expect(lay).toHaveText('Lay at D3');
  const legal = engine.gameView(game, 'me').me.hand[0].spots.find((spot) => spot.cell === 17).turns;
  const turning = [null, () => cell(page, 17).click(), () => page.locator('#btn-turn').click(), () => cell(page, 17).press('r')];
  for (const [i, turn] of turning.entries()) {
    await turn?.();
    await lay.evaluate((button) => { button.click(); button.click(); });
    await expect(lay).toBeDisabled();
    await expect(bin).toBeDisabled();
    expect(await sent(page)).toHaveLength(i + 1);
    // The room answers a refused move with the reason, then the state as it stands. The plan is still there to correct.
    await push(page, { type: 'error', message: `Refused ${i}.` });
    await push(page, state(game));
    await expect(page.locator('#toasts')).toContainText(`Refused ${i}.`);
    await expect(lay).toBeEnabled();
    await expect(bin).toBeEnabled();
  }
  expect(await sent(page)).toEqual([0, 1, 2, 3].map((i) => ({ type: 'lay', card: 900, cell: 17, turn: legal[i % legal.length], ...guard })));

  await push(page, state(engine.applyMove(game, 'me', { type: 'lay', card: 900, cell: 17, turn: 0 }), { revision: 2 }));
  await expect(page.locator('#turn-text')).toHaveText('Mei Ling’s turn');
  await expect(cell(page, 17)).toHaveAccessibleName(/^D3, T-pipe laid by you, holds water, joins .* and /);
  await expect(lay).toBeHidden();
  await expect(fits(page)).toHaveCount(0);
});

test('a reply that never comes reconnects instead of leaving the buttons locked', async ({ page }) => {
  await page.clock.install();
  await open(page, state(table()));
  await held(page, 'Straight').click();
  await cell(page, 17).click();
  await page.locator('#btn-play').click();
  await expect(page.locator('#btn-play')).toBeDisabled();
  await page.clock.fastForward(8_100);
  await expect(page.locator('#toasts')).toContainText('No response yet');
  await page.clock.fastForward(1_000);
  await expect(page.locator('#btn-play')).toBeEnabled();
  expect(await sent(page)).toHaveLength(1);
});

test('planning ahead sends nothing, survives a move elsewhere and lets go of a square someone takes', async ({ page }) => {
  let game = table({ turn: 2 });
  const priyas = give(game, 2, 'straight'), jordans = give(game, 3, 'straight');
  await open(page, state(game));
  await expect(page.locator('#turn-text')).toHaveText('Priya’s turn');
  await held(page, 'T-pipe').click();
  await cell(page, 17).click();
  await expect(placed(page)).toHaveCount(1);
  await expect(page.locator('#dock-hint')).toContainText('on your turn');
  await expect(page.locator('#btn-play')).toBeHidden();
  await expect(page.locator('#btn-bin')).toBeHidden();

  game = engine.applyMove(game, seat(2), { type: 'lay', card: priyas, cell: 5, turn: 1 });
  await push(page, state(game, { revision: 2 }));
  await expect(page.locator('#turn-text')).toHaveText('Jordan’s turn');
  expect(await cellsOf(placed(page))).toEqual([17]);

  game = engine.applyMove(game, seat(3), { type: 'lay', card: jordans, cell: 17, turn: 0 });
  await push(page, state(game, { revision: 3 }));
  await expect(page.locator('#turn-text')).toHaveText('Your turn');
  await expect(placed(page)).toHaveCount(0);
  await expect(held(page, 'T-pipe')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#btn-play')).toBeHidden();
  expect(await sent(page)).toEqual([]);

  await cell(page, 24).click();
  await page.locator('#btn-play').click();
  expect(await sent(page)).toMatchObject([{ type: 'lay', card: 900, cell: 24, gameId: 'shift-1', revision: 3 }]);
});

test('a plan is dropped when its square still fits the pipe, but not that way round', async ({ page }) => {
  await open(page, state(table({ turn: 3 })));
  await held(page, 'T-pipe').click();
  await cell(page, 17).click(); // starts open to the north, east and south
  await expect(placed(page)).toHaveCount(1);
  // E3 now has a closed side facing D3, so only a T-pipe pointing west is left there.
  await push(page, state(site(table({ turn: 3 }), { 5: ['bend', 2], 12: ['bend', 3], 11: ['bend', 1], 18: ['straight', 0] }), { revision: 2 }));
  await expect(placed(page)).toHaveCount(0);
  await expect(cell(page, 17)).toHaveAccessibleName(/your T-pipe fits here$/);
});

test('an older state arriving late is ignored', async ({ page }) => {
  const game = table();
  await open(page, state(game, { revision: 5 }));
  await expect(page.locator('#turn-text')).toHaveText('Your turn');
  await push(page, state(table({ turn: 1 }), { revision: 4 }));
  await expect(page.locator('#turn-text')).toHaveText('Your turn');
});

// ---------- Keyboard and dialogs ----------
test('the site is a single tab stop, worked with arrows, Enter, R and Escape', async ({ page }) => {
  await open(page, state(table()));
  const stop = page.locator('.sl-cell[tabindex="0"]');
  await expect(stop).toHaveCount(1);
  await stop.focus();
  await expect(cell(page, 3)).toBeFocused();
  for (const [key, at] of [['ArrowUp', 3], ['ArrowDown', 10], ['ArrowRight', 11], ['ArrowLeft', 10], ['ArrowLeft', 9], ['ArrowLeft', 8], ['ArrowLeft', 7], ['ArrowLeft', 7]]) {
    await page.keyboard.press(key);
    await expect(cell(page, at)).toBeFocused();
    expect(await cellsOf(stop)).toEqual([at]);
  }

  await held(page, 'T-pipe').press('Enter');
  await stop.focus();
  for (const key of ['ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'Enter']) await page.keyboard.press(key);
  expect(await cellsOf(placed(page))).toEqual([17]);
  await page.keyboard.press('r');
  await page.keyboard.press('Enter');
  await expect(cell(page, 17)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(placed(page)).toHaveCount(0);
  await expect(fits(page)).toHaveCount(0);
  await expect(held(page, 'T-pipe')).toHaveAttribute('aria-pressed', 'false');
  expect(await sent(page)).toEqual([]);

  // Placed again, it starts the way it was last turned: two turns on from the first of the three.
  await held(page, 'T-pipe').press('Enter');
  await cell(page, 17).press('Enter');
  await page.locator('#btn-play').press('Enter');
  expect(await sent(page)).toEqual([{ type: 'lay', card: 900, cell: 17, turn: 3, ...guard }]);
});

test('dialogs keep the keyboard inside, close on Escape and hand focus back', async ({ page }) => {
  const game = table();
  await open(page, state(game));
  const opener = member(page, 1), dialog = page.locator('#modal-member'), point = page.locator('#btn-point');
  const close = dialog.getByRole('button', { name: 'Close' });
  await opener.press('Enter');
  await expect(dialog).toBeVisible();
  await expect(page.locator('#screen-game')).toHaveJSProperty('inert', true);
  await expect(close).toBeFocused();
  for (const [key, target] of [['Tab', point], ['Tab', close], ['Shift+Tab', point], ['Shift+Tab', close]]) {
    await page.keyboard.press(key);
    await expect(target).toBeFocused();
  }
  // A broadcast redraws the crew underneath; focus still has to find its way back.
  await push(page, state(game, { watchers: 1 }));
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(page.locator('#screen-game')).toHaveJSProperty('inert', false);

  await page.locator('#btn-rules').click();
  await expect(page.locator('#modal-rules')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#modal-rules')).toBeHidden();
  await expect(page.locator('#btn-rules')).toBeFocused();

  await page.locator('#btn-abandon').click();
  await expect(page.locator('#modal-confirm')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#modal-confirm')).toBeHidden();
  await expect(page.locator('#btn-abandon')).toBeFocused();
  expect(await sent(page)).toEqual([]);
  await page.locator('#btn-abandon').click();
  await page.locator('#confirm-ok').click();
  expect(await sent(page)).toEqual([{ type: 'abandon', ...guard }]);
});

test('the role card is dealt once a shift, not again on reload', async ({ page }) => {
  await open(page, state(table({ role: 'saboteur' })), { quiet: false });
  await expect(page.locator('#modal-role')).toBeVisible();
  await expect(page.locator('#role-title')).toHaveText('You’re a saboteur');
  await expect(page.locator('#btn-role-ok')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#modal-role')).toBeHidden();
  await page.reload();
  await expect(page.locator('.sl-card')).toHaveCount(5);
  await expect(page.locator('#modal-role')).toBeHidden();
});

test('Hide role outlasts a reload, until the player shows it again', async ({ page }) => {
  const know = page.locator('#know'), role = page.locator('#btn-role');
  const hand = [{ kind: 'tee', cracked: true }, 'bend', 'straight', 'wrench', 'rod'];
  await open(page, state(table({ role: 'saboteur', hand })));
  await expect(held(page, 'T-pipe')).toHaveAccessibleName(/cracked/);
  await role.click();
  for (let reload = 0; reload < 2; reload++) {
    await page.reload();
    await expect(page.locator('.sl-card')).toHaveCount(5);
    await expect(know).toHaveText('Hidden. Tap “Show role” to see it again.');
    expect(await page.locator('body').ariaSnapshot()).not.toMatch(/crack|saboteur/i);
    await expect(page.locator('.sl-card-crack')).toBeHidden();
  }
  await role.click();
  await expect(held(page, 'T-pipe')).toHaveAccessibleName(/cracked/);
  await page.reload();
  await expect(know).toContainText('You’re the only saboteur');
});

test('with session storage blocked, updates neither uncover a hidden role nor deal the card again', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'sessionStorage', { get() { throw new Error('blocked'); } }));
  const game = table({ role: 'saboteur' });
  await open(page, state(game), { quiet: false });
  await page.locator('#btn-role-ok').click();
  await page.locator('#btn-role').click();
  for (const revision of [2, 3]) {
    await push(page, state(game, { revision, watchers: revision }));
    await expect(page.locator('#tb-watchers')).toHaveText(`👁 ${revision}`);
    await expect(page.locator('#modal-role')).toBeHidden();
    await expect(page.locator('#know')).toHaveText('Hidden. Tap “Show role” to see it again.');
  }
});

for (const [who, viewer] of [['a guest', 'guest_1'], ['another player', seat(1)]]) {
  test(`private dialogs close and empty when the same shift is now seen by ${who}`, async ({ page }) => {
    const game = table({ role: 'saboteur', hand: [{ kind: 'tee', cracked: true }, 'bend', 'straight', 'wrench', 'rod'] });
    const left = () => page.locator('#modal-role, #modal-peek, #hand').evaluateAll((nodes) => nodes.map((node) => node.textContent).join(' '));
    await open(page, state(game), { quiet: false });
    await expect(page.locator('#role-title')).toHaveText('You’re a saboteur');
    await push(page, state(game, { viewer }));
    await expect(page.locator('#modal-role')).toBeHidden();
    expect(await left()).not.toMatch(/saboteur|cracked/i);
    await expect(page.locator('#role-art')).not.toHaveAttribute('src', /saboteur/);

    // The same for what a rod has just shown.
    await push(page, state(game));
    const looked = engine.applyMove(game, 'me', { type: 'use', card: 904, target: 2 });
    await push(page, state(looked, { revision: 2 }));
    await expect(page.locator('#peek-title')).toHaveText('The right well is the spring');
    await push(page, state(looked, { revision: 2, viewer }));
    await expect(page.locator('#modal-peek')).toBeHidden();
    expect(await left()).not.toMatch(/spring|cracked/i);
  });
}

// ---------- Tools, bins and talk ----------
test('taking a pipe out while it is still bursting does not freeze the site', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const game = site(shift({ hand: HAND, turn: 1 }), { 10: ['straight', 0, 2, { cracked: true }] });
  const card = give(game, 1, 'straight');
  await open(page, state(game));
  await expect(page.locator('#hand .sl-card')).toHaveCount(5);
  const burst = engine.applyMove(game, seat(1), { type: 'lay', card, cell: 17, turn: 0 });
  expect(burst.board[10].burst).toBe(true);
  const mender = give(burst, 2, 'wrench');
  await push(page, state(burst, { revision: 2 }));
  await push(page, state(engine.applyMove(burst, seat(2), { type: 'use', card: mender, target: 10, mode: 'remove' }), { revision: 3 }));
  await page.waitForTimeout(700); // longer than the burst itself
  await expect(cell(page, 10)).toHaveAccessibleName('D2, bare ground');
  expect(errors).toEqual([]);
});

test('what you learn while your role is hidden stays hidden until you show it', async ({ page }) => {
  const game = table();
  await open(page, state(game));
  await page.locator('#btn-role').click();
  await push(page, state(engine.applyMove(game, 'me', { type: 'use', card: 904, target: 2 }), { revision: 2 }));
  await expect(page.locator('#toasts')).toContainText('You learned something');
  await expect(page.locator('#modal-peek')).toBeHidden();
  await expect(page.locator('body')).not.toContainText('Right well: the spring');
  await page.locator('#btn-role').click();
  await expect(page.locator('#know')).toContainText('Right well: the spring');
});

test('a wrench fixes a burst pipe or takes any pipe out', async ({ page }) => {
  const game = site(table(), { 17: ['tee', 0, 3, { cracked: true, burst: true }] });
  const play = page.locator('#btn-play'), remove = page.locator('#btn-remove');
  await open(page, state(game));
  await held(page, 'Wrench').click();
  expect(await cellsOf(page.locator('.sl-cell.aim'))).toEqual([4, 10, 17]);
  await cell(page, 17).click();
  await expect(play).toHaveText('Fix it');
  await expect(remove).toBeVisible();
  await play.click();
  await push(page, state(game));
  await remove.click();
  await push(page, state(game));
  // A sound pipe can only come out.
  await cell(page, 4).click();
  await expect(play).toBeHidden();
  await remove.click();
  expect(await sent(page)).toEqual([[17, 'fix'], [17, 'remove'], [4, 'remove']].map(([target, mode]) => ({ type: 'use', card: 903, target, mode, ...guard })));
});

test('rods aim at wells, the other tools at people, and only at valid ones', async ({ page }) => {
  const game = site(shift({ players: 5, hand: ['rod', 'badge', 'padlock', 'key', 'tee'] }), SITE);
  game.members[0].intel.push({ about: 'well', well: 1, good: false, said: true }, { about: 'player', playerId: seat(2), good: true, said: true });
  game.members[3].locked = true;
  await open(page, state(game));
  const play = page.locator('#btn-play');
  await held(page, 'Rod').click();
  expect(await cellsOf(page.locator('.sl-cell.aim'))).toEqual([42, 48]); // the middle well is known already
  await cell(page, 48).click();
  await expect(play).toHaveText('Look inside');
  await play.click();
  await push(page, state(game));

  for (const [name, targets, choose, label] of [['Badge check', [1, 3, 4], 4, 'Check badge'], ['Padlock', [1, 2, 4], 1, 'Padlock'], ['Key', [3], 3, 'Unlock']]) {
    await held(page, name).click();
    expect(await aimedAt(page), name).toEqual(targets);
    await member(page, choose).click();
    await expect(play).toHaveText(label);
    await play.click();
    await push(page, state(game));
  }
  expect(await sent(page)).toEqual([[900, 2], [901, seat(4)], [902, seat(1)], [903, seat(3)]].map(([card, target]) => ({ type: 'use', card, target, ...guard })));

  // Someone the tool cannot be used on opens their details instead, and the tool stays in hand.
  await member(page, 1).click();
  await expect(page.locator('#modal-member')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(held(page, 'Key')).toHaveAttribute('aria-pressed', 'true');
});

test('a padlock cancels a planned pipe and leaves tools, or binning two cards', async ({ page }) => {
  let game = table({ turn: 3 });
  const lock = give(game, 3, 'padlock');
  await open(page, state(game));
  await held(page, 'T-pipe').click();
  await cell(page, 17).click();
  game = engine.applyMove(game, seat(3), { type: 'use', card: lock, target: 'me' });
  await push(page, state(game, { revision: 2 }));
  await expect(page.locator('#toasts')).toContainText('Jordan padlocked you');
  await expect(placed(page)).toHaveCount(0);
  const tee = held(page, 'T-pipe'), play = page.locator('#btn-play');
  await expect(tee).toHaveAccessibleName('T-pipe, padlocked');
  await tee.click();
  await expect(tee).toHaveAttribute('aria-pressed', 'false');
  await expect(fits(page)).toHaveCount(0);
  await held(page, 'Wrench').click();
  await expect(held(page, 'Wrench')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');

  await page.locator('#btn-bin').click();
  await expect(play).toBeDisabled();
  await expect(page.locator('#dock-hint')).toContainText('Two at once breaks the padlock');
  await tee.click();
  await expect(play).toHaveText('Bin 1 card');
  await held(page, 'Bend').click();
  await expect(play).toHaveText('Bin 2 cards');
  await held(page, 'Straight').click(); // a third lets go of the first
  await expect(play).toHaveText('Bin 2 cards');
  await expect(tee).toHaveAttribute('aria-pressed', 'false');
  await play.click();
  expect(await sent(page)).toEqual([{ type: 'bin', cards: [901, 902], gameId: 'shift-1', revision: 2 }]);
});

test('binning takes one card or two, and can be backed out of', async ({ page }) => {
  await open(page, state(table()));
  const bin = page.locator('#btn-bin'), play = page.locator('#btn-play');
  await held(page, 'Rod').click();
  await bin.click(); // the card in hand is the first one offered up
  await expect(play).toHaveText('Bin 1 card');
  await held(page, 'Rod').click();
  await expect(play).toBeDisabled();
  await bin.click();
  await expect(play).toBeHidden();
  expect(await sent(page)).toEqual([]);
  await bin.click();
  await held(page, 'Bend').click();
  await play.click();
  expect(await sent(page)).toEqual([{ type: 'bin', cards: [901], ...guard }]);
});

test('what you learned can be told once, truthfully or not, or kept', async ({ page }) => {
  const game = site(shift({ players: 5, hand: HAND }), SITE), learned = game.members[0].intel;
  learned.push({ about: 'well', well: 0, good: false, said: null }, { about: 'player', playerId: seat(1), good: true, said: null });
  await open(page, state(game));
  const dialog = page.locator('#modal-peek'), tell = page.locator('#know').getByRole('button', { name: 'Tell the crew' });
  await expect(tell).toHaveCount(2);
  await tell.first().click();
  await expect(page.locator('#peek-title')).toHaveText('The left well is dry');
  await page.locator('#btn-say-later').click();
  await expect(dialog).toBeHidden();
  expect(await sent(page)).toEqual([]);

  await tell.first().click();
  await dialog.getByRole('button', { name: 'Say it’s the spring' }).click();
  await expect(dialog).toBeHidden();
  engine.say(game, 'me', 0, true);
  await push(page, state(game));
  await expect(tell).toHaveCount(1);
  await expect(page.locator('#know')).toContainText('You told the crew: the spring.');
  await expect(cell(page, 42)).toHaveAccessibleName(/You said it’s the spring/);
  await tell.click();
  await dialog.getByRole('button', { name: 'Say Mei Ling is a saboteur' }).click();
  expect(await sent(page)).toEqual([{ type: 'say', index: 0, good: true, ...guard }, { type: 'say', index: 1, good: false, ...guard }]);
  engine.say(game, 'me', 1, false);
  await push(page, state(game));
  await expect(tell).toHaveCount(0);

  // A fresh discovery opens by itself.
  learned.push({ about: 'well', well: 2, good: true, said: null });
  await push(page, state(game, { revision: 2 }));
  await expect(page.locator('#peek-title')).toHaveText('The right well is the spring');
});

test('pointing is public, can be taken back, and does not disturb a planned move', async ({ page }) => {
  const game = table();
  await open(page, state(game));
  await held(page, 'Straight').click();
  await cell(page, 17).click();
  const point = page.locator('#btn-point');
  await member(page, 1).click();
  await expect(point).toHaveText('☝ Point at Mei Ling');
  await point.click();
  await expect(page.locator('#modal-member')).toBeHidden();
  engine.point(game, 'me', seat(1));
  await push(page, state(game)); // pointing never changes the revision
  await expect(member(page, 1)).toHaveAccessibleName(/1 player pointing at them/);
  await member(page, 1).click();
  await expect(point).toHaveText('Stop pointing at Mei Ling');
  await point.click();
  engine.point(game, 'me', null);
  await push(page, state(game));
  await expect(member(page, 1)).not.toHaveAccessibleName(/pointing/);
  await member(page, 0).click();
  await expect(page.locator('#member-title')).toHaveText('Alex (you)');
  await expect(point).toBeHidden();
  await page.keyboard.press('Escape');
  await page.locator('#btn-play').click();
  expect(await sent(page)).toEqual([
    { type: 'point', target: seat(1), ...guard }, { type: 'point', target: null, ...guard }, { type: 'lay', card: 902, cell: 17, turn: 0, ...guard },
  ]);
});

// ---------- Secrets ----------
test('hiding the role hides every secret, from eyes and from screen readers', async ({ page, context }) => {
  // One position, open on a saboteur's screen and on a crew member's. Covered up, nobody looking over a shoulder may tell them apart.
  const noon = Date.UTC(2026, 11, 25, 12);
  const sit = async (tab, role) => {
    const game = site(shift({ players: 6, role, saboteurs: [seat(4)], hand: [{ kind: 'bend', cracked: true }, 'tee', 'straight', 'rod', 'key'] }),
      { ...SITE, 17: ['straight', 0, 1, { cracked: true }] });
    game.members[0].intel.push({ about: 'well', well: 0, good: false, said: null }, { about: 'player', playerId: seat(2), good: true, said: null });
    await tab.emulateMedia({ reducedMotion: 'reduce' });
    await tab.setViewportSize({ width: 1280, height: 900 });
    await open(tab, state(game));
    await held(tab, 'Bend').click();
    await expect(tab.locator('#dock-hint')).toContainText(role === 'saboteur' ? 'This one is cracked' : 'Tap a glowing square');
  };
  const crew = await context.newPage();
  await context.clock.install({ time: noon }); // one clock for both tabs
  await sit(page, 'saboteur');
  await sit(crew, 'crew');
  await context.clock.pauseAt(noon + 30_000);
  for (const tab of [page, crew]) await cell(tab, 24).click();
  const role = page.locator('#btn-role'), know = page.locator('#know'), spoken = (tab) => tab.locator('body').ariaSnapshot();
  const everything = async () => {
    await expect(role).toHaveAccessibleName(/You are a saboteur/);
    await expect(know).toContainText('Wei Jie');
    await expect(know).toContainText('Left well: dry');
    await expect(know).toContainText('Priya: crew');
    await expect(held(page, 'Bend')).toHaveAccessibleName(/cracked/);
    await expect(cell(page, 17)).toHaveAccessibleName(/Cracked/);
    await expect(cell(page, 42)).toHaveAccessibleName(/You looked/);
    await expect(member(page, 4)).toHaveClass(/mate/);
  };
  await everything();
  // Uncovered they must differ, or the comparison below would prove nothing: the crack is drawn on the pipe itself.
  const [saboteurSees, crewSees] = [await picture(page), await picture(crew)];
  for (const [name, part] of [['site', cell(page, 17)], ['hand', held(page, 'Bend')]]) {
    expect(await difference(page, saboteurSees, crewSees, await part.boundingBox()), `the crack is drawn: ${name}`).toBeGreaterThan(NOISE * 3);
  }

  await role.click();
  await crew.locator('#btn-role').click();
  await expect(role).toHaveAttribute('aria-pressed', 'true');
  await expect(know).toHaveText('Hidden. Tap “Show role” to see it again.');
  await expect(member(page, 4)).not.toHaveClass(/mate/);
  const words = await spoken(page);
  expect(words).not.toMatch(/crack|saboteur|You looked|Tell the crew/i);
  expect(await spoken(crew)).toBe(words);
  expect(await difference(page, await picture(page), await picture(crew)), 'covered up, both roles look the same').toBeLessThan(NOISE);
  await member(page, 4).click();
  await expect(page.locator('#member-title')).toHaveText('Wei Jie');
  await expect(page.locator('#member-facts')).not.toContainText(/saboteur/i);
  await page.keyboard.press('Escape');
  await role.click();
  await everything();
});

test('a new shift deals new cards and colours even where ids repeat', async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page, state(table()));
  await expect(page.locator('.sl-card')).toHaveText(['T-pipe', 'Bend', 'Straight', 'Wrench', 'Rod']);
  const again = shift({ id: 'shift-2', hand: ['key', 'cross', 'padlock', 'doubleBend', 'straight'] });
  // Mei Ling left and came back, so everyone after them moved up a seat and changed colour.
  again.members.push(...again.members.splice(1, 1));
  const next = state(again, { revision: 2, shift: 2 });
  next.players.push(...next.players.splice(1, 1));
  next.names = Object.fromEntries(next.players.map((player) => [player.id, player.name]));
  await push(page, next);
  await page.locator('#btn-role-ok').click();
  await expect(page.locator('.sl-card')).toHaveText(['Key', 'Cross', 'Padlock', 'Double bend', 'Straight']);
  await expect(held(page, 'Key')).toHaveAccessibleName('Key, nothing to use it on');
  await expect(page.locator('.sl-member')).toHaveText([/You/, /Priya/, /Jordan/, /Mei Ling/]);

  // Whatever the cards and faces are drawn with, they must look as they would to someone who just opened the page.
  const fresh = await context.newPage();
  await fresh.emulateMedia({ reducedMotion: 'reduce' });
  await fresh.setViewportSize({ width: 1280, height: 900 });
  await open(fresh, next);
  await expect(fresh.locator('.sl-card')).toHaveCount(5);
  for (const part of ['#hand', '#crew']) {
    const [here, there] = await Promise.all([page, fresh].map((p) => picture(p, p.locator(part))));
    expect(await difference(page, here, there), `${part} matches a fresh page`).toBeLessThan(NOISE);
  }
  await fresh.close();
});

// ---------- Results ----------
/** One straight at G6 short of the spring, with two lies told and a crack nobody has noticed. */
function lastPipe() {
  const game = site(shift({ hand: ['tee', 'bend', 'straight', 'wrench', 'rod'] }), {
    2: ['straight', 1, 2, { cracked: true }], 4: ['straight', 1, 1], 5: ['straight', 1, 2], 6: ['bend', 2, 3],
    13: ['straight', 0, 1], 20: ['straight', 0, 2], 27: ['straight', 0, 3], 34: ['straight', 0, 1],
  });
  const [me, meiLing, , jordan] = game.members;
  me.pointing = jordan.id;
  meiLing.pointing = seat(2);
  jordan.pointing = me.id;
  jordan.intel.push({ about: 'well', well: 2, good: true, said: false });
  meiLing.intel.push({ about: 'player', playerId: jordan.id, good: false, said: true });
  return game;
}
const crewWin = () => engine.applyMove(lastPipe(), 'me', { type: 'lay', card: 902, cell: 41, turn: 0 });

test('results name the saboteur, count the points and expose the lies', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, state(lastPipe()));
  await expect(cell(page, 48)).toHaveAccessibleName(/Jordan said it’s dry/);
  const done = state(crewWin(), { revision: 2 }), over = page.locator('#modal-over');
  await push(page, done);
  await expect(over).toBeVisible();
  await expect(page.locator('#over-title')).toContainText('The crew struck water');
  await expect(page.locator('#over-sub')).toHaveText('The right well was the spring.');
  await expect(page.locator('#over-results > li')).toHaveText([
    /Jordan.*Saboteur.*pointed at you.*\+0\D*0 points/, /Alex \(you\).*Crew.*pointed at Jordan ✓.*\+3\D*3 points/,
    /Mei Ling.*Crew.*pointed at Priya ✕.*\+2\D*2 points/, /Priya.*Crew.*\+2\D*2 points/,
  ]);
  const told = page.locator('#over-fibs');
  await expect(told).toContainText('Jordan said the right well was dry. It wasn’t.');
  await expect(told).toContainText('Mei Ling said Jordan was crew. Not true.');
  await expect(told).toContainText('1 cracked pipe on the site never burst.');

  // Dismissed stays dismissed when someone comes or goes, and both buttons bring it back.
  await page.keyboard.press('Escape');
  await expect(over).toBeHidden();
  await push(page, { ...done, watchers: 1 });
  await expect(page.locator('#tb-watchers')).toHaveText(/1/);
  await expect(over).toBeHidden();
  for (const id of ['#btn-results', '#btn-dock-results']) {
    await page.locator(id).click();
    await expect(over).toBeVisible();
    await page.locator('#btn-over-close').click();
    await expect(over).toBeHidden();
  }
  expect(await sent(page)).toEqual([]);
});

test('the saboteurs win when the tank runs dry', async ({ page }) => {
  const game = lastPipe();
  game.deck.length = 0;
  game.lastTurns = 1;
  await open(page, state(engine.applyMove(game, 'me', { type: 'bin', cards: [900] })));
  await expect(page.locator('#over-title')).toContainText('The tank ran dry');
  await expect(page.locator('#over-sub')).toHaveText('The saboteurs win. The spring was the right well.');
  await expect(page.locator('#over-results > li').first()).toHaveText(/Jordan.*Saboteur.*\+3\D*3 points/);
});

test('only the host can go on, once everyone is back, and a late joiner can take a seat', async ({ page }) => {
  const game = crewWin(), again = page.locator('#btn-again'), lobby = page.locator('#btn-to-lobby'), wait = page.locator('#over-wait');
  await open(page, state(game, { offline: [seat(2)] }));
  await expect(again).toBeDisabled();
  await expect(wait).toHaveText('Wait for offline players, or remove them to start.');
  await lobby.click();
  await push(page, state(game));
  await expect(wait).toBeHidden();
  await again.click();
  expect(await sent(page)).toEqual([{ type: 'lobby', ...guard }, { type: 'start', ...guard }]);

  await push(page, state(game, { hostId: seat(1) }));
  await expect(again).toBeHidden();
  await expect(lobby).toBeHidden();
  await expect(wait).toHaveText('Waiting for Mei Ling to start the next shift.');

  await push(page, state(game, { viewer: seat(9), hostId: seat(1) }));
  const seatMe = page.locator('#btn-over-seat');
  await expect(seatMe).toBeEnabled();
  expect(await joins(page)).toBe(0); // no seat is taken for them while results are up
  await seatMe.click();
  expect(await joins(page)).toBe(1);
});

test('results that were still on their way do not cover the way back from another tab', async ({ page }) => {
  await page.clock.install();
  await open(page, state(lastPipe()));
  const done = state(crewWin(), { revision: 2 }), overlay = page.locator('#overlay-reconnect'), over = page.locator('#modal-over');
  await push(page, done);
  await drop(page, 4409);
  await expect(overlay).toBeVisible();
  await page.clock.runFor(15_000);
  await expect(over).toBeHidden();
  expect(await overlay.evaluate((node) => node.inert)).toBe(false);
  await page.locator('#btn-reconnect').click();
  await page.clock.runFor(100);
  await push(page, done);
  await expect(overlay).toBeHidden();
  await expect(over).toBeVisible(); // they are shown once this tab has the room again
});

test('a stalled turn can be skipped only when the wait is over', async ({ page }) => {
  await page.clock.install();
  const game = table({ turn: 1 }), skip = page.locator('#btn-skip');
  await open(page, state(game, { skipIn: 30_000 }));
  await expect(page.locator('#turn-text')).toHaveText('Mei Ling’s turn');
  await expect(skip).toBeHidden();
  await page.clock.fastForward(20_000);
  await expect(skip).toBeHidden();
  await page.clock.fastForward(10_000);
  await expect(skip).toHaveText('Skip Mei Ling’s turn');
  await skip.click();
  expect(await sent(page)).toEqual([{ type: 'skip', ...guard }]);

  // The next turn starts a new wait, and nobody is offered their own turn or, without a seat, anyone's.
  await push(page, state(engine.skipTurn(game), { revision: 2, skipIn: 120_000 }));
  await expect(page.locator('#turn-text')).toHaveText('Priya’s turn');
  await expect(skip).toBeHidden();
  await push(page, state(table(), { revision: 3, skipIn: 0 }));
  await expect(page.locator('#turn-text')).toHaveText('Your turn');
  await expect(skip).toBeHidden();
  await push(page, state(game, { revision: 4, skipIn: 0, viewer: seat(9) }));
  await expect(page.locator('#turn-text')).toHaveText('Mei Ling’s turn');
  await expect(skip).toBeHidden();
});

// ---------- Connections, watchers and seats ----------
test('a dropped connection pauses play and picks the plan up again', async ({ page }) => {
  await open(page, state(table()));
  await held(page, 'Straight').click();
  await cell(page, 17).click();
  const play = page.locator('#btn-play'), light = page.locator('#tb-conn');
  await expect(light).not.toHaveClass(/offline/);
  await drop(page, 1006);
  await expect(play).toBeDisabled();
  await expect(light).toHaveClass(/offline/);
  await expect(page.locator('#dock-hint')).toContainText('Reconnecting');
  await expect(light).not.toHaveClass(/offline/);
  await expect(play).toHaveText('Lay at D3');
  await play.click();
  expect(await sent(page)).toEqual([{ type: 'lay', card: 902, cell: 17, turn: 0, ...guard }]);
});

test('another tab taking over, or a room that is gone, leaves a usable way out', async ({ page }) => {
  await open(page, state(table()));
  const overlay = page.locator('#overlay-reconnect'), here = page.locator('#btn-reconnect');
  await page.locator('#btn-rules').click();
  await drop(page, 4409); // with a dialog open: it must not sit on top or keep the overlay inert
  await expect(page.locator('#modal-rules')).toBeHidden();
  await expect(page.locator('#reconnect-message')).toHaveText('This room is open in another tab or device.');
  await here.click();
  await expect(overlay).toBeHidden();
  await expect(page.locator('#tb-conn')).not.toHaveClass(/offline/);

  await drop(page, 4404);
  await expect(page.locator('#reconnect-message')).toContainText('no longer exists');
  await expect(here).toBeHidden();
  await page.locator('#btn-reconnect-home').click();
  await expect(overlay).toBeHidden();
  await expect(page.locator('#btn-create')).toBeVisible();
  expect(await page.evaluate(() => location.hash)).toBe('');
});

test('a signed-out watcher sees the site but no secrets or controls, and can sign in from the lobby', async ({ page }) => {
  const game = table({ role: 'saboteur' });
  await open(page, state(game, { viewer: 'guest_1' }), { signedIn: false });
  await expect(page.locator('#tb-name')).toHaveText('Watching as guest');
  await expect(page.locator('#dock-hint')).toContainText('Sign in from the lobby');
  for (const id of ['#hand', '#btn-role', '#btn-play', '#btn-bin', '#btn-skip', '#btn-abandon']) await expect(page.locator(id)).toBeHidden();
  await cell(page, 10).click();
  await expect(page.locator('#dock-hint')).toHaveText('D2: straight pipe laid by Priya, holds water, joins up and down.');
  await member(page, 1).click();
  await expect(page.locator('#member-title')).toHaveText('Mei Ling');
  await expect(page.locator('#btn-point')).toBeHidden();
  await page.keyboard.press('Escape');

  await push(page, state(null, { viewer: 'guest_1', revision: 2 }));
  await expect(page.locator('#screen-lobby #login-section')).toBeVisible();
  await expect(page.locator('#btn-take-seat')).toBeHidden();
  await expect(page.locator('#btn-start')).toBeHidden();
  expect(await page.evaluate(() => window.sent)).toEqual([]);
});

test('a signed-in visitor takes a seat once, and a removed player is told and not seated again', async ({ page }) => {
  const without = (options) => { const lobby = state(null, { hostId: seat(1), ...options }); lobby.players.shift(); return lobby; };
  await open(page, without({}));
  await expect(page.locator('#btn-take-seat')).toBeVisible();
  await push(page, without({ watchers: 1 }));
  await expect(page.locator('#tb-watchers')).toHaveText(/1/);
  expect(await joins(page)).toBe(1);
  await push(page, state(null, { hostId: seat(1), revision: 2 }));
  await expect(page.locator('#btn-take-seat')).toBeHidden();
  await expect(page.locator('#lobby-wait')).toHaveText('Waiting for Mei Ling to start.');

  await push(page, without({ revision: 3, you: { id: 'me', removed: true } }));
  await expect(page.locator('#toasts')).toContainText('The host removed you from this room');
  await expect(page.locator('#lobby-wait')).toContainText('You can keep watching');
  await expect(page.locator('#btn-take-seat')).toBeHidden();
  expect(await joins(page)).toBe(1);
});

test('someone who came to watch a shift is not seated when it returns to the lobby, unless they ask', async ({ page }) => {
  const watcher = seat(9);
  await open(page, state(table(), { viewer: watcher }));
  await expect(page.locator('#dock-hint')).toContainText('You’re watching');
  await push(page, state(null, { viewer: watcher, revision: 2 }));
  await expect(page.locator('#lobby-wait')).toHaveText('You’re watching. Join this room to play.');
  expect(await joins(page)).toBe(0);
  await drop(page, 1006); // nor by a reconnect
  await expect.poll(() => page.evaluate(() => window.socketNow.readyState)).toBe(1);
  await push(page, state(null, { viewer: watcher, revision: 3 }));
  await expect(page.locator('#tb-conn')).not.toHaveClass(/offline/);
  expect(await joins(page)).toBe(0);
  await page.locator('#btn-take-seat').click();
  expect(await joins(page)).toBe(1);
});

test('a question about one room is dropped when another room is opened', async ({ page }) => {
  await open(page, state(null));
  await page.getByRole('button', { name: 'Remove Mei Ling from room' }).click();
  await expect(page.locator('#confirm-title')).toHaveText('Remove Mei Ling?');
  await page.evaluate(() => { location.hash = 'EFGH'; });
  await expect(page.locator('#tb-room')).toHaveText('EFGH');
  await expect(page.locator('#tb-conn')).not.toHaveClass(/offline/);
  await expect(page.locator('#modal-confirm')).toBeHidden();
  await page.evaluate(() => document.getElementById('confirm-ok').click());
  expect(await sent(page)).toEqual([]);
  await page.getByRole('button', { name: 'Remove Mei Ling from room' }).click();
  await page.locator('#confirm-ok').click();
  expect(await sent(page)).toEqual([{ type: 'kick', playerId: seat(1) }]);
});

test('the host can start once enough players are online', async ({ page }) => {
  const start = page.locator('#btn-start'), wait = page.locator('#lobby-wait');
  await open(page, state(null, { players: 2 }));
  await expect(start).toBeDisabled();
  await expect(wait).toHaveText('You need 1 more player to start.');
  await push(page, state(null, { players: 5, offline: [seat(2)], revision: 2 }));
  await expect(start).toBeDisabled();
  await expect(page.locator('#lobby-roles')).toHaveText('With 5 players, 2 of you are saboteurs.');
  await push(page, state(null, { players: 5, revision: 3 }));
  await start.click();
  await expect(start).toBeDisabled();
  expect(await sent(page)).toEqual([{ type: 'start' }]);
});

// ---------- Layout ----------
for (const [width, height] of [[1366, 650], [1280, 720], [1024, 768], [844, 390], [390, 844], [320, 568]]) {
  test(`the site, cards and buttons are all usable at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    for (const [i, players] of [4, 10].entries()) {
      // The longest card names, and a badge check only where the game would deal one.
      const game = site(shift({ players, id: `shift-${players}`, hand: ['tee', 'doubleBend', 'crossover', 'wrench', players > 4 ? 'badge' : 'padlock'] }), SITE);
      if (!i) await open(page, state(game), { quiet: false });
      else await push(page, state(game, { revision: 2 }));
      await page.locator('#btn-role-ok').click(); // the role card has to be dismissable at this size too
      await expect(page.locator('.sl-member')).toHaveCount(players);
      await held(page, 'T-pipe').click();
      await cell(page, 17).click();
      const layout = await page.evaluate(() => {
        const box = (node) => node.getBoundingClientRect(), dock = document.getElementById('dock');
        const stuck = [0, 60].map((top) => {
          scrollTo(0, top);
          return { dock: box(dock).bottom, end: box(dock.parentElement).bottom };
        });
        // Scrolled to, is each of these really on top at its middle, rather than under the dock or the top bar?
        const buried = ['.sl-cell[data-cell="0"]', '.sl-cell[data-cell="48"]', '.sl-card:last-child', '.sl-member:last-child', '#btn-turn', '#btn-play', '#btn-bin'].filter((selector) => {
          const node = document.querySelector(selector);
          node.scrollIntoView({ block: 'center', behavior: 'instant' });
          const { left, top, width, height } = box(node);
          return !node.contains(document.elementFromPoint(left + width / 2, top + height / 2));
        });
        scrollTo(0, 0);
        return { stuck, buried, smallest: Math.min(...[...document.querySelectorAll('.sl-cell')].flatMap((node) => [box(node).width, box(node).height])) };
      });
      expect(await spill(page), `${players} players: nothing past the sides`).toEqual({ outside: [], sideways: 0 });
      expect(layout.smallest, `${players} players: squares big enough to tap`).toBeGreaterThanOrEqual(32);
      expect(layout.buried, `${players} players: nothing covered`).toEqual([]);
      // On a phone the cards stay at the bottom of the screen until the end of the table is reached.
      if (width <= 620) for (const { dock, end } of layout.stuck) expect(Math.abs(dock - Math.min(end, height)), `${players} players: dock stuck to the bottom`).toBeLessThanOrEqual(1);
    }
  });
}

test('the longest allowed name, without a space in it, never pushes the table off the screen', async ({ page }) => {
  const long = 'W'.repeat(64);
  const rename = (view) => {
    view.players[1].name = long;
    if (view.names[seat(1)]) view.names[seat(1)] = long;
    return view;
  };
  // Their turn has stalled, and what you know is about them, so the name is in every part of the table.
  const game = site(shift({ players: 5, role: 'saboteur', saboteurs: [seat(1)], turn: 1, hand: HAND }), SITE);
  game.members[0].intel.push({ about: 'player', playerId: seat(1), good: false, said: null });
  await page.setViewportSize({ width: 320, height: 568 });
  await open(page, rename(state(null, { players: 5 })), { quiet: false });
  await expect(page.locator('.sl-seat')).toHaveCount(5);
  expect(await spill(page), 'lobby').toEqual({ outside: [], sideways: 0 });
  await push(page, rename(state(game, { revision: 2, skipIn: 0 })));
  await page.locator('#btn-role-ok').click();
  const skip = page.locator('#btn-skip');
  await expect(skip).toBeVisible();
  for (const [width, height] of [[320, 568], [844, 390], [1280, 720]]) {
    await page.setViewportSize({ width, height });
    expect.soft(await spill(page), `shift at ${width}px`).toEqual({ outside: [], sideways: 0 });
    expect.soft(await skip.evaluate((button) => button.scrollWidth - button.clientWidth), `the skip button shows its whole label at ${width}px`).toBeLessThanOrEqual(1);
  }
});

test('with reduced motion nothing keeps moving', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const game = table({ turn: 3 }), card = give(game, 3, 'tee');
  game.members[3].hand[0].cracked = true;
  await open(page, state(game));
  await expect(page.locator('#turn-text')).toHaveText('Jordan’s turn');
  await push(page, state(engine.applyMove(game, seat(3), { type: 'lay', card, cell: 17, turn: 0 }), { revision: 2 }));
  await expect(page.locator('#turn-text')).toHaveText('Your turn');
  expect(await page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === 'running').length)).toBe(0);
});
