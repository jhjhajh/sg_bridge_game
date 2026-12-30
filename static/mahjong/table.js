import { tile, avatar, tileName } from './tile-art.js';
import { profileFor } from './profiles.js';
export { tile, avatar, tileName };

const winds = ['East', 'South', 'West', 'North'];
const sides = ['south','east','north','west'];
const actionNames = {win:'Win', kong:'Kong', pong:'Pong', chi:'Chi', pass:'Pass'};
const escape = value => String(value).replace(/[&<>"']/g,
  c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const list = kinds => kinds.map(tile).join('');
const offset = (seat, base) => (seat - base + 4) % 4;
const wind = (state, seat) => winds[offset(seat,state.dealer)];
const backRow = count => tile(null).repeat(count);
const seatViews = new WeakMap();
const flourish = `<svg aria-hidden="true" class="mj-flourish" viewBox="0 0 130 110"
  fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round">
  <path d="M6 6V78H31V104H125M6 78V104H31M13 83V98H25V90H19"/>
  <path d="M31 78Q19 54 44 33Q56 62 31 78Q56 47 78 66Q59 88 31 78Z"/>
  <path d="M31 78Q45 29 87 30Q80 68 31 78L87 30M35 99Q54 97 76 84T119 85Q106 94 93 89M10 74Q21 62 17 42T20 14Q30 20 24 35"/>
  <path d="M89 49L96 59 103 49 96 39ZM60 21L64 26 68 21 64 16Z"/>
</svg>`;

function badge(state, seat, side) {
  const player = state.players[seat];
  const me = state.seat === seat;
  const active = state.turn === seat && state.phase === 'turn';
  const title = escape(player.name);
  const detail = player.bot ? 'Bot' : !player.connected ? 'Away' : me ? 'You' : 'Live';
  return `<button type="button" class="mj-badge mj-${side}${active ? ' mj-active' : ''}" data-inspect="${seat}"
    aria-label="Inspect ${title}, ${wind(state,seat)}${active?', on turn':''}, ${detail}, score ${player.score}">
    <span class="mj-portrait">${avatar(seat)}<b>${wind(state,seat)[0]}</b></span>
    <span class="mj-details"><strong>${me ? 'You' : title}</strong><small><span class="mj-presence">${detail === 'You' ? wind(state,seat) : detail} · </span>${player.score > 0 ? '+' : ''}${player.score}</small></span>
  </button>`;
}

// The four sides are rotations of a single rack. Only the count and the
// public melds of an opponent are used, even if the hand has ended.
function sideView(state, seat, side, changed) {
  const player = state.players[seat];
  const discards = player.discards;
  const last = state.lastDiscard;
  const latest = last?.seat === seat && !last.robKong;
  const added = changed === seat;
  const river = discards.map((k,i) => i === discards.length-1 && (latest || added)
    ? `<span class="mj-last${added?' mj-arrive':''}">${tile(k)}</span>` : tile(k)).join('');
  const groups = player.melds.map(m => `<span class="mj-set">${list(m.tiles)}</span>`).join('');
  const bonus = player.bonus.length ? `<span class="mj-bonuses">${list(player.bonus)}</span>` : '';
  // Display the remaining two-high stacks, including the reserved
  // tiles. Their distribution is illustrative, never the real wall order.
  const remaining = state.wallCount + profileFor(state.rules).reserve;
  const units = Math.floor(remaining / 4) + (seat < remaining % 4 ? 1 : 0);
  const stack = tile(null);
  const size = Math.min(1, 3 / Math.ceil(discards.length / 6));
  return `<div class="mj-side mj-${side}" aria-hidden="true">
    <div class="mj-rack" data-inspect="${seat}">
      ${bonus}${groups}${seat === state.seat ? '' : backRow(player.count)}
    </div>
    <div class="mj-wall">${stack.repeat(Math.floor(units/2))}${units % 2 ? `<i>${stack}</i>` : ''}</div>
    <div class="mj-river" style="--shrink:${size}" data-inspect="${seat}">${river}</div>
  </div>`;
}

function actionText(action) {
  if (action.type === 'chi') return `Chi ${action.start%9+1}–${action.start%9+3}`;
  if (action.type === 'kong') return `Kong · ${tileName(action.tile)}`;
  return actionNames[action.type];
}

function controls(state) {
  const canDiscard = state.actions.some(a => a.type === 'discard');
  const options = state.actions.map((a,i) => a.type === 'discard' ? '' :
    `<button type="button" class="mj-action mj-${a.type}" data-action="${i}">${state.phase === 'claim' && a.type === 'kong' ? 'Kong' : actionText(a)}</button>`).join('');
  let title, tip;
  const watching = state.seat < 0;
  const last = state.lastDiscard;
  const who = escape(state.players[state.turn].name);
  if (state.phase === 'finished') {
    title = state.result?.winner == null ? 'Draw' :
      state.result.winner === state.seat ? 'You win' : `${escape(state.players[state.result.winner].name)} wins`;
    tip = 'Hand complete';
  } else if (state.phase === 'claim') {
    title = tileName(last.tile);
    const source = wind(state,last.seat);
    tip = options ? source + (last.robKong ? ' added a kong' : ' discarded') : 'Waiting for claims';
    if (options && state.rules.profile === 'hk' && !state.wallCount) tip = 'Final discard · Win or pass';
  } else if (state.actions.some(a => a.type === 'win')) {
    title = 'Winning hand';
    tip = state.wallCount ? 'Win now or keep playing.' : 'Final draw · Claim your win.';
  } else if (canDiscard) {
    title = 'Your turn';
    tip = state.wallCount ? 'Pick a tile to discard.' : 'Pick your last discard.';
  } else {
    title = `${who}’s turn`;
    tip = state.rules.profile === 'hk' ? 'All pong earns 3 faan. Tap a player to inspect.'
      : 'Build four sets and a pair. Tap a player to inspect.';
  }
  if (watching) tip = 'Watching · Seats locked for this hand';
  return `<div class="mj-controls">
    <div class="mj-context">
      ${state.phase === 'claim' ? tile(last?.tile) : ''}
      <div><strong>${title}</strong><span class="mj-tip">${tip}</span></div>
      ${state.deadline != null && state.phase === 'claim' ? '<time class="mj-timer"></time>' : ''}
    </div>
    <div class="mj-options">${options}
      ${canDiscard ? '<button type="button" class="mj-action mj-discard" disabled>Discard<span></span></button>' : ''}
    </div>
  </div>`;
}

function handView(state) {
  if (state.seat < 0) return '';
  const hand = [...state.hand].sort((a,b) => a-b);
  const draw = state.drawn !== null && hand.includes(state.drawn);
  if (draw) hand.push(...hand.splice(hand.lastIndexOf(state.drawn),1));
  const buttons = hand.map((k,i) => {
    const fresh = draw && i === hand.length-1;
    return `<button type="button" class="mj-choice${fresh ? ' mj-draw' : ''}" data-choice="${i}" data-tile="${k}"
       aria-label="${tileName(k)}${fresh ? ', drawn' : ''}" aria-pressed="false">${tile(k)}</button>`;
  }).join('');
  return `<div class="mj-hand" role="group" aria-label="Your hand">${buttons}</div>`;
}

function inspect(root, state, seat) {
  const player = state.players[seat];
  const dialog = root.querySelector('.mj-inspect');
  const paid = (state.payouts ?? []).filter(p => p.seat === seat);
  dialog.innerHTML = `<form method="dialog"><button class="mj-close" aria-label="Close">×</button></form>
    <h2>${escape(player.name)}</h2>
    <p>${wind(state,seat)}${seat === state.dealer ? ' · Dealer' : ''} · ${player.count} concealed · ${player.score} points</p>
    <h3>Melds</h3>
    <div>${player.melds.map(m => `<div class="mj-group">
      ${list(m.tiles)}<span>${m.from === seat ? 'Concealed' : 'From ' + wind(state,m.from)} · ${actionNames[m.type]}</span>
    </div>`).join('') || 'No melds yet'}</div>
    <h3>${escape(profileFor(state.rules).bonus)}</h3><div>${list(player.bonus) || 'No bonus tiles yet'}</div>
    ${paid.length ? `<h3>Instant payouts</h3><div>${paid.map(p => `${escape(p.name)} · ${p.each} from each player`).join('<br>')}</div>` : ''}
    <h3>Discards</h3><div>${list(player.discards) || 'No discards yet'}</div>`;
  if (!dialog.open) dialog.showModal();
}

// Preserve focus and selection on presence updates, but never carry a
// discard into the next turn. Send only a move offered by the room.
export function renderTable(root, state, send) {
  const previous = seatViews.get(root);
  const deadline = state.deadline;
  const marker = JSON.stringify([state.handNumber,state.phase,state.turn,state.wallCount,
    state.seat,state.hand,state.drawn,state.actions]);
  const same = previous?.marker === marker;
  const focus = root.contains(document.activeElement) ? document.activeElement.dataset : null;
  if (previous) clearInterval(previous.timer);
  const view = {marker, state, selected: same ? previous.selected : null, inspecting: previous?.inspecting};
  seatViews.set(root,view);
  const base = Math.max(0,state.seat);
  const turnSide = sides[offset(state.turn,base)];
  const fresh = previous && previous.state.handNumber === state.handNumber;
  const changed = fresh ? state.players.findIndex((p,i) => p.discards.length > previous.state.players[i].discards.length) : -1;
  const called = fresh ? state.players.findIndex((p,i) => p.melds.length > previous.state.players[i].melds.length) : -1;
  // Announce new instant payouts, including any made during the deal.
  const untouched = state.players.every(p => !p.discards.length && !p.melds.length);
  const paid = (state.payouts ?? []).slice(fresh ? previous.state.payouts?.length ?? 0 : untouched ? 0 : Infinity)
    .map(p => `${wind(state,p.seat)} · ${escape(p.name)} +${3*p.each}`).join('<br>');
  const call = paid || (called < 0 ? '' : `${wind(state,called)} · ${actionNames[state.players[called].melds.at(-1).type]}`);
  const event = call && `<div class="mj-call${paid ? ' mj-paid' : ''}">${call}</div>`;
  const house = profileFor(state.rules);
  const stage = `<div class="mj-stage" data-profile="${state.rules.profile === 'hk' ? 'hk' : 'sg'}">
    ${flourish}${flourish}
    <div class="mj-meta"><span>${winds[state.roundWind]} round</span>Hand ${state.handNumber}</div>
    <div class="mj-meta mj-limit"><span>${house.region}</span>${state.rules.minTai}–${state.rules.cap} ${house.unit}</div>
    <div class="mj-board">
      ${sides.map((side,i) => sideView(state,(base+i)%4,side,changed)).join('')}
      <div class="mj-hub mj-${turnSide}${same?'':' mj-turn'}">
        ${sides.map((side,i) => `<b class="mj-${side}">${wind(state,(base+i)%4)[0]}</b>`).join('')}
        <strong>${state.wallCount}</strong><span>Wall</span>
      </div>
    </div>
    ${sides.map((side,i) => badge(state,(base+i)%4,side)).join('')}
    ${event}
  </div>`;
  // Keep the dialog itself and the status live region mounted while the
  // board updates, so a reader can inspect a seat across other turns.
  if (!root.querySelector('.mj-table')) {
    root.innerHTML = '<div class="mj-table"><div class="mj-play"></div><dialog class="mj-inspect" aria-label="Player details"></dialog><div class="mj-sr" role="status"></div></div>';
  }
  const play = root.querySelector('.mj-play');
  play.innerHTML = stage+`<div class="mj-tray">${handView(state)}${controls(state)}</div>`;
  const dialog = root.querySelector('.mj-inspect');
  if (dialog.open) {
    if (state.phase === 'finished' || (!same && state.actions.length)) dialog.close();
    else inspect(root,state,view.inspecting);
  }
  dialog.onclose = () => {
    const seat = seatViews.get(root)?.inspecting;
    root.querySelector(`.mj-badge[data-inspect="${seat}"]`)?.focus({preventScroll:true});
  };
  const discard = play.querySelector('.mj-discard');
  const choices = [...play.querySelectorAll('.mj-choice')];
  const tip = play.querySelector('.mj-tip');
  const initialTip = tip.textContent;
  const selectedAction = () => state.actions.find(a => a.type === 'discard' &&
    a.tile === Number(choices[view.selected]?.dataset.tile));
  const select = index => {
    view.selected = index;
    choices.forEach((b,i) => b.setAttribute('aria-pressed', String(i === index)));
    const name = index === null ? '' : tileName(Number(choices[index].dataset.tile));
    if (discard) {
      discard.disabled = !selectedAction();
      discard.querySelector('span').textContent = discard.disabled ? '' : name;
      tip.textContent = discard.disabled ? initialTip : 'Tap again to deselect.';
    } else if (state.phase !== 'claim') {
      tip.textContent = name || initialTip;
    }
  };
  if (choices[view.selected]) select(view.selected);
  const timer = play.querySelector('.mj-timer');
  if (timer) {
    const remaining = deadline - Date.now();
    const started = performance.now();
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((remaining-(performance.now()-started))/1000));
      timer.textContent = seconds+'s';
      if (!seconds || !timer.isConnected) clearInterval(view.timer);
    };
    view.timer = setInterval(tick,250);
    tick();
  }
  if (!same) root.querySelector('.mj-sr').textContent = play.querySelector('.mj-context').textContent +
    (paid ? ' ' + play.querySelector('.mj-call').innerText.replaceAll('\n', '. ') : '');
  play.onclick = e => {
    const button = e.target.closest('button,[data-inspect]');
    if (!button || button.disabled) return;
    const {choice, action, inspect: target} = button.dataset;
    if (target != null) {
      view.inspecting = Number(target);
      inspect(root, state, view.inspecting);
    } else if (choice != null) {
      select(view.selected === Number(choice) ? null : Number(choice));
    } else {
      const move = button === discard ? selectedAction() : state.actions[Number(action)];
      if (move) send(move);
    }
  };
  play.onkeydown = e => {
    if (e.key === 'Escape') select(null);
    if (!e.target.matches('.mj-choice') || !['ArrowLeft','ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const step = e.key === 'ArrowLeft' ? -1 : 1;
    choices[(Number(e.target.dataset.choice)+step+choices.length)%choices.length].focus();
  };
  if (same && focus?.action != null) play.querySelector(`[data-action="${focus.action}"]`)?.focus({preventScroll:true});
  else if (focus?.choice != null) choices[focus.choice]?.focus({preventScroll:true});
  else if (focus?.inspect != null) play.querySelector(`.mj-badge[data-inspect="${focus.inspect}"]`)?.focus({preventScroll:true});
}
