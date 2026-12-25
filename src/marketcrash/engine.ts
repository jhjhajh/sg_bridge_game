// Market Crash rules: pure, with no Cloudflare APIs. A move returns a new game or throws a
// message fit for the player. Only gameView may leave the room: the raw game holds the deck
// order and the name of today's insider.
import { secureRandom } from '../random';

export const COMMODITIES = ['rice', 'kopi', 'oil', 'gold'] as const;
export type Commodity = typeof COMMODITIES[number];
type PerCommodity = Record<Commodity, number>;

export const MIN_PLAYERS = 4;
export const MAX_PLAYERS = 6;
export const DAYS = 10;
export const START_CASH = 100;
export const START_UNITS = 2;
export const START_PRICE = 20;
export const MIN_PRICE = 5;
export const MAX_PRICE = 60;
/** The bank sells at the price and buys back for this much less, which leaves room for private deals. */
export const BANK_CUT = 2;
export const UNITS_PER_TURN = 5;
export const OFFERS_PER_TURN = 3;
export const MAX_DEAL_UNITS = 20;
export const MAX_DEAL_TOTAL = 999;
export const BET_STAKE = 10;
export const BET_PAYOUT = 25;
export const REPORT_DEPOSIT = 10;
export const REPORT_REWARD = 15;
export const INSIDER_FINE = 20;
export const MAX_TIPS = 3;
const LOG_LIMIT = 80;

export interface MarketEvent {
  id: string;
  name: string;
  text: string;
  /** Dollar change per commodity, or a crash: rice, kopi and oil halve before `change` applies. */
  change: Partial<PerCommodity>;
  crash?: true;
}

export const EVENTS: readonly MarketEvent[] = [
  { id: 'harvest', name: 'Bumper harvest', text: 'Barges of rice queue at the port.', change: { rice: -6 } },
  { id: 'imports', name: 'Cheap imports', text: 'A new supplier undercuts everyone.', change: { rice: -4, kopi: -3 } },
  { id: 'dry', name: 'Dry season', text: 'The rain is a month late.', change: { rice: 8, kopi: 4 } },
  { id: 'exportban', name: 'Export ban', text: 'A neighbour keeps its rice at home.', change: { rice: 9 } },
  { id: 'blight', name: 'Coffee blight', text: 'Leaf rust spreads through the highlands.', change: { kopi: 10 } },
  { id: 'cafes', name: 'Café craze', text: 'Another queue around the block.', change: { kopi: 7 } },
  { id: 'overplanted', name: 'Too much coffee', text: 'Every farm planted the same thing.', change: { kopi: -8 } },
  { id: 'scare', name: 'Health scare', text: 'One study says two cups is too many.', change: { kopi: -5 } },
  { id: 'tanker', name: 'Tanker stuck', text: 'Nothing moves through the strait.', change: { oil: 13 } },
  { id: 'supplycut', name: 'Supply cut', text: 'The big producers agree for once.', change: { oil: 10 } },
  { id: 'newfield', name: 'New oil field', text: 'Drillers strike it lucky offshore.', change: { oil: -10 } },
  { id: 'electric', name: 'Electric buses', text: 'The whole fleet is switching over.', change: { oil: -7 } },
  { id: 'nerves', name: 'Nervous investors', text: 'Money runs for somewhere shiny.', change: { gold: 9, oil: -4 } },
  { id: 'weddings', name: 'Wedding season', text: 'Goldsmiths are working late.', change: { gold: 5 } },
  { id: 'goldmine', name: 'Gold rush', text: 'A new mine opens upriver.', change: { gold: -10 } },
  { id: 'rates', name: 'Rates go up', text: 'Savings accounts look good again.', change: { gold: -7 } },
  { id: 'festival', name: 'Festive season', text: 'Every shop is stocking up.', change: { rice: 4, kopi: 4 } },
  { id: 'boom', name: 'Boom time', text: 'Everybody is an expert this week.', change: { rice: 3, kopi: 3, oil: 6, gold: 3 } },
  { id: 'crash1', name: 'Market crash', text: 'Everyone sells at once.', change: { gold: 4 }, crash: true },
  { id: 'crash2', name: 'Market crash', text: 'Everyone sells at once.', change: { gold: 4 }, crash: true },
];
const EVENT_BY_ID = new Map(EVENTS.map(e => [e.id, e]));

