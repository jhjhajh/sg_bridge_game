# funCentral architecture

funCentral is one Cloudflare Worker serving a hub and independent multiplayer
games. Share identity and presentation where useful, not game state or rating
systems. [Development](development.md), [deployment](deployment.md) and
[testing](testing.md) cover operations.

## Runtime and routes

| Area | Browser entry | Backend / storage |
| --- | --- | --- |
| Hub | `/` → `static/index.html`, `hub.css` | Static game tiles and shared leaderboard |
| Bridge | `/bridge/` → `static/bridge/index.html` | `GameRoom` via `GAME_ROOM`; existing `/api/create`, `/api/ws`, history/stats APIs |
| Regicide | `/regicide/` → `static/regicide/` | `RegicideRoom` via `REGICIDE_ROOM`; `/api/regicide/*`; `regicide_*` D1 tables |
| Tai Di | `/taidi/` → `static/taidi/` | `TaiDiRoom` via `TAIDI_ROOM`; `/api/taidi/*`; `taidi_*` D1 tables |
| Connect 4 | `/connect4/` → `static/connect4/` | `Connect4Room` via `CONNECT4_ROOM`; `/api/connect4/*`; `connect4_*` D1 tables |
| Omok | `/omok/` → `static/omok/` | `OmokRoom` via `OMOK_ROOM`; `/api/omok/*`; `omok_*` D1 tables |
| Mahjong | `/mahjong/` → `static/mahjong/` | `MahjongRoom` via `MAHJONG_ROOM`; `/api/mahjong/*`; `mahjong_*` D1 tables |
| 6 nimmt! | `/sixnimmt/` → `static/sixnimmt/` | `SixNimmtRoom` via `SIXNIMMT_ROOM`; `/api/sixnimmt/*`; unrated, no game-specific D1 tables |
| Flip 7 | `/flip7/` → `static/flip7/` | `Flip7Room` via `FLIP7_ROOM`; `/api/flip7/*`; unrated, no game-specific D1 tables |
| Word Agents | `/wordagents/` → `static/wordagents/` | `WordAgentsRoom` via `WORDAGENTS_ROOM`; `/api/wordagents/*`; unrated, no D1 tables |
| Slow Leak | `/slowleak/` → `static/slowleak/` | `SlowLeakRoom` via `SLOWLEAK_ROOM`; `/api/slowleak/*`; unrated, no D1 tables |
| Shared services | Same-origin clients | Telegram auth, `/api/me`, `/api/config`, `/api/telegram`, shared users/groups in D1 |

`src/index.ts` routes requests and exports the room classes. A room code names
a Durable Object within the relevant game's namespace, so the games have
independent rooms even when codes match. Both room classes use the hibernation
API, `ctx.acceptWebSocket()`, with persisted session attachments and room state.

The existing Bridge API URLs are compatibility routes and remain supported;
new games must not take them over. The hub redirects legacy `/#ROOM` invites
to `/bridge/#ROOM`. New invites identify their game explicitly.

## Code map

