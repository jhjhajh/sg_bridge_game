import { readFile } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { nextRatings } from '../src/mahjong/rating';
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
    await migrate('0018_mahjong_ratings');
    for (const [i, name] of ['Ann', 'Sam', 'Sam', 'Dee', 'Eve'].entries()) {
      await db.prepare('INSERT INTO users (telegram_id, display_name, created_at) VALUES (?, ?, 0)')
        .bind(i + 1, name).run();
    }
  }, 30000);
  afterAll(async () => { await mf?.dispose(); });
  beforeEach(async () => {
    await db.prepare('DELETE FROM mahjong_rating_history').run();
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
      { rank: 1, displayName: 'Ann', wins: 2, draws: 1, gamesPlayed: 3, ratedHands: 2, points: 16, elo: 1012 },
      { rank: 2, displayName: 'Sam', wins: 0, draws: 1, gamesPlayed: 3, ratedHands: 2, points: -4, elo: 1000 },
      { rank: 2, displayName: 'Sam', wins: 0, draws: 1, gamesPlayed: 3, ratedHands: 2, points: -4, elo: 1000 },
      { rank: 4, displayName: 'Dee', wins: 0, draws: 1, gamesPlayed: 3, ratedHands: 2, points: -8, elo: 988 },
    ]);
    expect(me).toBeNull();
    expect((await leaderboard(db, undefined, 5, '-100')).top).toEqual([top[0], top[2]].map(row => ({ ...row, elo: null, ratedHands: 0 })));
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

  it('saves Singapore payouts on a draw or against the winner, but keeps Hong Kong strict', async () => {
    await recordResult(db, { ...win('paid-draw'), winner: null, deltas: [6, -2, -2, -2] });
    await recordResult(db, { ...win('paid-win'), deltas: [-4, 20, -8, -8] });
    const { top } = await leaderboard(db);
    expect(top.find(r => r.displayName === 'Ann')).toMatchObject({ points: 2, wins: 1, draws: 1, ratedHands: 1 });
    for (const bad of [{ winner: null, deltas: [6, -2, -2, -2] }, { winner: 0, deltas: [-4, 20, -8, -8] }]) {
      await expect(recordResult(db, { ...win('hk-bad'), profile: 'hk', ...bad })).rejects.toThrow();
    }
    await expect(recordResult(db, { ...win('seat'), winner: 4 })).rejects.toThrow();
  });

  it('distinguishes equal names at a tied cutoff and uses current profiles without returning IDs', async () => {
    await recordResult(db, win('same'));
    expect((await leaderboard(db, 2, 2)).me).toBeNull();
    expect((await leaderboard(db, 3, 2)).me).toEqual({
      rank: 2, displayName: 'Sam', wins: 0, draws: 0, gamesPlayed: 1, ratedHands: 1, points: -2, elo: 1000,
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

  it('compares point order, ties and opponent strength without weighting the payout', () => {
    expect(nextRatings([1000,1000,1000,1000], [8,0,0,-8])).toEqual([1006,1000,1000,994]);
    expect(nextRatings([1000,1000,1000,1000], [0,-8,8,0])).toEqual([1000,994,1006,1000]);
    expect(nextRatings([1000,1000,1000,1000], [3,-1,-1,-1])).toEqual([1006,998,998,998]);
    expect(nextRatings([1000,1000,1000,1000], [48,-16,-16,-16])).toEqual([1006,998,998,998]);
    const upset = nextRatings([800,1200,1200,1200], [4,-2,-1,-1]);
    expect(upset[0]).toBeCloseTo(810.909);
    expect(upset.reduce((a,b) => a+b)).toBeCloseTo(4400);
  });

  it('serializes overlapping fields and duplicate retries into a continuous audit trail', async () => {
    const hands = ['a','b','c','d'].map((id,i) => ({
      ...win(id), telegramIds: [1,2,3,i%2 ? 5 : 4], memberIds:[1,2,3,4,5],
    }));
    await Promise.all([...hands, hands[1]].map(h => recordResult(db,h)));
    for (const scope of ['', '-100']) {
      const { results } = await db.prepare(
        'SELECT * FROM mahjong_rating_history WHERE scope=? AND telegram_id=1 ORDER BY version'
      ).bind(scope).all();
      expect(results).toHaveLength(4);
      expect(new Set(results.map(r=>r.game_id)).size).toBe(4);
      results.forEach((r,i) => expect(r.rating_before).toBe(i ? results[i-1].rating_after : 1000));
      expect((await leaderboard(db,undefined,5,scope)).top[0].gamesPlayed).toBe(4);
    }
  });

  it('does not backfill old games or move ratings on draws, including unequal fields', async () => {
    // Recreate the pre-rating state inside this empty, disposable Miniflare DB.
    await db.prepare('DROP TABLE mahjong_rating_history').run();
    await db.prepare("INSERT INTO mahjong_stats VALUES ('sg','',1,2,1,0,8)").run();
    await db.prepare("INSERT INTO mahjong_games VALUES ('old',1)").run();
    await migrate('0018_mahjong_ratings');
    await recordResult(db,win('old'));
    expect((await leaderboard(db)).top[0]).toMatchObject({elo:null,ratedHands:0,points:8,gamesPlayed:2,wins:1});
    await recordResult(db,win('new'));
    await recordResult(db,{...win('draw'),winner:null,deltas:[0,0,0,0]});
    expect((await leaderboard(db)).top[0]).toMatchObject({elo:1006,ratedHands:1,points:16,gamesPlayed:4,wins:2});
    expect(await db.prepare('SELECT COUNT(*) n FROM mahjong_rating_history').first('n')).toBe(4);
  });

  it('rates only full membership fields separately for each profile', async () => {
    for (const profile of ['sg','hk'] as const) {
      await recordResult(db,{...win('partial-'+profile),profile});
      await recordResult(db,{...win('full-'+profile),profile,memberIds:[1,2,3,4]});
      const global = await leaderboard(db,undefined,5,undefined,profile);
      const group = await leaderboard(db,undefined,5,'-100',profile);
      expect(global.top[0].elo).toBe(1012);
      expect(group.top[0]).toMatchObject({elo:1006, gamesPlayed:2, points:16});
      expect(group.top[3]).toMatchObject({elo:994, gamesPlayed:1, points:-4});
    }
  });

  it('rolls back every increment on failure and accepts the exact retry', async () => {
    await db.prepare(`CREATE TRIGGER fail_hand BEFORE INSERT ON mahjong_games
      BEGIN SELECT RAISE(ABORT, 'test failure'); END`).run();
    try {
      await expect(recordResult(db, win('retry'))).rejects.toThrow();
      expect(await db.prepare('SELECT COUNT(*) n FROM mahjong_rating_history').first('n')).toBe(0);
      expect((await leaderboard(db)).top).toEqual([]);
      expect((await leaderboard(db, undefined, 5, '-100')).top).toEqual([]);
    } finally {
      await db.prepare('DROP TRIGGER fail_hand').run();
    }
    await recordResult(db, win('retry'));
    expect((await leaderboard(db)).top).toHaveLength(4);
  });
});
