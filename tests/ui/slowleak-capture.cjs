// Screenshots of Slow Leak for review and docs (not part of the Playwright suite).
// The page is the real one; its views come from the real rules engine with fixed deals, so reruns match.
//   PLAYWRIGHT_CHANNEL=chrome node tests/ui/slowleak-capture.cjs docs/slowleak/screenshots [name-filter]
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('@playwright/test');
const { engine, open, seat, shift, site, state } = require('./slowleak-fixture.cjs');

const out = path.resolve(process.argv[2] || 'slowleak-shots');
const only = process.argv[3] || '';
const DESKTOP = { viewport: { width: 1280, height: 860 } };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const SMALL = { ...PHONE, viewport: { width: 320, height: 640 } };
const SIDEWAYS = { ...PHONE, viewport: { width: 844, height: 390 } };

const HAND = ['tee', { kind: 'bend', cracked: true }, 'straight', 'wrench', 'rod'];
const PIPES = {
  1: ['bend', 1, 0], 2: ['tee', 1, 3], 4: ['straight', 1, 1], 5: ['bend', 2, 2],
  8: ['straight', 0, 2], 9: ['straight', 0, 1], 10: ['straight', 0, 0], 12: ['tee', 0, 0], 13: ['bend', 2, 3],
  15: ['tee', 2, 1, { cracked: true, burst: true }], 16: ['bend', 0, 3], 17: ['cross', 0, 2], 18: ['straight', 1, 1], 19: ['tee', 2, 2], 20: ['straight', 0, 1],
  23: ['bend', 1, 0], 24: ['doubleBend', 1, 3, { fixed: true }], 26: ['straight', 0, 2, { cracked: true }], 27: ['straight', 0, 1], 30: ['tee', 2, 3],
};
function middle(options) {
  const game = site(shift({ hand: HAND, ...options }), PIPES);
  game.deck.length = 21;
  const [me, mei, priya, jordan] = game.members;
  Object.assign(mei, { laid: 6, bursts: 1, pointing: jordan.id });
  Object.assign(priya, { laid: 5, pointing: mei.id });
  Object.assign(jordan, { laid: 5, locked: true, pointing: mei.id });
  me.laid = 4;
  me.pointing = mei.id;
  me.intel.push({ about: 'well', well: 0, good: false, said: null });
  priya.intel.push({ about: 'well', well: 2, good: true, said: true });
  jordan.intel.push({ about: 'well', well: 2, good: true, said: false });
  game.log.push(
    { t: 'lay', by: mei.id, cell: 15, kind: 'tee' }, { t: 'burst', by: mei.id, cell: 15 }, { t: 'rod', by: priya.id, well: 2 },
    { t: 'say', by: priya.id, about: 'well', well: 2, good: true }, { t: 'fix', by: jordan.id, cell: 24 }, { t: 'rod', by: me.id, well: 0 },
    { t: 'lock', by: mei.id, target: jordan.id }, { t: 'lay', by: priya.id, cell: 26, kind: 'tee' }, { t: 'bin', by: jordan.id, count: 1, freed: false },
  );
  return game;
}
/** Finish the position by a real move: the pipe that reaches the spring, or the last turn after the tank ran out. */
function finished(winner) {
  const game = site(middle({ hand: ['straight', 'bend', 'tee', 'rod', 'key'] }), { 34: ['straight', 0, 1] });
  if (winner === 'crew') return engine.applyMove(game, 'me', { type: 'lay', card: 900, cell: 41, turn: 0 });
  game.deck.length = 0;
  game.lastTurns = 1;
  return engine.applyMove(game, 'me', { type: 'bin', cards: [900] });
}

const tap = (selector) => async (page) => { await page.locator(selector).click(); };
const choose = async (page) => { await page.locator('.sl-card').first().click(); await page.locator('[data-cell="33"]').click(); };
const crowd = () => { const game = middle({ players: 10, role: 'saboteur', saboteurs: [seat(7), seat(8)] }); game.members[7].locked = true; return game; };
const SCENES = [
  ['home-desktop', DESKTOP, null, { hash: '' }], ['home-phone', PHONE, null, { hash: '', full: true }], ['home-signed-out', PHONE, null, { hash: '', signedIn: false, full: true }],
  ['lobby-desktop', DESKTOP, state(null, { players: 5 })], ['lobby-phone', PHONE, state(null, { players: 5, offline: [seat(3)] }), { full: true }],
  ['role-crew', PHONE, state(middle()), { quiet: false }], ['role-saboteur', PHONE, state(middle({ players: 6, role: 'saboteur', saboteurs: [seat(3)] })), { quiet: false }],
  ['shift-desktop', DESKTOP, state(middle()), { then: choose }], ['shift-phone', PHONE, state(middle()), { then: choose }], ['shift-phone-full', PHONE, state(middle()), { full: true }],
  ['saboteur-desktop', DESKTOP, state(middle({ role: 'saboteur' }))], ['saboteur-phone', PHONE, state(middle({ role: 'saboteur' }))],
  ['wrench-phone', PHONE, state(middle()), { then: async (page) => { await page.locator('.sl-card').nth(3).click(); await page.locator('[data-cell="15"]').click(); } }],
  ['bin-phone', PHONE, state(middle()), { then: async (page) => { await page.locator('#btn-bin').click(); await page.locator('.sl-card').nth(1).click(); } }],
  ['small-phone', SMALL, state(middle()), { then: choose }], ['sideways', SIDEWAYS, state(middle()), { then: choose }], ['ten-players', PHONE, state(crowd())], ['ten-desktop', DESKTOP, state(crowd())],
  ['member', PHONE, state(middle()), { then: tap('.sl-member >> nth=1') }], ['peek', PHONE, state(middle()), { then: tap('.sl-tell') }],
  ['results-crew', DESKTOP, state(finished('crew'))], ['results-saboteurs', PHONE, state(finished('saboteurs'))], ['after-win', PHONE, state(finished('crew')), { then: tap('#btn-over-close') }],
  ['watcher', PHONE, state(middle(), { viewer: 'guest_1' }), { signedIn: false }], ['rules', PHONE, state(null), { then: tap('#btn-rules-lobby') }],
];

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
  let failed = false;
  try {
    const queue = SCENES.filter(([name]) => name.includes(only));
    const capture = async ([name, device, view, { full = false, then, ...options } = {}]) => {
      const context = await browser.newContext(device);
      try {
        const page = await context.newPage();
        page.on('pageerror', (error) => { failed = true; console.error(`[${name}] ${error.message}`); });
        await open(page, view, options);
        await page.locator(options.hash === '' ? '.sl-title' : view?.game ? '.sl-cell' : '.sl-seat').first().waitFor({ timeout: 8000 });
        await page.evaluate(() => Promise.all([SlowLeakArt.image, ...document.images].filter((i) => i.src && !i.loading?.includes('lazy')).map((i) => i.decode().catch(() => {}))));
        if (then) await then(page);
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(out, `${name}.png`), fullPage: full, animations: 'disabled' });
        console.log('captured', name);
      } catch (error) { failed = true; console.error(`[${name}] ${error.message}`); } finally { await context.close(); }
    };
    // A few pages at a time: a crowded browser makes clicks miss and scroll.
    await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await capture(queue.shift()); }));
  } finally { await browser.close(); }
  if (failed) process.exitCode = 1;
})();