```text
src/
  index.ts               Worker routing, auth endpoints, Telegram dispatch
  games.ts               Typed available-games catalog for Telegram choices
  auth.ts, player-name.ts
  db.ts                  Shared users/groups and existing Bridge queries
  bridge.ts              Bridge rules
  game-room.ts           Bridge room, bots, chat and lifecycle
  types.ts, protocol.ts   Existing Bridge state and WebSocket types; Env bindings
  god-bot.ts             Bridge full-information bot
  history.ts, game-logging.ts, move-rating.ts
  elo.ts, stats*.ts, betting-db.ts
  bridge-completion.ts   Durable record of a finished/abandoned Bridge hand
  skill-rating.ts, rating-db.ts, deal-features.ts   Shadow skill rating trial
  telegram.ts            Telegram parsing and Bot API helpers
  regicide/
    engine.ts            Pure Regicide rules
    room.ts              Regicide room and durable completion outbox
    rating.ts, db.ts      Separate Regicide rating/statistics persistence
  taidi/
    engine.ts            Pure Tai Di (Big Two) rules
    room.ts              Tai Di room and durable completion outbox
    rating.ts, db.ts      Separate pairwise-Elo rating/statistics persistence
  connect4/
    engine.ts            Pure Connect 4 rules (7×6 board, 1v1)
    room.ts              Connect 4 room and durable completion outbox
    rating.ts, db.ts      Separate two-player-Elo rating/statistics persistence
  mahjong/
    engine.ts            Pure turn, claim and wall rules, per-player view and practice bot
    scoring.ts, hong-kong.ts  Singapore and Hong Kong Old Style scoring
    room.ts, vote.ts     Mahjong room, claim clock, durable results and vote to end
    routes.ts, stats.ts   Mahjong API and points boards
    lesson.ts            Fixed guided hand (no room or storage)
  slowleak/
    engine.ts            Pure Slow Leak rules and the per-player view
    room.ts              Slow Leak room (unrated, keeps its own points)
static/
  index.html, hub.css    Hub tiles
  bridge/index.html     Bridge page
  app.js, hand.js        Established Bridge client and hand interaction code
  style.css             Shared card/table/component design system
  view.js, view.css      Bridge Classic/2.5D presentation
  fc-auth.js            Shared auth helper for other game clients
  leaderboard.js        Shared leaderboard card with separate game boards
  regicide/             Regicide page, client and game-specific styles
  taidi/                Tai Di page, client and game-specific styles
  connect4/             Connect 4 page, client and game-specific styles
  mahjong/              Mahjong page, client, table, lesson, sounds and tile art
  slowleak/             Slow Leak page, client, canvas painter, styles and packed pictures
art/slowleak/           Blender models and packer for Slow Leak's pictures (not deployed)
migrations/             Ordered D1 schema/data migrations
tests/                  Unit/runtime regressions and tests/ui browser suites
```

Bridge predates the hub. Its backend and browser assets intentionally remain
at their established paths; `static/style.css` is at the root, not inside
`static/bridge/`. Adding another game does not require moving Bridge first.
The Python files, `bot/`, `game/`, `requirements.txt`, Docker files and
`.env.example` are archived implementation material, not the Worker runtime.

## Shared services and game boundaries

- **Identity:** Telegram Login Widget verification and JWTs are shared.
  `localStorage.authToken` and the saved `playerName` work across this origin.
  Bridge keeps its client login flow in `app.js`; Regicide and Tai Di use `fc-auth.js`.
  A URL/player name, bot link or unverified Mini App data is not authentication.
  Each `/api/…/ws` route sets `playerId=tg_<id>` only from a verified JWT,
  strips the token, and confines any caller-supplied ID to `guest_…`.
- **Presentation:** reuse `/style.css` components for cards, felt, seats,
  buttons and layouts; layer game-specific CSS above them. Shared style or
  leaderboard changes need regression coverage on the hub and both games.
- **Leaderboards:** `leaderboard.js` presents separate Bridge, Regicide, Tai Di,
  Connect 4, Omok and Mahjong boards. Mahjong ranks net points, with one board per ruleset. Sharing a card does not merge scores or rating algorithms.
