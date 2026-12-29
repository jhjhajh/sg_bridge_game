import { followTurn, clearTurn, receiveNudge } from './cues.js';
import { renderTable, tile, avatar } from './table.js';
import { bindLesson } from './lesson.js';
import { profileFor } from './profiles.js';

const el = id => document.getElementById(id);
const esc = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const wind = ['East', 'South', 'West', 'North'];
const signed = n => n > 0 ? '+' + n : String(n);
const limits = rules => {
  const { unit } = profileFor(rules);
  return `${rules.minTai} ${unit} minimum · ${rules.cap} ${unit} cap`;
};
const options = () => el('profile-select').value === 'hk'
  ? { profile: 'hk', minTai: 3, cap: 13 }
  : { profile: 'sg', minTai: Number(el('min-tai').value), cap: Number(el('cap').value) };
const room = location.hash.slice(1).toUpperCase();
const valid = /^[A-Z2-9]{4}$/;
let socket, state, profile, noticeTimer, reconnect, pendingLogin, showingResult;
let attempts = 0;
let leaving = false;
let watchdog, heartbeat;

function show(id) {
  if (id !== 'table') el('table').querySelector('dialog[open]')?.close();
  for (const page of ['home', 'lobby', 'table']) el(page).hidden = id !== page;
}

function notify(message, persistent = false) {
  clearTimeout(noticeTimer);
  el('notice').textContent = message;
  el('notice').hidden = !message;
  if (!persistent) noticeTimer = setTimeout(() => { el('notice').hidden = true; }, 4200);
}

for (const close of document.querySelectorAll('.close')) close.onclick = () => close.closest('dialog').close();
for (const pref of el('help').querySelectorAll('input')) {
  try { pref.checked = localStorage.getItem(pref.id) === '1'; } catch { /* session only */ }
  document.documentElement.classList.toggle(pref.id, pref.checked);
  pref.onchange = () => {
    document.documentElement.classList.toggle(pref.id, pref.checked);
    try { localStorage.setItem(pref.id, pref.checked ? '1' : '0'); } catch { /* session only */ }
  };
}
el('hero').insertAdjacentHTML('beforeend', [9, 31, 18].map(tile).join(''));
el('lesson').innerHTML = [
  ['Chi', 'One suit in order', [19, 20, 21]],
  ['Pong', 'Three identical', [31, 31, 31]],
  ['Pair', 'Two identical', [9, 9]],
].map(([name, desc, tiles]) => `<div><div>${tiles.map(tile).join('')}</div><b>${name}</b>${desc}</div>`).join('');
el('guide').disabled = false;
el('guide').onclick = el('how').onclick = () => {
  const rules = state?.rules ?? options();
  const house = profileFor(rules);
  el('guide-profile').textContent = house.name;
  el('last-turn').textContent = house.lastTurn;
  el('count-title').textContent = 'Counting ' + house.unit + ' and points';
  el('tai').textContent = limits(rules) + '.';
  el('score-guide').replaceChildren(...house.scoring.map(text => {
    const p = document.createElement('p');
    p.textContent = text;
    return p;
  }));
  el('help').showModal();
};
function updateSettings() {
  const rules = options();
  el('sg-limits').hidden = rules.profile !== 'sg';
  el('settings-summary').textContent = limits(rules);
  el('rule-note').textContent = profileFor(rules).note;
}
el('profile-select').onchange = el('min-tai').onchange = el('cap').onchange = updateSettings;
updateSettings();
bindLesson(options);
el('reset').onclick = () => {
  if (!state?.game) return;
  if (state.practice) {
    if (confirm('Abandon game? This ends private practice and clears this table’s points. No ranked scores change.')) send('abandon');
  } else if (confirm('Abandon game? A player is offline. Everyone returns to the lobby and table scores reset. Completed leaderboard results stay.')) {
    send('lobby');
  }
};
el('board').onclick = async () => {
  const rules = options();
  el('leader-profile').textContent = profileFor(rules).name;
  el('leaders').showModal();
  el('rankings').textContent = 'Loading…';
  try {
    const res = await fetch('/api/mahjong/leaderboard?profile=' + rules.profile, { headers: headers() });
    if (!res.ok) throw Error();
    const { top, me } = await res.json();
    if (options().profile !== rules.profile) return;
    el('rankings').innerHTML = [...top, ...(me ? [{ ...me, displayName: 'You' }] : [])].map(e =>
      `<div class="rank"><b>#${e.rank}</b><span>${esc(e.displayName)}<small>${e.wins} won · ${e.draws} drawn · ${e.gamesPlayed} played</small></span><strong>${signed(e.points)}</strong></div>`
    ).join('') || 'No completed live hands yet.';
  } catch {
    if (options().profile === rules.profile) el('rankings').textContent = 'Leaderboard unavailable. Try again later.';
  }
};

