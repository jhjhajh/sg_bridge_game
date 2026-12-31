import { describe, expect, it } from 'vitest';
import {
  applyAction, botAction, createGame, createWall, DEFAULT_RULES, ledger, legalActions, scoreHand, viewFor,
  type Action, type Game,
} from '../src/mahjong/engine';

function seeded(seed: number) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
const sorted = (tiles: number[]) => tiles.toSorted((a, b) => a - b);
const play = (g: Game, seat: number, action: Action) => expect(applyAction(g, seat, action)).toBe(true);

// Isolate the relevant tiles in rule examples. Full-hand tests below also
// assert the physical inventory on every action from a real, seeded deal.
function fixture(...hand: number[]): Game {
  const g = createGame(DEFAULT_RULES, 0, 0, seeded(1));
  g.players.forEach(p => { p.hand = []; p.bonus = []; });
  g.players[0].hand = sorted(hand);
  g.drawn = hand.at(-1) ?? null;
  g.wall = [19, ...Array(17).fill(18), 20];
  g.replacement = false;
  g.opening = false; // Mid-hand unless a test says otherwise
  g.payouts = [];
  return g;
}

const mixed = [0, 1, 2, 9, 10, 11, 18, 19, 20, 12, 12, 12, 8, 8];
const waiting = [0, 1, 2, 9, 10, 11, 18, 19, 20, 31, 31, 31, 4];
const pass: Action = { type: 'pass' };
const win: Action = { type: 'win' };
const pong: Action = { type: 'pong' };
const discard = (tile: number): Action => ({ type: 'discard', tile });
const kong = (tile: number): Action => ({ type: 'kong', tile });

describe('Singapore wall and turn rules', () => {
  it('builds four of each regular tile, eight unique flowers/seasons, four animals and no extras', () => {
    const wall = createWall(seeded(123));
    expect(wall).toEqual(createWall(seeded(123)));
    expect(wall).not.toEqual(createWall(seeded(124)));
    expect(sorted(wall)).toEqual(Array.from({ length: 46 }, (_, i) => Array(i < 34 ? 4 : 1).fill(i)).flat());
    expect(() => createGame({ minTai: 0, cap: 5 } as any)).toThrow();
    expect(() => createGame(DEFAULT_RULES, 4)).toThrow();
  });

  it('deals and replaces bonuses, starting with the named East seat', () => {
    const g = createGame(DEFAULT_RULES, 2, 1, seeded(3));
    expect(g.turn).toBe(2);
    expect(g.players.map(p => p.hand.length)).toEqual([13, 13, 14, 13]);
    expect(g.players[2].hand).toContain(g.drawn);
    expect(g.players.every(p => p.hand.every(t => t < 34) && p.bonus.every(t => t >= 34))).toBe(true);
    expect(g.players.flatMap(p => p.bonus).length).toBeGreaterThan(0);
    expect(viewFor(g, 2).wallCount).toBe(g.wall.length - 15);
    for (const seat of [0, 1, 3]) expect(legalActions(g, seat)).toEqual([]);
  });

  it('auto-passes seats with no options and draws from the back for chained bonuses', () => {
    const g = fixture(3);
    g.wall = [34, ...Array(17).fill(2), 22, 45, 40];
    play(g, 0, discard(3));
    expect(g.players[1].bonus).toEqual([34, 40, 45]);
    expect(g.drawn).toBe(22);
    expect(g.replacement).toBe(true);
    expect(g.turn).toBe(1);
    expect(g.players[0].discards).toEqual([3]);
  });

  it('ends without a final discard or replacement when the last playable tile is a bonus', () => {
    const g = fixture(5);
    g.wall = [45, ...Array(15).fill(1)];
    play(g, 0, discard(5));
    expect(g.result).toMatchObject({ winner: null, tile: null, deltas: [0, 0, 0, 0] });
    expect(g.players[1].bonus).toEqual([45]);
    expect(g.wall).toHaveLength(15);
    expect(legalActions(g, 1)).toEqual([]);
  });

  it('offers only win on a winning last natural tile and scores replacement separately', () => {
    for (const bonus of [true, false]) {
      const g = fixture(25);
      g.players[1].hand = mixed.slice(0, -1);
      g.wall = bonus ? [40, ...Array(15).fill(1), 8] : [8, ...Array(15).fill(1)];
      play(g, 0, discard(25));
      expect(legalActions(g, 1)).toEqual([win]);
      play(g, 1, win);
      expect(g.result?.items).toEqual([{ name: bonus ? 'Replacement draw' : 'Last draw', tai: 1 }]);
    }
  });
});

