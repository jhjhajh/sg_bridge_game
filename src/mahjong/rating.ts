import type { D1Database } from '@cloudflare/workers-types';
import type { Completion } from './stats';

const START = 1000;
const K = 12;

// One hand is noisy. Average the three comparisons and round only on display.
export function nextRatings(before: number[], points: number[]): number[] {
  return before.map((rating, seat) => {
    let change = 0;
    for (const [other, opponent] of before.entries()) {
      if (other === seat) continue;
      const actual = points[seat] === points[other] ? .5 : points[seat] > points[other] ? 1 : 0;
      change += actual - 1 / (1 + 10 ** ((opponent - rating) / 400));
    }
    return rating + K * change / 3;
  });
}

export async function ratingWrites(db: D1Database, hand: Completion, scope: string) {
  const { telegramIds, profile = 'sg', deltas, gameId } = hand;
  // A single snapshot. MAX(version) is unique for each profile, scope and player.
  const { results } = await db.prepare(
    `SELECT telegram_id, version, rating_after FROM mahjong_rating_history h
     WHERE profile=? AND scope=? AND telegram_id IN (?,?,?,?)
       AND version=(SELECT MAX(version) FROM mahjong_rating_history r
         WHERE r.profile=h.profile AND r.scope=h.scope AND r.telegram_id=h.telegram_id)`
  ).bind(profile, scope, ...telegramIds).all<{telegram_id:number; version:number; rating_after:number}>();
  const previous = telegramIds.map(id => results.find(row => row.telegram_id === id));
  const before = previous.map(row => row?.rating_after ?? START);
  const after = nextRatings(before, deltas);
  return telegramIds.map((id, i) => db.prepare(
    `INSERT INTO mahjong_rating_history
       (profile, scope, telegram_id, version, game_id, points, rating_before, rating_after)
     SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM mahjong_games WHERE game_id=?)`
  ).bind(profile, scope, id, (previous[i]?.version ?? 0) + 1, gameId, deltas[i], before[i], after[i], gameId));
}
