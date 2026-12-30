// Short percussive sounds. No audio requests, timers that repeat, or autoplay.
let audio;
let lastCue = -Infinity;
const sound = document.getElementById('mj-sound');

function unlock(event) {
  if (!event.isTrusted || !sound.checked || document.hidden) return;
  try {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    audio ??= new Context();
    if (audio.state !== 'running') audio.resume().catch(() => {});
  } catch { /* Sound is optional. Visual feedback still works. */ }
}
for (const kind of ['click', 'touchend', 'keydown']) {
  document.addEventListener(kind, unlock, { capture:true, passive:true });
}
sound.addEventListener('change', event => {
  if (sound.checked) unlock(event);
  else audio?.suspend().catch(() => {});
});

export function cue(kind) {
  if (!sound.checked || document.hidden || audio?.state !== 'running') return;
  if (performance.now() - lastCue < 85 && kind !== 'win') return;
  lastCue = performance.now();
  const hit = (hz, duration, delay, volume) => {
    const time = audio.currentTime + delay;
    const source = audio.createOscillator();
    const gain = audio.createGain();
    source.type = 'triangle';
    source.frequency.setValueAtTime(hz, time);
    source.frequency.exponentialRampToValueAtTime(hz * .62, time + duration);
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(volume, time + .003);
    gain.gain.exponentialRampToValueAtTime(.0001, time + duration);
    source.connect(gain).connect(audio.destination);
    source.start(time);
    source.stop(time + duration);
  };
  if (kind === 'draw') hit(740,.062,0,.045);
  if (kind === 'discard') { hit(1180,.084,0,.075); hit(520,.068,.012,.04); }
  if (kind === 'claim') { hit(960,.09,0,.075); hit(960,.09,.079,.065); }
  if (kind === 'win') { hit(1320,.29,0,.065); hit(1980,.35,0,.035); }
  if (kind === 'remind') hit(860,.22,0,.045);
}

function playChange(before, game) {
  if (!game || !before || game.handNumber !== before.handNumber) return;
  if (game.result && !before.result && game.result.winner !== null) return cue('win');
  if (game.players.some((p,i) => p.melds.length > before.players[i].melds.length ||
    p.melds.some((m,j) => m.type !== before.players[i].melds[j]?.type))) return cue('claim');
  const discarded = game.players.some((p,i) => p.discards.length > before.players[i].discards.length);
  if (discarded) cue('discard');
  if (game.drawn != null && before.wallCount > game.wallCount) {
    if (discarded) setTimeout(() => cue('draw'), 125);
    else cue('draw');
  }
}

const nudge = document.getElementById('nudge');
const note = document.getElementById('turn-note');
let timer, hide, active, lastSound = -Infinity;

export function clearTurn() {
  clearTimeout(timer);
  clearTimeout(hide);
  nudge.hidden = note.hidden = true;
  active = null;
}

function remind(text) {
  note.textContent = text;
  note.hidden = false;
  clearTimeout(hide);
  hide = setTimeout(() => { note.hidden = true; }, 6500);
  if (performance.now() - lastSound >= 30000) {
    cue('remind');
    lastSound = performance.now();
  }
}

export function receiveNudge(revision) {
  if (!active?.mine || active.revision !== revision || active.received) return;
  active.received = true;
  remind('A player nudged you. It’s your turn.');
}

export function followTurn(previous, current, send) {
  const { game, seat, seats, revision, practice } = current;
  if (previous?.revision !== revision) playChange(previous?.game, game);
  if (game?.phase !== 'turn' || seat < 0) return clearTurn();
  const mine = game.turn === seat;
  const stamp = game.turnSince ?? game.now;
  const elapsed = Math.max(0, game.now - stamp);
  const key = ['mj-turn', current.roomCode, stamp, revision, seat].join('-');
  if (active?.key !== key) {
    clearTurn();
    active = { key, revision, mine };
  }
  clearTimeout(timer);
  nudge.hidden = true;
  if (mine) {
    try { if (sessionStorage.getItem('mj-last-turn') === key) return; } catch { /* memory only */ }
    if (active.reminded || active.received) return;
    timer = setTimeout(() => {
      active.reminded = true;
      try { sessionStorage.setItem('mj-last-turn', key); } catch { /* memory only */ }
      remind('Your turn · Choose a tile or an available action.');
    }, Math.max(0, 45000 - elapsed));
  } else if (!practice && game.nudgeAllowed && seats[game.turn].connected) {
    timer = setTimeout(() => {
      nudge.hidden = false;
      nudge.onclick = () => {
        nudge.hidden = true;
        send('nudge');
      };
    }, Math.max(0, 60000 - elapsed));
  }
}

export function bindSoundButton(button) {
  const paint = () => {
    button.setAttribute('aria-pressed', String(sound.checked));
    button.textContent = sound.checked ? 'Mute' : 'Sound';
  };
  button.onclick = event => {
    sound.click();
    unlock(event);
  };
  sound.addEventListener('change', paint);
  paint();
}
