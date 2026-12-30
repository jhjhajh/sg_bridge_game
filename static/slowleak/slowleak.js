'use strict';

// Slow Leak client. The SlowLeakRoom Durable Object is authoritative: this file draws the view it
// is sent and sends intents. Anything secret (roles, cracks, the spring) is simply not in that view.

// ---------- Helpers ----------
const Art = window.SlowLeakArt;
const $ = (id) => document.getElementById(id);
function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}
function icon(cls, markup) {
  const node = el('span', cls);
  node.innerHTML = markup; // drawings only, see art.js
  node.setAttribute('aria-hidden', 'true');
  return node;
}
const show = (id, visible) => $(id).classList.toggle('hidden', !visible);
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* blocked */ } },
};
/** Per-tab memory that outlasts a reload or, where storage is blocked, lasts as long as the page. */
const tabMemory = {
  kept: new Map(),
  get(key) {
    if (this.kept.has(key)) return this.kept.get(key);
    try { return sessionStorage.getItem(key); } catch { return null; }
  },
  set(key, value) { this.kept.set(key, value); try { sessionStorage.setItem(key, value); } catch { /* blocked */ } },
};
/** The role card already shown, so a reload does not deal it out again. */
const seen = { has: (id) => tabMemory.get('slowleakRole') === id, add: (id) => tabMemory.set('slowleakRole', id) };
/** Whether this viewer covered up their secrets in this shift. Only they can uncover them. */
const covered = {
  key: () => `slowleakHidden ${view.game.id} ${myId()}`,
  get: () => tabMemory.get(covered.key()) === 'on',
  set: (on) => tabMemory.set(covered.key(), on ? 'on' : 'off'),
};
const motionOK = () => !matchMedia('(prefers-reduced-motion: reduce)').matches && !document.hidden;
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const listed = (items) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/**
 * Keep one element per key, so a broadcast never replaces something under a finger or in focus.
 * Keys carry the shift id: card ids and seat colours start again with every shift.
 */
function keyed(box, items, keyOf, make, update) {
  const old = new Map([...box.children].map((node) => [node.dataset.key, node]));
  const nodes = items.map((item) => {
    const key = String(keyOf(item));
    const node = old.get(key) || make(item);
    node.dataset.key = key;
    update(node, item);
    return node;
  });
  if (nodes.length === box.children.length && nodes.every((node, i) => box.children[i] === node)) return;
  const focused = box.contains(document.activeElement) ? document.activeElement : null;
  box.replaceChildren(...nodes);
  if (focused?.isConnected) focused.focus({ preventScroll: true });
}

function toast(message, kind = '') {
  const stack = $('toasts');
  const node = el('div', `sl-toast ${kind}`.trim(), message);
  stack.append(node);
  while (stack.children.length > 3) stack.firstChild.remove();
  setTimeout(() => node.remove(), kind === 'error' ? 4200 : 3000);
}

// ---------- Words ----------
const PIPE = {
  straight: ['Straight', 'straight pipe'], bend: ['Bend', 'bend'], tee: ['T-pipe', 'T-pipe'],
  cross: ['Cross', 'cross pipe'], crossover: ['Crossover', 'crossover'], doubleBend: ['Double bend', 'double bend'],
};
const TOOL = {
  padlock: { card: 'Padlock', name: 'padlock', rule: 'Lock another player’s toolbox. They can’t lay pipe until it’s off.', ask: 'Tap the player to padlock. They can’t lay pipe until it’s off.', none: 'Everyone else is padlocked already.' },
  key: { card: 'Key', name: 'key', rule: 'Take the padlock off anyone, yourself included. No key? Binning two cards at once breaks your own padlock too.', ask: 'Tap a padlocked player to free them.', none: 'Nobody is padlocked right now.' },
  rod: { card: 'Rod', name: 'dowsing rod', rule: 'Look into one unopened well. Only you see whether it’s the spring.', ask: 'Tap a well to look inside. Only you will see.', none: 'There’s no unopened well you don’t already know.' },
  wrench: { card: 'Wrench', name: 'wrench', rule: 'Fix a burst pipe for good, or take any pipe out.', ask: 'Tap a pipe to fix it or take it out.', none: 'There’s no pipe on the site yet.' },
  badge: { card: 'Badge check', name: 'badge check', rule: 'See another player’s role. Only in shifts of five or more.', ask: 'Tap the player to check. Only you will see.', none: 'You’ve checked everyone.' },
};
const WELL = ['left', 'middle', 'right'];
/** One hard-hat colour per seat, in the order of the portraits. */
const SEATS = ['#ff9b73', '#63cdf5', '#ffd166', '#9fe06a', '#d3a4ff', '#ff9ecb', '#7be3cd', '#f2a65a', '#a9b6ff', '#e4ded2'];
const cardName = (kind) => PIPE[kind]?.[0] ?? TOOL[kind].card;
const kindName = (kind) => PIPE[kind]?.[1] ?? TOOL[kind].name;
const spotName = (cell) => `${'ABCDEFGHIJ'[cell % view.game.cols]}${Math.floor(cell / view.game.cols) + 1}`;

const myId = () => view?.you?.id;
const nameOf = (id) => view?.names?.[id] ?? view?.players.find((p) => p.id === id)?.name ?? 'Someone';
const who = (id) => id === myId() ? 'You' : nameOf(id);
const whom = (id) => id === myId() ? 'you' : nameOf(id);
const whose = (id) => id === myId() ? 'your' : `${nameOf(id)}’s`;
const upper = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const seatOf = (id) => Math.max(0, (view.game?.members ?? view.players).findIndex((m) => m.id === id)) % SEATS.length;
const seatColor = (id) => SEATS[seatOf(id)];
const wellVerdict = (good) => good ? 'the spring' : 'dry';
const roleVerdict = (good) => good ? 'crew' : 'a saboteur';

function eventText(e) {
  switch (e.t) {
    case 'start': return `The shift started. ${who(e.by)} went first`;
    case 'lay': return `${who(e.by)} laid a ${kindName(e.kind)} at ${spotName(e.cell)}`;
    case 'burst': return `${upper(whose(e.by))} pipe at ${spotName(e.cell)} burst`;
    case 'well': return e.spring ? `Water reached the ${WELL[e.well]} well. It’s the spring!` : `Water reached the ${WELL[e.well]} well. It’s dry`;
    case 'lock': return `${who(e.by)} padlocked ${whom(e.target)}`;
    case 'unlock': return e.by === e.target ? `${who(e.by)} unlocked ${e.by === myId() ? 'your' : 'their'} own toolbox` : `${who(e.by)} unlocked ${whose(e.target)} toolbox`;
    case 'badge': return `${who(e.by)} checked ${whose(e.target)} badge`;
    case 'rod': return `${who(e.by)} looked into the ${WELL[e.well]} well`;
    case 'fix': return `${who(e.by)} fixed the pipe at ${spotName(e.cell)}`;
    case 'remove': return `${who(e.by)} took out the pipe at ${spotName(e.cell)}`;
    case 'bin': return `${who(e.by)} binned ${e.count === 1 ? 'a card' : 'two cards'}${e.freed ? ' and broke the padlock' : ''}`;
    case 'skip': return `${upper(whose(e.by))} turn was skipped`;
    case 'say': return e.about === 'well' ? `${who(e.by)} said the ${WELL[e.well]} well is ${wellVerdict(e.good)}`
      : `${who(e.by)} said ${whom(e.playerId)} ${e.playerId === myId() ? 'are' : 'is'} ${roleVerdict(e.good)}`;
    case 'dry': return 'The tank is empty. One last turn each';
    case 'end': return e.winner === 'crew' ? 'The crew struck water' : 'The saboteurs ran the tank dry';
    default: return '';
  }
}

