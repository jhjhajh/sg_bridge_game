// The room owns Game. Clients (including practice bots) receive only a View.
import { secureRandom } from '../random';
import { RESERVE, scoreHand, settle } from './scoring';
import { HK_RESERVE } from './hong-kong';
export { scoreHand } from './scoring';

export type Rules = { profile?: 'sg'; minTai: 1 | 2; cap: 5 | 10 }
  | { profile: 'hk'; minTai: 3; cap: 13 };
export const DEFAULT_RULES: Rules = { minTai: 1, cap: 5 };

export function isRules(input: unknown): input is Rules {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const { profile, minTai, cap } = input as Record<string, unknown>;
  if (profile === 'hk') return minTai === 3 && cap === 13;
  return (profile === undefined || profile === 'sg')
    && (minTai === 1 || minTai === 2) && (cap === 5 || cap === 10);
}

export function nextDeal(game: Game | null): { dealer: number; roundWind: number } {
  if (!game) return { dealer: 0, roundWind: 0 };
  const { dealer, roundWind, rules, result } = game;
  if (!result || result.winner === dealer || (result.winner === null && rules.profile !== 'hk')) {
    return { dealer, roundWind };
  }
  return { dealer: (dealer + 1) % 4, roundWind: (roundWind + (dealer === 3 ? 1 : 0)) % 4 };
}

const reserve = (game: Game) => game.rules.profile === 'hk' ? HK_RESERVE : RESERVE;

export type Action = { type: 'discard'; tile: number } | { type: 'kong'; tile: number }
  | { type: 'chi'; start: number }
  | { type: 'win' } | { type: 'pong' } | { type: 'pass' };
export interface Meld { type: 'chi' | 'pong' | 'kong'; tiles: number[]; from: number }
export interface Result {
  winner: number | null;
  from: number | null;
  tile: number | null;
  tai: number;
  items: { name: string; tai: number }[];
  deltas: number[];
}

/** An instant payment: each of the other three seats owes `each` to `seat`. */
export interface Payout { seat: number; name: string; each: number }

/** Net points per seat from this hand's instant payments so far. */
export function ledger(payouts: Payout[] = []): number[] {
  return seats.map(seat => payouts.reduce((sum, p) => sum + (p.seat === seat ? 3 * p.each : -p.each), 0));
}

interface Board {
  phase: 'turn' | 'claim' | 'finished';
  turn: number;
  dealer: number;
  roundWind: number;
  rules: Rules;
  lastDiscard: { seat: number; tile: number; robKong?: boolean } | null;
  result: Result | null;
}
interface Rack {
  bonus: number[];
  discards: number[];
  melds: Meld[];
}

export interface Game extends Board {
  players: (Rack & {
    hand: number[];
    lastThrown: number | null;
    passed: number[];
  })[];
  wall: number[];
  drawn: number | null;
  replacement: boolean;
  kongDraw?: boolean;
  // Both optional for hands dealt before these rules existed.
  opening?: boolean; // Nobody has made a set yet
  payouts?: Payout[]; // Singapore only. Included in the final deltas
  responses: (Action | null)[];
}

export interface View extends Board {
  seat: number;
  players: (Rack & { count: number; hand?: number[] })[];
  wallCount: number;
  hand: number[];
  drawn: number | null;
  actions: Action[];
  payouts: Payout[];
}

const seats = [0, 1, 2, 3];
const ascending = (a: number, b: number) => a - b;
const sequence = (start: number) => [start, start + 1, start + 2];
const copies = (hand: number[], tile: number) => hand.filter(t => t === tile).length;
const remove = (hand: number[], tile: number) => hand.splice(hand.indexOf(tile), 1);

// 0..26 characters, bamboo, circles; 27..33 E S W N red green white;
// 34..45 flowers, seasons, cat/mouse, rooster/centipede.
export function createWall(rng = secureRandom, profile: 'sg' | 'hk' = 'sg'): number[] {
  const wall = Array.from({ length: profile === 'hk' ? 144 : 148 }, (_, i) => i < 136 ? Math.floor(i / 4) : i - 102);
  for (let i = wall.length - 1; i > 0; --i) {
    const j = Math.floor(rng() * (i + 1));
    [wall[i], wall[j]] = [wall[j], wall[i]];
  }
  return wall;
}

