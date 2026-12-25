import { describe, expect, it } from 'vitest';
import {
  applyMove, gameView, netWorth, newGame, pricesAfter, turnId,
  BANK_CUT, COMMODITIES, DAYS, EVENTS, MAX_PRICE, MAX_TIPS, MIN_PRICE, START_CASH, START_PRICE, START_UNITS,
  type Game, type Move,
} from '../src/marketcrash/engine';
import { botAnswer, botTurn } from '../src/marketcrash/bot';

const IDS = ['a', 'b', 'c', 'd'];
/** Seats in alphabetical order, `insider` holding today's tip and `event` on top of the deck. */
function setup({ insider = 'b', event = 'tanker', ids = IDS } = {}): Game {
  const game = newGame(ids);
  game.order = [...ids];
  game.insiders[0] = insider;
  game.deck = [event, ...game.deck.filter(id => id !== event)];
  return game;
}
const play = (game: Game, ...moves: [string, Move][]) => moves.reduce((g, [id, move]) => applyMove(g, id, move), game);
const end = (...ids: string[]) => ids.map((id): [string, Move] => [id, { type: 'end' }]);
const trader = (game: Game, id: string) => game.traders.find(t => t.id === id)!;

describe('setup', () => {
  it('deals four to six players the same start and every event once', () => {
    for (const n of [4, 5, 6]) {
      const game = newGame(Array.from({ length: n }, (_, i) => `p${i}`));
      expect(new Set(game.deck).size).toBe(EVENTS.length);
      expect(game.traders.every(t => t.cash === START_CASH && COMMODITIES.every(c => t.units[c] === START_UNITS))).toBe(true);
    }
    for (const ids of [['a', 'b', 'c'], ['a', 'b', 'c', 'd', 'e', 'f', 'g'], ['a', 'a', 'b', 'c']]) expect(() => newGame(ids)).toThrow(/4 to 6/);
  });

  it('gives everyone the tip between one and three times', () => {
    for (let i = 0; i < 300; i++) {
      const ids = Array.from({ length: 4 + i % 3 }, (_, j) => `p${j}`);
      const { insiders } = newGame(ids);
      expect(insiders).toHaveLength(DAYS);
      for (const id of ids) {
        const tips = insiders.filter(x => x === id).length;
        expect(tips >= 1 && tips <= MAX_TIPS).toBe(true);
      }
    }
  });
});

describe('turns', () => {
  it('go round in order and the first seat moves on each day', () => {
    let game = setup();
    expect(turnId(game)).toBe('a');
    expect(() => play(game, ['b', { type: 'end' }])).toThrow(/not your turn/);
    game = play(game, ...end('a', 'b', 'c', 'd'));
    expect(game.day).toBe(2);
    expect(turnId(game)).toBe('b');
    expect(turnId(play(game, ...end('b', 'c', 'd')))).toBe('a');
  });

  it('never change the game they were given', () => {
    const game = setup(), before = JSON.stringify(game);
    play(game, ['a', { type: 'trade', orders: { oil: 2 } }], ['a', { type: 'bet', commodity: 'oil' }], ...end('a', 'b', 'c', 'd'));
    expect(JSON.stringify(game)).toBe(before);
  });
});

describe('the bank', () => {
  it('sells at the price, buys back for less and stops at five units a turn', () => {
    let game = play(setup(), ['a', { type: 'trade', orders: { oil: 3, rice: -1 } }]);
    expect(trader(game, 'a')).toMatchObject({ cash: START_CASH - 3 * START_PRICE + START_PRICE - BANK_CUT, units: { oil: 5, rice: 1 } });
    expect(() => play(game, ['a', { type: 'trade', orders: { gold: -2 } }])).toThrow(/1 more unit /);
    game = play(game, ['a', { type: 'trade', orders: { gold: -1 } }]);
    expect(() => play(game, ['a', { type: 'trade', orders: { gold: -1 } }])).toThrow(/0 more/);
    expect(play(game, ['a', { type: 'end' }]).unitsLeft).toBe(5);
  });

  it('lets one order pay for its purchase with its sale', () => {
    const game = setup();
    trader(game, 'a').cash = 2;
    expect(trader(play(game, ['a', { type: 'trade', orders: { oil: 1, rice: -1 } }]), 'a').cash).toBe(0);
  });

  it.each<[string, unknown]>([
    ['nothing', {}], ['zero', { oil: 0 }], ['a fraction', { oil: 1.5 }], ['text', { oil: '2' }], ['NaN', { oil: NaN }],
    ['an unknown good', { tin: 1 }], ['a prototype key', JSON.parse('{"__proto__":1}')], ['a list', [1]], ['null', null],
    ['too many', { oil: 6 }], ['too many across goods', { oil: 3, rice: 3 }], ['more than is held', { oil: -3 }],
  ])('refuses %s', (_name, orders) => {
    expect(() => play(setup(), ['a', { type: 'trade', orders }])).toThrow();
  });

  it('refuses an order the player cannot pay for', () => {
    const game = setup();
    trader(game, 'a').cash = 39;
    expect(() => play(game, ['a', { type: 'trade', orders: { oil: 2 } }])).toThrow(/cash/);
  });
});

