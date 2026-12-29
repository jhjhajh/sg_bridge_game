import { applyAction, createGame, createWall, legalActions, viewFor, type Action, type Rules } from './engine';

// A single teaching hand, independent of every room. Produce only East's
// perspective. All plays, replacements and settlement use the normal engine.
export function lesson(rules: Rules) {
  const hk = rules.profile === 'hk';
  const fixed = () => 0.999999;
  const game = createGame(rules, 0, 0, fixed);
  const stock = createWall(fixed, rules.profile);
  const reserve = (tile: number) => {
    const at = stock.indexOf(tile);
    if (at < 0) throw new Error('Tile unavailable');
    return stock.splice(at, 1)[0];
  };
  // East starts with a possible run, a pair, a triplet and one complete run.
  game.players[0].hand = [0, 1, 11, 11, 18, 19, 20, 26, 27, 29, 30, 31, 31, 31].map(reserve);
  game.drawn = 30;
  const draws = [16, 17, 2, 11, 31].map(reserve);
  const supplements = (hk ? [27, 34] : [27, 42, 34]).map(reserve);
  for (const p of game.players.slice(1)) p.hand = stock.splice(0, 13);
  game.wall = [...draws, ...stock, ...supplements];
  const steps: { view: ReturnType<typeof viewFor>; action: Action | null }[] = [];
  const move = (seat: number, action: Action) => {
    if (!applyAction(game, seat, action)) throw new Error('Invalid lesson move');
  };
  const play = (action: Action) => {
    steps.push({ view: viewFor(game, 0), action });
    move(0, action);
    // Opponents decline optional claims. Each draws then discards the drawn tile.
    while (!game.result) {
      if (game.phase === 'turn') {
        if (game.turn === 0) break;
        move(game.turn, { type: 'discard', tile: game.drawn! });
      } else {
        const other = [1, 2, 3].find(i => legalActions(game, i).length);
        if (!other) break;
        move(other, { type: 'pass' });
      }
    }
  };
  play({ type: 'discard', tile: 30 });
  play({ type: 'chi', start: 0 });
  play({ type: 'discard', tile: 29 });
  play({ type: 'pong' });
  play({ type: 'discard', tile: 26 });
  play({ type: 'kong', tile: 31 });
  play({ type: 'win' });
  steps.push({ view: viewFor(game, 0), action: null });
  return steps;
}