export function createGame(rules: Rules = DEFAULT_RULES, dealer = 0, roundWind = 0, rng = secureRandom): Game {
  if (!seats.includes(dealer) || !seats.includes(roundWind) || !isRules(rules)) {
    throw new RangeError('Invalid Mahjong settings');
  }
  const game: Game = {
    rules: rules.profile === 'hk' ? { profile: 'hk', minTai: 3, cap: 13 }
      : { ...(rules.profile ? { profile: rules.profile } : {}), minTai: rules.minTai, cap: rules.cap },
    dealer, roundWind, turn: dealer,
    phase: 'turn', wall: createWall(rng, rules.profile), drawn: null, replacement: false,
    players: seats.map(() => ({
      hand: [], bonus: [], discards: [], melds: [], lastThrown: null, passed: [],
    })),
    lastDiscard: null, responses: seats.map(() => null), result: null,
    opening: true, payouts: [],
  };
  const dealt = new Set<number>();
  for (let i = 0; i < 52; ++i) take(game, (dealer + i) % 4, false, dealt);
  draw(game, dealer, false);
  return game;
}

const pay = (g: Game, seat: number, name: string, each: number) => {
  if (g.rules.profile !== 'hk') (g.payouts ??= []).push({ seat, name, each });
};

// Call after exposing a bonus. A pair among the originally dealt tiles pays
// double. Replacements, even during the deal, pay the ordinary amount.
function payBonus(g: Game, seat: number, tile: number, dealt?: Set<number>) {
  const { bonus } = g.players[seat];
  const wind = (seat - g.dealer + 4) % 4;
  const partner = tile >= 42 ? tile ^ 1 : tile === 34 + wind ? 38 + wind : tile === 38 + wind ? 34 + wind : null;
  if (partner !== null && bonus.includes(partner)) {
    pay(g, seat, tile < 42 ? 'Seat flower pair' : tile < 44 ? 'Cat and mouse' : 'Rooster and centipede',
      dealt?.has(tile) && dealt.has(partner) ? 4 : 2);
  }
  const group = Math.floor((tile - 34) / 4);
  if (bonus.filter(t => Math.floor((t - 34) / 4) === group).length === 4) {
    pay(g, seat, ['Flower set', 'Season set', 'Animal set'][group], 4);
  }
}

const flowers = (g: Game, seat: number) => g.players[seat].bonus.filter(t => t < 42).length;

// All eight flowers and seasons win at once. A seat holding seven takes the
// eighth from whoever draws it, who pays as if they had discarded it.
function flowerWin(g: Game, seat: number, before: number): boolean {
  if (g.rules.profile === 'hk') return false;
  let winner = seats.find(i => flowers(g, i) === 8);
  let from: number | null = null;
  if (winner === undefined) {
    if (flowers(g, seat) === before) return false;
    winner = seats.find(i => i !== seat && flowers(g, i) === 7);
    if (winner === undefined) return false;
    from = seat;
  }
  const { bonus } = g.players[from ?? winner];
  const tile = bonus.findLast(t => t < 42)!;
  if (from !== null) {
    remove(bonus, tile);
    g.players[winner].bonus.push(tile);
  }
  const item = from === null ? { name: 'Eight flowers', tai: 12 } : { name: 'Robbing the eighth flower', tai: 10 };
  const tai = Math.min(item.tai, g.rules.cap);
  g.turn = winner;
  // The view shows `drawn` to whoever has the turn. Keep another seat's tile private.
  if (winner !== seat) g.drawn = null;
  g.lastDiscard = null;
  finish(g, { winner, from, tile, tai, items: [item], deltas: settle(winner, from, tai) });
  return true;
}

function finish(g: Game, result: Result) {
  const extra = ledger(g.payouts);
  g.phase = 'finished';
  g.result = { ...result, deltas: result.deltas.map((n, i) => n + extra[i]) };
}

// Ordinary draws come from the front. Replacement chains always use the back.
// Each supplement moves the live/dead boundary forward by one tile.
function take(g: Game, seat: number, replace: boolean, dealt?: Set<number>): number | null {
  const player = g.players[seat];
  while (g.wall.length > reserve(g)) {
    const tile = replace ? g.wall.pop()! : g.wall.shift()!;
    if (tile < 34) {
      player.hand.push(tile);
      player.hand.sort(ascending);
      g.replacement = replace;
      return tile;
    }
    player.bonus.push(tile);
    if (!replace) dealt?.add(tile);
    payBonus(g, seat, tile, dealt);
    replace = true;
  }
  return null;
}

function draw(g: Game, seat: number, replace: boolean) {
  g.turn = seat;
  g.phase = 'turn';
  g.players[seat].lastThrown = null;
  g.players[seat].passed = [];
  g.kongDraw = replace;
  const before = flowers(g, seat);
  g.drawn = take(g, seat, replace);
  if (flowerWin(g, seat, before)) return;
  // Singapore stops at the last draw. Hong Kong allows a final discard,
  // which can only be claimed for a win. A stranded bonus ends either hand.
  if (g.drawn === null || (g.rules.profile !== 'hk' && g.wall.length === RESERVE && !scoreHand(g, seat))) {
    finish(g, { winner: null, from: null, tile: null, tai: 0, items: [], deltas: [0, 0, 0, 0] });
  }
}