export interface Trader { id: string; cash: number; units: PerCommodity }
export interface Offer {
  id: number;
  from: string;
  /** Null when anyone at the table may accept. */
  to: string | null;
  side: 'sell' | 'buy';
  commodity: Commodity;
  units: number;
  total: number;
  declined: string[];
}
export interface LogEntry {
  n: number;
  day: number;
  type: 'trade' | 'deal' | 'bet' | 'report' | 'end' | 'skip';
  by: string;
  orders?: Partial<PerCommodity>;
  with?: string;
  commodity?: Commodity;
  units?: number;
  total?: number;
  side?: 'sell' | 'buy';
}
export interface DayResult {
  day: number;
  event: MarketEvent;
  before: PerCommodity;
  after: PerCommodity;
  insider: string;
  fine: number;
  bets: { by: string; commodity: Commodity; won: boolean }[];
  reports: { by: string; target: string; right: boolean }[];
}
export interface Game {
  id: string;
  phase: 'trading' | 'finished';
  day: number;
  /** Seat order; day d starts with order[(d - 1) % order.length]. */
  order: string[];
  /** How many players have finished their turn today. */
  turnsDone: number;
  traders: Trader[];
  prices: PerCommodity;
  /** Event ids, today's first. */
  deck: string[];
  /** One per day. */
  insiders: string[];
  unitsLeft: number;
  offersLeft: number;
  offer: Offer | null;
  nextOfferId: number;
  bets: { by: string; commodity: Commodity }[];
  reports: { by: string; target: string }[];
  results: DayResult[];
  log: LogEntry[];
  logCount: number;
  winners: string[];
}
export interface Move {
  type: string;
  orders?: unknown;
  playerId?: unknown;
  side?: unknown;
  commodity?: unknown;
  units?: unknown;
  total?: unknown;
  offerId?: unknown;
}

const each = (value: (c: Commodity) => number): PerCommodity =>
  Object.fromEntries(COMMODITIES.map(c => [c, value(c)])) as PerCommodity;

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Everyone gets the tip at least once and at most MAX_TIPS times, so it cannot be counted out early. */
function drawInsiders(ids: readonly string[], random: () => number): string[] {
  const bag = ids.flatMap(id => Array<string>(MAX_TIPS).fill(id));
  for (;;) {
    const days = shuffled(bag, random).slice(0, DAYS);
    if (ids.every(id => days.includes(id))) return days;
  }
}

export function newGame(ids: readonly string[], random: () => number = secureRandom): Game {
  if (ids.length < MIN_PLAYERS || ids.length > MAX_PLAYERS || new Set(ids).size !== ids.length) {
    throw new Error(`Market Crash needs ${MIN_PLAYERS} to ${MAX_PLAYERS} players.`);
  }
  return {
    id: crypto.randomUUID(), phase: 'trading', day: 1, order: shuffled(ids, random), turnsDone: 0,
    traders: ids.map(id => ({ id, cash: START_CASH, units: each(() => START_UNITS) })),
    prices: each(() => START_PRICE),
    deck: shuffled(EVENTS.map(e => e.id), random),
    insiders: drawInsiders(ids, random),
    unitsLeft: UNITS_PER_TURN, offersLeft: OFFERS_PER_TURN, offer: null, nextOfferId: 1,
    bets: [], reports: [], results: [], log: [], logCount: 0, winners: [],
  };
}

export function turnId(game: Game): string | null {
  if (game.phase !== 'trading') return null;
  return game.order[(game.day - 1 + game.turnsDone) % game.order.length];
}

export function netWorth(trader: Trader, prices: PerCommodity): number {
  return trader.cash + COMMODITIES.reduce((sum, c) => sum + trader.units[c] * prices[c], 0);
}

export function pricesAfter(prices: PerCommodity, event: MarketEvent): PerCommodity {
  return each(c => {
    const base = event.crash && c !== 'gold' ? Math.floor(prices[c] / 2) : prices[c];
    return Math.min(MAX_PRICE, Math.max(MIN_PRICE, base + (event.change[c] ?? 0)));
  });
}

const isCommodity = (value: unknown): value is Commodity => COMMODITIES.includes(value as Commodity);
const isCount = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max;

function traderOf(game: Game, id: unknown): Trader {
  const trader = game.traders.find(t => t.id === id);
  if (!trader) throw new Error('That player is not in this game.');
  return trader;
}

function record(game: Game, entry: Omit<LogEntry, 'n' | 'day'>): void {
  game.log.push({ n: ++game.logCount, day: game.day, ...entry });
  game.log = game.log.slice(-LOG_LIMIT);
}