describe('discard claims, priorities and robbing', () => {
  it('only the next seat may chi, with all possible starts and no cross-suit or honour run', () => {
    const g = fixture(4);
    g.players[1].hand = [2, 3, 5, 6];
    g.players[2].hand = [2, 3, 5, 6];
    play(g, 0, discard(4));
    expect(legalActions(g, 1)).toEqual([...[2, 3, 4].map(start => ({ type: 'chi', start })), pass]);
    expect(legalActions(g, 2)).toEqual([]);
    expect(applyAction(g, 1, { type: 'chi', start: 1 })).toBe(false);
    play(g, 1, { type: 'chi', start: 3 });
    expect(g.players[1].melds).toEqual([{ type: 'chi', from: 0, tiles: [3, 4, 5] }]);
    expect(g.players[1].hand).toEqual([2, 6]);
    expect(g.players[0].discards).toEqual([]);
    expect(g.drawn).toBeNull();
    expect(g.turn).toBe(1);
    for (const tile of [8, 17, 26, 27, 31]) {
      const edge = fixture(tile);
      edge.players[1].hand = [tile - 1, tile + 1];
      play(edge, 0, discard(tile));
      expect(edge.phase).toBe('turn');
    }
  });

  it('locks simultaneous replies and resolves pong above chi in either socket order', () => {
    const g = fixture(4);
    g.players[1].hand = [2, 3, 5];
    g.players[2].hand = [4, 4, 7];
    play(g, 0, discard(4));
    const first = structuredClone(g);
    play(first, 1, { type: 'chi', start: 2 });
    expect(applyAction(first, 1, pass)).toBe(false);
    expect(viewFor(first, 2)).toEqual(viewFor(g, 2));
    expect(viewFor(first, -1)).toEqual(viewFor(g, -1));
    const reconnected = JSON.parse(JSON.stringify(first));
    expect(viewFor(reconnected, 1).actions).toEqual([]);
    play(reconnected, 2, pong);
    play(g, 2, pong);
    play(g, 1, { type: 'chi', start: 2 });
    expect(reconnected).toEqual(g);
    expect(g.players[2].hand).toEqual([7]);
    expect(g.players[2].melds[0]).toEqual({ type: 'pong', tiles: [4, 4, 4], from: 0 });
    expect(g.turn).toBe(2);
    expect(g.drawn).toBeNull();
  });

  it('ranks win above pong and chi and resolves equal wins in seat order across the wrap', () => {
    const g = fixture();
    g.players[2].hand = [4];
    g.turn = 2;
    g.drawn = 4;
    g.players[3].hand = [2, 3];
    g.players[0].hand = [4, 4];
    g.players[1].hand = [...waiting];
    play(g, 2, discard(4));
    play(g, 0, pong);
    play(g, 3, { type: 'chi', start: 2 });
    play(g, 1, win);
    expect(g.result).toMatchObject({ winner: 1, from: 2, tai: 1, deltas: [0, 8, -8, 0] });
    expect(viewFor(g, -1).players.map(p => p.hand?.length)).toEqual([undefined, 14, undefined, undefined]);

    const tied = fixture();
    tied.turn = 2;
    tied.drawn = 4;
    tied.players[2].hand = [4];
    tied.players[3].hand = [...waiting];
    tied.players[0].hand = [5, 6, 7, 12, 13, 14, 21, 22, 23, 32, 32, 32, 4];
    play(tied, 2, discard(4));
    play(tied, 0, win);
    play(tied, 3, win);
    expect(tied.result?.winner).toBe(3);
  });

  it('bars the last own discard and a skipped identical tile until taking a turn', () => {
    const own = fixture(4, 4, 4);
    own.players[1].hand = [4];
    play(own, 0, discard(4));
    play(own, 1, discard(4));
    expect(own.phase).toBe('turn');
    expect(own.turn).toBe(2);

    const g = fixture(4);
    g.players[2].hand = [4, 4];
    g.players[1].hand = [4, 5];
    play(g, 0, discard(4));
    play(g, 2, pass);
    play(g, 1, discard(4));
    expect(g.turn).toBe(2);
    expect(g.phase).toBe('turn');
    expect(g.players[2].passed).toEqual([]);
  });

  it('resolves an exposed kong before chi and draws its supplement from the back', () => {
    const g = fixture(4);
    g.players[1].hand = [2, 3];
    g.players[2].hand = [4, 4, 4];
    play(g, 0, discard(4));
    play(g, 1, { type: 'chi', start: 2 });
    play(g, 2, kong(4));
    expect(g.turn).toBe(2);
    expect(g.players[2].melds).toEqual([{ type: 'kong', tiles: [4, 4, 4, 4], from: 0 }]);
    expect(g.players[2].hand).toEqual([20]);
    expect(g.players[0].discards).toEqual([]);
  });

  it('offers a win over a discard kong but gives no robbing bonus', () => {
    const g = fixture(4);
    g.players[2].hand = [4, 4, 4];
    g.players[3].hand = [2, 3, 6, 6, 9, 10, 11, 18, 19, 20, 31, 31, 31];
    play(g, 0, discard(4));
    play(g, 2, kong(4));
    play(g, 3, win);
    expect(g.result?.items).toEqual([{ name: 'Dragon sets', tai: 1 }]);
  });

  it('allows robbing only an added kong; a pass promotes the pong atomically', () => {
    const g = fixture(4);
    g.players[0].melds = [{ type: 'pong', tiles: [4, 4, 4], from: 1 }];
    g.players[1].hand = [2, 3];
    g.players[2].hand = [2, 3, 6, 6, 9, 10, 11, 18, 19, 20, 31, 31, 31];
    play(g, 0, kong(4));
    expect(g.lastDiscard?.robKong).toBe(true);
    expect(legalActions(g, 1)).toEqual([]);
    expect(legalActions(g, 2)).toEqual([win, pass]);
    const safe = structuredClone(g);
    play(safe, 2, pass);
    expect(safe.players[0].melds[0]).toEqual({ type: 'kong', tiles: [4, 4, 4, 4], from: 1 });
    expect(safe.drawn).toBe(20);
    play(g, 2, win);
    expect(g.players[0].melds[0].type).toBe('pong');
    expect(g.result).toMatchObject({ winner: 2, tai: 2, from: 0 });
  });
});

