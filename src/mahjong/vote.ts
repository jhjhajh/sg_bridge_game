// The four seat indices are fixed for the duration of a live hand.
// A fresh token for each stage prevents replays even if no tile has moved.
export type Voting = {
  token: string;
  poll?: { proposer: number; expiresAt: number; replies: (boolean | null)[] };
  ended?: 'expired' | 'cancelled' | 'declined';
};
type RoomVote = { voting?: Voting; nextProposalAt?: number };

export function prepareVote(state: RoomVote, active: boolean, now: number) {
  if (!active) {
    delete state.voting;
    return false;
  }
  const expired = state.voting?.poll && now >= state.voting.poll.expiresAt;
  if (!state.voting || expired) {
    state.voting = { token: crypto.randomUUID(), ended: expired ? 'expired' : undefined };
  }
  return !!expired;
}

export function voteView(state: RoomVote, seat: number) {
  if (seat < 0 || !state.voting) return;
  const { token, poll, ended } = state.voting;
  return {
    token, ended, nextProposalAt: state.nextProposalAt ?? 0,
    poll: poll && {
      proposer: poll.proposer, expiresAt: poll.expiresAt, mine: poll.replies[seat],
      yes: poll.replies.filter(r => r === true).length,
      no: poll.replies.filter(r => r === false).length,
    },
  };
}

// Only called under the room lock after authentication and revision checks.
// Voting never advances the gameplay revision unless the hand actually ends.
export function castVote(state: RoomVote, seat: number, online: number,
  msg: Record<string, unknown>, now: number): 'passed' | 'changed' | 'denied' {
  const voting = state.voting;
  if (!voting || msg.token !== voting.token) return 'denied';
  const poll = voting.poll;
  if (!poll) {
    if (msg.choice !== 'proposeYes' || online < 3 || now < (state.nextProposalAt ?? 0)) return 'denied';
    const replies = [0,1,2,3].map(i => i === seat ? true : null);
    state.voting = { token: crypto.randomUUID(), poll: { proposer:seat, expiresAt:now + 60_000, replies } };
    state.nextProposalAt = now + 120_000;
    return 'changed';
  }
  if (now >= poll.expiresAt) return 'denied';
  if (msg.choice === 'cancel' && seat === poll.proposer) {
    state.voting = { token: crypto.randomUUID(), ended:'cancelled' };
    return 'changed';
  }
  if (poll.replies[seat] !== null || (msg.choice !== 'yes' && msg.choice !== 'no')) return 'denied';
  if (msg.choice === 'yes' && online < 3) return 'denied';
  poll.replies[seat] = msg.choice === 'yes';
  if (poll.replies.filter(r => r === true).length >= 3) return 'passed';
  if (poll.replies.filter(r => r === false).length >= 2) {
    state.voting = { token: crypto.randomUUID(), ended:'declined' };
  }
  return 'changed';
}
