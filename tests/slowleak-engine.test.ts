import { describe, expect, it } from 'vitest';
import {
  applyMove, awards, buildSupply, CELLS, COLS, CRACKED_SHARE, current, endsOf, flow, gameView, HAND_SIZE, isPipe,
  MAX_PLAYERS, MIN_PLAYERS, neighbour, newGame, placements, point, PUMP, randomBelow, ROWS, say, skipTurn, TABLE,
  targets, TURNS, WELL_CELLS,
  type Card, type CardKind, type Game, type Move, type Pipe, type PipeKind, type Rng,
} from '../src/slowleak/engine';

/** Board coordinates as players say them: column letter, then row number. D1 is the pump. */
const at = (name: string) => (Number(name.slice(1)) - 1) * COLS + 'ABCDEFG'.indexOf(name[0]);
const seeded = (seed: number): Rng => {
  let state = seed >>> 0;
  return bound => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % bound;
  };
};
const VERTICAL = 0, HORIZONTAL = 1;
// Turns that give each bend, named by the two sides it joins.
const NORTH_EAST = 0, EAST_SOUTH = 1, SOUTH_WEST = 2, WEST_NORTH = 3;

/** A three-player shift with a known cast, spring and hands: ann starts, sid is the saboteur. */
function table(options: { spring?: number; hands?: Record<string, (CardKind | [PipeKind, 'cracked'])[]>; board?: Record<string, Partial<Pipe> & { kind: PipeKind; turn: number }>; tank?: number } = {}): Game {
  const game = newGame(['ann', 'bob', 'sid'], seeded(1));
  game.turn = 0;
  game.log = [];
  game.members.forEach(m => { m.role = m.id === 'sid' ? 'saboteur' : 'crew'; });
  game.wells.forEach((well, i) => { well.spring = i === (options.spring ?? 0); });
  let id = 1000;
  for (const member of game.members) {
    const kinds = options.hands?.[member.id] ?? ['straight', 'straight', 'bend', 'tee', 'cross'];
    member.hand = kinds.map((kind): Card => (typeof kind === 'string' ? { id: id++, kind } : { id: id++, kind: kind[0], cracked: true }));
  }
  if (options.tank !== undefined) game.deck = Array.from({ length: options.tank }, (): Card => ({ id: id++, kind: 'straight' }));
  for (const [cell, pipe] of Object.entries(options.board ?? {})) game.board[at(cell)] = { by: 'bob', ...pipe };
  return game;
}
const handOf = (game: Game, id: string) => game.members.find(m => m.id === id)!.hand;
const cardOf = (game: Game, id: string, kind: CardKind) => handOf(game, id).find(card => card.kind === kind)!.id;
const lay = (game: Game, by: string, kind: PipeKind, cell: string, turn: number) => applyMove(game, by, { type: 'lay', card: cardOf(game, by, kind), cell: at(cell), turn });
const use = (game: Game, by: string, kind: CardKind, target: unknown, mode?: string) => applyMove(game, by, { type: 'use', card: cardOf(game, by, kind), target, mode });
const events = (game: Game) => game.log.map(event => event.t);
const spots = (game: Game, kind: PipeKind) => Object.fromEntries(placements(game.board, kind).map(spot => [spot.cell, spot.turns]));
/** A dry run of vertical pipe straight down from the pump, stopping `gap` cells short of the middle well. */
const shaft = (gap: number) => Object.fromEntries(Array.from({ length: ROWS - 2 - gap }, (_, i) => [`D${i + 2}`, { kind: 'straight' as const, turn: VERTICAL }]));
const bend = (turn: number) => ({ kind: 'bend' as const, turn });
/** Down that shaft, then one square aside: the next pipe goes in beside the middle well, at C7 or at E7. */
const ASIDE = {
  west: { ...shaft(1), D6: bend(WEST_NORTH), C6: bend(EAST_SOUTH) },
  east: { ...shaft(1), D6: bend(NORTH_EAST), E6: bend(SOUTH_WEST) },
};

