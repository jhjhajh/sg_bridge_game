'use strict';
const $ = (id) => document.getElementById(id);
const codeRE = /^[A-Z0-9]{4}$/;
const GOODS = { rice: ['🍚', 'Rice'], kopi: ['☕', 'Kopi'], oil: ['🛢️', 'Oil'], gold: ['🪙', 'Gold'] };
const KEYS = Object.keys(GOODS);
const BANK_CUT = 2;
const HANDSHAKE_MS = 10_000, HEARTBEAT_MS = 20_000, RESPONSE_MS = 6_000;
const RETRY_MS = [800, 1600, 3200, 6400, 10_000, 10_000];
const TITLE = document.title;

let ws, view, cart = {}, busy = false;
let reconnect, handshake, heartbeat, response, errorTimer, networkEpoch = 0;
let attempts = 0, blocked = false, suspended = false, awaitingState = false;
let profile = null;

const roomCode = () => location.hash.slice(1).toUpperCase();
const signedIn = () => !!profile && !!FunAuth.token();
const label = key => GOODS[key][1].toLowerCase();
const money = n => n < 0 ? `−$${-n}` : `$${n}`;
const signed = n => n > 0 ? `+$${n}` : n < 0 ? `−$${-n}` : 'no change';
const nameOf = id => id === view.you.id ? 'You' : view.players.find(p => p.id === id)?.name ?? 'A player';
const units = (n, key) => `${n} ${label(key)}`;

function element(tag, text, className) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (className) el.className = className;
  return el;
}
function button(text, action, className = 'mc-btn', key) {
  const el = element('button', text, className);
  el.type = 'button';
  if (key) el.dataset.key = key;
  el.addEventListener('click', action);
  return el;
}
function icon(key) {
  const el = element('span', GOODS[key][0], 'mc-icon');
  el.setAttribute('aria-hidden', 'true');
  return el;
}
/** A price move that reads without colour: ▲ $12, ▼ $5 or "no change". */
function move(change) {
  const el = element('span', change ? `${change > 0 ? '▲' : '▼'} $${Math.abs(change)}` : 'no change', `mc-move ${change > 0 ? 'up' : change < 0 ? 'down' : ''}`);
  if (change) el.setAttribute('aria-label', `${change > 0 ? 'up' : 'down'} $${Math.abs(change)}`);
  return el;
}
function eventEffect(event) {
  const parts = KEYS.filter(k => event.change[k]).map(k => `${GOODS[k][1]} ${signed(event.change[k])}`);
  return [...(event.crash ? ['Rice, kopi and oil halve'] : []), ...parts].join(', ');
}
function showError(message) {
  clearTimeout(errorTimer);
  $('error').textContent = message;
  if (message) errorTimer = setTimeout(() => { $('error').textContent = ''; }, 7000);
}