export function legalActions(g: Game, seat: number): Action[] {
  if (g.phase === 'finished' || !seats.includes(seat)) return [];
  const p = g.players[seat];
  const options: Action[] = [];
  const hk = g.rules.profile === 'hk';
  const final = g.wall.length <= reserve(g);
  if (g.phase === 'turn') {
    if (seat !== g.turn) return [];
    if (scoreHand(g, seat)) options.push({ type: 'win' });
    if (final && !hk) return options;
    for (const tile of new Set(p.hand)) {
      options.push({ type: 'discard', tile });
      if (!final && g.drawn !== null && (copies(p.hand, tile) === 4
          || p.melds.some(m => m.type === 'pong' && m.tiles[0] === tile))) {
        options.push({ type: 'kong', tile });
      }
    }
    return options;
  }

  if (seat === g.turn || g.responses[seat] || !g.lastDiscard) return [];
  const { tile, robKong } = g.lastDiscard;
  if (!hk && tile === p.lastThrown) return [];
  if (hk || !p.passed.includes(tile)) {
    if (scoreHand(g, seat)) options.push({ type: 'win' });
    if (!final && !robKong && copies(p.hand, tile) >= 2) {
      if (copies(p.hand, tile) === 3) options.push({ type: 'kong', tile });
      options.push({ type: 'pong' });
    }
  }
  if (!final && !robKong && tile < 27 && seat === (g.turn + 1) % 4) {
    for (let start = tile - 2; start <= tile; ++start) {
      if (start >= 0 && start % 9 < 7 && sequence(start).every(t => t === tile || p.hand.includes(t))) {
        options.push({ type: 'chi', start });
      }
    }
  }
  if (options.length) options.push({ type: 'pass' });
  return options;
}

function win(g: Game, seat: number) {
  const result = scoreHand(g, seat)!;
  if (g.phase === 'claim') {
    const { tile, robKong } = g.lastDiscard!;
    if (!robKong) g.players[g.turn].discards.pop();
    g.players[seat].hand.push(tile);
    g.players[seat].hand.sort(ascending);
  }
  g.turn = seat;
  finish(g, result);
  g.lastDiscard = null;
}

const priority = { win: 4, kong: 3, pong: 2, chi: 1, pass: 0, discard: 0 };

// Resolve from the saved replies in seat order. Network arrival order is never
// a tie-breaker, and seats without a choice do not need to send a pass.
function resolve(g: Game) {
  const { seat: source, tile, robKong } = g.lastDiscard!;
  let best: Action = { type: 'pass' };
  let caller = source;
  for (let distance = 1; distance <= 3; ++distance) {
    const seat = (source + distance) % 4;
    const reply = g.responses[seat];
    if (!reply && legalActions(g, seat).length) return;
    if (reply && priority[reply.type] > priority[best.type]) {
      best = reply;
      caller = seat;
    }
  }
  g.responses = seats.map(() => null);
  if (best.type === 'win') return win(g, caller);
  for (const [i, p] of g.players.entries()) {
    if (g.rules.profile !== 'hk' && i !== source && !p.passed.includes(tile)) p.passed.push(tile);
  }
  if (robKong) {
    const meld = g.players[source].melds.find(m => m.type === 'pong' && m.tiles[0] === tile)!;
    meld.type = 'kong';
    meld.tiles.push(tile);
    g.lastDiscard = null;
    pay(g, source, 'Kong', 2);
    return draw(g, source, true);
  }
  if (best.type === 'pass' || best.type === 'discard') return draw(g, (source + 1) % 4, false);

  const p = g.players[caller];
  const tiles = best.type === 'chi' ? sequence(best.start) : Array(best.type === 'kong' ? 4 : 3).fill(tile);
  const used = [...tiles];
  remove(used, tile);
  for (const t of used) remove(p.hand, t);
  g.players[source].discards.pop();
  p.melds.push({ type: best.type, tiles, from: source });
  p.passed = [];
  p.lastThrown = null;
  g.opening = false;
  g.lastDiscard = null;
  g.turn = caller;
  g.phase = 'turn';
  if (best.type === 'kong') {
    pay(g, caller, 'Kong', 2);
    draw(g, caller, true);
  }
}