describe('Slow Leak pipes and fit', () => {
  it('lists only the quarter turns that make a different pipe', () => {
    expect(TURNS).toEqual({ straight: [0, 1], bend: [0, 1, 2, 3], tee: [0, 1, 2, 3], cross: [0], crossover: [0], doubleBend: [0, 1] });
  });

  it('knows the edges of the dig site', () => {
    expect([0, 1, 2, 3].map(side => neighbour(at('A1'), side))).toEqual([-1, at('B1'), at('A2'), -1]);
    expect([0, 1, 2, 3].map(side => neighbour(CELLS - 1, side))).toEqual([CELLS - 1 - COLS, -1, -1, CELLS - 2]);
  });

  it('starts from the three open sides of the pump', () => {
    const { board } = table();
    expect(spots(table(), 'straight')).toEqual({ [at('C1')]: [HORIZONTAL], [at('E1')]: [HORIZONTAL], [at('D2')]: [VERTICAL] });
    expect(placements(board, 'cross').map(spot => spot.cell)).toEqual([at('C1'), at('E1'), at('D2')]);
  });

  it('needs every touching side to agree, and never covers pipe, the pump or a well', () => {
    const game = table({ board: { D2: { kind: 'straight', turn: VERTICAL } } });
    // C2 touches the closed side of the shaft at D2, so nothing there may point east, and nothing joins it either.
    expect(spots(game, 'cross')).not.toHaveProperty(String(at('C2')));
    expect(spots(game, 'cross')).not.toHaveProperty(String(at('D2')));
    expect(spots(game, 'straight')[at('D3')]).toEqual([VERTICAL]);
    const full = table({ board: shaft(0) });
    for (const kind of Object.keys(TURNS) as PipeKind[]) {
      for (const cell of [PUMP, ...WELL_CELLS]) expect(spots(full, kind)).not.toHaveProperty(String(cell));
    }
  });

  it('never walls off an open end', () => {
    // C2 is met from above by C1 and from the side by D2, so a pipe there has to take both.
    const game = table({ board: { C1: bend(EAST_SOUTH), D2: { kind: 'cross', turn: 0 } } });
    const turnsAtC2 = (kind: PipeKind) => spots(game, kind)[at('C2')];
    expect([turnsAtC2('straight'), turnsAtC2('bend'), turnsAtC2('tee'), turnsAtC2('cross')]).toEqual([undefined, [NORTH_EAST], [0, 3], [0]]);
  });

  it('lets pipe run off the site or up against a well', () => {
    const game = table({ board: { C1: { kind: 'straight', turn: HORIZONTAL }, B1: { kind: 'straight', turn: HORIZONTAL } } });
    expect(spots(game, 'cross')).toHaveProperty(String(at('A1')));
    expect(spots(table({ board: shaft(1) }), 'cross')).toHaveProperty(String(at(`D${ROWS - 1}`)));
  });

  it('only joins pipe that has water', () => {
    // D3 bursts, so D4 below it is dry: nothing may be added to D4 or to the dead side of D3.
    const game = table({ board: { D2: { kind: 'straight', turn: VERTICAL }, D3: { kind: 'straight', turn: VERTICAL, cracked: true, burst: true }, D4: { kind: 'straight', turn: VERTICAL } } });
    expect(flow(game.board)[at('D4')]).toBe(0);
    expect(spots(game, 'cross')).not.toHaveProperty(String(at('D5')));
    expect(spots(game, 'cross')).toHaveProperty(String(at('C1')));
  });

  it('keeps the two channels of a crossover and a double bend apart', () => {
    const crossover = flow(table({ board: { D2: { kind: 'crossover', turn: 0 } } }).board);
    expect(crossover[at('D2')]).toBe(endsOf({ kind: 'straight', turn: VERTICAL }));
    const doubleBend = flow(table({ board: { D2: { kind: 'doubleBend', turn: 0 } } }).board);
    expect(doubleBend[at('D2')]).toBe(endsOf({ kind: 'bend', turn: NORTH_EAST }));
  });
});

