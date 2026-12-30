// Shared by the Slow Leak browser fixtures and the screenshot script (not a suite itself).
// Views come from the real rules engine, so a fixture can never show a client something the server would not send.
const fs = require('node:fs');
const path = require('node:path');
const { transformSync } = require('esbuild');

const root = path.join(__dirname, '../../static');
const SHARED = ['/style.css', '/fc-auth.js', '/fc-host.js'];
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.webp': 'image/webp' };
/** The real static file behind a path, or null when the fixture should not serve it. */
function asset(pathname) {
  if (pathname !== '/slowleak/' && !SHARED.includes(pathname) && !/^\/slowleak\/(?:art\/)?[a-z-]+\.(?:js|css|webp)$/.test(pathname)) return null;
  const file = path.join(root, pathname === '/slowleak/' ? 'slowleak/index.html' : pathname);
  return fs.existsSync(file) ? file : null;
}

const engine = (() => {
  const source = fs.readFileSync(path.join(root, '../src/slowleak/engine.ts'), 'utf8');
  const module = { exports: {} };
  new Function('module', 'exports', transformSync(source, { loader: 'ts', format: 'cjs' }).code)(module, module.exports);
  return module.exports;
})();
exports.engine = engine;

/** Repeatable stand-in for the secure generator. */
function seeded(seed) {
  let a = seed >>> 0;
  return (bound) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % bound;
  };
}

const NAMES = ['Alex', 'Mei Ling', 'Priya', 'Jordan', 'Wei Jie', 'Siti', 'Kumar', 'Bartholomew the Third', 'Nur', 'Hoa'];
exports.NAMES = NAMES;
const seat = (i) => (i ? `tg_${i}` : 'me');
exports.seat = seat;

/** A shift with the viewer in the first seat. The hand is dealt by kind, so tests can say what they hold. */
exports.shift = function shift({ players = 4, seed = 1, role = 'crew', saboteurs = [], turn = 0, hand = null, id = 'shift-1' } = {}) {
  const game = engine.newGame(Array.from({ length: players }, (_, i) => seat(i)), seeded(seed));
  game.id = id;
  const traitors = new Set(role === 'saboteur' ? ['me', ...saboteurs] : saboteurs);
  for (let i = players - 1; traitors.size < engine.TABLE[players].saboteurs; i--) traitors.add(seat(i));
  for (const member of game.members) member.role = traitors.has(member.id) ? 'saboteur' : 'crew';
  game.turn = turn;
  game.log = [{ t: 'start', by: seat(turn) }];
  game.wells.forEach((well, i) => { well.spring = i === 2; });
  if (hand) game.members[0].hand = hand.map((kind, i) => (typeof kind === 'string' ? { id: 900 + i, kind } : { id: 900 + i, ...kind }));
  return game;
};

/** Lay pipe straight onto the site: { cell: [kind, turn, seat, extras] }. Refuses pipes whose touching sides disagree. */
exports.site = function site(game, pipes) {
  for (const [cell, [kind, turn, by = 1, extra = {}]] of Object.entries(pipes)) game.board[cell] = { kind, turn, by: seat(by), ...extra };
  const ends = (cell) => (cell === engine.PUMP ? 14 : game.board[cell] ? engine.endsOf(game.board[cell]) : null);
  for (let cell = 0; cell < engine.CELLS; cell++) for (const side of [1, 2]) {
    const next = engine.neighbour(cell, side), a = ends(cell), b = next < 0 ? null : ends(next);
    if (a !== null && b !== null && !!(a & (1 << side)) !== !!(b & (1 << (side + 2) % 4))) throw new Error(`Fixture pipes ${cell} and ${next} do not meet`);
  }
  return game;
};

/** The whole message a room would send `viewer` for this game, or for a lobby when there is none. */
exports.state = function state(game, { viewer = 'me', players = game?.members.length ?? 4, revision = 1, offline = [], ...extra } = {}) {
  const earned = game?.phase === 'finished' ? engine.awards(game) : {};
  const seats = Array.from({ length: players }, (_, i) => ({
    id: seat(i), name: NAMES[i], connected: !offline.includes(seat(i)), points: (earned[seat(i)]?.win ?? 0) + (earned[seat(i)]?.spot ?? 0),
  }));
  return {
    type: 'state', roomCode: 'ABCD', revision, hostId: 'me', players: seats, watchers: 0, minPlayers: 3, maxPlayers: 10,
    shift: game ? 1 : 0, saboteurs: engine.TABLE[players]?.saboteurs ?? null, you: { id: viewer, removed: false },
    names: game ? Object.fromEntries(game.members.map((m, i) => [m.id, NAMES[i]])) : {},
    skipIn: game?.phase === 'playing' ? 120_000 : null, game: game && engine.gameView(game, viewer), ...extra,
  };
};

/** Open the page on the real static files, with a socket the test drives. `quiet` skips the role card. */
exports.open = async function open(page, first, { quiet = true, signedIn = true, hash = '#ABCD' } = {}) {
  await page.route('**/*', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/me') return route.fulfill({ json: { displayName: 'Alex' } });
    if (pathname === '/api/config') return route.fulfill({ json: { botUsername: 'test_bot' } });
    const file = asset(pathname);
    return file ? route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] }) : route.abort();
  });
  await page.addInitScript(({ first, quiet, signedIn }) => {
    if (signedIn) localStorage.setItem('authToken', 'fixture'); else localStorage.removeItem('authToken');
    if (quiet && first?.game) sessionStorage.setItem('slowleakRole', first.game.id);
    window.sent = [];
    window.WebSocket = class FakeSocket {
      static OPEN = 1; static CONNECTING = 0;
      constructor() {
        this.readyState = 0;
        window.socketNow = this;
        setTimeout(() => { this.readyState = 1; this.onopen?.(); if (first) this.push(first); }, 10);
      }
      send(message) { if (message !== 'ping') window.sent.push(JSON.parse(message)); }
      close(code = 1000) { this.readyState = 3; this.onclose?.({ code }); }
      push(value) { this.onmessage?.({ data: JSON.stringify(value) }); }
    };
  }, { first, quiet, signedIn });
  await page.goto(`http://127.0.0.1:4184/slowleak/${hash}`);
};
exports.push = (page, message) => page.evaluate((m) => window.socketNow.push(m), message);
/** Messages the page sent, without the automatic join and resync. */
exports.sent = (page) => page.evaluate(() => window.sent.filter((m) => !['join', 'sync'].includes(m.type)));
