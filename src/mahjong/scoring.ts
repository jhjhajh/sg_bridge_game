import type { Game, Result } from './engine';
import { hongKongScore, nineGates } from './hong-kong';

export const RESERVE = 15;
const LIMIT = 10;
const wonders = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];
const isTerminal = (t: number) => t < 27 && (t % 9 === 0 || t % 9 === 8);
const validStart = (t: number) => t < 27 && t % 9 < 7;
const counts = (tiles: number[]) => {
  const n = Array<number>(34).fill(0);
  for (const t of tiles) n[t]++;
  return n;
};

// Fix the eyes, then the lowest tile must start a run or a triple.
// Runs need no identity for scoring. Keep every possible set of triples
// because the same tiles can be read as all chi or all pong.
interface Shape { pair: number; triples: number[] }

function shapes(hand: number[]): Shape[] {
  const n = counts(hand);
  const found: Shape[] = [];
  const triples: number[] = [];
  function groups(pair: number) {
    const t = n.findIndex(v => v > 0);
    if (t === -1) {
      found.push({ pair, triples: [...triples] });
      return;
    }
    if (n[t] >= 3) {
      triples.push(t);
      n[t] -= 3;
      groups(pair);
      n[t] += 3;
      triples.pop();
    }
    if (validStart(t) && n[t + 1] && n[t + 2]) {
      n[t]--; n[t + 1]--; n[t + 2]--;
      groups(pair);
      n[t]++; n[t + 1]++; n[t + 2]++;
    }
  }
  for (let pair = 0; pair < 34; ++pair) {
    if (n[pair] < 2) continue;
    n[pair] -= 2;
    groups(pair);
    n[pair] += 2;
  }
  return found;
}

// A discard can complete Ping Hu only on a multiple wait. Count distinct
// kinds, not physical copies. Never consult another hand or the live wall.
function hasOtherWait(before: number[], tile: number, all: number[]): boolean {
  const held = counts(all);
  return held.some((copies, other) =>
    other !== tile && copies < 4 && shapes([...before, other]).length > 0);
}

/** Singapore payment for a win, before instant payouts. Three opponents owe two
 * shares each on a self-draw. On a discard the shooter alone pays the whole
 * table's four shares, or all six when the hand pays like a self-draw. */
export function settle(winner: number, from: number | null, tai: number, asSelfDraw = false): number[] {
  const share = 2 ** tai;
  const total = share * (from === null || asSelfDraw ? 6 : 4);
  return [0, 1, 2, 3].map(i => i === winner ? total : from === null ? -2 * share : i === from ? -total : 0);
}

/** Score a complete shape on the current draw or claim, including minimum and cap.
 * This checks the shape and tai only. The engine separately enforces seat, timing
 * and passed-discard restrictions when offering or accepting an action. */
export function scoreHand(game: Game, seat: number): Result | null {
  if (game.phase === 'finished' || !game.players[seat]) return null;
  const claim = game.phase === 'claim' ? game.lastDiscard : null;
  if (claim ? claim.seat === seat : game.turn !== seat) return null;
  const tile = claim ? claim.tile : game.drawn;
  if (tile === null) return null;
  const player = game.players[seat];
  const hand = claim ? [...player.hand, tile] : player.hand;
  if (hand.length !== 14 - 3 * player.melds.length) return null;
  const all = [...hand, ...player.melds.flatMap(m => m.tiles)];
  const seatWind = (seat - game.dealer + 4) % 4;
  const valuedWind = (t: number) => t === seatWind + 27 || t === game.roundWind + 27;
  const isWonders = hand.length === 14 && wonders.every(t => hand.includes(t))
    && hand.every(t => wonders.includes(t));
  const candidates = isWonders ? [null] : shapes(hand);
  if (!candidates.length) return null;
  if (game.rules.profile === 'hk') return hongKongScore(game, seat, tile, all, candidates);

  const suits = new Set(all.filter(t => t < 27).map(t => Math.floor(t / 9)));
  const honours = all.some(t => t >= 27);
  const concealed = !claim && player.melds.every(m => m.from === seat);
  const kongs = player.melds.filter(m => m.type === 'kong').length;
  const exposed = player.melds.filter(m => m.type !== 'chi').map(m => m.tiles[0]);
  let best: Result['items'] = [];
  let raw = 0;
  for (const shape of candidates) {
    const items: Result['items'] = [];
    const add = (name: string, tai: number) => { if (tai) items.push({ name, tai }); };
    if (!shape) {
      add('Thirteen Wonders', 8);
    } else {
      const triples = [...exposed, ...shape.triples];
      const { pair } = shape;
      if (!triples.length && pair < 31 && !valuedWind(pair)
          && (!claim || hasOtherWait(player.hand, tile, all))) {
        if (player.bonus.length) add('All chi', 1);
        else add('Ping Hu', 4);
      }
      // Limit hands. Ten tai reaches either table cap.
      if (triples.length === 4 && concealed) add('Hidden treasure', LIMIT);
      if (kongs === 4) add('Four kongs', LIMIT);
      if (!player.melds.length && nineGates(all)) add('Nine Gates', LIMIT);
      if (triples.length === 4) add('All pong', 2);
      if (!suits.size) add('All honours', 4);
      if (suits.size === 1) honours ? add('Half flush', 2) : add('Full flush', 4);
      if (suits.size && all.every(t => t >= 27 || isTerminal(t))) {
        honours ? add('Terminals and honours', 2) : add('All terminals', 9);
      }

      const dragons = triples.filter(t => t >= 31).length;
      if (dragons === 3) add('Big three dragons', 7);
      else {
        add('Dragon sets', dragons);
        if (dragons === 2 && pair >= 31) add('Little dragons', 1);
      }
      const winds = triples.filter(t => t >= 27 && t < 31);
      if (winds.length === 4) add('Big four winds', 12);
      else if (winds.length === 3 && pair >= 27 && pair < 31) add('Little winds', 4);
      else {
        if (winds.includes(seatWind + 27)) add('Seat wind', 1);
        if (winds.includes(game.roundWind + 27)) add('Round wind', 1);
      }
    }
    // Own first draw, before anyone has made a set.
    if (!claim && game.opening && !player.discards.length) {
      add(seat === game.dealer ? 'Heavenly hand' : 'Earthly hand', LIMIT);
    }
    const b = player.bonus;
    add('Animals', b.filter(t => t >= 42).length);
    if (b.includes(34 + seatWind)) add('Seat flower', 1);
    if (b.includes(38 + seatWind)) add('Seat season', 1);
    for (const [i, name] of ['Flowers', 'Seasons', 'Animals'].entries()) {
      const start = 34 + 4 * i;
      if (b.filter(t => t >= start && t < start + 4).length === 4) add(name + ' set', 1);
    }
    if (claim?.robKong) add('Robbing the kong', 1);
    if (!claim && game.replacement) add('Replacement draw', 1);
    else if (!claim && game.wall.length === RESERVE) add('Last draw', 1);

    const total = items.reduce((sum, item) => sum + item.tai, 0);
    if (total > raw) {
      raw = total;
      best = items;
    }
  }
  if (raw < game.rules.minTai) return null;
  const tai = Math.min(raw, game.rules.cap);
  const from = claim?.seat ?? null;
  return { winner: seat, from, tile, tai, items: best, deltas: settle(seat, from, tai, isWonders) };
}