describe('Slow Leak cracked pipes', () => {
  it('hold until water has somewhere to go beyond them, then burst into a dead end', () => {
    let game = table({ hands: { ann: [['straight', 'cracked'], 'bend', 'bend', 'bend', 'bend'], bob: ['straight', 'bend', 'bend', 'bend', 'bend'] } });
    game = lay(game, 'ann', 'straight', 'D2', VERTICAL);
    expect(game.board[at('D2')]).toMatchObject({ cracked: true });
    expect(game.board[at('D2')]).not.toHaveProperty('burst');
    // The whole table reads this, so it says where the pipe went and nothing about the crack.
    expect(game.log).toEqual([{ t: 'lay', by: 'ann', cell: at('D2'), kind: 'straight' }]);
    game = lay(game, 'bob', 'straight', 'D3', VERTICAL);
    expect(game.board[at('D2')]).toMatchObject({ burst: true });
    expect(events(game)).toEqual(['lay', 'lay', 'burst']);
    // The burst is on the player who laid the cracked pipe, not the one who found it.
    expect(game.log.at(-1)).toEqual({ t: 'burst', by: 'ann', cell: at('D2') });
    expect(game.members.map(m => m.bursts)).toEqual([1, 0, 0]);
    expect(flow(game.board)[at('D3')]).toBe(0);
  });

  it('burst before the water behind them can open a well', () => {
    const game = lay(table({ spring: 1, board: shaft(1), hands: { ann: [['straight', 'cracked'], 'bend', 'bend', 'bend', 'bend'] } }), 'ann', 'straight', `D${ROWS - 1}`, VERTICAL);
    expect(events(game)).toEqual(['lay', 'burst']);
    expect(game.wells[1].opened).toBe(false);
    expect(game.phase).toBe('playing');
  });

  it('burst when a repair upstream sends them water', () => {
    const game = table({
      hands: { ann: ['wrench', 'bend', 'bend', 'bend', 'bend'] },
      board: { D2: { kind: 'straight', turn: VERTICAL, cracked: true, burst: true }, D3: { kind: 'straight', turn: VERTICAL, cracked: true }, D4: { kind: 'straight', turn: VERTICAL } },
    });
    const after = use(game, 'ann', 'wrench', at('D2'), 'fix');
    expect(after.board[at('D2')]).toMatchObject({ fixed: true });
    expect(after.board[at('D2')]).not.toHaveProperty('cracked');
    expect(after.board[at('D3')]).toMatchObject({ burst: true });
    expect(events(after)).toEqual(['fix', 'burst']);
  });

  it.each([['west', 'C7', WEST_NORTH, 'B7'], ['east', 'E7', NORTH_EAST, 'F7']] as const)('burst where the water gets to first, so one beyond the break stays a secret (heading %s)', (way, nearer, turn, further) => {
    const board = { ...ASIDE[way], [nearer]: { ...bend(turn), cracked: true as const } };
    const game = lay(table({ spring: 1, board, hands: { ann: [['straight', 'cracked'], 'bend', 'bend', 'bend', 'bend'] } }), 'ann', 'straight', further, HORIZONTAL);
    expect(game.log.slice(1)).toEqual([{ t: 'burst', by: 'bob', cell: at(nearer) }]);
    expect(game.board[at(further)]).toEqual({ kind: 'straight', turn: HORIZONTAL, by: 'ann', cracked: true });
    expect(game.members.map(m => m.bursts)).toEqual([0, 1, 0]);
  });

  it.each([
    // The dry pipe on its far side was cut off earlier; the other channel runs from C1 to an open end.
    ['crossover', 0, { B2: { kind: 'straight', turn: HORIZONTAL } }, 'C3', VERTICAL],
    ['doubleBend', 1, { C3: { kind: 'straight', turn: VERTICAL } }, 'B2', HORIZONTAL],
  ] as const)('leave a %s beyond the break whole, with water still in its other channel', (kind, turn, dry, open, fits) => {
    const board = { C1: bend(EAST_SOUTH), C2: { kind, turn, cracked: true as const }, ...dry };
    const game = lay(table({ board, hands: { ann: [['bend', 'cracked'], 'tee', 'tee', 'tee', 'tee'] } }), 'ann', 'bend', 'D2', WEST_NORTH);
    expect(game.log.slice(1)).toEqual([{ t: 'burst', by: 'ann', cell: at('D2') }]);
    expect(game.board[at('C2')]).not.toHaveProperty('burst');
    expect(spots(game, 'straight')[at(open)]).toEqual([fits]);
  });

  it('never change what looks legal, so placement gives nothing away', () => {
    const sound = table({ board: { D2: { kind: 'tee', turn: 0 } } });
    const cracked = table({ board: { D2: { kind: 'tee', turn: 0, cracked: true } } });
    for (const kind of Object.keys(TURNS) as PipeKind[]) expect(spots(cracked, kind)).toEqual(spots(sound, kind));
  });
});

