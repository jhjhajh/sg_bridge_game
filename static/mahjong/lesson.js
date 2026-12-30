import { cue, bindSoundButton } from './cues.js';
import { renderTable, tile, tileName } from './table.js';
import { profileFor } from './profiles.js';
import { loadLesson } from './load-lesson.js';

function prompts(hk) {
  return [
    ['Find 3 Bamboo', 'The three suits are Characters, Bamboo and Circles. Pick the tile with three green sticks in your hand.', [2,11,20]],
    ['Discard North', 'Right suit! You are East. Your 14th tile is drawn automatically. Select the North wind (N), then choose Discard.', [30]],
    ['Chi a run', 'The other players took their turns. Only the next seat can chi (chow). Take 3 Characters from North to finish 1–2–3.', [0,1,2]],
    ['Discard West', 'Your first set is face up. After a chi or pong you discard without drawing. Choose West (W), then Discard.', [29]],
    ['Pong a triplet', 'South discarded 3 Bamboo. You have two matching tiles. Choose Pong (pung) to take the third from any opponent.', [11,11,11]],
    ['Keep the run', 'Your pong is complete. Keep 1–2–3 Circles together. Select the isolated 9 Circles and discard it.', [26]],
    ['Kong four dragons', 'South discarded a Red dragon. Your three match it. Choose Kong for a set of four and an extra draw from the back.', [31,31,31,31]],
    ['Win with a pair', (hk ? 'The plum flower was replaced. Hong Kong has no animals.' : 'The plum flower and cat were replaced. Animals add tai in Singapore.') +
      ' East makes your pair. Four sets and a pair meet the minimum. Choose Win.', hk ? [34,27,27] : [34,42,27,27]],
  ];
}

// This dialog never opens a room or submits a game action.
export function bindLesson(options) {
  const learn = document.getElementById('learn');
  const dialog = document.createElement('dialog');
  dialog.id = 'training';
  dialog.setAttribute('aria-label', 'Learn Mahjong');
  dialog.innerHTML = `<header>
      <strong>Learn Mahjong</strong><button id="lesson-audio" aria-label="Sound effects"></button><button id="restart-lesson">Restart</button>
      <button id="skip-lesson">Skip to practice</button><button id="leave-lesson">Abandon game</button>
    </header>
    <section class="coach">
      <div class="lesson-copy" tabindex="-1" role="status" aria-live="polite" aria-atomic="true">
        <small></small><h2></h2><p></p><div class="mistake" role="alert"></div>
      </div>
      <div class="example" aria-hidden="true"></div>
      <button class="cta" hidden>Practise with bots</button>
    </section>
    <div class="lesson-table"></div>`;
  document.body.append(dialog);
  const find = selector => dialog.querySelector(selector);
  bindSoundButton(find('#lesson-audio'));
  const board = find('.lesson-table');
  const copy = find('.lesson-copy');
  const error = find('.mistake');
  let index, steps, tips, house;
  function advance(to) {
    index = to;
    const { view, action } = steps[Math.max(0,index-1)];
    const result = view.result;
    const seats = ['You','Mei','Kai','Jun'];
    const players = view.players.map((p,i)=>({
      ...p, name: seats[i], bot: i > 0, connected: true, score: result?.deltas[i] ??
        view.payouts.reduce((sum, paid) => sum + (paid.seat === i ? 3 * paid.each : -paid.each), 0),
    }));
    error.textContent = '';
    find('small').textContent = house.region + (result ? ' · Complete' : ' · Step ' + (index + 1) + ' of ' + tips.length);
    find('.cta').hidden = !result;
    if (result) {
      find('h2').textContent = 'You win · ' + result.tai + ' ' + house.unit;
      find('p').textContent = result.items.map(i => i.name + ' +' + i.tai).join(' · ') +
        '. Each opponent pays ' + (-result.deltas[1]) + ' points' + (view.payouts.length ? ', including 2 for your kong' : '') +
        '. You gain ' + result.deltas[0] + ' practice points.';
      find('.example').replaceChildren();
    } else {
      const [title, text, tiles] = tips[index];
      find('h2').textContent = title;
      find('p').textContent = text;
      find('.example').innerHTML = tiles.map(tile).join('');
    }
    renderTable(board, { ...view, handNumber: 1, players, deadline: null }, move => {
      if (move.type !== action.type || move.tile !== action.tile || move.start !== action.start) {
        error.textContent = move.type === 'discard'
          ? 'Keep ' + tileName(move.tile) + '. Try ' + tileName(action.tile) + ' instead.'
          : 'That is legal. For this hand choose ' + action.type + ' to complete the example.';
        return;
      }
      cue(move.type === 'discard' || move.type === 'win' ? move.type : 'claim');
      advance(index + 1);
    });
    if (index === 0) {
      board.querySelector('.mj-context strong').textContent = 'Find a suit';
      board.querySelector('.mj-tip').textContent = 'Choose 3 Bamboo below.';
      board.querySelector('.mj-discard').hidden = true;
    }
    if (result) find('.cta').focus();
    else copy.focus({ preventScroll: true });
  }
  board.addEventListener('click', event => {
    const button = event.target.closest('[data-choice]');
    if (index !== 0 || !button) return;
    event.stopPropagation();
    const id = Number(button.dataset.tile);
    if (id === 11) advance(1);
    else error.textContent = 'That is ' + tileName(id) + '. Look for three green sticks.';
  }, true);
  learn.onclick = async () => {
    const rules = options();
    house = profileFor(rules);
    tips = prompts(rules.profile === 'hk');
    learn.disabled = true;
    try {
      steps = await loadLesson(rules);
      dialog.showModal();
      advance(0);
    } catch {
      dialog.close();
      const notice = document.getElementById('notice');
      notice.textContent = 'The lesson could not load. Try again.';
      notice.hidden = false;
    } finally { learn.disabled = false; }
  };
  find('#restart-lesson').onclick = () => { board.replaceChildren(); advance(0); };
  find('#leave-lesson').onclick = () => {
    if (confirm('Abandon game? Your lesson progress will be cleared. No scores change.')) dialog.close();
  };
  dialog.oncancel = event => {
    event.preventDefault();
    find('#leave-lesson').click();
  };
  dialog.onclose = () => { board.replaceChildren(); learn.focus(); };
  find('.cta').onclick = find('#skip-lesson').onclick = () => {
    dialog.close();
    document.getElementById('practice').click();
  };
}