// --- Connection ---
const live = () => ws?.readyState === WebSocket.OPEN && !!view;
function send(type, extra = {}) {
  if (!live() || busy) return false;
  showError('');
  ws.send(JSON.stringify({ type, gameId: view.game?.id, revision: view.revision, ...extra }));
  busy = true;
  expectRoomState();
  render();
  return true;
}
function resetSocket() {
  ++networkEpoch; // Ignore every late event from the previous connection.
  clearTimeout(reconnect); clearTimeout(handshake); clearTimeout(heartbeat); clearTimeout(response);
  reconnect = handshake = heartbeat = response = undefined;
  awaitingState = busy = false;
  const previous = ws;
  ws = null;
  if (previous) previous.close();
}
function retry(code) {
  resetSocket();
  view = null;
  render();
  if (code === 4409 || code === 4404) {
    blocked = true;
    $('status').textContent = code === 4409 ? 'This room was opened in another tab.'
      : 'Room not found or expired. Check the code or open a new room.';
    return;
  }
  if (suspended || !codeRE.test(roomCode())) return;
  if (navigator.onLine === false) { $('status').textContent = 'Offline. Reconnecting when you’re back online…'; return; }
  if (attempts >= RETRY_MS.length) { $('status').textContent = 'Could not reconnect. Check the code or try Reconnect.'; return; }
  $('status').textContent = 'Disconnected. Reconnecting…';
  reconnect = setTimeout(connect, RETRY_MS[attempts++]);
}
function startHeartbeat(epoch) {
  clearTimeout(heartbeat);
  heartbeat = setTimeout(() => {
    if (epoch !== networkEpoch || !live()) return;
    if (document.visibilityState !== 'hidden' && !response) {
      ws.send('ping');
      response = setTimeout(() => { if (epoch === networkEpoch) retry(); }, RESPONSE_MS);
    }
    startHeartbeat(epoch);
  }, HEARTBEAT_MS);
}
function expectRoomState() {
  if (awaitingState) return;
  const epoch = networkEpoch;
  clearTimeout(response);
  awaitingState = true;
  response = setTimeout(() => { if (epoch === networkEpoch) retry(); }, RESPONSE_MS);
}
function checkRoom() {
  if (suspended || blocked || !codeRE.test(roomCode()) || navigator.onLine === false) return;
  if (!live()) { if (!ws) restart(); return; }
  if (!awaitingState) { ws.send(JSON.stringify({ type: 'sync' })); expectRoomState(); }
}
function restart() {
  blocked = false; attempts = 0;
  showError('');
  connect();
}
function connect() {
  resetSocket();
  view = null;
  const epoch = networkEpoch, code = roomCode(), inRoom = codeRE.test(code);
  $('home').hidden = inRoom && signedIn();
  $('room').hidden = $('copy').hidden = $('exit').hidden = !inRoom;
  render();
  if (!inRoom) { if (code) showError('Room codes are four letters or numbers.'); return; }
  if (suspended) return;
  $('room-code').textContent = code;
  if (navigator.onLine === false) { $('status').textContent = 'Offline. Reconnecting when you’re back online…'; return; }
  $('status').textContent = attempts ? 'Reconnecting…' : 'Connecting…';
  const params = new URLSearchParams({ room: code });
  if (signedIn()) params.set('token', FunAuth.token());
  const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/marketcrash/ws?${params}`);
  ws = socket;
  // Opening a transport is not enough. Require an authoritative room state.
  handshake = setTimeout(() => { if (epoch === networkEpoch) retry(); }, HANDSHAKE_MS);
  socket.addEventListener('message', e => {
    if (epoch !== networkEpoch || typeof e.data !== 'string') return;
    if (e.data === 'pong') {
      if (!awaitingState) { clearTimeout(response); response = undefined; }
      return;
    }
    let msg; try { msg = JSON.parse(e.data); } catch { return; }
    if (msg.type === 'error') { showError(msg.message); return; } // the current state follows
    if (msg.type !== 'state' || msg.roomCode !== code) return;
    clearTimeout(handshake); clearTimeout(response);
    handshake = response = undefined;
    attempts = 0; awaitingState = busy = false;
    const previous = view;
    view = msg;
    if (!previous) startHeartbeat(epoch);
    $('status').textContent = '';
    receive(previous?.game, msg.game);
    render();
  });
  socket.addEventListener('close', e => { if (epoch === networkEpoch) retry(e.code); });
}

/** One-off reactions to a new state: a fresh turn empties the order, and a new day opens the paper. */
function receive(before, now) {
  const turn = g => g && `${g.id}/${g.day}/${g.turnsDone}`;
  if (turn(before) !== turn(now)) {
    cart = {};
    $('deal-dialog').close(); $('pick-dialog').close();
  }
  if (!now) $('close-dialog').close();
  else if (before?.id === now.id && now.results.length > before.results.length) openPaper(now.results.at(-1));
}

// --- Rendering ---
function render() {
  const focused = document.activeElement?.dataset?.key;
  const g = view?.game;
  $('game').hidden = !g;
  for (const id of ['news-panel', 'deck-panel']) $(id).hidden = !g;
  $('room').classList.toggle('playing', !!g);
  document.title = g?.turnId && g.turnId === view.you.id ? `Your turn · ${TITLE}` : TITLE;
  renderPlayers(g);
  if (g) {
    renderHeadline(g); renderOffer(g); renderMarket(g); renderTape(g); renderNews(g); renderDeck(g); renderFinal(g);
  }
  if (focused) document.querySelector(`[data-key="${CSS.escape(focused)}"]:not(:disabled)`)?.focus({ preventScroll: true });
}

function renderPlayers(g) {
  const list = $('players'), controls = $('controls');
  list.replaceChildren(); controls.replaceChildren();
  $('note').textContent = '';
  if (!view) {
    $('players-title').textContent = 'Players';
    if (codeRE.test(roomCode())) controls.append(button('Reconnect', restart));
    return;
  }
  const me = view.players.find(p => p.id === view.you.id), host = view.hostId === view.you.id;
  $('players-title').textContent = g ? 'Players' : `Players (${view.players.length} of ${view.maxPlayers})`;
  // During a game, list people in today's turn order.
  const start = g ? (g.day - 1) % g.order.length : 0;
  const seats = g ? [...g.order.slice(start), ...g.order.slice(0, start)].map(id => view.players.find(p => p.id === id)) : view.players;
  seats.forEach((p, i) => {
    const li = element('li', null, `mc-player${g?.turnId === p.id ? ' active' : ''}`);
    const top = element('div', null, 'mc-player-top');
    const who = element('strong', p.name);
    if (p.id === view.you.id) who.append(element('small', ' you'));
    if (p.bot) who.append(element('small', ' bot'));
    top.append(who);
    li.append(top);
    if (g) {
      const t = g.traders.find(x => x.id === p.id);
      const worth = element('span', money(t.worth), 'mc-worth');
      worth.setAttribute('aria-label', `worth ${money(t.worth)}`);
      top.append(worth);
      const holds = element('div', null, 'mc-holds');
      holds.append(element('span', `${money(t.cash)} cash`));
      for (const k of KEYS) {
        const item = element('span', null, t.units[k] ? '' : 'none');
        item.setAttribute('aria-label', units(t.units[k], k));
        item.append(icon(k), String(t.units[k]));
        holds.append(item);
      }
      li.append(holds);
      const facts = [];
      if (!p.connected) facts.push('Offline');
      if (g.turnId) facts.push(i < g.turnsDone ? 'Done for today' : i === g.turnsDone ? 'Trading now' : 'Still to trade');
      const bet = g.bets.find(b => b.by === p.id);
      if (bet) facts.push(`bet on ${label(bet.commodity)} falling`);
      if (g.reporters.includes(p.id)) facts.push(g.yourReport && p.id === view.you.id ? `reported ${nameOf(g.yourReport)}` : 'filed a report');
      if (facts.length) li.append(element('p', facts.join(', '), 'mc-facts'));
    } else {
      const state = p.bot ? '' : !p.connected ? 'Offline' : p.id === view.hostId ? 'Host' : 'Ready';
      if (state) top.append(element('span', state, 'mc-facts'));
      if (host && p.id !== view.you.id) {
        const remove = button('Remove', () => send('kick', { playerId: p.id }), 'mc-btn mc-slim', `kick-${p.id}`);
        remove.setAttribute('aria-label', `Remove ${p.name}`);
        top.append(remove);
      }
    }
    list.append(li);
  });
  const add = (text, type, primary, disabled) => {
    const b = button(text, () => send(type), `mc-btn${primary ? ' mc-primary' : ''}`, `room-${type}`);
    b.disabled = !!disabled || busy;
    controls.append(b);
  };
  const notes = [];
  if (!g) {
    const full = view.players.length >= view.maxPlayers;
    if (!view.players.length) list.append(element('li', 'Nobody has sat down yet.', 'mc-small'));
    if (!me && signedIn() && !view.you.removed) add(full ? 'Table is full' : 'Take a seat', 'join', true, full);
    if (view.you.removed) notes.push('The host removed you from this room. You can still watch.');
    if (host) {
      add('Start game', 'start', true, view.players.length < view.minPlayers || view.players.some(p => !p.connected));
      if (!full) add('Add a bot', 'addBot');
    }
    if (me) add('Leave seat', 'leave');
    if (view.players.length < view.minPlayers) notes.push(`Needs ${view.minPlayers} players to start. Share the invite or fill seats with bots.`);
    else if (!host && me) notes.push('Waiting for the host to start.');
  } else {
    const stuck = view.players.find(p => p.id === g.turnId && !p.connected);
    if (stuck) {
      notes.push(`${stuck.name} is offline. Their seat is kept.`);
      if (host) add(`Skip ${stuck.name}’s turn`, 'skip', true);
    }
    if (g.phase === 'finished') { if (host) add('Return to lobby', 'lobby', true); else notes.push('The host can start another game from the lobby.'); }
    else if (host) controls.append(button('End game', () => pick('End this game?', 'Everyone goes back to the lobby and nobody wins.', [['End the game', () => send('abandon')]]), 'mc-btn', 'room-abandon'));
  }
  if (view.watchers) notes.push(`${view.watchers} watching.`);
  $('note').textContent = notes.join(' ');
}

function renderHeadline(g) {
  const mine = g.turnId === view.you.id, seated = view.players.some(p => p.id === view.you.id);
  $('day').textContent = g.phase === 'finished' ? 'After ten days' : `Day ${g.day} of ${g.days}`;
  $('turn').textContent = g.phase === 'finished' ? 'The market has closed' : mine ? 'Your turn' : `${nameOf(g.turnId)} is trading`;
  const tip = $('tip');
  tip.classList.toggle('insider', !!g.tip);
  tip.replaceChildren();
  tip.hidden = g.phase === 'finished';
  if (g.tip) tip.append(element('b', `Only you know: ${g.tip.name} tonight.`), ` ${eventEffect(g.tip)}.`);
  else tip.textContent = seated ? 'You don’t have the tip today. Somebody else does.' : 'Somebody at the table knows tonight’s news.';
}

function renderOffer(g) {
  const box = $('offer'), o = g.offer;
  box.hidden = !o;
  box.replaceChildren();
  if (!o) return;
  const mine = o.from === view.you.id;
  const who = o.to === null ? 'anyone' : o.to === view.you.id ? 'you' : nameOf(o.to);
  const verb = o.side === 'sell' ? (mine ? 'are selling' : 'is selling') : (mine ? 'want to buy' : 'wants to buy');
  const each = Math.round(o.total / o.units * 10) / 10;
  box.append(element('p', `${nameOf(o.from)} ${verb} ${units(o.units, o.commodity)} for ${money(o.total)}, open to ${who}. ${o.units > 1 ? `That is ${money(each)} each. ` : ''}The market price is ${money(g.prices[o.commodity])}.`));
  const row = element('div', null, 'mc-controls');
  const me = g.traders.find(t => t.id === view.you.id);
  if (mine) row.append(button('Withdraw offer', () => send('withdraw'), 'mc-btn', 'withdraw'));
  else if (me && (o.to === null || o.to === me.id)) {
    if (o.declined.includes(me.id)) box.append(element('p', 'You turned this down.', 'mc-small'));
    else {
      const able = o.side === 'sell' ? me.cash >= o.total : me.units[o.commodity] >= o.units;
      const accept = button(o.side === 'sell' ? `Buy for ${money(o.total)}` : `Sell for ${money(o.total)}`, () => send('accept', { offerId: o.id }), 'mc-btn mc-primary', 'accept');
      accept.disabled = !able || busy;
      if (!able) box.append(element('p', o.side === 'sell' ? 'You do not have enough cash.' : `You do not have enough ${label(o.commodity)}.`, 'mc-small'));
      row.append(accept, button('Turn down', () => send('decline', { offerId: o.id }), 'mc-btn', 'decline'));
    }
  }
  if (row.childElementCount) box.append(row);
}

function chart(g, key) {
  const prices = [...g.results.map(r => r.before[key]), g.prices[key]];
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 100 32'); svg.setAttribute('aria-hidden', 'true'); svg.classList.add('mc-spark');
  const low = Math.min(...prices), span = Math.max(10, Math.max(...prices) - low);
  const at = prices.map((p, i) => [3 + i * 94 / g.days, 28 - (p - low) / span * 24]);
  const line = document.createElementNS(svg.namespaceURI, 'polyline');
  line.setAttribute('points', at.map(p => p.join(',')).join(' '));
  const dot = document.createElementNS(svg.namespaceURI, 'circle');
  dot.setAttribute('cx', at.at(-1)[0]); dot.setAttribute('cy', at.at(-1)[1]); dot.setAttribute('r', 2.6);
  svg.append(line, dot);
  return svg;
}

const cartUnits = () => KEYS.reduce((n, k) => n + Math.abs(cart[k] ?? 0), 0);
const cartCost = (g, c = cart) => KEYS.reduce((n, k) => n + (c[k] ?? 0) * (c[k] > 0 ? g.prices[k] : g.prices[k] - BANK_CUT), 0);

function renderMarket(g) {
  const me = g.traders.find(t => t.id === view.you.id), mine = !!me && g.turnId === me.id;
  const last = g.results.at(-1);
  $('market').replaceChildren(...KEYS.map(key => {
    const li = element('li', null, 'mc-good');
    const title = element('div', null, 'mc-good-name');
    title.append(icon(key), element('strong', GOODS[key][1]));
    const price = element('div', null, 'mc-price');
    price.append(element('b', money(g.prices[key])));
    if (last) price.append(move(last.after[key] - last.before[key]));
    li.append(title, chart(g, key), price);
    if (!me) return li;
    const amount = cart[key] ?? 0;
    li.append(element('span', `You have ${me.units[key]}`, 'mc-have'));
    if (!mine) return li;
    const step = by => { cart = { ...cart, [key]: amount + by }; render(); };
    const allowed = by => {
      const next = { ...cart, [key]: amount + by };
      return !busy && KEYS.reduce((n, k) => n + Math.abs(next[k] ?? 0), 0) <= g.unitsLeft
        && me.units[key] + next[key] >= 0 && cartCost(g, next) <= me.cash;
    };
    const stepper = element('div', null, 'mc-stepper');
    const less = button('−', () => step(-1), 'mc-step', `less-${key}`), more = button('+', () => step(1), 'mc-step', `more-${key}`);
    less.setAttribute('aria-label', `Sell one ${label(key)}`); less.disabled = !allowed(-1);
    more.setAttribute('aria-label', `Buy one ${label(key)}`); more.disabled = !allowed(1);
    const text = amount ? `${amount > 0 ? 'Buy' : 'Sell'} ${Math.abs(amount)}` : '0';
    stepper.append(less, element('output', text, amount ? 'set' : ''), more);
    li.append(stepper);
    return li;
  }));
  $('order').hidden = $('actions').hidden = !mine;
  if (!mine) return;
  const count = cartUnits(), cost = cartCost(g), left = g.unitsLeft - count;
  $('order-text').textContent = count
    ? `${cost > 0 ? `Costs ${money(cost)}` : `Brings in ${money(-cost)}`}, leaving ${money(me.cash - cost)}. ${left} more ${left === 1 ? 'unit' : 'units'} after this.`
    : g.unitsLeft ? `You have ${money(me.cash)} and can trade ${g.unitsLeft} more ${g.unitsLeft === 1 ? 'unit' : 'units'} with the bank.`
      : 'You have done all your trading with the bank today.';
  $('place').disabled = !count || busy;
  $('deal').disabled = busy || !!g.offer || !g.offersLeft;
  $('bet').disabled = busy || me.cash < 10 || g.bets.some(b => b.by === me.id);
  $('report').disabled = busy || me.cash < 10 || g.reporters.includes(me.id);
  $('end').disabled = busy;
}

function describe(entry) {
  const by = nameOf(entry.by), you = entry.by === view.you.id;
  switch (entry.type) {
    case 'trade': {
      const part = (verb, keep) => {
        const list = KEYS.filter(k => keep(entry.orders[k] ?? 0)).map(k => units(Math.abs(entry.orders[k]), k));
        return list.length ? [`${verb} ${list.join(', ')}`] : [];
      };
      return `${by} ${[...part('bought', n => n > 0), ...part('sold', n => n < 0)].join(' and ')}`;
    }
    case 'deal': {
      const other = entry.with === view.you.id ? 'you' : nameOf(entry.with);
      return `${by} ${entry.side === 'sell' ? 'sold' : 'bought'} ${units(entry.units, entry.commodity)} ${entry.side === 'sell' ? 'to' : 'from'} ${other} for ${money(entry.total)}`;
    }
    case 'bet': return `${by} bet on ${label(entry.commodity)} falling`;
    case 'report': return `${by} reported somebody`;
    case 'skip': return `${by} ${you ? 'were' : 'was'} skipped`;
    default: return `${by} finished`;
  }
}
function renderTape(g) {
  // A plain "finished" only matters when the player did nothing else that day.
  const acted = new Set(g.log.filter(e => e.type !== 'end').map(e => `${e.day}/${e.by}`));
  const rows = g.log.filter(e => e.type !== 'end' || !acted.has(`${e.day}/${e.by}`)).reverse();
  let day = null;
  const items = [];
  for (const entry of rows) {
    if (entry.day !== day) { day = entry.day; items.push(element('li', `Day ${day}`, 'mc-tape-day')); }
    items.push(element('li', entry.type === 'end' ? `${nameOf(entry.by)} did nothing` : describe(entry)));
  }
  if (!items.length) items.push(element('li', 'Nobody has traded yet.', 'mc-small'));
  $('tape').replaceChildren(...items);
}
function renderNews(g) {
  $('news-panel').hidden = !g.results.length;
  $('news').replaceChildren(...[...g.results].reverse().map(r => {
    const li = element('li');
    li.append(element('b', `Day ${r.day}: ${r.event.name}`), element('span', `${eventEffect(r.event)}. ${nameOf(r.insider)} had the tip.`));
    return li;
  }));
}
function renderDeck(g) {
  $('deck-panel').hidden = g.phase === 'finished';
  $('deck-count').textContent = g.deck.length;
  $('deck').replaceChildren(...g.deck.map(e => {
    const li = element('li');
    li.append(element('b', e.name), element('span', eventEffect(e)));
    return li;
  }));
}
function renderFinal(g) {
  const box = $('final');
  box.hidden = g.phase !== 'finished';
  if (box.hidden) return;
  const names = g.winners.map(nameOf).sort((a, b) => (b === 'You') - (a === 'You'));
  const title = names.length > 1 ? `${names.join(' and ')} tie` : names[0] === 'You' ? 'You win' : `${names[0]} wins`;
  const list = element('ol', null, 'mc-ranking');
  const ranked = [...g.traders].sort((a, b) => b.worth - a.worth);
  for (const t of ranked) {
    const li = element('li');
    li.value = ranked.findIndex(x => x.worth === t.worth) + 1;
    li.append(element('span', nameOf(t.id)), element('b', money(t.worth)));
    list.append(li);
  }
  box.replaceChildren(element('h2', title), list);
}

/** The evening paper: what the news was, who knew, and whose bets and reports paid off. */
function openPaper(r) {
  const box = $('close-dialog');
  const prices = element('ul', null, 'mc-paper-prices');
  for (const k of KEYS) {
    const li = element('li');
    li.append(icon(k), element('span', GOODS[k][1]), element('b', money(r.after[k])), move(r.after[k] - r.before[k]));
    prices.append(li);
  }
  const facts = element('ul', null, 'mc-paper-facts');
  const say = text => facts.append(element('li', text));
  say(`${nameOf(r.insider)} had the tip${r.fine ? ` and paid a ${money(r.fine)} fine` : r.reports.some(x => x.right) ? ' and was caught, with nothing left to pay' : ''}.`);
  for (const b of r.bets) say(`${nameOf(b.by)} bet on ${label(b.commodity)} falling and ${b.won ? 'collected $25' : 'lost $10'}.`);
  for (const x of r.reports) say(`${nameOf(x.by)} reported ${x.target === view.you.id ? 'you' : nameOf(x.target)}: ${x.right ? 'right, and earned $15' : 'wrong, and lost $10'}.`);
  const next = button(r.day === view.game.days ? 'See the final result' : `Go to day ${r.day + 1}`, () => box.close(), 'mc-btn mc-primary');
  const title = element('h2', r.event.name); title.id = 'close-title';
  box.replaceChildren(element('p', `Evening news, day ${r.day}`, 'mc-dateline'), title, element('p', r.event.text, 'mc-standfirst'), prices, facts, next);
  if (!box.open) box.showModal();
  next.focus();
}

function pick(title, text, options) {
  $('pick-title').textContent = title;
  $('pick-text').textContent = text;
  $('pick-options').replaceChildren(...options.map(([name, action]) => button(name, () => { $('pick-dialog').close(); action(); })));
  $('pick-dialog').showModal();
}
function dealHint() {
  const f = $('deal-form').elements, g = view?.game;
  if (!g) return;
  const me = g.traders.find(t => t.id === view.you.id), n = Number(f.units.value) || 0, key = f.commodity.value;
  $('deal-hint').textContent = `At the market price, ${units(n, key)} is worth ${money(n * g.prices[key])}. You have ${units(me.units[key], key)} and ${money(me.cash)}. ${g.offersLeft} ${g.offersLeft === 1 ? 'offer' : 'offers'} left this turn.`;
}

if (!window.FC_MOVED) {
  for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());
  $('place').addEventListener('click', () => {
    const orders = Object.fromEntries(KEYS.filter(k => cart[k]).map(k => [k, cart[k]]));
    if (send('trade', { orders })) { cart = {}; render(); }
  });
  $('end').addEventListener('click', () => {
    if (cartUnits()) { showError('Place your order first, or set it back to 0.'); return; }
    send('end');
  });
  $('bet').addEventListener('click', () => pick('Bet on a fall', 'Pay $10 now. If the price you choose drops tonight, you get $25. Everyone can see your bet.',
    KEYS.map(k => [`${GOODS[k][0]} ${GOODS[k][1]}, now ${money(view.game.prices[k])}`, () => send('bet', { commodity: k })])));
  $('report').addEventListener('click', () => pick('Who has the tip today?', 'Put down $10. If you are right, you get it back with $15 more. If you are wrong, they keep it. Nobody sees the name until tonight.',
    view.game.order.filter(id => id !== view.you.id).map(id => [nameOf(id), () => send('report', { playerId: id })])));
  $('deal').addEventListener('click', () => {
    const f = $('deal-form').elements, g = view.game;
    const option = (value, text) => Object.assign(element('option', text), { value });
    f.commodity.replaceChildren(...KEYS.map(k => option(k, GOODS[k][1])));
    f.to.replaceChildren(option('', 'Anyone'), ...g.order.filter(id => id !== view.you.id).map(id => option(id, nameOf(id))));
    f.units.value = 1; f.total.value = g.prices[f.commodity.value];
    dealHint();
    $('deal-dialog').showModal();
  });
  $('deal-form').addEventListener('input', dealHint);
  $('deal-form').addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target.elements;
    $('deal-dialog').close();
    send('offer', { side: f.side.value, commodity: f.commodity.value, units: Number(f.units.value), total: Number(f.total.value), playerId: f.to.value || null });
  });
  $('copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(location.href); $('status').textContent = 'Invite copied.'; }
    catch { $('status').textContent = 'Copy the address from your address bar.'; }
  });
  $('join-form').addEventListener('submit', e => {
    e.preventDefault();
    const code = $('code').value.trim().toUpperCase();
    if (codeRE.test(code)) { if (roomCode() === code) restart(); else location.hash = code; }
  });
  $('create').addEventListener('click', async () => {
    $('create').disabled = true; showError('');
    try {
      const res = await fetch('/api/marketcrash/create', { method: 'POST', headers: { Authorization: `Bearer ${FunAuth.token()}` }, signal: AbortSignal.timeout(10_000) });
      const body = await res.json();
      if (!res.ok || !codeRE.test(body.roomCode || '')) throw Error(body.error || 'Could not create a room.');
      location.hash = body.roomCode;
    } catch (e) { showError(e.message); }
    finally { $('create').disabled = !signedIn(); }
  });
  const refreshLogin = () => {
    $('login').hidden = signedIn();
    $('create').disabled = !signedIn();
    if (!signedIn()) FunAuth.mountLogin($('login'), user => { profile = user; refreshLogin(); restart(); }).catch(() => {});
  };
  window.addEventListener('hashchange', restart);
  window.addEventListener('online', checkRoom);
  window.addEventListener('offline', () => { if (!blocked && codeRE.test(roomCode())) retry(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkRoom(); });
  window.addEventListener('pagehide', e => { if (e.persisted) { suspended = true; resetSocket(); view = null; render(); } });
  window.addEventListener('pageshow', e => { if (e.persisted) { suspended = false; checkRoom(); } });
  FunAuth.profile().then(p => { profile = p; refreshLogin(); restart(); });
}