describe('shape recognition, tai and settlement', () => {
  it('enforces the floor, counts matching flowers and animals, and pays every point exactly once', () => {
    const g = fixture(...mixed);
    expect(scoreHand(g, 0)).toBeNull();
    expect(applyAction(g, 0, win)).toBe(false);
    g.rules.minTai = 2;
    g.players[0].bonus = [35, 38];
    expect(scoreHand(g, 0)).toBeNull();
    g.players[0].bonus.push(42);
    play(g, 0, win);
    expect(g.result).toMatchObject({ winner: 0, from: null, tai: 2, deltas: [24, -8, -8, -8] });
  });

  it('counts each complete bonus group, caps once and preserves the raw breakdown', () => {
    const g = fixture(...mixed);
    g.players[0].bonus = Array.from({ length: 12 }, (_, i) => i + 34);
    expect(scoreHand(g, 0)?.tai).toBe(5);
    g.rules.cap = 10;
    expect(scoreHand(g, 0)?.tai).toBe(9);
    expect(scoreHand(g, 0)?.items.reduce((sum, n) => sum + n.tai, 0)).toBe(9);
  });

  it('scores seat and round winds independently with rotated dealer and exposed sets', () => {
    const g = fixture(0, 1, 2, 9, 10, 11, 18, 19, 20, 13, 13);
    g.players[0].melds = [{ type: 'kong', tiles: [29, 29, 29, 29], from: 3 }];
    g.players[0].bonus = [36, 40, 34, 38];
    g.dealer = g.roundWind = 2;
    expect(scoreHand(g, 0)?.tai).toBe(4);
    g.roundWind = 1;
    expect(scoreHand(g, 0)?.tai).toBe(3);
  });

  it('distinguishes Ping Hu, all chi, a valued pair and a single discard wait', () => {
    const runs = [0, 1, 2, 9, 10, 11, 18, 19, 20, 3, 4, 5];
    const g = fixture(...runs, 8, 8);
    expect(scoreHand(g, 0)?.tai).toBe(4);
    g.players[0].bonus.push(35);
    expect(scoreHand(g, 0)?.tai).toBe(1);
    expect(scoreHand(fixture(...runs, 27, 27), 0)).toBeNull();
    expect(scoreHand(fixture(...runs, 31, 31), 0)).toBeNull();
    const single = fixture(8);
    single.players[1].hand = [...runs, 8];
    play(single, 0, discard(8));
    expect(legalActions(single, 1)).not.toContainEqual(win);
    const multi = fixture(5);
    multi.players[1].hand = [...runs.slice(0, -1), 8, 8];
    play(multi, 0, discard(5));
    play(multi, 1, win);
    expect(multi.result?.tai).toBe(4);
  });

  it('finds the highest valid decomposition and includes half/full flush, all pong and little dragons', () => {
    const ambiguous = fixture(0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 4, 5, 6, 6);
    ambiguous.rules.cap = 10;
    expect(scoreHand(ambiguous, 0)?.tai).toBe(8);
    const dragons = fixture(3, 3, 3, 31, 31, 31, 32, 32, 32, 33, 33);
    dragons.players[0].melds = [{ type: 'pong', tiles: [0, 0, 0], from: 1 }];
    dragons.rules.cap = 10;
    expect(scoreHand(dragons, 0)?.tai).toBe(7);
  });

  it('recognises Thirteen Wonders and rejects seven pairs, impossible runs and incomplete hands', () => {
    const wonders = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];
    const g = fixture(0);
    g.players[1].hand = wonders;
    play(g, 0, discard(0));
    play(g, 1, win);
    expect(g.result).toMatchObject({ winner: 1, from: 0, tai: 5, deltas: [-192, 192, 0, 0] });
    for (const hand of [
      [...wonders, 12], [0, 0, 2, 2, 4, 4, 6, 6, 8, 8, 10, 10, 12, 12],
      [7, 8, 9, 13, 14, 15, 31, 31, 31, 21, 22, 23, 28, 28], mixed.slice(1),
    ]) {
      const invalid = fixture(...hand);
      invalid.players[0].bonus = [42];
      expect(scoreHand(invalid, 0)).toBeNull();
    }
  });
});