describe('deals', () => {
  const sell: Move = { type: 'offer', side: 'sell', commodity: 'gold', units: 2, total: 50, playerId: 'c' };

  it('swap goods for cash between the two players and leave the bank limit alone', () => {
    const game = play(setup(), ['a', sell], ['c', { type: 'accept', offerId: 1 }]);
    expect(trader(game, 'a')).toMatchObject({ cash: 150, units: { gold: 0 } });
    expect(trader(game, 'c')).toMatchObject({ cash: 50, units: { gold: 4 } });
    expect(game).toMatchObject({ offer: null, unitsLeft: 5, offersLeft: 2 });
    const bought = play(setup(), ['a', { type: 'offer', side: 'buy', commodity: 'oil', units: 1, total: 15 }], ['d', { type: 'accept', offerId: 1 }]);
    expect(trader(bought, 'a')).toMatchObject({ cash: 85, units: { oil: 3 } });
    expect(trader(bought, 'd')).toMatchObject({ cash: 115, units: { oil: 1 } });
  });

  it('are only for the player named, once, while the offer stands', () => {
    const game = play(setup(), ['a', sell]);
    expect(() => play(game, ['b', { type: 'accept', offerId: 1 }])).toThrow(/not for you/);
    expect(() => play(game, ['a', { type: 'accept', offerId: 1 }])).toThrow(/not for you/);
    expect(() => play(game, ['c', { type: 'accept', offerId: 2 }])).toThrow(/no longer open/);
    expect(() => play(game, ['a', sell])).toThrow(/open offer/);
    expect(play(game, ['c', { type: 'decline', offerId: 1 }]).offer).toBeNull();
    expect(() => play(game, ['a', { type: 'end' }], ['c', { type: 'accept', offerId: 1 }])).toThrow(/no longer open/);
  });

  it('open to the table close when everyone has turned them down', () => {
    let game = play(setup(), ['a', { ...sell, playerId: null }], ['b', { type: 'decline', offerId: 1 }], ['c', { type: 'decline', offerId: 1 }]);
    expect(game.offer?.declined).toEqual(['b', 'c']);
    expect(() => play(game, ['b', { type: 'accept', offerId: 1 }])).toThrow(/already/);
    game = play(game, ['d', { type: 'decline', offerId: 1 }]);
    expect(game.offer).toBeNull();
  });

  it('fail if the seller traded the goods away after offering them', () => {
    const game = play(setup(), ['a', sell], ['a', { type: 'trade', orders: { gold: -1 } }]);
    expect(() => play(game, ['c', { type: 'accept', offerId: 1 }])).toThrow(/no longer has/);
  });

  it('are limited to three offers a turn', () => {
    let game = setup();
    for (let i = 1; i <= 3; i++) game = play(game, ['a', sell], ['a', { type: 'withdraw' }]);
    expect(() => play(game, ['a', sell])).toThrow(/used your offers/);
  });

  it.each<[string, Partial<Move>]>([
    ['a negative price', { total: -1 }], ['a fractional price', { total: 1.5 }], ['no units', { units: 0 }],
    ['more than is held', { units: 3 }], ['a price nobody can pay', { total: 101 }], ['yourself', { playerId: 'a' }],
    ['a stranger', { playerId: 'zz' }], ['no side', { side: 'gift' }], ['an unknown good', { commodity: 'tin' }],
  ])('refuse %s', (_name, change) => {
    expect(() => play(setup(), ['a', { ...sell, ...change }])).toThrow();
  });
});

