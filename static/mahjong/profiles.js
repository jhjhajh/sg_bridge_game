// Display copy only. A room's authoritative rules come from its snapshot.
const sg = {
  name: 'Singapore', region: 'Singapore', unit: 'tai', reserve: 15,
  bonus: 'Flowers, seasons & animals',
  note: '148 tiles, including four animals. Choose the minimum and cap for your table.',
  lastTurn: 'The last 15 tiles are reserved. The final draw may win but cannot be discarded. East keeps the deal on a win or draw.',
  scoring: [
    'Earn 1 tai for each animal, your flower or season, a dragon set, your seat wind set or the round wind set. East is 1, South 2, West 3 and North 4. Your wind can score twice.',
    'All pong or a half flush earns 2. A full flush earns 4. Ping Hu earns 4 without bonuses, 1 with bonuses. It needs all runs, a non-scoring pair and a multiple wait when winning by discard.',
    'Points double per tai up to the cap. On a discard the thrower pays twice the base, others pay once. All pay double on a self-draw or Thirteen Wonders. No side payments. A draw scores zero.',
  ],
};

const hk = {
  name: 'Hong Kong Old Style', region: 'Hong Kong', unit: 'faan', reserve: 14,
  bonus: 'Flowers & seasons',
  note: '144 tiles, including flowers and seasons. The minimum is fixed at 3 faan and the cap at 13.',
  lastTurn: 'The last 14 tiles are reserved. Only a win can claim the final discard. East keeps the deal only after winning.',
  scoring: [
    'All pong (all pung) earns 3 faan. A half flush (one suit plus honours) earns 3. A pure flush (one suit alone) earns 7. Try one of these to reach the minimum.',
    'No flowers or seasons earns 1 faan. A self-draw, all chi (all chow), a dragon set, your seat wind set and the round wind set each earn 1. Thirteen Orphans earns 13. Seven pairs has no special award.',
    'Only the discarder pays on a discard win. From 3 through 13 faan the payments are 8, 16, 24, 32, 48, 64, 96, 128, 192, 256 and 384 points.',
    'On a self-draw each opponent pays half that amount. For example, at 3 faan each pays 4 points. A draw scores zero.',
  ],
};

export const profileFor = rules => rules.profile === 'hk' ? hk : sg;