describe('Slow Leak wells', () => {
  it('a dry well opens for everyone and the shift goes on', () => {
    const game = lay(table({ spring: 0, board: shaft(1) }), 'ann', 'straight', `D${ROWS - 1}`, VERTICAL);
    expect(game.log.at(-1)).toEqual({ t: 'well', by: 'ann', well: 1, spring: false });
    expect(game).toMatchObject({ phase: 'playing', winner: null });
    expect(current(game).id).toBe('bob');
  });

  it.each([['west', 'C7', NORTH_EAST], ['east', 'E7', WEST_NORTH]] as const)('water opens a well from its %s side too', (way, cell, turn) => {
    const game = lay(table({ spring: 0, board: ASIDE[way] }), 'ann', 'bend', cell, turn);
    expect(game.log.at(-1)).toEqual({ t: 'well', by: 'ann', well: 1, spring: false });
  });

  it('water at the spring wins at once for the crew', () => {
    const game = lay(table({ spring: 1, board: shaft(1) }), 'ann', 'straight', `D${ROWS - 1}`, VERTICAL);
    expect(events(game)).toEqual(['lay', 'well', 'end']);
    expect(game).toMatchObject({ phase: 'finished', winner: 'crew' });
    expect(() => applyMove(game, 'bob', { type: 'bin', cards: [handOf(game, 'bob')[0].id] })).toThrow('This shift is over.');
    expect(() => skipTurn(game)).toThrow('This shift is over.');
  });

  it('a repair can win it too', () => {
    const broken = table({ spring: 1, board: { ...shaft(0), D3: { kind: 'straight', turn: VERTICAL, cracked: true, burst: true } }, hands: { ann: ['wrench', 'bend', 'bend', 'bend', 'bend'] } });
    expect(use(broken, 'ann', 'wrench', at('D3'), 'fix')).toMatchObject({ phase: 'finished', winner: 'crew' });
  });
});