// ---------- Sound (synthesised, off by default) ----------
const sfx = (() => {
  let ctx = null;
  let on = store.get('slowleakSound') === 'on';
  function audio() {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!ctx && Ctor) ctx = new Ctor();
    if (ctx?.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }
  function tone(freq, { at = 0, dur = 0.16, type = 'sine', gain = 0.07, slide = 0 } = {}) {
    const c = audio();
    if (!c) return;
    const t0 = c.currentTime + at, osc = c.createOscillator(), amp = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t0 + dur);
    amp.gain.setValueAtTime(0.0001, t0);
    amp.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
    amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(amp).connect(c.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }
  function hiss(dur) {
    const c = audio();
    if (!c) return;
    const noise = c.createBufferSource(), band = c.createBiquadFilter(), amp = c.createGain();
    noise.buffer = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate);
    const data = noise.buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
    band.type = 'bandpass';
    band.frequency.value = 2400;
    amp.gain.value = 0.16;
    noise.connect(band).connect(amp).connect(c.destination);
    noise.start();
  }
  const sounds = {
    tap: () => tone(1150, { dur: 0.05, gain: 0.03 }),
    lay: () => { tone(420, { dur: 0.08, type: 'triangle' }); tone(640, { at: 0.07, dur: 0.1, type: 'triangle' }); },
    water: () => [330, 392, 494].forEach((f, i) => tone(f, { at: i * 0.08, dur: 0.16, slide: 90 })),
    burst: () => { hiss(0.5); tone(190, { dur: 0.3, type: 'sawtooth', gain: 0.045, slide: -90 }); },
    lock: () => { tone(900, { dur: 0.04, type: 'square', gain: 0.03 }); tone(520, { at: 0.07, dur: 0.07, type: 'square', gain: 0.03 }); },
    turn: () => { tone(880, { dur: 0.09 }); tone(1175, { at: 0.12, dur: 0.14 }); },
    win: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, { at: i * 0.11, dur: 0.24, type: 'triangle' })),
    lose: () => [392, 330, 262].forEach((f, i) => tone(f, { at: i * 0.14, dur: 0.26, type: 'triangle' })),
  };
  return {
    get on() { return on; },
    toggle() { on = !on; store.set('slowleakSound', on ? 'on' : 'off'); if (on) sounds.tap(); },
    play(name) { if (on && !document.hidden) try { sounds[name]?.(); } catch { /* audio unavailable */ } },
  };
})();

// ---------- State ----------
let profile = null;
let socket = null;
let view = null;
let room = '';
let generation = 0;
let retryTimer = 0;
let retryDelay = 800;
let heartbeat = 0;
let lastMessage = 0;
let pendingTimer = 0;
let pending = false;
let ready = false;
let fatal = false;
let leaving = false;
/** The card being played, with where it goes: { card, cell, turn } for a pipe, { card, target } for a tool. */
let pick = null;
/** Card ids chosen to throw away, or null when not binning. */
let bin = null;
/** The square whose details the hint line is showing. */
let looking = null;
let lastTurn = 0;
let cursor = 3;
let roleHidden = false;
let peek = null;
let memberOpen = null;
let skipFrom = Infinity;
let skipTimer = 0;
let overDismissed = false;
let overTimer = 0;
const cells = [];
const site = window.SlowLeakSite($('site'), Art);
/** Milliseconds until the burst or opened well in the newest scene can be seen. */
let moment = 0;
const autoJoined = new Set();
/** Came in while a shift was on: they watch, and only take a seat when they ask for one. */
let watchOnly = false;
const modalStack = [];

const connected = () => ready && socket?.readyState === WebSocket.OPEN;
const seated = () => !!view?.players.some((p) => p.id === myId());
const isHost = () => !!view && myId() === view.hostId;
const playing = () => view?.game?.phase === 'playing';
const mine = () => view?.game?.me ?? null;
const memberOf = (id) => view?.game?.members.find((m) => m.id === id) ?? null;
const myTurn = () => playing() && view.game.turnId === myId();
const canAct = () => connected() && !pending && myTurn();
const cardById = (id) => mine()?.hand.find((card) => card.id === id) ?? null;
const picked = () => (pick ? cardById(pick.card) : null);
const turnsAt = (card, cell) => card.spots.find((spot) => spot.cell === cell)?.turns ?? null;
const canSit = () => !!profile && !!view && !seated() && !view.you?.removed && !playing();
const readRoom = () => {
  const raw = location.hash.slice(1).split(':')[0];
  return /^[A-Za-z0-9]{4}$/.test(raw) ? raw.toUpperCase() : '';
};
function clearPending() { pending = false; clearTimeout(pendingTimer); }
function clearPlan() { pick = null; bin = null; looking = null; }

// ---------- Networking ----------
function send(type, data = {}) {
  if (!connected()) { toast('Reconnecting… try again in a moment', 'error'); return false; }
  if (pending) return false;
  pending = true;
  socket.send(JSON.stringify({ type, ...data, ...(view.game ? { gameId: view.game.id, revision: view.revision } : {}) }));
  pendingTimer = setTimeout(() => {
    clearPending();
    toast('No response yet. Reconnecting to confirm the latest state…', 'error');
    socket?.close();
  }, 8000);
  render();
  return true;
}

function stop() {
  generation++;
  clearTimeout(retryTimer);
  clearInterval(heartbeat);
  clearPending();
  if (socket) { socket.onclose = null; socket.onmessage = null; try { socket.close(); } catch { /* closed */ } socket = null; }
  ready = false;
}

function setConn(online, label) {
  const dot = $('tb-conn');
  dot.classList.toggle('offline', !online);
  dot.title = label;
  dot.setAttribute('aria-label', label);
}

