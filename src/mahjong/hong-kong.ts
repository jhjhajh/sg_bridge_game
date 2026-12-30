import type { Game, Result } from './engine';

// Half-laak house schedule, indexed by faan. A discard pays the full amount.
// Self-draw charges half to each other seat. No dealer multiplier.
const payments = [0, 0, 0, 8, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384];

type Shape = { pair: number; triples: number[] };
type Items = Result['items'];

export function nineGates(tiles: number[]): boolean {
  const suit = Math.floor(tiles[0] / 9);
  if (tiles.length !== 14 || suit > 2 || tiles.some(t => Math.floor(t / 9) !== suit)) return false;
  const ranks = Array<number>(9).fill(0);
  for (const t of tiles) ranks[t % 9]++;
  return ranks.every((n, i) => n >= (i === 0 || i === 8 ? 3 : 1));
}

function faan(game: Game, seat: number, shape: Shape | null, all: number[]): Items {
  if (!shape) return [{ name: 'Thirteen Orphans', tai: 13 }];
  const { melds, bonus } = game.players[seat];
  if (melds.length === 4 && melds.every(m => m.type === 'kong')) return [{ name: 'Four kongs', tai: 13 }];
  if (melds.length === 0 && nineGates(all)) return [{ name: 'Nine Gates', tai: 13 }];
  const triples = [...shape.triples, ...melds.filter(m => m.type !== 'chi').map(m => m.tiles[0])];
  const winds = triples.filter(t => t >= 27 && t < 31);
  if (winds.length === 4) return [{ name: 'Big four winds', tai: 13 }];

  const items: Items = [];
  const add = (name: string, tai: number) => { if (tai) items.push({ name, tai }); };
  const wind = (seat - game.dealer + 4) % 4;
  const suits = new Set(all.filter(t => t < 27).map(t => Math.floor(t / 9)));

  // Ten-faan patterns replace component bonuses. Only draws and flowers stack.
  if (!suits.size) add('All honours', 10);
  else if (all.every(t => t < 27 && (t % 9 === 0 || t % 9 === 8))) add('All terminals', 10);
  else if (winds.length === 3 && shape.pair >= 27 && shape.pair < 31) add('Little four winds', 10);
  else {
    if (!triples.length) add('All chow', 1);
    if (triples.length === 4) add('All pung', 3);
    if (suits.size === 1) all.some(t => t >= 27) ? add('Half flush', 3) : add('Pure flush', 7);
    if (winds.includes(27 + wind)) add('Seat wind', 1);
    if (winds.includes(27 + game.roundWind)) add('Round wind', 1);
    const dragons = triples.filter(t => t >= 31).length;
    if (dragons === 3) add('Big three dragons', 8);
    else if (dragons === 2 && shape.pair >= 31) add('Little three dragons', 5);
    else add('Dragon sets', dragons);
  }

  if (!bonus.length) add('No flowers or seasons', 1);
  else if (bonus.length === 8) add('All flowers and seasons', 8);
  else {
    for (const start of [34, 38]) {
      const flower = start === 34;
      if (bonus.filter(t => t >= start && t < start + 4).length === 4) {
        add(flower ? 'Flower set' : 'Season set', 2);
      } else if (bonus.includes(start + wind)) add(flower ? 'Seat flower' : 'Seat season', 1);
    }
  }
  if (game.phase === 'turn') {
    add('Self-draw', 1);
    if (game.kongDraw) add('Kong replacement', 1);
  } else if (game.lastDiscard?.robKong) add('Robbing the kong', 1);
  if (game.wall.length === HK_RESERVE) add(game.phase === 'turn' ? 'Last draw' : 'Final discard', 1);
  return items;
}

export const HK_RESERVE = 14;

// The shared result format uses tai as its numeric field for both profiles.
export function hongKongScore(
  game: Game, seat: number, tile: number, all: number[], shapes: (Shape | null)[],
): Result | null {
  let items: Items = [];
  let raw = 0;
  for (const shape of shapes) {
    const parts = faan(game, seat, shape, all);
    const total = parts.reduce((n, part) => n + part.tai, 0);
    if (total > raw) { raw = total; items = parts; }
  }
  if (raw < game.rules.minTai) return null;
  const tai = Math.min(raw, game.rules.cap);
  const from = game.phase === 'claim' ? game.lastDiscard!.seat : null;
  const value = payments[tai];
  const deltas = game.players.map((_, i) => {
    if (from === null) return i === seat ? 3 * value / 2 : -value / 2;
    if (i === from) return -value;
    return i === seat ? value : 0;
  });
  return { winner: seat, from, tile, tai, items, deltas };
}
