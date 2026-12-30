-- Append-only rating history. The next version is also a concurrency guard.
CREATE TABLE IF NOT EXISTS mahjong_rating_history (
  profile TEXT NOT NULL CHECK (profile IN ('sg','hk')),
  scope TEXT NOT NULL,
  telegram_id INTEGER NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  game_id TEXT NOT NULL,
  points INTEGER NOT NULL,
  rating_before REAL NOT NULL,
  rating_after REAL NOT NULL,
  PRIMARY KEY (profile, scope, telegram_id, version),
  UNIQUE (game_id, scope, telegram_id)
);