describe('Slow Leak tools', () => {
  const tools = (...kinds: CardKind[]) => ({ hands: { ann: [...kinds, 'bend', 'bend', 'bend', 'bend', 'bend'].slice(0, 5) as CardKind[], bob: ['key', 'straight', 'bend', 'bend', 'bend'] as CardKind[] } });

  it('a padlock stops laying until a key, or two binned cards, breaks it', () => {
    let game = use(table(tools('padlock')), 'ann', 'padlock', 'bob');
    expect(game.members[1].locked).toBe(true);
    expect(() => lay(game, 'bob', 'straight', 'D2', VERTICAL)).toThrow('locked');
    const one = applyMove(game, 'bob', { type: 'bin', cards: [cardOf(game, 'bob', 'straight')] });
    expect(one.members[1].locked).toBe(true);
    const two = applyMove(game, 'bob', { type: 'bin', cards: handOf(game, 'bob').slice(1, 3).map(card => card.id) });
    expect(two.members[1].locked).toBe(false);
    expect(two.log.at(-1)).toEqual({ t: 'bin', by: 'bob', count: 2, freed: true });
    game = use(game, 'bob', 'key', 'bob');
    expect(game.members[1].locked).toBe(false);
  });

  it('a padlock needs an unlocked opponent and a key needs a locked player', () => {
    const game = table({ hands: { ann: ['padlock', 'key', 'bend', 'bend', 'bend'] } });
    game.members[1].locked = true;
    expect(targets(game, game.members[0], 'padlock')).toEqual(['sid']);
    expect(targets(game, game.members[0], 'key')).toEqual(['bob']);
    for (const target of ['ann', 'bob', 'nobody', 0, null, undefined]) expect(() => use(game, 'ann', 'padlock', target)).toThrow('cannot be used there');
  });

  it('a dowsing rod shows one unopened well to its user only', () => {
    const game = use(table({ spring: 2, ...tools('rod', 'rod') }), 'ann', 'rod', 2);
    expect(game.members[0].intel).toEqual([{ about: 'well', well: 2, good: true, said: null }]);
    expect(game.log.at(-1)).toEqual({ t: 'rod', by: 'ann', well: 2 });
    expect(targets(game, game.members[0], 'rod')).toEqual([0, 1]);
    game.wells[1].opened = true;
    expect(targets(game, game.members[0], 'rod')).toEqual([0]);
  });

  it('a badge check shows one other role to its user only', () => {
    const game = use(table(tools('badge')), 'ann', 'badge', 'sid');
    expect(game.members[0].intel).toEqual([{ about: 'player', playerId: 'sid', good: false, said: null }]);
    expect(game.log.at(-1)).toEqual({ t: 'badge', by: 'ann', target: 'sid' });
    expect(targets(game, game.members[0], 'badge')).toEqual(['bob']);
  });

  it('a wrench fixes only burst pipe, or takes any pipe away', () => {
    const game = table({ ...tools('wrench'), board: { D2: { kind: 'straight', turn: VERTICAL } } });
    expect(() => use(game, 'ann', 'wrench', at('D2'), 'fix')).toThrow('Only a burst pipe');
    expect(() => use(game, 'ann', 'wrench', at('D2'))).toThrow('Choose whether');
    expect(() => use(game, 'ann', 'wrench', at('D3'), 'remove')).toThrow('cannot be used there');
    expect(use(game, 'ann', 'wrench', at('D2'), 'remove').board[at('D2')]).toBeNull();
  });

  it('what a player learned can be told once, truthfully or not', () => {
    const game = use(table({ spring: 0, ...tools('rod') }), 'ann', 'rod', 2);
    expect(gameView(game, 'bob').wells[2].says).toEqual([]);
    say(game, 'ann', 0, true);
    expect(gameView(game, 'bob').wells[2]).toMatchObject({ spring: null, says: [{ by: 'ann', good: true }] });
    expect(gameView(game, 'ann').me!.intel[0]).toMatchObject({ good: false, said: true });
    expect(() => say(game, 'ann', 0, false)).toThrow('already told');
    for (const index of [1, -1, 0.5, '0', 'length', null, undefined]) expect(() => say(game, 'ann', index, true)).toThrow('nothing to report');
    expect(() => say(game, 'bob', 0, true)).toThrow('nothing to report');
  });
});

describe('Slow Leak turns', () => {
  it('refuses illegal moves and leaves the shift untouched', () => {
    const game = table({ hands: { ann: ['straight', 'key', 'bend', 'bend', 'bend'] } });
    const before = structuredClone(game);
    const straight = cardOf(game, 'ann', 'straight'), key = cardOf(game, 'ann', 'key');
    const bad: [string, Move][] = [
      ['bob', { type: 'bin', cards: [handOf(game, 'bob')[0].id] }],
      ['zed', { type: 'bin', cards: [1] }],
      ['ann', { type: 'lay', card: straight, cell: at('D2'), turn: HORIZONTAL }],
      ['ann', { type: 'lay', card: straight, cell: at('D4'), turn: VERTICAL }],
      ['ann', { type: 'lay', card: straight, cell: String(at('D2')), turn: VERTICAL }],
      ['ann', { type: 'lay', card: straight, cell: at('D2'), turn: 2 }],
      ['ann', { type: 'lay', card: key, cell: at('D2'), turn: VERTICAL }],
      ['ann', { type: 'lay', card: handOf(game, 'bob')[0].id, cell: at('D2'), turn: VERTICAL }],
      ['ann', { type: 'use', card: straight, target: 'bob' }],
      ['ann', { type: 'use', card: key, target: 'bob' }],
      ['ann', { type: 'bin', cards: [] }],
      ['ann', { type: 'bin', cards: 'all' }],
      ['ann', { type: 'bin', cards: [straight, straight] }],
      ['ann', { type: 'bin', cards: handOf(game, 'ann').slice(0, 3).map(card => card.id) }],
    ];
    for (const [by, move] of bad) expect(() => applyMove(game, by, move), JSON.stringify(move)).toThrow();
    expect(game).toEqual(before);
  });

  it('refills to five and passes the turn round the table', () => {
    let game = table({ tank: 10 });
    game = applyMove(game, 'ann', { type: 'bin', cards: handOf(game, 'ann').slice(0, 2).map(card => card.id) });
    expect(handOf(game, 'ann')).toHaveLength(HAND_SIZE);
    expect(game.deck).toHaveLength(8);
    expect([current(game).id, game.turnNo]).toEqual(['bob', 2]);
  });

  it('gives everyone exactly one more turn once the tank is dry, then the saboteurs win', () => {
    let game = table({ tank: 1 });
    const bin = () => { const { id, hand } = current(game); game = applyMove(game, id, { type: 'bin', cards: [hand[0].id] }); return id; };
    expect(bin()).toBe('ann');
    expect(game).toMatchObject({ lastTurns: 3, phase: 'playing' });
    expect(game.log.at(-1)).toEqual({ t: 'dry' });
    expect(bin()).toBe('bob');
    // A stalled turn that is skipped still uses up the last lap.
    game = skipTurn(game);
    expect(game).toMatchObject({ lastTurns: 1, phase: 'playing' });
    expect(bin()).toBe('ann');
    expect(game).toMatchObject({ phase: 'finished', winner: 'saboteurs' });
  });

  it('lets the crew win on the very last turn', () => {
    const game = table({ spring: 1, tank: 0, board: shaft(1) });
    game.lastTurns = 1;
    expect(lay(game, 'ann', 'straight', `D${ROWS - 1}`, VERTICAL)).toMatchObject({ phase: 'finished', winner: 'crew' });
  });
});