function headers() {
  const token = FunAuth.token();
  return token ? { Authorization: 'Bearer ' + token } : {};
}
function login(then) {
  pendingLogin = then;
  el('login').showModal();
  FunAuth.mountLogin(el('login'), user => {
    profile = user;
    el('login').close();
    pendingLogin();
  });
}
function openRoom(code) {
  if (!valid.test(code)) return notify('Enter a four-character room code.');
  location.hash = code;
}
window.addEventListener('hashchange', () => location.reload());
el('join').onsubmit = event => {
  event.preventDefault();
  openRoom(el('code').value.trim().toUpperCase());
};
async function create(practice) {
  if (!practice && !profile) return login(() => create(false));
  el('create').disabled = el('practice').disabled = true;
  try {
    const res = await fetch('/api/mahjong/create', {
      method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...options(), practice }),
    });
    const data = await res.json();
    if (!res.ok) {
      if (res.status === 401) profile = null;
      return notify(data.error);
    }
    if (data.key) sessionStorage.setItem('mahjong-' + data.roomCode, data.key);
    else sessionStorage.removeItem('mahjong-' + data.roomCode);
    openRoom(data.roomCode);
  } catch { notify('Could not open the room. Check your connection and session storage.'); }
  finally { el('create').disabled = el('practice').disabled = false; }
}
el('practice').onclick = () => create(true);
el('create').onclick = () => create(false);
el('copy').onclick = el('invite').onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.origin + '/mahjong/#' + room);
    notify('Invite link copied.');
  } catch { notify('Share room code ' + room + ' with friends.'); }
};
el('signin').onclick = () => login(() => location.reload());
el('results').onclick = () => el('hand-result').showModal();

function send(type, data = {}) {
  if (socket?.readyState !== WebSocket.OPEN) return notify('Reconnecting. Please try again shortly.');
  socket.send(JSON.stringify({ type, revision: state.revision, ...data }));
}

function lobby(s) {
  show('lobby');
  el('group').textContent = s.groupName || 'Room code';
  el('room').textContent = room;
  el('occupied').textContent = `${s.seats.length} of 4 seated`;
  el('rules').textContent = profileFor(s.rules).name + ' · ' + limits(s.rules);
  const host = s.host >= 0 && s.host === s.seat;
  el('seats').innerHTML = wind.map((w, i) => {
    const player = s.seats[i];
    const suffix = player && !player.connected ? 'Offline' : i === s.host ? 'Host' : '';
    const remove = player && !player.connected && host;
    return `<li class="${player ? '' : 'empty'}"><span class="icon">${avatar(i)}</span>
      <span>${player ? esc(player.name) : w + ' seat'}${s.seat === i ? ' · You' : ''}<small>${player ? w : 'Open'}</small></span>
      ${remove ? `<button class="link" data-remove="${i}">Remove</button>` : `<small>${suffix}</small>`}</li>`;
  }).join('');
  for (const b of el('seats').querySelectorAll('button')) b.onclick = () => send('remove', { seat: Number(b.dataset.remove) });
  const controls = el('controls');
  controls.replaceChildren();
  function button(text, fn, disabled = false, style = 'cta') {
    const b = document.createElement('button');
    b.className = style;
    b.textContent = text;
    b.disabled = disabled;
    b.onclick = fn;
    controls.append(b);
  }
  if (s.seat < 0) {
    if (s.seats.length === 4) controls.textContent = 'Full table · Watching';
    else if (s.signedIn) button('Take a seat', () => send('join'));
    else button('Sign in to play', () => login(() => location.reload()));
  } else {
    if (host) button('Deal tiles', () => send('start'), s.seats.length !== 4 || s.seats.some(p => !p.connected));
    else controls.textContent = 'Waiting for the host to deal…';
    button('Leave seat', () => send('leave'), false, 'link');
  }
}

function results(s) {
  const g = s.game;
  const { winner, from, items, deltas, tai } = g.result;
  const house = profileFor(g.rules);
  const draw = winner === null;
  const title = draw ? 'Wall exhausted' : esc(s.seats[winner].name) + ' wins';
  const summary = draw ? 'A draw · No points exchanged'
    : (from === null ? 'Self-draw' : 'Discard by ' + esc(s.seats[from].name)) + ' · ' + tai + ' ' + house.unit;
  const rack = draw ? [] : [...g.players[winner].melds.flatMap(m => m.tiles), ...g.players[winner].hand];
  el('scores').innerHTML = `<p class="eyebrow">${house.name} · Hand ${g.handNumber}</p><h2>${title}</h2><p>${summary}</p>
    <div class="winning">${rack.map(tile).join('')}</div>
    <p>${items.map(it => esc(it.name) + ' +' + it.tai + ' ' + house.unit).join(' · ')}${items.reduce((n, it) => n + it.tai, 0) > tai ? ' · Capped' : ''}</p>
    <div class="rank"><span>Points</span><small>Hand</small><small>Table</small></div>
    ${s.seats.map((p, i) => `<div class="rank"><span>${esc(p.name)}</span><b>${signed(deltas[i])}</b><strong>${signed(p.score)}</strong></div>`).join('')}
    ${s.seat >= 0 && s.seat === s.host ? `<button id="next" class="cta" ${s.seats.some(p => !p.connected) ? 'disabled' : ''}>Next hand</button>
    ${s.practice ? '' : '<button class="link" id="return">Back to lobby</button>'}` : '<p>Waiting for the host…</p>'}`;
  if (el('next')) el('next').onclick = () => send('start');
  if (el('return')) el('return').onclick = () => send('lobby');
  if (showingResult !== s.revision) el('hand-result').showModal();
  showingResult = s.revision;
}