function connect() {
  stop();
  if (!room || fatal || window.FC_MOVED) return;
  const current = generation;
  setConn(false, 'Connecting…');
  const params = new URLSearchParams({ room });
  const token = FunAuth.token();
  if (token) params.set('token', token);
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/slowleak/ws?${params}`);
  socket = ws;
  ws.onopen = () => {
    if (current !== generation) return;
    lastMessage = Date.now();
    heartbeat = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastMessage > 40000) { ws.close(); return; }
      ws.send('ping');
    }, 15000);
  };
  ws.onmessage = (event) => {
    if (current !== generation) return;
    lastMessage = Date.now();
    if (event.data === 'pong') return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === 'error') {
      clearPending();
      leaving = false;
      toast(message.message || 'That did not work. Please try again.', 'error');
      render();
    } else if (message.type === 'state') onState(message);
  };
  ws.onclose = (event) => {
    if (current !== generation) return;
    ready = false;
    clearInterval(heartbeat);
    clearPending();
    if ([4404, 4409].includes(event.code)) {
      fatal = true;
      setConn(false, 'Disconnected');
      showFatal(event.code);
    } else {
      setConn(false, 'Connection interrupted · reconnecting…');
      retryTimer = setTimeout(connect, retryDelay);
      retryDelay = Math.min(retryDelay * 1.7, 8000);
    }
    render();
  };
  ws.onerror = () => { /* the close event drives retries */ };
}

function showFatal(code) {
  // The overlay must be reachable: close any dialog, and hold back results still on their way, so nothing makes it inert.
  clearTimeout(overTimer);
  overTimer = 0;
  confirmDone?.(false);
  for (const modal of document.querySelectorAll('.sl-modal:not(.hidden)')) hideModal(modal.id);
  $('reconnect-message').textContent = code === 4409 ? 'This room is open in another tab or device.'
    : 'This room no longer exists. Create a new one, or check your invite.';
  show('btn-reconnect', code === 4409);
  show('btn-reconnect-home', true);
  $('overlay-reconnect').querySelector('.spinner').classList.add('hidden');
  show('overlay-reconnect', true);
}
function hideFatal() {
  show('overlay-reconnect', false);
  $('overlay-reconnect').querySelector('.spinner').classList.remove('hidden');
}

// ---------- Incoming state ----------
function onState(next) {
  if (view && next.revision < view.revision) return;
  const prev = view;
  const g = next.game;
  // Signing in or out elsewhere can bring this tab back as someone else. A watcher's id changes on every connection, but they have no secrets.
  const sameViewer = prev?.you?.id === next.you?.id || !(prev?.game?.me || g?.me);
  const sameShift = !!g && prev?.game?.id === g.id && sameViewer;
  view = next;
  roleHidden = !!g?.me && covered.get();
  ready = true;
  retryDelay = 800;
  clearPending();
  setConn(true, 'Live · room synced');

  if (leaving && !seated()) { leaving = false; goHome(); return; }
  if (g && !seated()) watchOnly = true;
  if (profile && !seated() && !g && !watchOnly && !view.you?.removed && !autoJoined.has(room)) {
    autoJoined.add(room);
    socket.send(JSON.stringify({ type: 'join' }));
  }
  if (prev?.players.some((p) => p.id === prev.you?.id) && view.you?.removed) toast('The host removed you from this room. You can keep watching.', 'error');
  if (prev?.game?.phase === 'playing' && !g) toast('The host ended the shift. No points this time.');

  clearTimeout(skipTimer);
  skipFrom = next.skipIn == null ? Infinity : performance.now() + next.skipIn;
  if (next.skipIn) skipTimer = setTimeout(render, next.skipIn + 50);

  if (!sameShift) {
    clearPlan();
    clearTimeout(overTimer);
    overTimer = 0;
    overDismissed = false;
    closeShiftDialogs();
    hideModal('modal-over');
  } else if (g.phase === 'finished' && prev.game.phase !== 'finished') closeShiftDialogs(); // nothing left to tell or point at
  keepPlan();
  render();
  if (sameShift) announce(prev.game, g);
  if (g?.phase === 'playing' && g.me && !seen.has(g.id)) {
    seen.add(g.id);
    showRole();
  }
  if (g?.phase === 'finished' && !overDismissed) {
    // Let the last pipe fill first; later broadcasts (presence, joins) must not cut it short.
    if (sameShift && prev.game.phase !== 'finished') overTimer = setTimeout(() => { overTimer = 0; syncOver(); }, motionOK() ? moment + 1900 : 200);
    else if (!overTimer) syncOver();
  }
}

/** Close everything private to this shift, and leave nothing of it behind in the page. */
function closeShiftDialogs() {
  peek = null;
  memberOpen = null;
  for (const id of ['modal-role', 'modal-peek', 'modal-member']) hideModal(id);
  for (const id of ['role-title', 'role-goal', 'role-tips', 'peek-art', 'peek-title', 'peek-body', 'btn-say-good', 'btn-say-bad', 'member-facts', 'hand']) $(id).replaceChildren();
  $('role-art').removeAttribute('src');
  $('modal-role').classList.remove('bad');
}

/** Keep a planned move only while it is still possible on the new site. */
function keepPlan() {
  const card = playing() ? picked() : null;
  const locked = memberOf(myId())?.locked;
  if (!card || (card.spots && locked)) pick = null;
  else if (card.spots ? pick.cell != null && !turnsAt(card, pick.cell)?.includes(pick.turn) : pick.target != null && !card.targets.includes(pick.target)) pick = { card: card.id };
  bin = bin && myTurn() ? bin.filter((id) => cardById(id)) : null;
}

/** Sounds, toasts and motion for what happened since the previous view of this shift. */
function announce(before, after) {
  // The log is capped, so count forward from the last entry both views share.
  const shared = before.log.length ? after.log.length - newerThan(before.log, after.log) : 0;
  const news = after.log.slice(shared);
  const wait = moment, shift = after.id;
  const later = (run) => { if (wait > 0) setTimeout(() => { if (view?.game?.id === shift) run(); }, wait); else run(); };
  for (const e of news) {
    if (e.t === 'burst') later(() => toast(`💥 ${eventText(e)}`, 'bad'));
    else if (e.t === 'well') later(() => toast(`${e.spring ? '💧' : '🕳️'} ${eventText(e)}`, e.spring ? 'good' : ''));
    else if (e.t === 'lock' && e.target === myId()) toast(`🔒 ${eventText(e)}. Play a key, or bin two cards to break it.`, 'bad');
    else if (e.t === 'unlock' && e.target === myId() && e.by !== myId()) toast(`🔑 ${eventText(e)}`, 'good');
    else if (e.t === 'say' && e.by !== myId()) toast(`💬 ${eventText(e)}`);
    else if (e.t === 'dry') toast(`⏳ ${eventText(e)}`, 'bad');
    else if (e.t === 'skip' && e.by === myId()) toast(eventText(e), 'error');
  }
  const has = (type) => news.some((e) => e.t === type);
  if (after.phase === 'finished' && before.phase !== 'finished') {
    const won = after.me && (after.me.role === 'crew') === (after.winner === 'crew');
    if (after.me) setTimeout(() => sfx.play(won ? 'win' : 'lose'), wait + 250);
  } else if (has('burst')) { sfx.play('lay'); later(() => sfx.play('burst')); }
  else if (has('lock') || has('unlock')) sfx.play('lock');
  else if (has('well')) later(() => sfx.play('water'));
  else if (has('fix')) sfx.play('water');
  else if (has('lay')) sfx.play('lay');
  if (after.turnId === myId() && before.turnId !== myId()) setTimeout(() => sfx.play('turn'), 350);
  if (after.me && before.me && after.me.intel.length > before.me.intel.length) {
    // “Hide role” covers what you have just learned as well.
    if (roleHidden) toast('You learned something. Tap “Show role” when nobody’s looking.');
    else showPeek(after.me.intel.length - 1);
  }
}
/** How many entries at the end of `after` are not in `before`. Both are the tail of one growing list. */
function newerThan(before, after) {
  const tail = JSON.stringify(before.at(-1));
  for (let extra = Math.max(0, after.length - before.length); extra < after.length; extra++) {
    const at = after.length - 1 - extra;
    if (JSON.stringify(after[at]) !== tail) continue;
    const span = Math.min(before.length, at + 1);
    if (JSON.stringify(before.slice(-span)) === JSON.stringify(after.slice(at + 1 - span, at + 1))) return extra;
  }
  return after.length;
}

/**
 * For each square, its channels that hold water, with the side each is fed by and its distance from the pump.
 * A burst pipe only fills as far as the break: `ends` is the fed side and `whole` the channel it used to be.
 */
function currents(g) {
  const runs = g.board.map(() => []);
  const queue = [{ cell: g.pump, ends: 14, depth: 0 }];
  runs[g.pump].push({ cell: g.pump, ends: 15, from: 0, depth: 0 });
  for (let i = 0; i < queue.length; i++) {
    const { cell, ends, depth } = queue[i];
    for (let side = 0; side < 4; side++) {
      const column = cell % g.cols;
      if (!(ends & (1 << side)) || (side === 1 && column === g.cols - 1) || (side === 3 && column === 0)) continue;
      const next = cell + [-g.cols, 1, g.cols, -1][side];
      const pipe = g.board[next];
      if (!pipe) continue;
      const from = (side + 2) % 4;
      const channel = Art.channels(pipe.kind, pipe.turn).find((c) => c & (1 << from));
      if (!channel || runs[next].some((c) => c.ends & (pipe.burst ? 1 << from : channel))) continue;
      const run = { cell: next, from, depth: depth + 1, ...(pipe.burst ? { ends: 1 << from, short: true, whole: channel } : { ends: channel }) };
      runs[next].push(run);
      queue.push(run);
    }
  }
  return runs;
}

// ---------- Screens ----------
function showScreen(id) {
  for (const screen of document.querySelectorAll('.screen')) screen.classList.toggle('active', screen.id === id);
  document.body.dataset.screen = id;
}

function placeLogin() {
  // Signed-out visitors in a room can sign in from the lobby without losing the invite.
  const login = $('login-section');
  if (room && !profile) { if (login.parentElement.id !== 'lobby-login') $('lobby-login').append(login); }
  else if (login.parentElement.id === 'lobby-login') $('game-section').before(login);
}

function render() {
  placeLogin();
  show('top-bar', !!room);
  document.body.classList.toggle('sl-private', roleHidden);
  document.title = myTurn() ? '● Your turn · Slow Leak' : 'Slow Leak · funCentral';
  if (!room) { showScreen('screen-home'); return; }
  renderTopBar();
  warmPictures();
  if (!view?.game) { site.stop(); showScreen('screen-lobby'); renderLobby(); return; }
  showScreen('screen-game');
  renderGame();
}

function renderTopBar() {
  $('tb-room').textContent = room;
  const me = view?.players.find((p) => p.id === myId());
  $('tb-name').textContent = me ? `${me.name}${view.shift ? ` · Shift ${view.shift}` : ''}` : profile ? 'Watching' : 'Watching as guest';
  const sound = $('btn-sound');
  sound.textContent = sfx.on ? '🔊' : '🔇';
  sound.setAttribute('aria-pressed', String(sfx.on));
  sound.title = sfx.on ? 'Sound effects on' : 'Sound effects off';
  const watchers = view?.watchers || 0;
  show('tb-watchers', watchers > 0);
  $('tb-watchers').textContent = `👁 ${watchers}`;
  $('tb-watchers').title = `${watchers} watching`;
  show('btn-results', view?.game?.phase === 'finished');
}

/** A player's portrait for this room: the hard hat carries their colour. */
function avatar(id, online) {
  const node = icon('sl-avatar', Art.face(seatOf(id)));
  node.style.setProperty('--seat', seatColor(id));
  node.append(el('span', `status-dot ${online ? 'online' : 'offline'}`));
  return node;
}

/** Fetch the big pictures while people wait in the lobby. Both roles, so the request says nothing about anyone. */
let warmed = false;
function warmPictures() {
  if (warmed) return;
  warmed = true;
  for (const name of ['role-crew', 'role-saboteur', 'win-crew', 'win-saboteurs']) new Image().src = `/slowleak/art/${name}.webp?v=1`;
}

// ---------- Lobby ----------
/** Why a shift cannot start yet, in words for the host and for everyone else. Empty when it can. */
function startBlock() {
  const missing = view.minPlayers - view.players.length;
  if (missing > 0) return `You need ${plural(missing, 'more player')} to start.`;
  if (view.players.some((p) => !p.connected)) return isHost() ? 'Wait for offline players, or remove them to start.' : 'Waiting for everyone to be online.';
  return '';
}

function renderLobby() {
  $('lobby-code').textContent = room;
  if (!view) {
    $('lobby-count').textContent = '';
    $('lobby-roles').textContent = '';
    $('lobby-roster').replaceChildren(el('div', 'sl-open-slot', 'Connecting to the room…'));
    $('lobby-wait').textContent = '';
    show('btn-start', false);
    show('btn-take-seat', false);
    return;
  }
  const busy = !connected() || pending;
  $('lobby-count').textContent = `Players · ${view.players.length}/${view.maxPlayers}`;
  const rows = view.players.map((p) => {
    const row = el('div', 'sl-seat');
    const name = el('div', 'sl-seat-name', p.name);
    if (p.id === myId()) name.append(el('span', 'sl-tag', 'you'));
    if (p.id === view.hostId) name.append(el('span', 'sl-tag host', '👑 host'));
    name.append(el('span', 'sl-seat-meta', `${p.connected ? 'Online' : 'Offline'}${view.shift ? ` · ${plural(p.points, 'point')}` : ''}`));
    row.append(avatar(p.id, p.connected), name);
    if (isHost() && p.id !== myId()) {
      const kick = el('button', 'kick-btn', '✕');
      kick.type = 'button';
      kick.setAttribute('aria-label', `Remove ${p.name} from room`);
      kick.disabled = busy;
      kick.onclick = async () => {
        if (await askConfirm({ title: `Remove ${p.name}?`, body: 'They can still watch with the invite, but can’t rejoin this room.', ok: 'Remove', danger: true })) send('kick', { playerId: p.id });
      };
      row.append(kick);
    }
    return row;
  });
  $('lobby-roster').replaceChildren(...(rows.length ? rows : [el('div', 'sl-open-slot', 'No players have joined yet')]));
  $('lobby-roles').textContent = view.saboteurs ? `With ${view.players.length} players, ${view.saboteurs === 1 ? 'one of you is a saboteur' : `${view.saboteurs} of you are saboteurs`}.` : 'Three to ten players. One to three of you will be saboteurs.';
  const full = view.players.length >= view.maxPlayers, blocked = startBlock();
  show('btn-start', isHost());
  $('btn-start').disabled = !!blocked || busy;
  show('btn-take-seat', canSit());
  $('btn-take-seat').disabled = busy || full;
  $('lobby-wait').textContent = !connected() ? 'Reconnecting…'
    : view.you?.removed ? 'The host removed you from this room. You can keep watching.'
    : !profile ? 'You’re watching. Sign in with Telegram below to play.'
    : !seated() ? full ? 'This room is full. You can watch.' : 'You’re watching. Join this room to play.'
    : blocked || (isHost() ? 'Everyone’s here. Start when you’re ready.' : `Waiting for ${nameOf(view.hostId)} to start.`);
}

// ---------- Shift ----------
function renderGame() {
  const g = view.game;
  renderStatus(g);
  renderTank(g);
  renderBoard(g);
  renderCrew(g);
  renderDock(g);
  renderKnow(g);
  $('log').replaceChildren(...[...g.log].reverse().map((e) => el('li', `sl-log-${e.t}`, eventText(e))));
  show('btn-abandon', isHost() && playing());
  $('btn-abandon').disabled = !connected() || pending;
  if (memberOpen) renderMember();
}

function renderStatus(g) {
  const over = g.phase === 'finished';
  const turn = $('turn-text');
  turn.textContent = over ? (g.winner === 'crew' ? 'The crew struck water' : 'The saboteurs win') : myTurn() ? 'Your turn' : `${upper(whose(g.turnId))} turn`;
  turn.classList.toggle('mine', myTurn());
  const last = g.log.findLast((e) => e.t !== 'end');
  $('last-text').textContent = last ? eventText(last).replace(/[^!]$/, '$&.') : '';
  const chip = $('btn-role');
  chip.classList.toggle('hidden', !g.me);
  if (!g.me) return;
  chip.replaceChildren(icon('sl-role-icon', Art.role(roleHidden ? 'crew' : g.me.role)), el('span', '', roleHidden ? 'Show role' : g.me.role === 'crew' ? 'Crew' : 'Saboteur'));
  chip.classList.toggle('bad', !roleHidden && g.me.role === 'saboteur');
  chip.classList.toggle('covered', roleHidden);
  chip.setAttribute('aria-pressed', String(roleHidden));
  chip.setAttribute('aria-label', roleHidden ? 'Your role is hidden. Show it' : `You are ${roleVerdict(g.me.role === 'crew')}. Hide it from anyone looking`);
  chip.title = roleHidden ? 'Show your role' : 'Hide your role and secrets';
}

function renderTank(g) {
  const tank = $('tank');
  tank.style.setProperty('--level', String(g.tank / g.tankSize));
  tank.classList.toggle('low', g.tank / g.tankSize <= 0.25);
  $('tank-left').textContent = String(g.tank);
  tank.setAttribute('aria-label', `Tank: ${plural(g.tank, 'card')} left of ${g.tankSize}`);
  $('tank-note').textContent = g.phase === 'finished' ? '' : g.lastTurns != null ? `Last lap: ${plural(g.lastTurns, 'turn')} left` : 'cards left in the tank';
  $('tank-note').classList.toggle('urgent', g.lastTurns != null);
}

function buildBoard(g) {
  const board = $('board');
  const label = (cls, text) => { const node = el('span', cls, text); node.setAttribute('aria-hidden', 'true'); board.append(node); };
  for (let cell = 0; cell < g.board.length; cell++) {
    if (cell % g.cols === 0) label('sl-row', String(cell / g.cols + 1));
    const node = el('button', 'sl-cell');
    node.type = 'button';
    node.dataset.cell = String(cell);
    cells.push(node);
    board.append(node);
  }
  label('sl-row', '');
  for (let column = 0; column < g.cols; column++) label('sl-col', 'ABCDEFGHIJ'[column]);
}

/** Which sides a pipe joins, e.g. “joins up, right and down”. A pipe with two channels lists them apart. */
function joins(kind, turn) {
  return `joins ${Art.channels(kind, turn).map((ends) => listed(['up', 'right', 'down', 'left'].filter((_, side) => ends & (1 << side)))).join(', and separately ')}`;
}

/** Everything a player can tell about one square, for the hint line and for screen readers. */
function describe(g, cell) {
  if (cell === g.pump) return 'the pump. Water leaves it left, right and down';
  const index = g.wells.findIndex((well) => well.cell === cell);
  if (index >= 0) {
    const well = g.wells[index];
    const known = g.me?.intel.find((i) => i.about === 'well' && i.well === index);
    const parts = [`the ${WELL[index]} well, ${well.spring === null ? 'not reached yet' : well.spring ? 'the spring' : 'dry'}`];
    for (const good of [true, false]) {
      const by = well.says.filter((s) => s.good === good).map((s) => who(s.by));
      if (by.length) parts.push(`${listed(by)} said it’s ${wellVerdict(good)}`);
    }
    if (known && !roleHidden && well.spring === null) parts.push(`You looked: it’s ${wellVerdict(known.good)}`);
    return parts.join('. ');
  }
  const pipe = g.board[cell];
  if (!pipe) return 'bare ground';
  const state = pipe.burst ? 'burst, a dead end until it’s fixed' : g.wet[cell] ? 'holds water' : 'dry';
  return `${kindName(pipe.kind)} laid by ${whom(pipe.by)}, ${state}${pipe.fixed ? ', repaired' : ''}, ${joins(pipe.kind, pipe.turn)}${pipe.cracked && !roleHidden ? '. Cracked, but it hasn’t burst yet' : ''}`;
}

function renderBoard(g) {
  if (!cells.length) buildBoard(g);
  const card = picked(), runs = currents(g);
  const legal = new Set(card?.spots?.map((spot) => spot.cell) ?? []);
  const aims = new Set(card?.kind === 'wrench' ? card.targets : card?.kind === 'rod' ? card.targets.map((i) => g.wells[i].cell) : []);
  const fresh = g.log.findLast((e) => e.cell != null)?.cell;
  const chosen = card?.spots ? pick.cell : card?.kind === 'rod' && pick.target != null ? g.wells[pick.target].cell : card?.kind === 'wrench' ? pick.target : null;
  const ghost = card?.spots && chosen != null ? { cell: chosen, kind: card.kind, turn: pick.turn, cracked: card.cracked && !roleHidden } : null;
  moment = site.show({
    id: g.id, cols: g.cols, rows: g.rows, pump: g.pump, runs, ghost,
    board: g.board.map((pipe) => pipe && { ...pipe, cracked: pipe.cracked && !roleHidden }),
    wells: g.wells.map((well) => ({ cell: well.cell, state: well.spring === null ? 'closed' : well.spring ? 'spring' : 'dry' })),
  }, { calm: matchMedia('(prefers-reduced-motion: reduce)').matches });
  cells.forEach((node, cell) => {
    const pipe = g.board[cell], index = g.wells.findIndex((well) => well.cell === cell);
    let marks = '';
    if (index >= 0) {
      const well = g.wells[index], says = (good) => well.says.filter((s) => s.good === good).length;
      const known = well.spring === null && g.me?.intel.find((i) => i.about === 'well' && i.well === index);
      marks = (known ? `<i class="sl-eye ${known.good ? 'good' : 'bad'}">${known.good ? '👁 💧' : '👁 ✕'}</i>` : '')
        + (well.says.length ? `<i class="sl-says">${says(true) ? `<b class="good">💧${says(true)}</b>` : ''}${says(false) ? `<b class="bad">✕${says(false)}</b>` : ''}</i>` : '');
    } else if (pipe) marks = `<i class="sl-by" style="--seat:${seatColor(pipe.by)}"></i>`;
    if (node.marks !== marks) { node.marks = marks; node.innerHTML = marks; }
    node.className = ['sl-cell', legal.has(cell) && 'legal', aims.has(cell) && 'aim', chosen === cell && 'chosen', ghost?.cell === cell && 'ghost', cell === fresh && 'fresh', looking === cell && 'looking', index >= 0 && 'well'].filter(Boolean).join(' ');
    node.tabIndex = cell === cursor ? 0 : -1;
    const extra = ghost?.cell === cell ? `, your ${kindName(card.kind)} is placed here, ${joins(card.kind, pick.turn)}` : legal.has(cell) ? `, your ${kindName(card.kind)} fits here` : '';
    node.setAttribute('aria-label', `${spotName(cell)}, ${describe(g, cell)}${extra}`);
  });
}

function finger(count) {
  const node = icon('finger', Art.pointer());
  node.append(el('b', '', String(count)));
  return node;
}

function renderCrew(g) {
  const card = picked();
  const aims = new Set(card && ['padlock', 'key', 'badge'].includes(card.kind) ? card.targets : []);
  keyed($('crew'), g.members, (m) => `${g.id} ${m.id}`, (m) => {
    const node = el('button');
    node.type = 'button';
    node.append(avatar(m.id, true), el('span', 'sl-member-name'), el('span', 'sl-member-marks'), icon('sl-chains', Art.chains()));
    node.onclick = () => chooseMember(m.id);
    return node;
  }, (node, m) => {
    const online = view.players.find((p) => p.id === m.id)?.connected ?? false;
    const [face, name, marks] = node.children;
    const suspects = g.members.filter((other) => other.pointing === m.id).length;
    face.lastElementChild.className = `status-dot ${online ? 'online' : 'offline'}`;
    name.textContent = m.id === myId() ? 'You' : nameOf(m.id);
    marks.replaceChildren(...[
      suspects && finger(suspects), m.role && icon('sl-mini-role', Art.role(m.role)),
    ].filter(Boolean));
    node.className = ['sl-member', g.turnId === m.id && 'turn', m.locked && 'locked', !online && 'offline', m.role === 'saboteur' && 'bad',
      aims.has(m.id) && 'aim', aims.has(m.id) && pick.target === m.id && 'chosen', mine()?.mates.includes(m.id) && !roleHidden && 'mate'].filter(Boolean).join(' ');
    node.setAttribute('aria-label', [m.id === myId() ? `You, ${nameOf(m.id)}` : nameOf(m.id), g.turnId === m.id && 'taking a turn', m.locked && 'padlocked', !online && 'offline',
      m.role && roleVerdict(m.role === 'crew'), suspects && `${plural(suspects, 'player')} pointing at ${m.id === myId() ? 'you' : 'them'}`, m.pointing && `pointing at ${whom(m.pointing)}`].filter(Boolean).join(', '));
  });
}

function toolLine(card) {
  const g = view.game, target = pick.target;
  if (target == null) return card.targets.length ? TOOL[card.kind].ask : TOOL[card.kind].none;
  switch (card.kind) {
    case 'padlock': return `Padlock ${nameOf(target)}?`;
    case 'key': return target === myId() ? 'Take your own padlock off?' : `Unlock ${whose(target)} toolbox?`;
    case 'badge': return `Check ${whose(target)} badge?`;
    case 'rod': return `Look into the ${WELL[target]} well?`;
    default: return g.board[target].burst ? `Fix the burst pipe at ${spotName(target)}, or take it out?` : `Take out the ${kindName(g.board[target].kind)} at ${spotName(target)}?`;
  }
}
const TOOL_VERB = { padlock: 'Padlock', key: 'Unlock', badge: 'Check badge', rod: 'Look inside', wrench: 'Fix it' };

function hintText(g) {
  const card = picked(), locked = memberOf(myId())?.locked;
  if (!connected()) return 'Reconnecting…';
  if (looking != null) {
    const fit = card?.spots && playing() && !g.board[looking] && looking !== g.pump ? ` The ${kindName(card.kind)} doesn’t fit there.` : '';
    return `${spotName(looking)}: ${describe(g, looking)}.${fit}`;
  }
  if (g.phase === 'finished') return 'Shift over. Tap any pipe or well to look it over.';
  if (!g.me) return `You’re watching.${canSit() || view.you?.removed ? '' : profile ? ' You can take a seat when the shift ends.' : ' Sign in from the lobby between shifts to play.'}`;
  if (bin) return `Choose one or two cards to bin, face down.${locked ? ' Two at once breaks the padlock.' : ''}`;
  if (card?.spots) {
    if (!card.spots.length) return `The ${kindName(card.kind)} doesn’t fit anywhere right now.`;
    if (pick.cell == null) return `Tap a glowing square to place the ${kindName(card.kind)}.${card.cracked && !roleHidden ? ' This one is cracked.' : ''}`;
    const turns = turnsAt(card, pick.cell).length > 1 ? 'Tap it again to turn it.' : 'It only fits this way.';
    return myTurn() ? turns : `${turns} You can lay it on your turn.`;
  }
  if (card) return toolLine(card);
  if (!myTurn()) return `${nameOf(g.turnId)} is choosing. You can tap a card to plan ahead.`;
  if (locked) return 'You’re padlocked. Play a key or another tool, or bin two cards to break it.';
  return 'Tap a card to play it.';
}

function renderDock(g) {
  const me = g.me, over = g.phase === 'finished', turn = myTurn(), card = picked();
  const locked = memberOf(myId())?.locked, busy = !connected() || pending;
  $('dock').classList.toggle('mine', turn);
  $('dock-hint').textContent = hintText(g);
  $('hand').classList.toggle('hidden', !me || over);
  if (me && !over) {
    keyed($('hand'), me.hand, (c) => `${g.id} ${c.id}`, (c) => {
      const node = el('button', 'sl-card');
      node.type = 'button';
      node.append(icon('sl-card-art', Art.isPipe(c.kind) ? Art.pipe(c.kind, { cracked: c.cracked }) : Art.tool(c.kind)), el('span', 'sl-card-name', cardName(c.kind)));
      if (c.cracked) node.append(el('span', 'sl-card-crack', 'cracked'));
      node.onclick = () => chooseCard(c.id);
      if (motionOK()) node.animate([{ transform: 'translateY(26px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 260, easing: 'ease-out' });
      return node;
    }, (node, c) => {
      const on = bin ? bin.includes(c.id) : pick?.card === c.id;
      const stuck = !bin && (c.spots ? locked || !c.spots.length : !c.targets.length);
      node.className = ['sl-card', c.spots ? 'pipe' : 'tool', on && 'on', bin && on && 'binning', stuck && 'stuck'].filter(Boolean).join(' ');
      node.setAttribute('aria-pressed', String(on));
      node.setAttribute('aria-label', `${cardName(c.kind)}${c.cracked && !roleHidden ? ', cracked' : ''}${bin ? '' : c.spots ? locked ? ', padlocked' : c.spots.length ? `, fits ${plural(c.spots.length, 'square')}` : ', doesn’t fit anywhere' : c.targets.length ? '' : ', nothing to use it on'}`);
    });
  }

  const place = turn && !bin && card;
  const wrench = place && card.kind === 'wrench' && pick.target != null;
  const play = $('btn-play');
  const label = bin ? (turn && bin.length ? `Bin ${plural(bin.length, 'card')}` : 'Bin cards')
    : !place ? '' : card.spots ? pick.cell != null ? `Lay at ${spotName(pick.cell)}` : ''
    : pick.target == null || (wrench && !g.board[pick.target].burst) ? '' : TOOL_VERB[card.kind];
  play.textContent = label;
  show('btn-play', !!label);
  play.disabled = busy || (!!bin && !bin.length);
  show('btn-turn', !bin && !!card?.spots && pick.cell != null && turnsAt(card, pick.cell).length > 1);
  show('btn-remove', !!wrench);
  $('btn-remove').disabled = busy;
  show('btn-bin', turn);
  $('btn-bin').textContent = bin ? 'Back' : 'Bin cards…';
  $('btn-bin').disabled = busy;
  const stalled = !!me && playing() && !turn && performance.now() >= skipFrom;
  show('btn-skip', stalled);
  $('btn-skip').textContent = stalled ? `Skip ${whose(g.turnId)} turn` : '';
  $('btn-skip').disabled = busy;
  show('btn-dock-results', over);
  show('btn-dock-seat', over && canSit());
  $('btn-dock-seat').disabled = busy || view.players.length >= view.maxPlayers;
}

function renderKnow(g) {
  const box = $('know');
  if (!g.me) { box.replaceChildren(el('p', 'sl-fine', g.phase === 'finished' ? 'Everything is out in the open now.' : 'You’re watching. Roles come out when the shift ends.')); return; }
  if (roleHidden) { box.replaceChildren(el('p', 'sl-fine', 'Hidden. Tap “Show role” to see it again.')); return; }
  const { role, mates, intel } = g.me;
  const saboteurs = g.saboteurs === 1 ? 'one saboteur' : `${g.saboteurs} saboteurs`;
  const nodes = [el('p', `sl-know-role ${role === 'crew' ? '' : 'bad'}`, role === 'crew' ? `You’re crew. There ${g.saboteurs === 1 ? 'is' : 'are'} ${saboteurs} on this shift.`
    : mates.length ? `You’re a saboteur with ${listed(mates.map(nameOf))}.` : 'You’re the only saboteur.')];
  intel.forEach((item, index) => {
    const row = el('div', 'sl-know-item');
    const subject = item.about === 'well' ? `${upper(WELL[item.well])} well` : nameOf(item.playerId);
    const verdict = item.about === 'well' ? wellVerdict : roleVerdict;
    row.append(el('b', item.good ? 'good' : 'bad', `${subject}: ${verdict(item.good)}`));
    if (item.said !== null) row.append(el('span', 'sl-fine', item.said === item.good ? 'You told the crew.' : `You told the crew: ${verdict(item.said)}.`));
    else if (playing()) {
      const tell = el('button', 'sl-tell', 'Tell the crew');
      tell.type = 'button';
      tell.onclick = () => showPeek(index);
      row.append(tell);
    }
    nodes.push(row);
  });
  if (!intel.length) nodes.push(el('p', 'sl-fine', 'Dowsing rods and badge checks add secrets here.'));
  box.replaceChildren(...nodes);
}

// ---------- Choosing a move ----------
function chooseCard(id) {
  const card = cardById(id);
  if (!card || !playing()) return;
  looking = null;
  if (bin) bin = bin.includes(id) ? bin.filter((other) => other !== id) : [...bin, id].slice(-2);
  else if (pick?.card === id) pick = null;
  else if (card.spots && memberOf(myId()).locked) toast('You’re padlocked. Play a key or another tool, or bin two cards to break it.', 'error');
  else pick = { card: id };
  sfx.play('tap');
  renderGame();
}

function chooseCell(cell) {
  const g = view?.game, card = picked();
  if (!g) return;
  cursor = cell;
  looking = null;
  if (bin) looking = cell;
  else if (card?.spots) {
    const turns = playing() ? turnsAt(card, cell) : null;
    if (!turns) looking = cell;
    else if (pick.cell === cell) turnPipe();
    else {
      // Start with the way the last pipe was turned, else with one that heads down towards the wells.
      const down = turns.find((turn) => Art.channels(card.kind, turn).some((ends) => ends & 4));
      pick = { card: card.id, cell, turn: turns.includes(lastTurn) ? lastTurn : down ?? turns[0] };
    }
  } else {
    const target = card?.kind === 'rod' ? g.wells.findIndex((well) => well.cell === cell) : cell;
    if (card && ['rod', 'wrench'].includes(card.kind) && card.targets.includes(target)) pick = { card: card.id, target };
    else looking = cell;
  }
  sfx.play('tap');
  renderGame();
}

function turnPipe() {
  const card = picked();
  if (!card?.spots || pick.cell == null) return;
  const turns = turnsAt(card, pick.cell);
  pick.turn = turns[(turns.indexOf(pick.turn) + 1) % turns.length];
  lastTurn = pick.turn;
  looking = null;
}

function chooseMember(id) {
  const card = picked();
  if (!bin && card && ['padlock', 'key', 'badge'].includes(card.kind) && card.targets.includes(id)) {
    looking = null;
    pick = { card: card.id, target: id };
    sfx.play('tap');
    renderGame();
  } else showMember(id);
}

function playChosen(mode) {
  if (!canAct()) return;
  if (bin) { if (bin.length) send('bin', { cards: bin }); return; }
  const card = picked();
  if (!card) return;
  if (card.spots) { if (pick.cell != null) send('lay', { card: card.id, cell: pick.cell, turn: pick.turn }); }
  else if (pick.target != null) send('use', { card: card.id, target: pick.target, ...(card.kind === 'wrench' ? { mode } : {}) });
}

// ---------- Role, secrets and players ----------
function showRole() {
  const { role, mates } = view.game.me, crew = role === 'crew', count = view.game.saboteurs;
  $('role-art').src = `/slowleak/art/role-${role}.webp?v=1`;
  $('modal-role').classList.toggle('bad', !crew);
  $('role-title').textContent = crew ? 'You’re crew' : 'You’re a saboteur';
  $('role-goal').textContent = crew ? 'Get water to the spring before the tank runs dry.' : 'Keep water away from the spring until the tank runs dry.';
  const tips = crew ? [
    `${count === 1 ? 'One player is a saboteur' : `${count} players are saboteurs`}, and they can see which pipes are cracked. You can’t, not even in your own hand.`,
    'One pipe in five is cracked. It holds until water runs through it, then bursts.',
    'Point at whoever you suspect. Being right when the shift ends earns a point.',
  ] : [
    mates.length ? `You’re working with ${listed(mates.map(nameOf))}.` : 'You’re on your own.',
    'Only saboteurs see cracks. Lay a cracked pipe and it looks fine until water runs through it.',
    'Crew lay cracked pipes too, by accident. A burst won’t prove it was you.',
  ];
  $('role-tips').replaceChildren(...tips.map((tip) => el('li', '', tip)));
  showModal('modal-role');
}

function showPeek(index) {
  const item = view?.game?.me?.intel[index];
  if (!item || item.said !== null || !playing()) return;
  peek = index;
  const well = item.about === 'well';
  $('peek-art').innerHTML = well ? Art.well(item.good ? 'spring' : 'dry') : Art.face(seatOf(item.playerId)) + Art.role(item.good ? 'crew' : 'saboteur');
  $('peek-title').textContent = well ? `The ${WELL[item.well]} well is ${wellVerdict(item.good)}` : `${nameOf(item.playerId)} is ${roleVerdict(item.good)}`;
  $('peek-body').textContent = 'You can tell the crew once, now or later. True or not, they only have your word for it.';
  const line = (good) => well ? `Say it’s ${wellVerdict(good)}` : `Say ${nameOf(item.playerId)} is ${roleVerdict(good)}`;
  $('btn-say-good').textContent = line(true);
  $('btn-say-bad').textContent = line(false);
  showModal('modal-peek');
}

function tell(good) {
  if (peek === null) return;
  const index = peek;
  if (send('say', { index, good })) { peek = null; hideModal('modal-peek'); }
}

function showMember(id) {
  if (!memberOf(id)) return;
  memberOpen = id;
  renderMember();
  showModal('modal-member');
}
function hideMember() { memberOpen = null; hideModal('modal-member'); }

function renderMember() {
  const g = view.game, m = memberOf(memberOpen), id = memberOpen, self = id === myId();
  if (!m) { hideMember(); return; }
  const online = view.players.find((p) => p.id === id)?.connected ?? false;
  $('member-art').innerHTML = Art.face(seatOf(id));
  $('member-art').style.setProperty('--seat', seatColor(id));
  $('member-title').textContent = self ? `${nameOf(id)} (you)` : nameOf(id);
  const facts = [];
  if (m.role) facts.push(`${self ? 'You were' : 'Was'} ${roleVerdict(m.role === 'crew')}`);
  else if (mine()?.mates.includes(id) && !roleHidden) facts.push('A saboteur, like you');
  if (m.locked) facts.push('Padlocked: can’t lay pipe');
  if (!online) facts.push('Offline');
  facts.push(m.laid ? `Laid ${plural(m.laid, 'pipe')}${m.bursts ? `, ${m.bursts} burst` : ', none burst'}` : 'Hasn’t laid any pipe yet');
  for (const said of m.says) facts.push(`${who(said.by)} said ${self ? 'you are' : 'this is'} ${roleVerdict(said.good)}`);
  const suspects = g.members.filter((other) => other.pointing === id).map((other) => who(other.id));
  if (suspects.length) facts.push(`${listed(suspects)} ${suspects.length === 1 && suspects[0] !== 'You' ? 'is' : 'are'} pointing here`);
  if (m.pointing) facts.push(`${self ? 'You’re pointing' : 'Pointing'} at ${whom(m.pointing)}`);
  $('member-facts').replaceChildren(...facts.map((fact) => el('li', '', fact)));
  const canPoint = !!g.me && playing() && !self, on = memberOf(myId())?.pointing === id;
  show('btn-point', canPoint);
  $('btn-point').textContent = on ? `Stop pointing at ${nameOf(id)}` : `☝ Point at ${nameOf(id)}`;
  $('btn-point').className = `btn ${on ? 'btn-secondary' : 'btn-primary'}${canPoint ? '' : ' hidden'}`;
  $('btn-point').disabled = !connected() || pending;
  $('member-note').textContent = canPoint ? 'Everyone sees who you point at. Change it whenever you like.' : '';
}

// ---------- Results ----------
function syncOver() {
  if (view?.game?.phase === 'finished' && !overDismissed) renderOver(view.game);
  else hideModal('modal-over');
}

function renderOver(g) {
  const crewWon = g.winner === 'crew', host = isHost();
  const box = $('modal-over').querySelector('.sl-over');
  box.classList.toggle('bad', !crewWon);
  $('over-art').src = `/slowleak/art/win-${crewWon ? 'crew' : 'saboteurs'}.webp?v=1`;
  $('over-title').textContent = crewWon ? 'The crew struck water!' : 'The tank ran dry';
  const spring = g.wells.findIndex((well) => well.spring);
  $('over-sub').textContent = crewWon ? `The ${WELL[spring]} well was the spring.` : `The saboteurs win. The spring was the ${WELL[spring]} well.`;
  const order = [...g.members].sort((a, b) => Number(b.role === 'saboteur') - Number(a.role === 'saboteur'));
  $('over-results').replaceChildren(...order.map((m) => {
    const row = el('li', `sl-result ${m.role === 'saboteur' ? 'bad' : ''}${m.id === myId() ? ' me' : ''}`);
    const seat = view.players.find((p) => p.id === m.id), gained = m.award.win + m.award.spot;
    const text = el('div', 'sl-result-text');
    text.append(el('b', '', `${nameOf(m.id)}${m.id === myId() ? ' (you)' : ''}`),
      el('small', '', `${m.role === 'saboteur' ? 'Saboteur' : 'Crew'}${m.pointing ? ` · pointed at ${whom(m.pointing)}${m.role === 'crew' ? (m.award.spot ? ' ✓' : ' ✕') : ''}` : ''}`));
    const score = el('div', 'sl-result-score');
    score.append(el('b', '', `+${gained}`), el('small', '', seat ? `${plural(seat.points, 'point')}` : 'left'));
    const face = icon('sl-avatar', Art.face(seatOf(m.id)) + Art.role(m.role));
    face.style.setProperty('--seat', seatColor(m.id));
    row.append(face, text, score);
    return row;
  }));
  const fibs = [
    ...g.wells.flatMap((well, i) => well.says.filter((s) => s.good !== well.spring).map((s) => `${who(s.by)} said the ${WELL[i]} well was ${wellVerdict(s.good)}. It wasn’t.`)),
    ...g.members.flatMap((m) => m.says.filter((s) => s.good !== (m.role === 'crew')).map((s) => `${who(s.by)} said ${whom(m.id)} ${m.id === myId() ? 'were' : 'was'} ${roleVerdict(s.good)}. Not true.`)),
  ];
  const waiting = g.board.filter((pipe) => pipe?.cracked && !pipe.burst).length;
  if (waiting) fibs.push(`${plural(waiting, 'cracked pipe')} on the site never burst.`);
  $('over-fibs').replaceChildren(...(fibs.length ? [el('h3', 'sl-label', 'Now it can be told'), ...fibs.map((line) => el('p', '', line))] : []));
  const blocked = startBlock(), busy = !connected() || pending;
  show('btn-again', host);
  $('btn-again').disabled = !!blocked || busy;
  show('btn-to-lobby', host);
  $('btn-to-lobby').disabled = busy;
  show('btn-over-seat', canSit());
  $('btn-over-seat').disabled = busy || view.players.length >= view.maxPlayers;
  const wait = host ? blocked : seated() ? blocked || `Waiting for ${nameOf(view.hostId)} to start the next shift.` : '';
  $('over-wait').textContent = wait;
  show('over-wait', !!wait);
  showModal('modal-over');
}

// ---------- Modals ----------
function showModal(id) {
  const modal = $(id);
  if (!modal.classList.contains('hidden')) return;
  modalStack.push({ modal, returnFocus: document.activeElement });
  modal.classList.remove('hidden');
  syncModalIsolation();
  document.body.classList.add('modal-open');
  focusModal(modal);
}
function hideModal(id) {
  const modal = $(id);
  if (modal.classList.contains('hidden')) return;
  const index = modalStack.findIndex((entry) => entry.modal === modal);
  const [entry] = index < 0 ? [] : modalStack.splice(index, 1);
  modal.classList.add('hidden');
  syncModalIsolation();
  const active = modalStack.at(-1)?.modal;
  if (active) { focusModal(active); return; }
  document.body.classList.remove('modal-open');
  const target = entry?.returnFocus;
  if (target?.isConnected && !target.disabled && target.getClientRects().length) target.focus({ preventScroll: true });
}
function modalFocusables(modal) {
  return [...modal.querySelectorAll('button, a[href], input, [tabindex]')].filter((node) => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length);
}
function focusModal(modal) {
  modal.tabIndex = -1;
  (modalFocusables(modal)[0] ?? modal).focus({ preventScroll: true });
}
function syncModalIsolation() {
  const active = modalStack.at(-1)?.modal;
  for (const node of document.body.children) {
    if (node.tagName === 'SCRIPT' || node.id === 'toasts') continue;
    node.inert = !!active && node !== active;
  }
  modalStack.forEach(({ modal }, index) => { modal.style.zIndex = String(1200 + index); });
}
/** Dismiss a dialog the way its own quiet button would. */
function dismiss(id) {
  if (id === 'modal-confirm') confirmDone?.(false);
  else if (id === 'modal-over') { overDismissed = true; hideModal(id); }
  else if (id === 'modal-member') hideMember();
  else { if (id === 'modal-peek') peek = null; hideModal(id); }
}

let confirmDone = null;
function askConfirm({ title, body, ok = 'OK', danger = false }) {
  confirmDone?.(false);
  $('confirm-title').textContent = title;
  $('confirm-body').textContent = body;
  $('confirm-ok').textContent = ok;
  $('confirm-ok').className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
  showModal('modal-confirm');
  return new Promise((resolve) => {
    confirmDone = (answer) => { confirmDone = null; hideModal('modal-confirm'); resolve(answer); };
  });
}

// ---------- Rooms ----------
function goHome() {
  stop();
  room = '';
  view = null;
  fatal = false;
  leaving = false;
  clearPlan();
  clearTimeout(skipTimer);
  clearTimeout(overTimer);
  overTimer = 0;
  site.stop();
  hideFatal();
  confirmDone?.(false);
  for (const modal of document.querySelectorAll('.sl-modal')) hideModal(modal.id);
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  render();
}

function navigate() {
  const next = readRoom();
  if (next === room && (socket || fatal)) return;
  if (!next) { goHome(); return; }
  stop();
  view = null;
  fatal = false;
  leaving = false;
  watchOnly = false;
  clearPlan();
  hideFatal();
  confirmDone?.(false); // it asked about the room being left
  room = next;
  $('input-code').value = room;
  render();
  connect();
}

async function shareInvite() {
  const url = `${location.origin}/slowleak/#${room}`;
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title: 'Slow Leak on funCentral', text: `Join my Slow Leak room ${room}`, url }); return; } catch { /* cancelled */ }
  }
  try { await navigator.clipboard.writeText(url); toast('Invite link copied 📋'); }
  catch { prompt('Copy this invite link:', url); }
}