describe('Slow Leak pointing and points', () => {
  it('points at one other player on the shift at a time', () => {
    const game = table();
    point(game, 'ann', 'bob');
    point(game, 'ann', 'sid');
    expect(gameView(game, null).members.map(m => m.pointing)).toEqual(['sid', null, null]);
    point(game, 'ann', null);
    expect(game.members[0].pointing).toBeNull();
    for (const target of ['ann', 'zed', 3, undefined]) expect(() => point(game, 'ann', target)).toThrow('another player');
    expect(() => point(game, 'zed', 'ann')).toThrow('not on this shift');
  });

  it('pays the winning side, plus crew who point at a saboteur when it ends', () => {
    const game = table();
    point(game, 'ann', 'sid');
    point(game, 'bob', 'ann');
    point(game, 'sid', 'ann');
    game.phase = 'finished';
    game.winner = 'crew';
    expect(awards(game)).toEqual({ ann: { win: 2, spot: 1 }, bob: { win: 2, spot: 0 }, sid: { win: 0, spot: 0 } });
    game.winner = 'saboteurs';
    expect(awards(game)).toEqual({ ann: { win: 0, spot: 1 }, bob: { win: 0, spot: 0 }, sid: { win: 3, spot: 0 } });
  });
});

describe('Slow Leak secrets', () => {
  function secretive() {
    const game = table({
      spring: 2,
      hands: { ann: [['straight', 'cracked'], 'bend', 'bend', 'rod', 'badge'], sid: [['bend', 'cracked'], 'bend', 'tee', 'rod', 'key'] },
      board: { D2: { kind: 'straight', turn: VERTICAL, cracked: true } },
    });
    game.members[0].intel.push({ about: 'well', well: 2, good: true, said: null }, { about: 'player', playerId: 'sid', good: false, said: null });
    return game;
  }

  it('crew and watchers never receive a crack, a role, a spring or anyone else’s hand or knowledge', () => {
    const game = secretive();
    for (const viewer of ['ann', 'bob', null, 'stranger']) {
      const view = gameView(game, viewer);
      expect(JSON.stringify(view)).not.toMatch(/crack/i);
      expect(view.members.map(m => m.role)).toEqual([null, null, null]);
      expect(view.members.every(m => m.award === null && !('hand' in m) && !('intel' in m))).toBe(true);
      expect(view.wells.map(well => well.spring)).toEqual([null, null, null]);
      expect(view).not.toHaveProperty('deck');
      expect(view.me?.mates ?? []).toEqual([]);
    }
    // Not even the holder is told about a cracked pipe, or that one is on the board.
    expect(gameView(game, 'ann').me!.hand.map(card => card.kind)).toEqual(['straight', 'bend', 'bend', 'rod', 'badge']);
    expect(gameView(game, null).me).toBeNull();
    expect(gameView(game, 'bob').me!.intel).toEqual([]);
  });

  it('saboteurs see cracks and each other, but not the spring', () => {
    const game = secretive();
    game.members[1].role = 'saboteur';
    const view = gameView(game, 'sid');
    expect(view.me).toMatchObject({ role: 'saboteur', mates: ['bob'], intel: [] });
    expect(view.me!.hand.map(card => !!(card as { cracked?: boolean }).cracked)).toEqual([true, false, false, false, false]);
    expect(view.board[at('D2')]).toMatchObject({ cracked: true });
    expect(view.wells.map(well => well.spring)).toEqual([null, null, null]);
    expect(view.members.map(m => m.role)).toEqual([null, null, null]);
  });

  it('everything is laid open when the shift ends', () => {
    const game = secretive();
    game.phase = 'finished';
    game.winner = 'saboteurs';
    const view = gameView(game, null);
    expect(view.members.map(m => m.role)).toEqual(['crew', 'crew', 'saboteur']);
    expect(view.wells.map(well => well.spring)).toEqual([false, false, true]);
    expect(view.board[at('D2')]).toMatchObject({ cracked: true });
    expect(view.turnId).toBeNull();
  });

  it('numbers cards after the shuffle, so an id says nothing about the card', () => {
    const cards = buildSupply(6, seeded(4));
    expect(cards.map(card => card.id)).toEqual(cards.map((_, i) => i));
    const firstHalf = cards.slice(0, cards.length / 2).filter(card => card.cracked).length;
    expect(firstHalf).toBeGreaterThan(0);
    expect(firstHalf).toBeLessThan(cards.filter(card => card.cracked).length);
  });
});