- **Telegram:** `/newgame` presents inline choices from `GAME_CATALOG` in
  `src/games.ts`. Entries carry `id`, `name`, `path`, `telegramCommand`,
  `players` and `emoji`; button data is `newgame:<id>`. Selection callbacks
  are acknowledged before creating a room in the originating group;
  unsupported/private selections are acknowledged without creating rooms.
  From the website, linking a Bridge room to a group takes a signed-in member
  of that group; the lobby invite takes someone in the room and has a cooldown.
  Typed `/newbridge`, `/newregicide` and `/newtaidi` shortcuts remain, as do
  `/newregicidegame` and `/newtaidigame`. The registered menu is `newgame`, `leaderboard`, `help`.
  Static hub tiles are still authored in `static/index.html`; the catalog
  neither generates those tiles nor exposes an automated website endpoint.
  `/api/telegram` accepts an update only with the `TELEGRAM_WEBHOOK_SECRET`
  header ([webhook authentication](deployment.md#webhook-authentication)).
- **Authority and visibility:** clients submit actions; rooms validate them
  and broadcast game-specific views. Seated players normally see only their
  own hand. Bridge spectators can watch a selected seat or the full board;
  Regicide and Tai Di spectators do not receive a private hand. Anyone opening a
  Regicide link (signed out included, as a guest) can watch; the view lists
  connected watchers' names from live sockets, and someone who arrived
  mid-game is not seated afterwards until they choose to. Bridge reveals partner
  identity publicly when the called card is played (and at game over).
  Slow Leak also hides roles, cracked pipes and the spring from everyone who
  should not know them; see [what each player is sent](slowleak/README.md#what-each-player-is-sent).
  Mahjong sends other racks and concealed kongs as counts or blanks; only a
  winner's rack is shown, once the hand is over.

## Persistence and lifecycle

Room state and reconnect/session data live in Durable Object storage; D1
holds shared profiles/groups and persistent game statistics/history.

- Bridge's existing tables and the `users.elo` formula remain unchanged.
  Practice status is snapshotted at deal time (two or more bots); practice
  games are logged for participant history/replay but excluded from rated
  records and ELO. Only humans seated when a hand is dealt are rated for it.
  A game ends once the contract result is determined, not necessarily after
  all 13 tricks. Empty Bridge rooms use a five-minute cleanup alarm, and are
  kept while any finished hand's results are still pending.
- Bridge saves the final state with a completion record before D1/Telegram
  work, then retries each step (rated stats, group post, replay log, bets,
  rating trial) through alarms until it succeeds. Rated writes are one
  transaction guarded by the hand's `game_records` rows, so repeats are
  no-ops; Elo changes are added, not overwritten. A shadow skill rating and
  season tables (`bridge_*`, migration `0013`) are recorded beside the
  legacy Elo without changing any board; see [Bridge rating](bridge-rating.md).
- Bridge seasons (`src/seasons.ts`): a hand belongs to the season it was
  dealt in. From 1 December 2026 (SGT) Season 2 hands are rated by the fresh
  `season-2` skill rating and never touch the Season 1 legacy tables; boards,
  stats and posts read the current season, and `?season=1` the final Season 1.
- Regicide owns `regicide_ratings`, `regicide_games`,
  `regicide_rating_history` and `regicide_group_stats`. Rating measures team
  progress against the castle, independently of Bridge ELO. Wins/losses are
  rated; ending early counts after at least one royal has fallen.
- Regicide saves authoritative transitions before asynchronous D1/Telegram
  work. A durable pending-result outbox survives restarts and retries through
  alarms. Completion writes are transactional/idempotent; concurrent games
  add rating deltas rather than overwriting newer ratings. Delayed external
  acknowledgements merge into the latest room state, not an old snapshot.
- Regicide cleans up after 30 minutes without sockets **only after pending
  results are resolved**. Missing Regicide tables leave boards/stats empty
  and results queued for retry; gameplay and Bridge remain available. This
  compatibility behavior is not a substitute for applying migrations.
- Global Regicide results count signed-in players; group statistics count
  verified members of the linked Telegram group.

- Tai Di owns `taidi_ratings`, `taidi_games`, `taidi_rating_history` and
  `taidi_group_stats`. A finished game is rated like a match between every
  pair of players, scored by finishing place (the player who empties their
  hand first, then fewest cards left; equal counts tie), with Bridge's K rule
  (32 for the first 30 games, then 16). Ending a game early is not rated.
  Its room uses the same durable pending-result outbox, idempotent completion
  batch and 30-minute cleanup rule as Regicide, and missing Tai Di tables
  leave boards/stats empty while gameplay and Bridge remain available.

- Connect 4 owns `connect4_ratings`, `connect4_games`,
  `connect4_rating_history` and `connect4_group_stats`. A finished game is a
  standard two-player Elo match (a full-board draw is a 0.5 result for both).
  Connect 4 uses a gentler K-factor: 16 for each player's first 30 rated games,
  then 8, with integer changes rounded after applying K. Existing ratings and
  historical results are not rescaled. After a player's three consecutive rated
  losses to the same opponent, the fourth and later losses halve both players'
  K-factors again before rounding. A rated win, draw, or match against another
  opponent breaks that player's streak; the winner's other matches do not.
  Eligibility is derived from the loser's latest three rating-history entries
  inside the completion batch in rowid/insertion order, excluding the current
  game. This is independent of timestamp ties or wall-clock adjustments. Retries cannot duplicate a streak result and concurrent completions see
  prior committed results. Rounds cannot be ended early; practice bot games are
  not rated and neither extend nor break the streak. Its room reuses the
  durable pending-result outbox, idempotent completion batch and 30-minute
  cleanup rule, and missing Connect 4 tables leave boards/stats empty while
  gameplay and Bridge remain available.

- Mahjong owns `mahjong_games` and `mahjong_stats`: net points, not a rating,
  kept apart for each ruleset. Only completed four-human hands count. It uses
  the same durable outbox and 30-minute cleanup; see [Mahjong](mahjong.md).
- Slow Leak keeps its points in the room only, for as long as the room exists.
  It has no D1 tables, rating or leaderboard. Its 30-minute clean-up alarm
  stays armed and only deletes a room nobody is connected to.

D1 SQL migrations and Durable Object class migrations are separate. Existing
bindings are `GAME_ROOM`/`GameRoom` (`v1`),
`REGICIDE_ROOM`/`RegicideRoom` (`v2`),
`TAIDI_ROOM`/`TaiDiRoom` (`v3`) and
`CONNECT4_ROOM`/`Connect4Room` (`v4`), `OMOK_ROOM`/`OmokRoom` (`v5`), `WORDAGENTS_ROOM`/`WordAgentsRoom` (`v6`),
`FLIP7_ROOM`/`Flip7Room` (`v7`), `SIXNIMMT_ROOM`/`SixNimmtRoom` (`v8`), `SLOWLEAK_ROOM`/`SlowLeakRoom` (`v9`) and
`MAHJONG_ROOM`/`MahjongRoom` (`v11`; `v10` is skipped). Keep those identities and add incremental
migrations for future classes. See [deployment](deployment.md).

## Adding another game

1. Choose a stable URL slug. Put rules, room/protocol types and game-specific
   persistence in `src/<game>/`; keep pure rules independent of Cloudflare
   APIs where possible. Put the page/client/styles in `static/<game>/`.
2. Namespace APIs under `/api/<game>/*`. Add the game to the typed
   `src/games.ts` catalog and wire room creation/callback dispatch. Add its
   tile to `static/index.html` separately; include game-specific invite URLs
   and a link back to `/`.
3. Give real-time rooms their own Durable Object class and binding. Update
   `Env` in `src/types.ts`, export the class from `src/index.ts`, add the
   binding in `wrangler.toml` and append a **new** migration tag. Never edit
   old `v1`/`v2` tags to repurpose existing storage.
4. Reuse verified auth/profile handling, shared styling and the leaderboard
   component where appropriate. Define seating, spectators, reconnection,
   hidden information, host controls and cleanup explicitly for the game.
5. Add game-prefixed D1 tables through a new incremental SQL migration.
   Keep each game's ratings/history distinct; do not rename or reset Bridge
   tables. If publishing results asynchronously, make retries durable and
   completion writes idempotent.
6. Add the room binding to `tests/ui/live-worker.cjs` and any relevant test
   harness. Cover rules plus real local API/WebSocket flows, identity,
   spectators, reloads, persistence/retries and shared hub compatibility.
   Test Telegram choices/callbacks with captured outbound calls, not Telegram.
7. Update the hub, catalog, help/leaderboards, guides and coverage together.
   Run the required [PR checks](testing.md); review D1 migrations separately
   before the PR merge triggers Workers Builds. Do not deploy manually.

No shared game superclass or repository-wide layout migration is required.
