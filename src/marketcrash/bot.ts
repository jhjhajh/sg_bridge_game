// Fills empty seats. A bot is handed exactly the view a person in its seat would get, so it can
// only know today's event on a day when it is the insider.
import { secureRandom } from '../random';
import {
  BANK_CUT, BET_PAYOUT, BET_STAKE, COMMODITIES, MAX_TIPS, REPORT_DEPOSIT, pricesAfter,
  type Commodity, type GameView, type MarketEvent, type Move,
} from './engine';

type Outlook = Record<Commodity, { change: number; falls: number }>;

/** Average price change and chance of a fall for each commodity over the events that could flip today. */
function outlook(view: GameView, events: readonly MarketEvent[]): Outlook {
  const after = events.map(e => pricesAfter(view.prices, e));
  return Object.fromEntries(COMMODITIES.map(c => [c, {
    change: after.reduce((sum, p) => sum + p[c] - view.prices[c], 0) / after.length,
    falls: after.filter(p => p[c] < view.prices[c]).length / after.length,
  }])) as Outlook;
}

/** Net units each other player has bought from the bank today: the only hint of what an insider knows. */
function todaysOrders(view: GameView, id: string): Map<string, Record<Commodity, number>> {
  const orders = new Map<string, Record<Commodity, number>>();
  for (const entry of view.log) {
    if (entry.day !== view.day || entry.by === id || entry.type !== 'trade') continue;
    const total = orders.get(entry.by) ?? { rice: 0, kopi: 0, oil: 0, gold: 0 };
    for (const c of COMMODITIES) total[c] += entry.orders?.[c] ?? 0;
    orders.set(entry.by, total);
  }
  return orders;
}

function expectations(view: GameView, id: string): Outlook {
  if (view.tip) return outlook(view, [view.tip]);
  const guess = outlook(view, view.deck);
  for (const order of todaysOrders(view, id).values()) {
    for (const c of COMMODITIES) guess[c].change += order[c] * 0.25;
  }
  return guess;
}

/** The bot's answer to an open offer, or null if it is not being asked. */
export function botAnswer(view: GameView, id: string): Move | null {
  const offer = view.offer;
  if (!offer || offer.from === id || (offer.to !== null && offer.to !== id) || offer.declined.includes(id)) return null;
  const me = view.traders.find(t => t.id === id)!;
  const worth = view.prices[offer.commodity] + expectations(view, id)[offer.commodity].change;
  // An offer is itself a hint that the other side knows something, so ask for a margin.
  const gain = (offer.side === 'sell' ? worth * offer.units - offer.total : offer.total - worth * offer.units);
  const able = offer.side === 'sell' ? me.cash >= offer.total : me.units[offer.commodity] >= offer.units;
  return { type: able && gain >= (view.tip ? 1 : 2) * offer.units ? 'accept' : 'decline', offerId: offer.id };
}

/** The bot's next move on its own turn. Called again until it returns `end`. */
export function botTurn(view: GameView, id: string, random: () => number = secureRandom): Move {
  const me = view.traders.find(t => t.id === id)!;
  const done = (type: string) => view.log.some(e => e.day === view.day && e.by === id && e.type === type);
  const expected = expectations(view, id);

  if (!done('trade') && !done('bet') && !done('report')) {
    const orders: Partial<Record<Commodity, number>> = {};
    let units = view.unitsLeft, cash = me.cash;
    if (view.tip) {
      // An insider holds back a little, so that five units of one thing does not give the game away.
      units -= Math.floor(random() * 3);
    } else {
      // Everyone else has a hunch of their own and keeps some cash for later days.
      for (const c of COMMODITIES) expected[c].change += (random() - 0.5) * 6;
      cash -= 15 + Math.floor(random() * 30);
    }
    const ranked = [...COMMODITIES].sort((a, b) => Math.abs(expected[b].change) - Math.abs(expected[a].change));
    for (const c of ranked) {
      const { change } = expected[c];
      if (change < -BANK_CUT) {
        const amount = Math.min(units, me.units[c]);
        if (amount) { orders[c] = -amount; units -= amount; cash += amount * (view.prices[c] - BANK_CUT); }
      } else if (change > 0.5) {
        const amount = Math.max(0, Math.min(units, Math.floor(cash / view.prices[c])));
        if (amount) { orders[c] = amount; units -= amount; cash -= amount * view.prices[c]; }
      }
    }
    if (Object.keys(orders).length) return { type: 'trade', orders };
  }

  if (!done('bet') && me.cash >= BET_STAKE) {
    const target = COMMODITIES.reduce((a, b) => expected[b].falls > expected[a].falls ? b : a);
    const good = expected[target].falls * BET_PAYOUT > BET_STAKE * 1.2;
    // If only insiders ever bet, a bet would be a confession: they sometimes pass and others sometimes gamble.
    if (random() < (good ? 0.55 : 0.12)) return { type: 'bet', commodity: target };
  }

  if (!view.tip && !done('report') && me.cash >= REPORT_DEPOSIT) {
    // Suspect whoever piled into one thing, unless they have already had every tip they can get.
    const tips = (player: string) => view.results.filter(r => r.insider === player).length;
    const suspects = [...todaysOrders(view, id)].filter(([player]) => tips(player) < MAX_TIPS)
      .map(([player, order]) => ({ player, size: Math.max(...COMMODITIES.map(c => Math.abs(order[c]))) }))
      .sort((a, b) => b.size - a.size);
    if (suspects[0]?.size >= 4 && suspects[0].size > (suspects[1]?.size ?? 0) && random() < 0.25) {
      return { type: 'report', playerId: suspects[0].player };
    }
  }
  return { type: 'end' };
}