async function createRoom() {
  if (!profile) { toast('Sign in with Telegram first', 'error'); return; }
  const button = $('btn-create');
  button.disabled = true;
  try {
    const response = await fetch('/api/slowleak/create', { method: 'POST', headers: { Authorization: `Bearer ${FunAuth.token()}` }, signal: AbortSignal.timeout(10000) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !/^[A-Z0-9]{4}$/.test(data.roomCode || '')) throw new Error(data.error || 'Could not create a room. Please try again.');
    location.hash = data.roomCode;
  } catch (error) {
    toast(error.name === 'TimeoutError' ? 'Could not create a room. Check your connection.' : error.message, 'error');
  } finally { button.disabled = false; }
}

async function leave() {
  if (seated() && playing()) {
    if (await askConfirm({ title: 'Leave the shift?', body: 'Your seat is kept until this shift ends. Open the invite again to come back.', ok: 'Leave', danger: true })) goHome();
  } else if (seated() && connected()) {
    leaving = true;
    if (!send('leave')) { leaving = false; goHome(); }
  } else goHome();
}

// ---------- Wire up ----------
const on = (id, type, handler) => $(id).addEventListener(type, handler);
on('btn-create', 'click', createRoom);
on('join-form', 'submit', (event) => {
  event.preventDefault();
  const code = $('input-code').value.trim().toUpperCase();
  if (!/^[A-Z0-9]{4}$/.test(code)) { $('input-code').focus(); toast('Room codes are 4 characters', 'error'); return; }
  location.hash = code;
});
on('input-code', 'input', (event) => { event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
for (const id of ['tb-room', 'lobby-code-btn', 'btn-share']) on(id, 'click', shareInvite);
on('btn-leave', 'click', leave);
on('btn-sound', 'click', () => { sfx.toggle(); renderTopBar(); });
for (const id of ['btn-take-seat', 'btn-dock-seat', 'btn-over-seat']) on(id, 'click', () => send('join'));
on('btn-start', 'click', () => send('start'));
on('btn-again', 'click', () => send('start'));
on('btn-to-lobby', 'click', () => send('lobby'));
on('btn-abandon', 'click', async () => {
  const id = view?.game?.id;
  if (await askConfirm({ title: 'End this shift for everyone?', body: 'Nobody scores. Everyone goes back to the lobby, where you can invite or remove players.', ok: 'End shift', danger: true })) {
    if (view?.game?.id === id && playing()) send('abandon');
  }
});
on('btn-role', 'click', () => { roleHidden = !roleHidden; covered.set(roleHidden); render(); });
on('btn-role-ok', 'click', () => hideModal('modal-role'));
on('btn-turn', 'click', () => { turnPipe(); renderGame(); });
on('btn-play', 'click', () => playChosen('fix'));
on('btn-remove', 'click', () => playChosen('remove'));
on('btn-bin', 'click', () => { bin = bin ? null : pick ? [pick.card] : []; pick = null; looking = null; renderGame(); });
on('btn-skip', 'click', () => send('skip'));
on('btn-say-good', 'click', () => tell(true));
on('btn-say-bad', 'click', () => tell(false));
on('btn-say-later', 'click', () => dismiss('modal-peek'));
on('btn-point', 'click', () => {
  const target = memberOf(myId())?.pointing === memberOpen ? null : memberOpen;
  if (send('point', { target })) hideMember();
});
on('btn-over-close', 'click', () => dismiss('modal-over'));
for (const id of ['btn-results', 'btn-dock-results']) on(id, 'click', () => { overDismissed = false; syncOver(); });
on('btn-reconnect', 'click', () => { fatal = false; hideFatal(); connect(); });
on('btn-reconnect-home', 'click', goHome);
on('confirm-ok', 'click', () => confirmDone?.(true));
on('confirm-cancel', 'click', () => confirmDone?.(false));
for (const id of ['btn-rules', 'btn-rules-home', 'btn-rules-lobby']) on(id, 'click', () => showModal('modal-rules'));
for (const id of ['modal-rules', 'modal-member', 'modal-confirm']) {
  on(id, 'click', (event) => { if (event.target === event.currentTarget || event.target.closest('[data-close]')) dismiss(id); });
}
on('board', 'click', (event) => {
  const cell = event.target.closest('.sl-cell');
  if (cell) chooseCell(Number(cell.dataset.cell));
});
on('board', 'keydown', (event) => {
  const cell = event.target.closest('.sl-cell');
  if (!cell || event.ctrlKey || event.metaKey || event.altKey) return;
  const { cols, rows } = view.game, at = Number(cell.dataset.cell), column = at % cols, row = Math.floor(at / cols);
  const [x, y] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key] ?? [0, 0];
  if (event.key.toLowerCase() === 'r' && picked()?.spots && pick.cell != null) { event.preventDefault(); turnPipe(); renderGame(); return; }
  if (!x && !y) return;
  event.preventDefault();
  if (column + x < 0 || column + x >= cols || row + y < 0 || row + y >= rows) return;
  cursor = (row + y) * cols + column + x;
  cells.forEach((node, i) => { node.tabIndex = i === cursor ? 0 : -1; });
  cells[cursor].focus();
});
document.addEventListener('keydown', (event) => {
  const modal = modalStack.at(-1)?.modal;
  if (event.key === 'Escape') {
    if (modal) dismiss(modal.id);
    else if (view?.game && (pick || bin || looking != null)) { clearPlan(); renderGame(); }
    return;
  }
  if (!modal || event.key !== 'Tab') return;
  const nodes = modalFocusables(modal), first = nodes[0], last = nodes.at(-1), active = document.activeElement;
  if (!nodes.length || (event.shiftKey && active === first) || (!event.shiftKey && active === last) || !nodes.includes(active)) {
    event.preventDefault();
    (event.shiftKey ? last ?? modal : first ?? modal).focus();
  }
});

const resync = () => {
  if (!room || fatal || document.hidden) return;
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'sync' }));
  else if (!socket || socket.readyState !== WebSocket.CONNECTING) connect();
};
addEventListener('online', resync);
document.addEventListener('visibilitychange', resync);
addEventListener('offline', () => { ready = false; setConn(false, 'You are offline · actions paused'); if (room) render(); });
addEventListener('hashchange', navigate);