describe('the close', () => {
  it('flips the event, moves prices and names the insider', () => {
    const game = play(setup(), ...end(...IDS));
    expect(game.prices).toEqual({ rice: 20, kopi: 20, oil: 33, gold: 20 });
    expect(game.results).toEqual([expect.objectContaining({ day: 1, insider: 'b', fine: 0, bets: [], reports: [] })]);
    expect(game.deck).toHaveLength(EVENTS.length - 1);
  });

  it('halves everything but gold in a crash and keeps prices within limits', () => {
    const crash = EVENTS.find(e => e.crash)!;
    expect(pricesAfter({ rice: 21, kopi: 6, oil: 60, gold: 58 }, crash)).toEqual({ rice: 10, kopi: MIN_PRICE, oil: 30, gold: MAX_PRICE });
  });

  it('pays $25 for a bet on a fall and nothing if the price holds', () => {
    const game = play(setup({ event: 'newfield' }), ['a', { type: 'bet', commodity: 'oil' }], ['a', { type: 'end' }],
      ['b', { type: 'bet', commodity: 'rice' }], ...end('b', 'c', 'd'));
    expect(trader(game, 'a').cash).toBe(START_CASH + 15);
    expect(trader(game, 'b').cash).toBe(START_CASH - 10);
    const floor = setup({ event: 'newfield' });
    floor.prices.oil = MIN_PRICE;
    expect(play(floor, ['a', { type: 'bet', commodity: 'oil' }], ...end(...IDS)).results[0].bets[0].won).toBe(false);
  });

  it('rewards right reports, compensates the wrongly accused and fines the insider once', () => {
    const game = play(setup(),
      ['a', { type: 'report', playerId: 'b' }], ['a', { type: 'end' }], ['b', { type: 'end' }],
      ['c', { type: 'report', playerId: 'b' }], ['c', { type: 'end' }],
      ['d', { type: 'report', playerId: 'a' }], ['d', { type: 'end' }]);
    expect(trader(game, 'a').cash).toBe(START_CASH + 15 + 10);
    expect(trader(game, 'c').cash).toBe(START_CASH + 15);
    expect(trader(game, 'd').cash).toBe(START_CASH - 10);
    expect(trader(game, 'b').cash).toBe(START_CASH - 20);
  });

  it('never fines an insider into debt', () => {
    const game = setup();
    trader(game, 'b').cash = 6;
    const after = play(game, ['a', { type: 'report', playerId: 'b' }], ...end(...IDS));
    expect(trader(after, 'b').cash).toBe(0);
    expect(after.results[0].fine).toBe(6);
  });

  it('allows one bet and one report a day, and no reporting yourself', () => {
    const game = play(setup(), ['a', { type: 'bet', commodity: 'oil' }], ['a', { type: 'report', playerId: 'b' }]);
    expect(() => play(game, ['a', { type: 'bet', commodity: 'rice' }])).toThrow(/One bet/);
    expect(() => play(game, ['a', { type: 'report', playerId: 'c' }])).toThrow(/One report/);
    expect(() => play(setup(), ['a', { type: 'report', playerId: 'a' }])).toThrow(/yourself/);
  });
});

it('ends after ten days with every tied leader winning', () => {
  let game = newGame(IDS);
  while (game.phase === 'trading') game = applyMove(game, turnId(game)!, { type: 'end' });
  expect(game.results).toHaveLength(DAYS);
  expect(game.winners).toEqual(IDS);
  expect(turnId(game)).toBeNull();
  expect(() => applyMove(game, 'a', { type: 'end' })).toThrow(/closed/);
});

describe('what each person can see', () => {
  it('shows today’s news to the insider alone and never the deck order or later insiders', () => {
    const game = play(setup(), ['a', { type: 'report', playerId: 'c' }]);
    expect(gameView(game, 'b').tip?.id).toBe('tanker');
    for (const id of ['a', 'c', 'd', 'guest_1']) {
      const view = gameView(game, id);
      expect(view.tip).toBeNull();
      expect(view).not.toHaveProperty('insiders');
      expect(view.deck.map(e => e.id)).toEqual(EVENTS.map(e => e.id)); // printed order, not today's
      expect(view.reporters).toEqual(['a']);
      expect(view.yourReport).toBe(id === 'a' ? 'c' : null);
      expect(JSON.stringify(view.log)).not.toContain('"c"');
    }
  });

  it('does not change with a different deck order or insider', () => {
    const base = setup(), other = { ...structuredClone(base), insiders: Array(DAYS).fill('c'), deck: [...base.deck].reverse() };
    expect(gameView(base, 'a')).toEqual(gameView(other, 'a'));
  });
});

describe('bots', () => {
  it('finish full games legally at every table size without going into debt', () => {
    for (let i = 0; i < 30; i++) {
      let game = newGame(Array.from({ length: 4 + i % 3 }, (_, j) => `p${j}`));
      for (let moves = 0; game.phase === 'trading'; moves++) {
        expect(moves).toBeLessThan(400);
        const id = turnId(game)!;
        game = applyMove(game, id, botTurn(gameView(game, id), id));
        for (const t of game.traders) expect(Math.min(t.cash, ...Object.values(t.units))).toBeGreaterThanOrEqual(0);
      }
      expect(game.winners.length).toBeGreaterThan(0);
      expect(Math.max(...game.traders.map(t => netWorth(t, game.prices)))).toBe(netWorth(trader(game, game.winners[0]), game.prices));
    }
  });

  it('use the tip when they have it', () => {
    const order = botTurn(gameView(setup({ insider: 'a' }), 'a'), 'a', () => 0);
    expect(order).toEqual({ type: 'trade', orders: { oil: 5 } });
  });

  it('take a good deal, turn down a bad one and ignore other people’s', () => {
    const offer = (total: number, playerId: string | null) => gameView(play(setup({ insider: 'd', event: 'tanker' }), ['a', { type: 'offer', side: 'sell', commodity: 'rice', units: 2, total, playerId }]), 'b');
    expect(botAnswer(offer(20, 'b'), 'b')).toEqual({ type: 'accept', offerId: 1 });
    expect(botAnswer(offer(60, null), 'b')).toEqual({ type: 'decline', offerId: 1 });
    expect(botAnswer(offer(20, 'c'), 'b')).toBeNull();
  });
});