describe('Slow Leak setup', () => {
  const sizes = Array.from({ length: MAX_PLAYERS - MIN_PLAYERS + 1 }, (_, i) => MIN_PLAYERS + i);

  it.each(sizes)('deals a fair, complete shift to %i players', players => {
    const ids = Array.from({ length: players }, (_, i) => `p${i}`);
    const { saboteurs, tank } = TABLE[players];
    const game = newGame(ids);
    expect(saboteurs * 2).toBeLessThan(players);
    expect(game.members.filter(m => m.role === 'saboteur')).toHaveLength(saboteurs);
    expect(game.members.every(m => m.hand.length === HAND_SIZE)).toBe(true);
    expect(game.deck).toHaveLength(tank);
    expect(game.wells.filter(well => well.spring)).toHaveLength(1);
    const cards = [...game.deck, ...game.members.flatMap(m => m.hand)];
    expect(new Set(cards.map(card => card.id)).size).toBe(players * HAND_SIZE + tank);
    const pipes = cards.filter(card => isPipe(card.kind));
    expect(pipes.filter(card => card.cracked)).toHaveLength(Math.round(pipes.length * CRACKED_SHARE));
    expect(cards.some(card => card.cracked && !isPipe(card.kind))).toBe(false);
    expect(cards.some(card => card.kind === 'badge')).toBe(players >= 5);
  });

  it('needs three to ten different players', () => {
    expect(() => newGame(['a', 'b'])).toThrow('3–10');
    expect(() => newGame(['a', 'b', 'b'])).toThrow('3–10');
    expect(() => newGame(Array.from({ length: 11 }, (_, i) => `p${i}`))).toThrow('3–10');
  });

  it('spreads the saboteur, the spring and the first turn evenly', () => {
    const ids = ['a', 'b', 'c', 'd'], seen: Record<string, number> = {};
    for (let i = 0; i < 4000; i++) {
      const game = newGame(ids, randomBelow);
      for (const key of [`role ${game.members.find(m => m.role === 'saboteur')!.id}`, `first ${current(game).id}`, `well ${game.wells.findIndex(w => w.spring)}`]) seen[key] = (seen[key] ?? 0) + 1;
    }
    // Expected 1000 each (1333 for the wells); six standard deviations is about 165 and 180.
    for (const id of ids) for (const key of [`role ${id}`, `first ${id}`]) expect(Math.abs(seen[key] - 1000), key).toBeLessThan(170);
    for (const well of [0, 1, 2]) expect(Math.abs(seen[`well ${well}`] - 4000 / 3), `well ${well}`).toBeLessThan(185);
  });
});