function trade(game: Game, me: Trader, raw: unknown): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Choose what to buy or sell.');
  const orders: Partial<PerCommodity> = {};
  let units = 0, cost = 0;
  for (const [commodity, amount] of Object.entries(raw)) {
    if (!isCommodity(commodity) || !isCount(amount, -UNITS_PER_TURN, UNITS_PER_TURN)) throw new Error('That order is not valid.');
    if (amount === 0) continue;
    if (amount < 0 && me.units[commodity] < -amount) throw new Error(`You do not have that much ${commodity} to sell.`);
    orders[commodity] = amount;
    units += Math.abs(amount);
    cost += amount * (amount > 0 ? game.prices[commodity] : game.prices[commodity] - BANK_CUT);
  }
  if (!units) throw new Error('Choose what to buy or sell.');
  if (units > game.unitsLeft) throw new Error(`The bank will trade ${game.unitsLeft} more ${game.unitsLeft === 1 ? 'unit' : 'units'} with you today.`);
  if (cost > me.cash) throw new Error('You do not have enough cash for that.');
  for (const c of COMMODITIES) me.units[c] += orders[c] ?? 0;
  me.cash -= cost;
  game.unitsLeft -= units;
  record(game, { type: 'trade', by: me.id, orders, total: -cost });
}

/** Throws unless both sides of a deal can hand over what they promise. */
function checkDeal(offer: Pick<Offer, 'side' | 'commodity' | 'units' | 'total'>, from: Trader, to: Trader | null): void {
  const [seller, buyer] = offer.side === 'sell' ? [from, to] : [to, from];
  const say = (trader: Trader, what: string) => trader === from ? `The player offering no longer has the ${what}.` : `You do not have the ${what} for this deal.`;
  if (seller && seller.units[offer.commodity] < offer.units) throw new Error(say(seller, offer.commodity));
  if (buyer && buyer.cash < offer.total) throw new Error(say(buyer, 'cash'));
}

function makeOffer(game: Game, me: Trader, move: Move): void {
  if (game.offer) throw new Error('Withdraw your open offer first.');
  if (!game.offersLeft) throw new Error('You have used your offers for this turn.');
  const { side, commodity, units, total } = move;
  if ((side !== 'sell' && side !== 'buy') || !isCommodity(commodity)
    || !isCount(units, 1, MAX_DEAL_UNITS) || !isCount(total, 0, MAX_DEAL_TOTAL)) throw new Error('That offer is not valid.');
  const to = move.playerId == null ? null : traderOf(game, move.playerId);
  if (to === me) throw new Error('Offer the deal to somebody else.');
  if (side === 'sell' && me.units[commodity] < units) throw new Error(`You do not have that much ${commodity}.`);
  if (side === 'buy' && me.cash < total) throw new Error('You do not have enough cash for that.');
  // Holdings are public, so an offer nobody could take is a slip rather than a bluff.
  const able = (t: Trader) => side === 'sell' ? t.cash >= total : t.units[commodity] >= units;
  if (to ? !able(to) : !game.traders.some(t => t !== me && able(t))) {
    throw new Error(side === 'sell' ? 'They cannot afford that.' : `They do not have that much ${commodity}.`);
  }
  game.offersLeft--;
  game.offer = { id: game.nextOfferId++, from: me.id, to: to?.id ?? null, side, commodity, units, total, declined: [] };
}

function answerOffer(game: Game, id: string, move: Move): void {
  const offer = game.offer;
  if (!offer || move.offerId !== offer.id) throw new Error('That offer is no longer open.');
  const me = traderOf(game, id);
  if (offer.from === id || (offer.to !== null && offer.to !== id)) throw new Error('That offer is not for you.');
  if (offer.declined.includes(id)) throw new Error('You already turned that offer down.');
  if (move.type === 'decline') {
    offer.declined.push(id);
    if (offer.to !== null || offer.declined.length === game.traders.length - 1) game.offer = null;
    return;
  }
  const from = traderOf(game, offer.from);
  checkDeal(offer, from, me);
  const [seller, buyer] = offer.side === 'sell' ? [from, me] : [me, from];
  seller.units[offer.commodity] -= offer.units;
  buyer.units[offer.commodity] += offer.units;
  buyer.cash -= offer.total;
  seller.cash += offer.total;
  record(game, { type: 'deal', by: offer.from, with: id, side: offer.side, commodity: offer.commodity, units: offer.units, total: offer.total });
  game.offer = null;
}

