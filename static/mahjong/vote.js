const el = id => document.getElementById(id);
let timer;

export function hideVote() {
  clearInterval(timer);
  el('vote-start').hidden = el('ballot').hidden = true;
}

// Render a non-modal strip so a poll never blocks a turn or a timed claim.
export function showVote(previous, state, send, notify) {
  hideVote();
  const { voting, seats, game, seat } = state;
  const prior = previous?.voting;
  if (prior?.poll && !voting?.poll) {
    if (!game) notify('Vote passed. The unfinished hand was not ranked. Table scores reset.');
    else if (voting?.ended) notify('Vote ' + voting.ended + '. The hand continues.');
  }
  if (!voting || !game) return;
  const { token, poll, nextProposalAt } = voting;
  const submit = choice => send('abandonVote', { token, choice });
  const fewer = seats.filter(s => s.connected).length < 3;
  const claiming = game.phase === 'claim';
  const deadline = performance.now() + (poll?.expiresAt ?? nextProposalAt) - game.now;
  const start = el('vote-start');
  if (poll) {
    el('ballot').hidden = false;
    el('vote-tally').textContent = 'End hand? ' + poll.yes + '/3 Yes · ' + poll.no + ' No';
    el('vote-info').textContent = claiming ? 'Resolve claim first' : fewer ? 'Need 3 online' :
      poll.mine === null ? 'Table scores reset' : 'You voted ' + (poll.mine ? 'Yes' : 'No');
    el('vote-yes').hidden = el('vote-no').hidden = poll.mine !== null;
    el('vote-yes').disabled = claiming || fewer;
    el('vote-no').disabled = claiming;
    el('vote-cancel').hidden = poll.proposer !== seat;
    el('vote-cancel').disabled = claiming;
    el('vote-yes').onclick = () => submit('yes');
    el('vote-no').onclick = () => submit('no');
    el('vote-cancel').onclick = () => submit('cancel');
  } else {
    start.hidden = false;
    start.onclick = () => {
      if (confirm('Start a vote and cast your Yes? Three of four Yes votes return everyone to the lobby and reset table scores. This unfinished hand will be unranked. Completed results stay.')) {
        submit('proposeYes');
      }
    };
  }
  function tick() {
    const seconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
    if (poll) {
      el('vote-time').textContent = seconds ? seconds + 's' : 'Expired';
      if (!seconds) el('vote-yes').disabled = el('vote-no').disabled = el('vote-cancel').disabled = true;
    } else {
      start.disabled = claiming || fewer || seconds > 0;
      start.textContent = fewer ? 'Need 3 online' : seconds ? 'Vote · ' + seconds + 's' : 'Vote to end';
    }
    if (!seconds) clearInterval(timer);
  }
  timer = setInterval(tick, 1000);
  tick();
}
