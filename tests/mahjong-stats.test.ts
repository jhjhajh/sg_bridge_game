import { readFile } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { leaderboard, recordResult, type Completion } from '../src/mahjong/stats';

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare['getD1Database']>>;

const win = (gameId: string): Completion => ({
  gameId, telegramIds: [1, 2, 3, 4], winner: 0, deltas: [8, -2, -2, -4],
  groupId: '-100', memberIds: [1, 3, 3, 5],
});

async function migrate(name: string) {
  const sql = await readFile(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8');
  for (const s of sql.replace(/--[^\n]*/g, '').split(';').map(x => x.trim()).filter(Boolean)) {
    await db.prepare(s).run();
  }
}

describe('Mahjong hand results (local D1)', { timeout: 30000 }, () => {
  beforeAll(async () => {
    mf = new Miniflare(convertV4MiniflareOptions({
      modules: true, script: 'export default { fetch() { return new Response(); } }',
      compatibilityDate: '2024-12-01', d1Databases: ['DB'],
    }));
    db = await mf.getD1Database('DB');
    await migrate('0001_users');
    await migrate('0002_stats');
    await migrate('0017_mahjong');
    for (const [i, name] of ['Ann', 'Sam', 'Sam', 'Dee', 'Eve'].entries()) {
      await db.prepare('INSERT INTO users (telegram_id, display_name, created_at) VALUES (?, ?, 0)')
        .bind(i + 1, name).run();
    }
  }, 30000);
  afterAll(async () => { await mf?.dispose(); });
  beforeEach(async () => {
    await db.prepare('DELETE FROM mahjong_stats').run();
    await db.prepare('DELETE FROM mahjong_games').run();
  });

  it('counts wins, draws and net points across races and retries without changing Bridge', async () => {
    const draw = { ...win('draw'), winner: null, deltas: [0, 0, 0, 0] };
    await Promise.all([win('A'), draw, win('A'), win('B'), draw].map(r => recordResult(db, r)));
    await migrate('0017_mahjong');
    await recordResult(db, { ...win('A'), memberIds: [2, 4], winner: 1, deltas: [-2, 8, -2, -4] });
    const { top, me } = await leaderboard(db);
    expect(top).toEqual([
      { rank: 1, displayName: 'Ann', wins: 2, draws: 1, gamesPlayed: 3, points: 16 },
      { rank: 2, displayName: 'Sam', wins: 0, draws: 1, gamesPlayed: 3, points: -4 },
      { rank: 2, displayName: 'Sam', wins: 0, draws: 1, gamesPlayed: 3, points: -4 },
      { rank: 4, displayName: 'Dee', wins: 0, draws: 1, gamesPlayed: 3, points: -8 },
    ]);
    expect(me).toBeNull();
    expect((await leaderboard(db, undefined, 5, '-100')).top).toEqual([top[0], top[2]]);
    expect((await leaderboard(db, undefined, 5, '-101')).top).toEqual([]);
    expect(await db.prepare('SELECT SUM(games_played) AS total FROM users').first('total')).toBe(0);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM mahjong_games').first('n')).toBe(3);
  });

  it('keeps Hong Kong and Singapore points separate globally and within a group', async () => {
    await recordResult(db, win('sg-1'));
    await recordResult(db, { ...win('hk-1'), profile: 'hk', winner: 2, deltas: [-16, 0, 16, 0] });
    for (const scope of [undefined, '-100']) {
      const sg = await leaderboard(db, undefined, 5, scope);
      const hk = await leaderboard(db, undefined, 5, scope, 'hk');
      expect(sg.top[0]).toMatchObject({ displayName: 'Ann', gamesPlayed: 1, points: 8 });
      expect(hk.top[0]).toMatchObject({ displayName: 'Sam', gamesPlayed: 1, points: 16 });
      expect(hk.top).toHaveLength(scope ? 2 : 4);
    }
  });

  it('distinguishes equal names at a tied cutoff and uses current profiles without returning IDs', async () => {
    await recordResult(db, win('same'));
    expect((await leaderboard(db, 2, 2)).me).toBeNull();
    expect((await leaderboard(db, 3, 2)).me).toEqual({
      rank: 2, displayName: 'Sam', wins: 0, draws: 0, gamesPlayed: 1, points: -2,
    });
    await db.prepare("UPDATE users SET display_name = 'New' WHERE telegram_id = 3").run();
    expect((await leaderboard(db, 3, 2)).me?.displayName).toBe('New');
    await db.prepare("UPDATE users SET display_name = 'Sam' WHERE telegram_id = 3").run();
    expect((await leaderboard(db, 5, 2)).me).toBeNull();
  });

  it('ignores incomplete, duplicate and guest seats and rejects an unbalanced result', async () => {
    for (const telegramIds of [[1, 2, 3], [1, 2, 3, 3], [1, 2, 3, 0], [1, 2, 3, -1]]) {
      await recordResult(db, { ...win('ignored'), telegramIds });
    }
    await expect(recordResult(db, { ...win('bad'), deltas: [8, -2, -2, 0] })).rejects.toThrow();
    expect((await leaderboard(db)).top).toEqual([]);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM mahjong_games').first('n')).toBe(0);
  });

  it('rolls back every increment on failure and accepts the exact retry', async () => {
    await db.prepare(`CREATE TRIGGER fail_hand BEFORE INSERT ON mahjong_games
      BEGIN SELECT RAISE(ABORT, 'test failure'); END`).run();
    try {
      await expect(recordResult(db, win('retry'))).rejects.toThrow();
      expect((await leaderboard(db)).top).toEqual([]);
      expect((await leaderboard(db, undefined, 5, '-100')).top).toEqual([]);
    } finally {
      await db.prepare('DROP TRIGGER fail_hand').run();
    }
    await recordResult(db, win('retry'));
    expect((await leaderboard(db)).top).toHaveLength(4);
  });
});
