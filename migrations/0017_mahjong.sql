-- One marker per completed, four-human Mahjong hand. No cards, hands or tokens.
CREATE TABLE IF NOT EXISTS mahjong_games (
  game_id   TEXT PRIMARY KEY NOT NULL,
  played_at INTEGER NOT NULL
);

-- Empty scope is the global board. Other scopes are Telegram group IDs.
-- Only verified members receive an additional row for a linked group.
CREATE TABLE IF NOT EXISTS mahjong_stats (
  profile      TEXT    NOT NULL DEFAULT 'sg' CHECK(profile IN ('sg','hk')),
  scope        TEXT    NOT NULL,
  telegram_id  INTEGER NOT NULL,
  games_played INTEGER NOT NULL,
  wins         INTEGER NOT NULL,
  draws        INTEGER NOT NULL,
  points       INTEGER NOT NULL,
  PRIMARY KEY (profile, scope, telegram_id)
);
CREATE INDEX IF NOT EXISTS idx_mahjong_points
  ON mahjong_stats (profile, scope, points DESC, telegram_id);
