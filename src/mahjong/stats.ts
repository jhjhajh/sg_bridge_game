import { ratingWrites } from './rating';
import type { D1Database } from '@cloudflare/workers-types';

/** Durable hand completion, constructed by the room from authenticated seats and engine output. */
export interface Completion {
  gameId: string;
  profile?: 'sg' | 'hk';
  telegramIds: number[]; // In seat order
  winner: number | null; // Seat, or null on exhaustion
  deltas: number[];
  groupId?: string | null;
  memberIds?: number[]; // Verified by the room
}

const GLOBAL = '';

export async function recordResult(db: D1Database, result: Completion): Promise<void> {
  const { gameId, telegramIds, winner, deltas, groupId, memberIds } = result;
  if (telegramIds.length !== 4 || new Set(telegramIds).size !== 4 ||
      !telegramIds.every(id => Number.isSafeInteger(id) && id > 0)) return;
  if (result.profile !== undefined && result.profile !== 'sg' && result.profile !== 'hk') {
    throw new Error('Invalid Mahjong profile');
  }
  if (!gameId || deltas.length !== 4 || !deltas.every(Number.isSafeInteger) ||
      deltas.reduce((sum, n) => sum + n, 0) !== 0 ||
      (winner !== null && ![0, 1, 2, 3].includes(winner)) ||
      // Singapore's instant payouts can move points on a draw and outweigh a win.
      (result.profile === 'hk' && (winner === null ? deltas.some(n => n !== 0)
        : !(deltas[winner] > 0) || deltas.some((v, i) => i !== winner && v > 0)))) {
    throw new Error('Invalid Mahjong completion');
  }

  // One D1 transaction. Every increment checks the marker before inserting
  // it last, so retries and concurrent hands never overwrite or double count.
  const statements = telegramIds.flatMap((id, seat) => {
    const scopes = groupId && memberIds?.includes(id) ? [GLOBAL, groupId] : [GLOBAL];
    return scopes.map(scope => db.prepare(
      `INSERT INTO mahjong_stats (profile, scope, telegram_id, games_played, wins, draws, points)
       SELECT ?, ?, ?, 1, ?, ?, ?
       WHERE NOT EXISTS (SELECT 1 FROM mahjong_games WHERE game_id = ?)
       ON CONFLICT(profile, scope, telegram_id) DO UPDATE SET
         games_played = games_played + 1, wins = wins + excluded.wins,
         draws = draws + excluded.draws, points = points + excluded.points`,
    ).bind(result.profile ?? 'sg', scope, id, Number(winner === seat), Number(winner === null), deltas[seat], gameId));
  });
  statements.push(db.prepare(
    'INSERT INTO mahjong_games (game_id, played_at) VALUES (?, unixepoch()) ON CONFLICT(game_id) DO NOTHING',
  ).bind(gameId));
  // Keep verified group points even when a guest is not a group member.
  // Only complete four-member fields enter the independent group rating pool.
  const scopes = [GLOBAL];
  if (groupId && telegramIds.every(id => memberIds?.includes(id))) scopes.push(groupId);
  if (winner === null) {
    await db.batch(statements);
    return;
  }
  for (let attempt = 0; ; attempt++) {
    const writes = await Promise.all(scopes.map(scope => ratingWrites(db, result, scope)));
    try {
      await db.batch([...writes.flat(), ...statements]);
      return;
    } catch (error) {
      // Another room settled a shared player after the snapshot. The unique
      // version rolled back the whole batch. Recompute against fresh ratings.
      // The room keeps the durable pending hand if contention persists.
      if (attempt >= 4 || !String(error).includes('UNIQUE constraint failed: mahjong_rating_history.profile')) throw error;
    }
  }
}

export interface Entry {
  rank: number;
  elo: number | null;
  ratedHands: number;
  displayName: string;
  gamesPlayed: number;
  wins: number;
  draws: number;
  points: number;
}

/** Group boards are for the verified bot command. Web callers get global results only. */
export async function leaderboard(
  db: D1Database, telegramId?: number, limit = 5, groupId?: string, profile: 'sg' | 'hk' = 'sg',
): Promise<{ top: Entry[]; me: Entry | null }> {
  // Preserve tied ranks across the cutoff. Identify the caller in SQL so
  // Telegram IDs never need to leave D1, even for identical display names.
  const { results } = await db.prepare(
    `WITH scored AS (
       SELECT s.*, CAST(ROUND(h.rating_after) AS INTEGER) AS elo, COALESCE(h.version,0) AS ratedHands
       FROM mahjong_stats s
       LEFT JOIN mahjong_rating_history h ON h.profile=s.profile AND h.scope=s.scope
         AND h.telegram_id=s.telegram_id AND h.version=(
           SELECT MAX(v.version) FROM mahjong_rating_history v
           WHERE v.profile=s.profile AND v.scope=s.scope AND v.telegram_id=s.telegram_id)
       WHERE s.scope = ? AND s.profile = ?
     ), ranked AS (
       SELECT u.display_name AS displayName, s.games_played AS gamesPlayed, s.wins, s.draws, s.points, s.elo, s.ratedHands,
              RANK() OVER (ORDER BY s.elo DESC, CASE WHEN s.elo IS NULL THEN s.points END DESC) AS rank,
              ROW_NUMBER() OVER (ORDER BY s.elo DESC, s.points DESC, s.telegram_id) AS pos,
              s.telegram_id = ? AS mine
       FROM scored s JOIN users u ON u.telegram_id = s.telegram_id
     )
     SELECT displayName, gamesPlayed, wins, draws, points, elo, ratedHands, rank
     FROM ranked WHERE pos <= ? OR mine ORDER BY pos`,
  ).bind(groupId ?? GLOBAL, profile, telegramId ?? null, limit).all<Entry>();
  return { top: results.slice(0, limit), me: results[limit] ?? null };
}