describe('shooter pays, instant payouts and limit hands', () => {
  // Draw the given tiles for South by having East discard. The last is playable.
  function southDraws(...tiles: number[]) {
    const g = fixture(3);
    g.wall = [tiles[0], ...Array(20).fill(18), ...tiles.slice(1).reverse()];
    play(g, 0, discard(3));
    return g;
  }

  it('charges only the shooter, and all three on a self-draw, for the same hand', () => {
    const g = fixture(4);
    g.players[1].hand = [...waiting];
    const drawn = structuredClone(g);
    play(g, 0, discard(4));
    play(g, 1, win);
    expect(g.result).toMatchObject({ from: 0, tai: 1, deltas: [-8, 8, 0, 0] });
    drawn.turn = 1;
    drawn.players[1].hand.push(4);
    play(drawn, 1, win);
    expect(drawn.result).toMatchObject({ from: null, tai: 1, deltas: [-4, 12, -4, -4] });
  });

  it('pays both animal pairs, the animal set and only a matching seat flower pair', () => {
    const cat = southDraws(42, 43, 22);
    expect(cat.payouts).toEqual([{ seat: 1, name: 'Cat and mouse', each: 2 }]);
    expect(ledger(cat.payouts)).toEqual([-2, 6, -2, -2]);
    expect(southDraws(45, 44, 22).payouts).toEqual([{ seat: 1, name: 'Rooster and centipede', each: 2 }]);
    expect(southDraws(42, 44, 22).payouts).toEqual([]);
    expect(southDraws(43, 45, 42, 44, 22).payouts!.map(p => [p.name, p.each])).toEqual([
      ['Cat and mouse', 2], ['Rooster and centipede', 2], ['Animal set', 4]]);
    expect(southDraws(39, 35, 22).payouts).toEqual([{ seat: 1, name: 'Seat flower pair', each: 2 }]);
    expect(southDraws(38, 34, 22).payouts).toEqual([]);
    expect(southDraws(34, 35, 36, 37, 22).payouts).toEqual([{ seat: 1, name: 'Flower set', each: 4 }]);
  });

  it('doubles a pair only when both tiles were in the original deal', () => {
    // Undo the shuffle so the wall has a chosen order.
    const dealFrom = (front: number[], back: number[] = []) => {
      const wall = Array.from({ length: 148 }, (_, i) => i < 136 ? Math.floor(i / 4) : i - 102);
      const rest = wall.filter(t => t < 34);
      for (const t of front) if (t < 34) rest.splice(rest.indexOf(t), 1);
      const bonus = wall.filter(t => t >= 34 && !front.includes(t) && !back.includes(t));
      const need = 60 - front.length;
      const target = [...front, ...rest.slice(0, need), ...bonus, ...rest.slice(need), ...back];
      const picks: number[] = [];
      for (let i = 147; i > 0; i--) {
        const j = wall.indexOf(target[i]);
        picks.push((j + 0.5) / (i + 1));
        [wall[i], wall[j]] = [wall[j], wall[i]];
      }
      const next = picks.values();
      return createGame(DEFAULT_RULES, 0, 0, () => next.next().value!);
    };
    // Seats take turns, so positions 0 and 4 both belong to East.
    expect(dealFrom([42, 0, 0, 0, 43]).payouts).toEqual([{ seat: 0, name: 'Cat and mouse', each: 4 }]);
    // The mouse replaces the cat, so it was not dealt.
    expect(dealFrom([42], [43]).payouts).toEqual([{ seat: 0, name: 'Cat and mouse', each: 2 }]);
  });

  it('pays for each type of kong once, but not for one that is robbed', () => {
    const concealed = fixture(6, 6, 6, 6, 8);
    play(concealed, 0, kong(6));
    expect(concealed.payouts).toEqual([{ seat: 0, name: 'Concealed kong', each: 4 }]);
    const called = fixture(4);
    called.players[2].hand = [4, 4, 4];
    play(called, 0, discard(4));
    play(called, 2, kong(4));
    expect(ledger(called.payouts)).toEqual([-2, -2, 6, -2]);
    const added = fixture(4);
    added.players[0].melds = [{ type: 'pong', tiles: [4, 4, 4], from: 1 }];
    added.players[2].hand = [2, 3, 6, 6, 9, 10, 11, 18, 19, 20, 31, 31, 31];
    play(added, 0, kong(4));
    expect(added.payouts).toEqual([]);
    const robbed = structuredClone(added);
    play(added, 2, pass);
    expect(added.payouts).toEqual([{ seat: 0, name: 'Kong', each: 2 }]);
    play(robbed, 2, win);
    expect(robbed.payouts).toEqual([]);
    expect(robbed.result).toMatchObject({ winner: 2, from: 0, tai: 2, deltas: [-16, 0, 16, 0] });
  });

  it('adds payouts to a win and keeps them on a draw', () => {
    const g = fixture(...mixed);
    g.players[0].bonus = [42];
    g.payouts = [{ seat: 2, name: 'Kong', each: 2 }];
    play(g, 0, win);
    expect(g.result).toMatchObject({ winner: 0, tai: 1, deltas: [10, -6, 2, -6] });
    const draw = fixture(5);
    draw.payouts = [{ seat: 3, name: 'Kong', each: 2 }];
    draw.wall = [45, ...Array(15).fill(1)];
    play(draw, 0, discard(5));
    expect(draw.result).toMatchObject({ winner: null, deltas: [-2, -2, -2, 6] });
  });

  it('leaves Hong Kong and hands saved before these rules without payouts', () => {
    const hk = createGame({ profile: 'hk', minTai: 3, cap: 13 }, 0, 0, seeded(1));
    hk.players[0].hand = [6, 6, 6, 6, 8];
    hk.drawn = 8;
    play(hk, 0, kong(6));
    expect(hk.payouts).toEqual([]);
    const old = fixture(...waiting, 4);
    delete old.payouts;
    delete old.opening;
    expect(viewFor(old, 0).payouts).toEqual([]);
    play(old, 0, win);
    expect(old.result).toMatchObject({ tai: 1, deltas: [12, -4, -4, -4] });
  });

  it('awards Heavenly and Earthly hands only on an uninterrupted first draw', () => {
    const names = (g: Game, seat: number) => scoreHand(g, seat)?.items.map(i => i.name) ?? [];
    const east = fixture(...mixed);
    east.opening = true;
    expect(names(east, 0)).toEqual(['Heavenly hand']);
    const south = fixture(25);
    south.opening = true;
    south.players[1].hand = mixed.slice(0, -1);
    south.wall = [8, ...Array(20).fill(1)];
    play(south, 0, discard(25));
    expect(names(south, 1)).toEqual(['Earthly hand']);
    south.players[1].discards = [3];
    expect(names(south, 1)).toEqual([]);
    const called = fixture(4);
    called.opening = true;
    called.players[2].hand = [4, 4, 7];
    play(called, 0, discard(4));
    play(called, 2, pong);
    expect(called.opening).toBe(false);
  });

  it('scores Hidden treasure, Nine Gates and Four kongs with their exclusions', () => {
    const names = (g: Game, seat = 0) => scoreHand(g, seat)?.items.map(i => i.name) ?? [];
    const treasure = fixture(0, 0, 0, 3, 3, 3, 12, 12, 12, 21, 21, 21, 8, 8);
    expect(names(treasure)).toContain('Hidden treasure');
    const shot = fixture(21);
    shot.players[1].hand = [0, 0, 0, 3, 3, 3, 12, 12, 12, 21, 21, 8, 8];
    play(shot, 0, discard(21));
    expect(names(shot, 1)).toEqual(['All pong']);
    const partial = fixture(3, 3, 3, 12, 12, 12, 21, 21, 21, 8, 8);
    partial.players[0].melds = [{ type: 'kong', tiles: [0, 0, 0, 0], from: 0 }];
    expect(names(partial)).toContain('Hidden treasure');
    partial.players[0].melds[0].from = 2;
    expect(names(partial)).not.toContain('Hidden treasure');
    expect(names(fixture(0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 8, 8, 4))).toContain('Nine Gates');
    const kongs = fixture(8, 8);
    kongs.players[0].melds = [0, 3, 12, 21].map(t => ({ type: 'kong', tiles: [t, t, t, t], from: 1 }));
    expect(names(kongs)).toContain('Four kongs');
    expect(scoreHand(kongs, 0)?.tai).toBe(5);
  });

  it('wins at once on eight flowers, or by taking the eighth from its drawer', () => {
    const own = fixture(3);
    own.players[1].bonus = [34, 35, 36, 37, 38, 39, 40];
    own.wall = [41, ...Array(20).fill(18), 22];
    play(own, 0, discard(3));
    expect(own.result).toMatchObject({ winner: 1, from: null, tai: 5, items: [{ name: 'Eight flowers' }] });
    // 5 tai self-draw, plus 4 from each player for completing the seasons.
    expect(own.result!.deltas).toEqual([-68, 204, -68, -68]);
    expect(legalActions(own, 1)).toEqual([]);

    const robbed = fixture(3);
    robbed.players[3].bonus = [34, 35, 36, 37, 38, 39, 40];
    robbed.wall = [41, ...Array(20).fill(18), 22];
    play(robbed, 0, discard(3));
    expect(robbed.result).toMatchObject({ winner: 3, from: 1, tile: 41, deltas: [0, -128, 0, 128] });
    expect(robbed.players[1].bonus).toEqual([]);
    expect(robbed.players[3].bonus).toHaveLength(8);
  });

  it('never shows a flower winner the tile another player just drew', () => {
    const flowerTiles = [34, 35, 36, 37, 38, 39, 40, 41];
    // South draws tile 22, as the replacement for the eighth flower or as an
    // ordinary draw while West already holds all eight.
    for (const [seat, bonus, wall] of [
      [3, flowerTiles.slice(0, 7), [41, ...Array(20).fill(18), 22]],
      [2, flowerTiles, [22, ...Array(20).fill(18)]],
    ] as const) {
      const g = fixture(3);
      g.players[seat].hand = [5];
      g.players[seat].bonus = [...bonus];
      g.wall = [...wall];
      play(g, 0, discard(3));
      expect(g.result).toMatchObject({ winner: seat });
      expect(viewFor(g, 1)).toMatchObject({ hand: [22], drawn: null });
      expect(viewFor(g, seat)).toMatchObject({ hand: [5], drawn: null });
      for (const viewer of [-1, 0, 2, 3]) {
        const view = viewFor(g, viewer);
        expect(view.drawn).toBeNull();
        expect(view.hand).not.toContain(22);
        expect(view.players[1]).toMatchObject({ count: 1 });
        expect(view.players[1].hand).toBeUndefined();
      }
    }
    // A winner who drew the flower still sees their own replacement.
    const own = fixture(3);
    own.players[1].bonus = flowerTiles.slice(0, 7);
    own.wall = [41, ...Array(20).fill(18), 22];
    play(own, 0, discard(3));
    expect(viewFor(own, 1)).toMatchObject({ hand: [22], drawn: 22 });
  });
});