function closeDay(game: Game): void {
  const event = EVENT_BY_ID.get(game.deck.shift()!)!;
  const before = game.prices;
  const after = pricesAfter(before, event);
  const insider = game.insiders[game.day - 1];
  const bets = game.bets.map(bet => ({ ...bet, won: after[bet.commodity] < before[bet.commodity] }));
  for (const bet of bets) if (bet.won) traderOf(game, bet.by).cash += BET_PAYOUT;
  const reports = game.reports.map(report => ({ ...report, right: report.target === insider }));
  for (const report of reports) {
    if (report.right) traderOf(game, report.by).cash += REPORT_DEPOSIT + REPORT_REWARD;
    else traderOf(game, report.target).cash += REPORT_DEPOSIT;
  }
  // Fined once however many players noticed, and never into debt.
  const culprit = traderOf(game, insider);
  const fine = reports.some(r => r.right) ? Math.min(INSIDER_FINE, culprit.cash) : 0;
  culprit.cash -= fine;
  game.prices = after;
  game.results.push({ day: game.day, event, before, after, insider, fine, bets, reports });
  game.bets = [];
  game.reports = [];
  game.turnsDone = 0;
  if (game.day < DAYS) { game.day++; return; }
  game.phase = 'finished';
  const worth = game.traders.map(t => netWorth(t, after));
  const best = Math.max(...worth);
  game.winners = game.traders.filter((_, i) => worth[i] === best).map(t => t.id);
}

function endTurn(game: Game, id: string, type: 'end' | 'skip'): void {
  record(game, { type, by: id });
  game.offer = null;
  game.unitsLeft = UNITS_PER_TURN;
  game.offersLeft = OFFERS_PER_TURN;
  game.turnsDone++;
  if (game.turnsDone === game.order.length) closeDay(game);
}

/** Applies one move to a copy of the game. `skip` is for the room to use on a player who has gone. */
export function applyMove(current: Game, id: string, move: Move): Game {
  if (current.phase !== 'trading') throw new Error('The market has closed for good.');
  const game = structuredClone(current);
  const me = traderOf(game, id);
  if (move.type === 'accept' || move.type === 'decline') { answerOffer(game, id, move); return game; }
  if (turnId(game) !== id) throw new Error('It is not your turn.');
  switch (move.type) {
    case 'trade': trade(game, me, move.orders); break;
    case 'offer': makeOffer(game, me, move); break;
    case 'withdraw':
      if (!game.offer) throw new Error('That offer is no longer open.');
      game.offer = null;
      break;
    case 'bet':
      if (game.bets.some(b => b.by === id)) throw new Error('One bet a day.');
      if (!isCommodity(move.commodity)) throw new Error('Choose what will fall.');
      if (me.cash < BET_STAKE) throw new Error(`A bet costs $${BET_STAKE}.`);
      me.cash -= BET_STAKE;
      game.bets.push({ by: id, commodity: move.commodity });
      record(game, { type: 'bet', by: id, commodity: move.commodity });
      break;
    case 'report': {
      if (game.reports.some(r => r.by === id)) throw new Error('One report a day.');
      const target = traderOf(game, move.playerId);
      if (target === me) throw new Error('You cannot report yourself.');
      if (me.cash < REPORT_DEPOSIT) throw new Error(`A report needs a $${REPORT_DEPOSIT} deposit.`);
      me.cash -= REPORT_DEPOSIT;
      game.reports.push({ by: id, target: target.id });
      record(game, { type: 'report', by: id }); // whom they named stays sealed until the close
      break;
    }
    case 'end':
    case 'skip': endTurn(game, id, move.type); break;
    default: throw new Error('Unknown move.');
  }
  return game;
}

/** What one person may see. Anyone without a seat gets the same view with nothing private in it. */
export function gameView(game: Game, viewerId: string) {
  const trading = game.phase === 'trading';
  const unseen = new Set(game.deck);
  return {
    id: game.id, phase: game.phase, day: game.day, days: DAYS, order: game.order,
    turnId: turnId(game), turnsDone: game.turnsDone, prices: game.prices,
    traders: game.traders.map(t => ({ ...t, worth: netWorth(t, game.prices) })),
    // Listed in the printed order, never the order they will flip.
    deck: EVENTS.filter(e => unseen.has(e.id)),
    unitsLeft: game.unitsLeft, offersLeft: game.offersLeft, offer: game.offer, bets: game.bets,
    reporters: game.reports.map(r => r.by),
    tip: trading && game.insiders[game.day - 1] === viewerId ? EVENT_BY_ID.get(game.deck[0])! : null,
    yourReport: game.reports.find(r => r.by === viewerId)?.target ?? null,
    results: game.results, log: game.log, winners: game.winners,
  };
}
export type GameView = ReturnType<typeof gameView>;