describe('Slow Leak whole shifts', () => {
  /** Sides that share one channel, written out by hand rather than taken from the engine. */
  const apart = (pipe: Pipe): number[] => pipe.kind === 'crossover' ? [0b0101, 0b1010]
    : pipe.kind === 'doubleBend' ? (pipe.turn ? [0b0110, 0b1001] : [0b0011, 0b1100]) : [0b1111];

  /** Every move the rules offer the player whose turn it is, taken from the same view a client gets. */
  function options(game: Game): Move[] {
    const me = current(game), view = gameView(game, me.id).me!;
    const moves: Move[] = [{ type: 'bin', cards: [me.hand[0].id] }, { type: 'bin', cards: me.hand.slice(-2).map(card => card.id) }];
    for (const card of view.hand) {
      if ('spots' in card && !me.locked) for (const spot of card.spots!) for (const turn of spot.turns) moves.push({ type: 'lay', card: card.id, cell: spot.cell, turn });
      if ('targets' in card) for (const target of card.targets!) {
        if (card.kind !== 'wrench') moves.push({ type: 'use', card: card.id, target });
        else {
          moves.push({ type: 'use', card: card.id, target, mode: 'remove' });
          if (game.board[target as number]!.burst) moves.push({ type: 'use', card: card.id, target, mode: 'fix' });
        }
      }
    }
    return moves;
  }

  it.each([3, 4, 5, 7, 10])('always finish and never lose a card with %i players', players => {
    const rng = seeded(players);
    const winners = new Set<string>();
    for (let round = 0; round < 40; round++) {
      let game = newGame(Array.from({ length: players }, (_, i) => `p${i}`), rng);
      const supply = players * HAND_SIZE + TABLE[players].tank;
      let gone = 0, turns = 0;
      while (game.phase === 'playing') {
        const moves = options(game), move = moves[rng(moves.length)];
        const before = game;
        game = applyMove(game, current(game).id, move);
        gone += move.type === 'bin' ? (move.cards as number[]).length : move.type === 'use' ? 1 + (move.mode === 'remove' ? 1 : 0) : 0;
        const held = game.members.reduce((sum, m) => sum + m.hand.length, 0) + game.deck.length + game.board.filter(Boolean).length;
        expect(held + gone).toBe(supply);
        // Nothing on the table, in what everyone can see, ever hints at a crack.
        if (game.phase === 'playing') expect(JSON.stringify(gameView(game, null))).not.toContain('crack');
        // Water really got to whatever burst just now, and no cracked pipe is left carrying it through any of its channels.
        const wet = flow(game.board);
        game.board.forEach((pipe, cell) => {
          if (pipe?.burst && !before.board[cell]?.burst) expect(wet[cell]).toBeGreaterThan(0);
          if (!pipe?.cracked || pipe.burst) return;
          for (const channel of apart(pipe)) {
            const joined = [0, 1, 2, 3].filter(side => {
              const beyond = neighbour(cell, side);
              return wet[cell] & channel & (1 << side) && beyond >= 0 && (beyond === PUMP || game.board[beyond] || (WELL_CELLS as readonly number[]).includes(beyond));
            });
            expect(joined.length).toBeLessThanOrEqual(1);
          }
        });
        expect(before.log.length).toBeGreaterThan(0);
        expect(++turns).toBeLessThanOrEqual(TABLE[players].tank + players);
      }
      winners.add(game.winner!);
      if (game.winner === 'crew') expect(game.wells.some(well => well.opened && well.spring)).toBe(true);
      else expect(game.lastTurns).toBe(0);
    }
    expect(winners.has('saboteurs')).toBe(true);
  });
});

// Named so a failing geometry assertion above reads in the same terms as the rules.
it('names bends by the sides they join', () => {
  expect([NORTH_EAST, EAST_SOUTH, SOUTH_WEST, WEST_NORTH].map(turn => endsOf(bend(turn)))).toEqual([0b0011, 0b0110, 0b1100, 0b1001]);
});