/** Accept only an exact legal action. Store the server's action, never the input. */
export function applyAction(g: Game, seat: number, input: unknown): boolean {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const keys = Object.keys(input);
  const action = legalActions(g, seat).find(a => {
    const expected = Object.entries(a);
    return expected.length === keys.length && expected.every(([key, value]) =>
      keys.includes(key) && (input as Record<string, unknown>)[key] === value);
  });
  if (!action) return false;
  if (g.phase === 'claim') {
    g.responses[seat] = action;
    resolve(g);
  } else if (action.type === 'win') {
    win(g, seat);
  } else if (action.type === 'discard' || action.type === 'kong') {
    const p = g.players[seat];
    const { tile } = action;
    remove(p.hand, tile);
    g.drawn = null;
    if (action.type === 'kong' && copies(p.hand, tile) === 3) {
      for (let i = 0; i < 3; i++) remove(p.hand, tile);
      p.melds.push({ type: 'kong', from: seat, tiles: [tile, tile, tile, tile] });
      g.opening = false;
      g.lastDiscard = null;
      pay(g, seat, 'Concealed kong', 4);
      draw(g, seat, true);
    } else {
      g.phase = 'claim';
      if (action.type === 'kong') {
        // The fourth tile is in transit. Do not extend the pong until unrobbed.
        g.lastDiscard = { seat, tile, robKong: true };
      } else {
        p.discards.push(tile);
        p.lastThrown = tile;
        g.lastDiscard = { seat, tile };
      }
      resolve(g);
    }
  }
  return true;
}

export function viewFor(g: Game, seat: number): View {
  const own = seats.includes(seat);
  return {
    seat: own ? seat : -1, phase: g.phase, turn: g.turn, dealer: g.dealer, roundWind: g.roundWind,
    rules: { ...g.rules }, lastDiscard: g.lastDiscard && { ...g.lastDiscard },
    wallCount: g.wall.length - reserve(g), result: g.result && structuredClone(g.result),
    hand: own ? [...g.players[seat].hand] : [],
    drawn: own && g.turn === seat ? g.drawn : null,
    actions: legalActions(g, seat), payouts: structuredClone(g.payouts ?? []),
    players: g.players.map((p, i) => {
      const reveal = g.result?.winner === i;
      return {
        count: p.hand.length, bonus: [...p.bonus], discards: [...p.discards],
        ...(reveal ? { hand: [...p.hand] } : {}),
        melds: p.melds.map(m => ({
          type: m.type, from: m.from,
          tiles: m.from === i && !reveal && i !== seat ? [-1, -1, -1, -1] : [...m.tiles],
        })),
      };
    }),
  };
}

// A practice opponent values complete sets, then pairs and connected runs.
// Restrict the input to exactly the information available at a human seat.
export function botAction(view: View): Action | null {
  const { actions, hand, players, seat } = view;
  if (!actions.length) return null;
  const win = actions.find(a => a.type === 'win');
  if (win) return win;
  const kong = actions.find(a => a.type === 'kong');
  if (kong) return kong;

  const wind = (seat - view.dealer + 4) % 4;
  const valuable = (t: number) => t >= 31 || t === 27 + view.roundWind || t === 27 + wind;
  const own = players[seat];
  const hk = view.rules.profile === 'hk';
  const bonus = hk && !own.bonus.length ? 1 : own.bonus.filter(t => t >= 42 || (t - 34) % 4 === wind).length;
  const hasTai = bonus + own.melds.filter(m => valuable(m.tiles[0])).length >= view.rules.minTai;
  const frequencies = [0, 0, 0];
  for (const t of [...hand, ...own.melds.flatMap(m => m.tiles)]) {
    if (t < 27) frequencies[Math.floor(t / 9)]++;
  }
  const target = frequencies.findIndex(n => n >= (hk && !hasTai ? 7 : 8));
  const connected = (t: number, offset: number) =>
    t < 27 && Math.floor(t / 9) === Math.floor((t + offset) / 9) && hand.includes(t + offset);
  const weight = (t: number) => {
    const n = copies(hand, t);
    const suit = t < 27 && Math.floor(t / 9) === target;
    const links = [-1, 1].filter(d => connected(t, d)).length;
    const near = [-2, 2].filter(d => connected(t, d)).length;
    return (n >= 3 ? 20 : n === 2 ? 8 : 0) + (valuable(t) ? 3 : 0)
      + 4 * links + 2 * near + (suit ? 4 : 0);
  };
  if (view.phase === 'claim') {
    const { tile } = view.lastDiscard!;
    const pong = actions.find(a => a.type === 'pong');
    if (pong && (valuable(tile) || hasTai || (target >= 0 && (!hk || Math.floor(tile / 9) === target))
        || hand.filter(t => copies(hand, t) >= 2).length >= 6)) return pong;
    const chi = actions.filter(a => a.type === 'chi')
      .filter(a => target < 0 || hasTai || Math.floor(a.start / 9) === target);
    const cost = (start: number) => sequence(start).reduce((sum, t) => sum + (t === tile ? 0 : weight(t)), 0);
    if (chi.length) return chi.reduce((a, b) => cost(a.start) <= cost(b.start) ? a : b);
    return actions.find(a => a.type === 'pass') ?? null;
  }
  const discard = actions.filter(a => a.type === 'discard');
  return discard.reduce((a, b) => weight(a.tile) <= weight(b.tile) ? a : b);
}
