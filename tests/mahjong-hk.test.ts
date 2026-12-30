import { describe, expect, it } from 'vitest';
import {
  applyAction, botAction, createGame, createWall, isRules, legalActions, nextDeal, scoreHand, viewFor,
  type Action, type Game, type Rules,
} from '../src/mahjong/engine';

const hk: Rules = { profile: 'hk', minTai: 3, cap: 13 };
const win: Action = { type: 'win' };
const pass: Action = { type: 'pass' };
const discard = (tile: number): Action => ({ type: 'discard', tile });
const kong = (tile: number): Action => ({ type: 'kong', tile });
const play = (g: Game, seat: number, action: Action) => expect(applyAction(g, seat, action)).toBe(true);
function seed(n: number) {
  return () => ((n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
function example(...hand: number[]) {
  const g = createGame(hk, 0, 0, seed(7));
  for (const p of g.players) { p.hand = []; p.bonus = []; }
  g.players[0].hand = hand;
  g.drawn = hand.at(-1) ?? null;
  g.replacement = false;
  return g;
}
const runs = [0, 1, 2, 9, 10, 11, 18, 19, 20, 3, 4, 5];
const ordinary = [0, 1, 2, 9, 10, 11, 18, 19, 20, 3, 3, 3, 7, 7];
const orphans = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];
const stock = (g: Game) => [
  ...g.wall, ...g.players.flatMap(p => [...p.hand, ...p.discards, ...p.bonus, ...p.melds.flatMap(m => m.tiles)]),
  ...(g.lastDiscard?.robKong ? [g.lastDiscard.tile] : []),
].sort((a, b) => a - b).join(',');

describe('Hong Kong Old Style rules and deal', () => {
  it('accepts only coherent profiles and preserves existing Singapore settings', () => {
    for (const rules of [hk, { profile: 'sg', minTai: 2, cap: 10 }, { minTai: 1, cap: 5 }]) {
      expect(isRules(rules)).toBe(true);
      expect(createGame(rules as Rules).rules).toEqual(rules);
    }
    for (const input of [null, [], 'hk', {}, { minTai: 3, cap: 13 }, { ...hk, profile: 'sg' },
      { ...hk, profile: 'other' }, { ...hk, minTai: 1 }, { ...hk, cap: 5 }, { ...hk, minTai: '3' }]) {
      expect(isRules(input)).toBe(false);
      expect(() => createGame(input as Rules)).toThrow();
    }
  });

  it('includes exactly 144 tiles, replaces flowers and seasons, and reserves 14', () => {
    const inventory = Array.from({ length: 42 }, (_, i) => Array(i < 34 ? 4 : 1).fill(i)).flat();
    expect(createWall(seed(1), 'hk').sort((a, b) => a - b)).toEqual(inventory);
    const g = createGame(hk, 3, 1, seed(3));
    expect(stock(g)).toBe(inventory.join(','));
    expect(g.players.map(p => p.hand.length)).toEqual([13, 13, 13, 14]);
    expect(g.players.flatMap(p => p.hand).every(t => t < 34)).toBe(true);
    expect(viewFor(g, -1)).toMatchObject({ rules: hk, hand: [], actions: [], wallCount: g.wall.length - 14 });
    expect(viewFor(g, -1)).not.toHaveProperty('wall');
  });

  it('repeats East only on an East win, rotating winds after North', () => {
    expect(nextDeal(null)).toEqual({ dealer: 0, roundWind: 0 });
    const g = example(...orphans, 0);
    play(g, 0, win);
    expect(nextDeal(g)).toEqual({ dealer: 0, roundWind: 0 });
    g.result!.winner = 2;
    expect(nextDeal(g)).toEqual({ dealer: 1, roundWind: 0 });
    g.dealer = 3;
    g.result!.winner = null;
    expect(nextDeal(g)).toEqual({ dealer: 0, roundWind: 1 });
    g.roundWind = 3;
    expect(nextDeal(g)).toEqual({ dealer: 0, roundWind: 0 });
    g.rules = { minTai: 1, cap: 5 };
    expect(nextDeal(g)).toEqual({ dealer: 3, roundWind: 3 });
  });
});

describe('faan and half-laak payments', () => {
  it('needs three faan and stacks self-draw, no flowers and all chow even with dragon eyes', () => {
    const g = example(...runs, 31, 31);
    expect(scoreHand(g, 0)).toMatchObject({ tai: 3, deltas: [12, -4, -4, -4] });
    g.players[0].bonus = [35];
    expect(applyAction(g, 0, win)).toBe(false);
    g.players[0].bonus.push(38);
    expect(scoreHand(g, 0)?.tai).toBe(3);
    expect(scoreHand(example(...ordinary), 0)).toBeNull();
    expect(scoreHand(example(0, 0, 2, 2, 4, 4, 6, 6, 8, 8, 10, 10, 12, 12), 0)).toBeNull();
  });

  it('replaces own flowers with set awards and both sets with eight', () => {
    const g = example(...ordinary);
    g.players[0].bonus = [34, 35, 36, 37];
    expect(scoreHand(g, 0)?.tai).toBe(3);
    g.players[0].bonus.push(38);
    expect(scoreHand(g, 0)?.tai).toBe(4);
    g.players[0].bonus.push(39, 40, 41);
    expect(scoreHand(g, 0)?.tai).toBe(9);
  });

  it('scores each wind, doubles a matching wind, and applies half flush and shooter-only payments', () => {
    const g = example(0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 27, 27, 7, 7);
    expect(scoreHand(g, 0)?.tai).toBe(4);
    g.roundWind = 1;
    expect(scoreHand(g, 0)?.tai).toBe(3);
    const shoot = example(31);
    shoot.players[2].hand = [0, 1, 2, 2, 3, 4, 6, 7, 8, 4, 4, 31, 31];
    play(shoot, 0, discard(31));
    play(shoot, 2, win);
    expect(shoot.result).toMatchObject({ tai: 5, deltas: [-24, 0, 24, 0] });
  });

  it('scores all pung and pure flush, with dragon sets replaced by dragon hands', () => {
    expect(scoreHand(example(0, 0, 0, 10, 10, 10, 19, 19, 19, 22, 22, 22, 4, 4), 0)?.tai).toBe(5);
    expect(scoreHand(example(0, 1, 2, 2, 3, 4, 4, 5, 6, 6, 7, 8, 0, 0), 0)?.tai).toBe(10);
    const little = example(0, 1, 2, 9, 10, 11, 31, 31, 31, 32, 32, 32, 33, 33);
    expect(scoreHand(little, 0)?.tai).toBe(7);
    const big = example(0, 1, 2, 9, 9, 31, 31, 31, 32, 32, 32, 33, 33, 33);
    expect(scoreHand(big, 0)?.tai).toBe(10);
  });

  it('replaces component patterns on ten-faan hands, stacks extra awards and caps at 13', () => {
    for (const hand of [
      [0, 0, 0, 8, 8, 8, 9, 9, 9, 17, 17, 17, 26, 26],
      [27, 27, 27, 28, 28, 28, 29, 29, 29, 31, 31, 31, 33, 33],
      [27, 27, 27, 28, 28, 28, 29, 29, 29, 0, 1, 2, 30, 30],
    ]) {
      const g = example(...hand);
      expect(scoreHand(g, 0)?.tai).toBe(12);
      g.players[0].bonus = [34, 35, 36, 37, 38];
      expect(scoreHand(g, 0)).toMatchObject({ tai: 13, deltas: [576, -192, -192, -192] });
    }
  });

  it('recognises all four closed or limit patterns without adding bonuses', () => {
    const kongs = example(23, 23);
    kongs.players[0].melds = [1, 9, 18, 29].map(t => ({ type: 'kong', tiles: Array(4).fill(t), from: 1 }));
    for (const g of [
      kongs, example(...orphans, 27), example(0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 8, 8, 5),
      example(27, 27, 27, 28, 28, 28, 29, 29, 29, 30, 30, 30, 31, 31),
    ]) {
      expect(scoreHand(g, 0)?.items).toHaveLength(1);
      expect(scoreHand(g, 0)?.tai).toBe(13);
    }
  });
});

describe('Hong Kong calls, privacy and end of wall', () => {
  it('allows a later identical claim, and only the next seat can chow', () => {
    const g = example(4);
    g.players[1].hand = [2, 3, 4];
    g.players[2].hand = [2, 3, 4, 4];
    play(g, 0, discard(4));
    expect(legalActions(g, 1)).toContainEqual({ type: 'chi', start: 2 });
    expect(legalActions(g, 2)).toEqual([{ type: 'pong' }, pass]);
    play(g, 2, pass);
    play(g, 1, pass);
    play(g, 1, discard(4));
    play(g, 2, { type: 'pong' });
    expect(g.turn).toBe(2);
    expect(g.players[2].melds[0]).toMatchObject({ from: 1, tiles: [4, 4, 4] });
  });

  it('leaves the final tile available for discard and only a qualifying win can take it', () => {
    const g = example(25);
    g.players[2].hand = [...runs, 7];
    g.players[3].hand = [7, 7];
    g.wall = [7, ...Array(14).fill(14)];
    play(g, 0, discard(25));
    expect(viewFor(g, 1).wallCount).toBe(0);
    play(g, 1, discard(7));
    expect(legalActions(g, 3)).toEqual([]);
    expect(legalActions(g, 2)).toEqual([win, pass]);
    const draw = structuredClone(g);
    play(draw, 2, pass);
    expect(draw.result?.winner).toBeNull();
    expect(draw.wall).toHaveLength(14);
    play(g, 2, win);
    expect(g.result).toMatchObject({ tai: 3, deltas: [0, -8, 8, 0] });
  });

  it('allows a win on the last draw and stops without a supplement on a stranded flower', () => {
    const g = example(25);
    g.players[1].hand = ordinary.slice(0, -1);
    g.wall = [7, ...Array(14).fill(14)];
    const bonus = structuredClone(g);
    bonus.wall[0] = 37;
    play(bonus, 0, discard(25));
    expect(bonus.result).toMatchObject({ winner: null, deltas: [0, 0, 0, 0] });
    expect(bonus.players[1].bonus).toEqual([37]);
    play(g, 0, discard(25));
    play(g, 1, win);
    expect(g.result?.tai).toBe(3);
  });

  it('hides a concealed kong, awards a kong draw and makes only a promoted kong robbable', () => {
    const g = example(23, 23, 23, 23, 0, 1, 2, 9, 10, 11, 18, 19, 20, 5);
    g.wall.push(5);
    play(g, 0, kong(23));
    expect(viewFor(g, -1).players[0].melds[0].tiles).toEqual([-1, -1, -1, -1]);
    play(g, 0, win);
    expect(g.result?.tai).toBe(3);
    const added = example(4);
    added.players[0].melds = [{ type: 'pong', tiles: [4, 4, 4], from: 3 }];
    added.players[1].hand = [2, 3, 7, 7, 9, 10, 11, 18, 19, 20, 31, 31, 31];
    play(added, 0, kong(4));
    expect(legalActions(added, 1)).toEqual([win, pass]);
    play(added, 1, win);
    expect(added.result).toMatchObject({ tai: 3, deltas: [-8, 8, 0, 0] });
  });

  it('retains nearest-win priority and sealed replies across a JSON reconnect', () => {
    const g = example(0);
    g.players[1].hand = [...orphans];
    g.players[2].hand = [1, 2, 4, 4, 9, 10, 11, 18, 19, 20, 31, 31, 31];
    g.players[2].bonus = [36, 40];
    play(g, 0, discard(0));
    const publicState = viewFor(g, -1);
    play(g, 2, win);
    expect(viewFor(g, -1)).toEqual(publicState);
    const restored: Game = JSON.parse(JSON.stringify(g));
    expect(applyAction(restored, 2, pass)).toBe(false);
    play(restored, 1, win);
    expect(restored.result).toMatchObject({ winner: 1, tai: 13, deltas: [-384, 384, 0, 0] });
  });

  it('finishes seeded practice games with all 144 tiles accounted for', () => {
    const expected = stock(createGame(hk, 0, 0, seed(1)));
    let wins = 0;
    for (let i = 0; i < 16; i++) {
      const g = createGame(hk, i % 4, i % 4, seed(i));
      for (let action = 0; g.phase !== 'finished' && action < 300; action++) {
        const seat = g.players.findIndex((_, p) => legalActions(g, p).length);
        const move = botAction(viewFor(g, seat));
        expect(move).toBeTruthy();
        play(g, seat, move!);
        expect(stock(g)).toBe(expected);
      }
      expect(g.phase).toBe('finished');
      expect(g.result!.deltas.reduce((a, b) => a + b, 0)).toBe(0);
      if (g.result!.winner === null) expect(g.wall).toHaveLength(14);
      else wins++;
    }
    expect(wins).toBeGreaterThan(0);
  }, 30_000);
});