describe('untrusted actions, private views and practice', () => {
  it('does not mutate when rejecting a malformed, forged, stale or out-of-turn move', () => {
    const g = fixture(3, 6);
    const original = structuredClone(g);
    for (const input of [
      null, 3, [], 'discard', {}, { type: 'discard', tile: '3' }, { type: 'discard', tile: 3, seat: 2 },
      { type: 'discard', tile: 3, winner: 0 }, discard(44), discard(-1), discard(7), discard(3.5),
      { type: 'chi', start: 0 }, pass, win, pong, kong(3), { type: '__proto__' },
    ]) expect(applyAction(g, 0, input)).toBe(false);
    for (const seat of [-1, 1, 2, 3, 4, 0.5, NaN]) expect(applyAction(g, seat, discard(3))).toBe(false);
    expect(g).toEqual(original);
    play(g, 0, discard(3));
    expect(applyAction(g, 0, discard(3))).toBe(false);
  });

  it('keeps walls, hands, previous replies, draws and concealed kongs private across JSON reconnects', () => {
    const g = fixture(6, 6, 6, 6, 8);
    g.players[1].hand = [17, 17];
    play(g, 0, kong(6));
    const revived = JSON.parse(JSON.stringify(g));
    expect(viewFor(revived, 0)).toEqual(viewFor(g, 0));
    expect(viewFor(g, 0).players[0].melds[0].tiles).toEqual([6, 6, 6, 6]);
    for (const seat of [-1, 1, 2, 3, 4]) {
      const view = viewFor(g, seat);
      expect(view).not.toHaveProperty('wall');
      expect(view).not.toHaveProperty('responses');
      expect(view.hand).toEqual(seat === 1 ? [17, 17] : []);
      expect(view.drawn).toBeNull();
      expect(view.players[0].melds[0].tiles).toEqual([-1, -1, -1, -1]);
      expect(view.players.every(p => !('hand' in p) && !('passed' in p))).toBe(true);
      expect(view.actions).toEqual([]);
      expect(botAction(view)).toBeNull();
    }
    const original = viewFor(g, 0);
    g.players[1].hand = [12, 12];
    g.wall.reverse();
    expect(viewFor(g, 0)).toEqual(original);
    expect(botAction(viewFor(g, 0))).toEqual(botAction(original));
  });

  it('finishes seeded bot games without deadlocks, lost tiles or non-zero-sum payments', () => {
    const inventory = sorted(createWall(seeded(0))).join(',');
    let wins = 0;
    for (let seed = 0; seed < 24; seed++) {
      const g = createGame({ minTai: seed % 2 ? 1 : 2, cap: seed % 3 ? 5 : 10 }, seed % 4, 0, seeded(seed));
      for (let step = 0; step < 300; step++) {
        const tiles = g.players.flatMap(p => [...p.hand, ...p.discards, ...p.bonus, ...p.melds.flatMap(m => m.tiles)]);
        if (g.lastDiscard?.robKong) tiles.push(g.lastDiscard.tile);
        expect(sorted([...g.wall, ...tiles]).join(',')).toBe(inventory);
        expect(g.wall.length).toBeGreaterThanOrEqual(15);
        if (g.phase === 'finished') break;
        const seat = g.players.findIndex((_, i) => legalActions(g, i).length > 0);
        expect(seat).toBeGreaterThanOrEqual(0);
        const a = botAction(viewFor(g, seat));
        expect(a).toBeTruthy();
        play(g, seat, a!);
      }
      expect(g.phase).toBe('finished');
      expect(g.result!.deltas.reduce((s, n) => s + n, 0)).toBe(0);
      if (g.result!.winner !== null) wins++;
      else expect(g.wall).toHaveLength(15);
    }
    expect(wins).toBeGreaterThan(0);
  }, 30_000);
});
