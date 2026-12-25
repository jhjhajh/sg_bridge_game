// Hidden cards must not be predictable from visible ones: every shuffle draws on the platform's
// cryptographic generator, and only a dev/test seed makes a room's deals reproducible.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { secureRandom } from '../src/random';
import * as regicide from '../src/regicide/engine';
import * as taidi from '../src/taidi/engine';
import * as sixnimmt from '../src/sixnimmt/engine';
import * as flip7 from '../src/flip7/engine';
import * as marketcrash from '../src/marketcrash/engine';
import { createRegicideHarness } from './regicide-persistence-harness';
import { createTaiDiHarness } from './taidi-persistence-harness';

afterEach(() => { vi.restoreAllMocks(); });

describe('secureRandom', () => {
  it('covers [0, 1) evenly', () => {
    const buckets = new Array(10).fill(0);
    for (let i = 0; i < 50_000; i++) {
      const n = secureRandom();
      expect(n >= 0 && n < 1).toBe(true);
      buckets[Math.floor(n * 10)]++;
    }
    // Expected 5,000 each with a standard deviation of 67; ±500 is over seven of those.
    for (const count of buckets) expect(Math.abs(count - 5000)).toBeLessThan(500);
  });

  it('uses all 53 bits and stays below 1 at the extremes', () => {
    const fill = (value: number) => vi.spyOn(crypto, 'getRandomValues').mockImplementation(((a: Uint32Array) => a.fill(value)) as typeof crypto.getRandomValues);
    fill(0); expect(secureRandom()).toBe(0);
    fill(0xffffffff); expect(secureRandom()).toBe(1 - 2 ** -53);
  });
});

describe('shuffles without a seed', () => {
  it.each<[string, () => unknown]>([
    ['Regicide deal', () => regicide.newGame(3)],
    ['Tai Di deal', () => taidi.newGame(4)],
    ['6 nimmt! deal', () => sixnimmt.deal(['a', 'b', 'c'], 1)],
    ['Flip 7 deal', () => flip7.newGame(['a', 'b', 'c'])],
    ['Market Crash deck and insiders', () => { const { deck, insiders } = marketcrash.newGame(['a', 'b', 'c', 'd']); return { deck, insiders }; }],
  ])('%s uses the cryptographic generator, not Math.random', (_name, deal) => {
    const weak = vi.spyOn(Math, 'random');
    const strong = vi.spyOn(crypto, 'getRandomValues');
    const first = JSON.stringify(deal()), second = JSON.stringify(deal());
    expect(weak).not.toHaveBeenCalled();
    expect(strong).toHaveBeenCalled();
    expect(first).not.toBe(second);
  });

  it('Regicide healing reshuffles with it too', () => {
    const game = regicide.newGame(1);
    Object.assign(game, { hands: [['5H']], discard: ['2C', '3C', '4C', '5C', '6C', '7C', '8C', '9C'], enemy: 'JS', currentSeat: 0 });
    const weak = vi.spyOn(Math, 'random'), strong = vi.spyOn(crypto, 'getRandomValues');
    expect(regicide.playCards(game, 0, ['5H'])).toBeNull();
    expect(game.discard).toHaveLength(3);
    expect(weak).not.toHaveBeenCalled();
    expect(strong).toHaveBeenCalled();
  });
});

describe.each([
  ['Regicide', createRegicideHarness, 1],
  ['Tai Di', createTaiDiHarness, 2],
] as const)('%s rooms (live workerd)', (_name, createHarness, players) => {
  it('deal unpredictably, even for rooms saved with an old seed, and reproducibly only when pinned', async () => {
    const worker = await createHarness();
    const sockets: { close(code?: number): void }[] = [];
    /** Creates a room, starts a game in it and returns the saved state. */
    const play = async (name: string, { seed, legacy }: { seed?: number; legacy?: number } = {}) => {
      const room = await worker.room(name);
      const read = async () => (await (await room.fetch('https://room.test/__state')).json() as { state: any }).state;
      await room.fetch('https://room.test/create', { method: 'POST', body: JSON.stringify({ roomCode: 'SEED', seed }) });
      if (legacy !== undefined) await room.fetch('https://room.test/__state', { method: 'POST', body: JSON.stringify({ ...await read(), rngState: legacy }) });
      for (let id = 1; id <= players; id++) {
        const ws = (await room.fetch(`https://room.test/?playerId=tg_${id}`, { headers: { Upgrade: 'websocket' } })).webSocket!;
        ws.accept(); sockets.push(ws);
        ws.send(JSON.stringify({ type: 'join', name: `Player ${id}` }));
        await expect.poll(async () => (await read()).players.length).toBe(id);
        if (id === players) (sockets.at(-players) as unknown as { send(m: string): void }).send(JSON.stringify({ type: 'start' }));
      }
      await expect.poll(async () => (await read()).game?.phase).toBe('play');
      return read();
    };
    try {
      const [plain, other] = [await play('plain'), await play('other')];
      expect(plain.testSeed).toBeUndefined();
      expect(plain.game.hands).not.toEqual(other.game.hands);
      // Rooms already in storage carry a 32-bit generator state; it must no longer decide a deal.
      const [old1, old2] = [await play('old-1', { legacy: 5 }), await play('old-2', { legacy: 5 })];
      expect(old1.game.hands).not.toEqual(old2.game.hands);
      const [pinned1, pinned2] = [await play('pinned-1', { seed: 5 }), await play('pinned-2', { seed: 5 })];
      expect(pinned1.game.hands).toEqual(pinned2.game.hands);
      expect(pinned1.testSeed).not.toBe(5); // advances, so the next game in the room differs
    } finally {
      for (const ws of sockets) { try { ws.close(1000); } catch { /* already closed */ } }
      await worker.stop();
    }
  }, 30_000);
});