$('rules-tools').replaceChildren(...Object.entries(TOOL).map(([kind, { name, rule }]) => {
  const row = el('div');
  row.append(icon('sl-rule-icon', Art.tool(kind)), el('dt', '', upper(name)), el('dd', '', rule));
  return row;
}));
function figures(id, items) {
  $(id).replaceChildren(...items.map(([markup, caption]) => {
    const figure = el('figure');
    figure.append(icon('sl-figure-art', markup), el('figcaption', '', caption));
    return figure;
  }));
}
figures('rules-wells', [[Art.well('closed'), 'Nobody knows yet'], [Art.well('spring'), 'The spring'], [Art.well('dry'), 'A dry well']]);
figures('rules-cracks', [
  [Art.pipe('straight', { wet: true }), 'Looks fine'], [Art.pipe('straight', { wet: true, cracked: true }), 'What saboteurs see'],
  [Art.pipe('straight', { over: 'burst' }), 'Burst'], [Art.pipe('straight', { wet: true, over: 'plate' }), 'Fixed for good'],
]);
for (const step of document.querySelectorAll('[data-art]')) step.prepend(icon('sl-step-art', Art.sprite(step.dataset.art)));
// ---------- Identity ----------
function showSignedIn(p) {
  profile = p;
  show('login-section', false);
  show('game-section', true);
  $('identity-status').textContent = '';
  const out = el('a', null, 'Logout');
  out.href = '#';
  out.onclick = (event) => { event.preventDefault(); FunAuth.logout(); showSignedOut(); if (room) connect(); };
  $('auth-status').replaceChildren('Signed in as ', el('strong', null, p.displayName || p.name || 'Player'), ' · ', out);
}
function showSignedOut(message = '') {
  profile = null;
  show('game-section', false);
  show('login-section', true);
  $('identity-status').textContent = message;
  FunAuth.mountLogin($('login-section'), (p) => {
    showSignedIn(p);
    // Reconnect so the room sees the verified identity, then auto-join.
    if (room) { autoJoined.delete(room); watchOnly = false; connect(); }
  });
}
async function identify() {
  const p = await FunAuth.profile();
  if (p?.offline) showSignedOut('Unable to verify sign-in right now. Check your connection and reload.');
  else if (p) showSignedIn(p);
  else showSignedOut();
}

if (!window.FC_MOVED) identify().finally(() => { render(); navigate(); });