function render(s) {
  followTurn(state, s, send);
  state = s;
  const finished = s.game?.phase === 'finished';
  const offline = s.seats.find(p => !p.connected);
  el('exit').hidden = false;
  el('invite').hidden = s.practice;
  el('invite').textContent = room + ' ⧉';
  el('status').textContent = s.practice ? 'Practice' : offline && s.game ? offline.name + ' offline' : '';
  el('results').hidden = !finished;
  el('signin').hidden = s.practice || s.signedIn || s.seats.length < 4;
  el('reset').hidden = !(s.seat >= 0 && s.host === s.seat && s.game && (s.practice || (offline && !finished)));
  if (!finished) el('hand-result').close();
  if (!s.game) return lobby(s);
  show('table');
  const deadline = s.game.deadline ? Date.now() + s.game.deadline - s.game.now : null;
  renderTable(el('table'), { ...s.game, deadline }, action => send('play', { action }));
  if (finished) results(s);
}

function stopTimers() {
  clearTurn();
  clearInterval(heartbeat);
  clearTimeout(watchdog);
  clearTimeout(reconnect);
}
function expectReply(ws, ms) {
  clearTimeout(watchdog);
  watchdog = setTimeout(() => {
    if (leaving || socket !== ws) return;
    socket = null;
    ws.close();
    notify('Reconnecting…', true);
    connect();
  }, ms);
}
function resume() {
  if (leaving || !valid.test(room) || document.hidden) return;
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'sync' }));
    expectReply(socket, 12000);
  } else if (socket?.readyState === WebSocket.CLOSED) connect();
}
window.addEventListener('online', resume);
document.addEventListener('visibilitychange', resume);

function connect() {
  stopTimers();
  const url = new URL('/api/mahjong/ws', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('room', room);
  let key;
  try { key = sessionStorage.getItem('mahjong-' + room); } catch { /* live game */ }
  if (key) url.searchParams.set('key', key);
  else if (FunAuth.token()) url.searchParams.set('token', FunAuth.token());
  const ws = socket = new WebSocket(url);
  expectReply(ws, 30000);
  heartbeat = setInterval(() => {
    if (socket !== ws || ws.readyState !== WebSocket.OPEN || document.hidden) return;
    ws.send('ping');
    expectReply(ws, 12000);
  }, 25000);
  ws.onmessage = event => {
    if (ws !== socket) return;
    clearTimeout(watchdog);
    if (event.data === 'pong') return;
    const data = JSON.parse(event.data);
    if (data.type === 'nudge') return receiveNudge(data.revision);
    if (data.type === 'error') return notify(data.message);
    if (data.type === 'state') {
      // A room code can be reused after expiry. Drop a stale practice key.
      if (key && !data.practice) {
        sessionStorage.removeItem('mahjong-' + room);
        key = null;
        if (FunAuth.token()) {
          socket = null;
          ws.close();
          return connect();
        }
      }
      if (attempts || !state) notify('');
      attempts = 0;
      render(data);
    }
  };
  ws.onclose = event => {
    if (ws !== socket || leaving) return;
    stopTimers();
    if (event.code === 4410 && state?.practice) {
      leaving = true;
      try { sessionStorage.removeItem('mahjong-' + room); } catch { /* expired */ }
      location.replace('/mahjong/');
      return;
    }
    if ([4404, 4409].includes(event.code)) {
      leaving = true;
      state = null;
      el('scores').replaceChildren();
      for (const id of ['results', 'invite', 'reset', 'signin']) el(id).hidden = true;
      el('hand-result').close();
      show('');
      el('table').replaceChildren();
      el('status').textContent = '';
      return notify(event.code === 4404 ? 'Room unavailable or expired. Exit to start a new one.' : 'This seat is open in another tab.', true);
    }
    notify('Reconnecting…', true);
    reconnect = setTimeout(connect, Math.min(10000, 500 * 2 ** attempts++));
  };
}
window.addEventListener('pagehide', () => { leaving = true; stopTimers(); socket?.close(); });
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
window.addEventListener('storage', e => { if (e.key === 'authToken') location.reload(); });
if (valid.test(room)) {
  el('exit').hidden = false;
  el('status').textContent = 'Connecting…';
  connect();
} else {
  show('home');
  if (room) notify('Invalid room code.');
  el('profile').textContent = 'Solo practice is free of time limits.';
  FunAuth.profile().then(user => {
    profile = user;
    if (user?.displayName) el('profile').textContent = 'Playing as ' + user.displayName;
  });
}
