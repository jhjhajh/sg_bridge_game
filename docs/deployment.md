# Deployment and migrations

## Production identity and release path

- Repository: <https://github.com/vocsong/funCentral>; default/release branch:
  **`master`**.
- Merge a reviewed PR to `master` to trigger **Cloudflare Workers Builds**.
  **Never run `npm run deploy` manually.** Its script exists, but it is not
  the release or validation workflow.
- Existing Worker/service: **`sgbridgegame`**.
- Public URL: <https://funcentral.vocs.io>, a Workers Custom Domain declared
  in `wrangler.toml` (`[[routes]]`, `custom_domain = true`; zone `vocs.io`).
- Legacy URL: <https://sgbridgegame.vocs.workers.dev> stays enabled
  (`workers_dev = true`; without it, adding routes would disable it). It still
  serves `/api/*`, so older webhooks/sockets keep working, while its pages
  forward to the public URL with path and `#ROOM` intact (`static/fc-host.js`).
- Existing D1 database: **`sg-bridge-users`**, binding **`DB`**.
- Existing secrets: **`JWT_SECRET`** and **`TELEGRAM_BOT_TOKEN`**.
- Webhook secret: **`TELEGRAM_WEBHOOK_SECRET`**, equal to the webhook's
  Telegram `secret_token`. Without it the bot stops answering; see
  [webhook authentication](#webhook-authentication) **before** deploying the
  code that enforces it.
- Public variable: **`TELEGRAM_BOT_USERNAME=funCentral_bot`**.
- **`ALLOW_DEV_LOGIN` must be absent in production.** It also gates Regicide
  seed/debug conveniences; it is not just a UI switch.

funCentral is the product/repository name, not a reason to rename existing
Cloudflare resources. Keep the service/database names, binding identities,
secrets and the legacy workers.dev URL so existing data, Telegram integration
and links survive.
Never put credential values in documentation, shell arguments or commits.

Run [PR validation](testing.md) before opening/updating a PR. Tests use local
storage, never deploy and do not establish production or real Telegram
compatibility. After merge, inspect the Workers Builds result and verify the
hub, game links, sign-in and relevant room/leaderboard flows on the deployed
version; do not treat a successful build alone as application verification.

## Durable Object migrations are part of deployment

`wrangler.toml` retains:

| Binding | Class | Migration |
| --- | --- | --- |
| `GAME_ROOM` | `GameRoom` | `v1` creates the existing SQLite-backed Bridge class |
| `REGICIDE_ROOM` | `RegicideRoom` | `v2` adds the separate SQLite-backed Regicide class |
| `TAIDI_ROOM` | `TaiDiRoom` | `v3` adds the separate SQLite-backed Tai Di class |
| `CONNECT4_ROOM` | `Connect4Room` | `v4` adds the separate SQLite-backed Connect 4 class |

Workers deployment applies the configured class migration. Keep `v1` and
`GAME_ROOM` intact; `v2`, `v3` and `v4` do not replace Bridge. Future games append a new
migration tag, binding and exported class. These are **not D1 SQL migrations**.

## D1 migrations are a separate controlled step

Do not assume Workers Builds runs D1 SQL migrations. Before any remote
change, confirm the target/account, inspect the actual schema **and** ledger,
read pending SQL and review its data impact. Historical environments may have
had SQL applied manually, so a missing ledger entry alone does not prove the
schema change is missing.

Read-only inspection from the repository root:

```sh
npx wrangler d1 migrations list sg-bridge-users --remote
npx wrangler d1 execute sg-bridge-users --remote --command "SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'index') ORDER BY name"
npx wrangler d1 execute sg-bridge-users --remote --command "SELECT id, name, applied_at FROM d1_migrations ORDER BY id"
```

If the ledger table does not exist or does not match the schema, stop and
reconcile that discrepancy before using the migration runner. Do not rerun
historical files to make the ledger appear complete. In particular,
**`0006_stats_reset.sql` resets ELO/wins/game counts and deletes history,
game records and group statistics**. It must not be replayed against existing
production data. `0010` also contains non-repeatable `ALTER TABLE` operations.

Only after inspecting/reconciling the ledger, confirming the pending list and
reviewing a recovery plan, an authorized maintainer applies migrations:

```sh
npx wrangler d1 migrations apply sg-bridge-users --remote
npx wrangler d1 migrations list sg-bridge-users --remote
```

Verify the resulting schema, ledger and affected application flows afterwards.
Use `--local` for ordinary development; never substitute `--remote` merely to
unblock a local test.

### Hub/Regicide rollout checkpoint

At the verified hub/Regicide rollout checkpoint, remote migrations
`0010_practice_in_history.sql` and `0011_regicide.sql` had been applied
successfully and the ledger showed no pending migrations. This is a
historical checkpoint, **not a permanent assertion about any environment**;
repeat the read-only inspection before future changes.

- `0010` adds participant identity to Bridge hand logs and practice metadata
  so practice games appear in participant history without affecting ratings.
- `0011` creates four Regicide tables (`regicide_ratings`, `regicide_games`,
  `regicide_rating_history`, `regicide_group_stats`) and two indexes, using
  `CREATE … IF NOT EXISTS`. It neither resets nor renames Bridge data.
- With Regicide tables missing, its gameplay remains available and
  leaderboard/stat APIs return empty data; completion persistence retries
  from its durable outbox. Bridge, including the bot's Bridge board, remains
  independent. Apply the migration rather than relying on this fallback.

### Bridge rating foundation (`0013`)

`0013_bridge_rating_foundation.sql` adds the Bridge season, archive, hand
ledger, deal-feature and shadow-rating tables (`bridge_*`) and seeds Season 1
as active. It is additive (`CREATE … IF NOT EXISTS`, one `INSERT OR IGNORE`)
and changes no existing row. Either order with the code is safe: earlier code
never reads these tables, and without them Bridge plays and records legacy
Elo, stats and history as before, only skipping the trial data (logged as a
warning per hand). Once both are live, check that new hands appear in
`bridge_game_ledger`.

Rollout checkpoint (historical, not a permanent assertion): on 2026-11-04 the
remote ledger showed `0001`–`0012` applied with `0013` as the only pending
migration; `0013` was applied ahead of the code and verified (seven `bridge_*`
tables, Season 1 seeded from the first rated hand, no pending migrations).
Time Travel bookmark before the change:
`000007bb-00000000-00005119-6a5364c238f6aa3a54cc2707f7ef028a`.

### Bridge Season 2 (`0014`)

`0014_bridge_season_2.sql` adds the Season 2 row (`season-2`, starting
2026-12-01 00:00 SGT, status `planned`) and `bridge_season_group_stats`. It
is additive and depends on `0013`. Code before the Season 2 change ignores
both; the Season 2 code needs them from the start time (until then it reads
only Season 1 data). Apply it before 1 December 2026. The season-close
runbook later marks Season 1 closed and Season 2 active.

Rollout checkpoint (historical): `0014` was applied to production on
2026-11-04, ahead of the code, as the only pending migration, and verified
(Season 2 row `planned` from 2026-11-30 16:00 UTC, the group table present,
no pending migrations). Bookmark before the change:
`000007be-00000000-00005119-b3c794481068eeb41042911c76dc9c0a`.

The Season 1 close (`docs/bridge-season-close.sql`) is **not** a migration.
It is a separate, scheduled step in the [Bridge rating](bridge-rating.md)
runbook.

## Telegram integration

The existing bot is **[@funCentral_bot](https://t.me/funCentral_bot)**. Its
webhook is `/api/telegram` on the Worker. Bot-owner webhook or domain changes
are separate intentional operations, not prerequisites for each game addition
or each release. Never include a bot-token-bearing URL in the repository.

Two bot settings follow the public URL `funcentral.vocs.io`:

- **Login Widget domain** (BotFather `/setdomain`). The widget works on one
  domain only, so sign-in on the legacy workers.dev host stops once this
  points at the public URL; that host's pages forward there anyway.
- **Webhook URL** (`https://funcentral.vocs.io/api/telegram`). Join links in
  bot messages use the origin the webhook was called on. A webhook still on
  workers.dev keeps working, but its links rely on the page forward.

`/newgame` offers inline game choices; a callback creates the chosen room in
the same group. The registered command menu (`newgame`, `leaderboard`,
`help`) is managed in code with `setMyCommands`, not a manual BotFather menu
update. Typed game shortcuts remain supported. See
[architecture](architecture.md#shared-services-and-game-boundaries) for the
catalog and static hub responsibilities.

### Webhook authentication

`/api/telegram` authenticates each delivery before reading it: the
`X-Telegram-Bot-Api-Secret-Token` header must equal the Worker secret
`TELEGRAM_WEBHOOK_SECRET`. It fails closed — **503** when the secret is absent
or empty, **401** when the header is missing or different — with no
localhost, dev-login or test bypass. This is Telegram's shared-secret header,
not a signature over the body, and it adds no replay protection.

The first rollout must configure both sides **before** the enforcing code is
merged; otherwise every bot command is rejected. Each step is a separate,
owner-authorized production operation:

1. Generate a new random value used for nothing else (Telegram allows 1–256
   characters from `A-Z`, `a-z`, `0-9`, `_` and `-`; 64 random hex characters
   is suitable). Keep it only in the owner's secret store — never in chat,
   shell arguments/history, logs, screenshots, commits or PRs.
2. With the previous code still deployed (it ignores the header), call the
   Bot API `setWebhook` for the **existing** webhook URL with `secret_token`
   set to that value. Preserve the current settings (for example
   `allowed_updates`) and do not pass `drop_pending_updates`. Use an
   owner-controlled client that redacts the bot-token-bearing request URL.
3. Add the identical value as Worker secret `TELEGRAM_WEBHOOK_SECRET` on
   `sgbridgegame` (for example `npx wrangler secret put TELEGRAM_WEBHOOK_SECRET`,
   which prompts for the value). This creates a new Worker version on the
   current code; confirm it is a secret binding on the deployed version.
4. Confirm normal bot commands still work, then merge the reviewed PR and let
   Workers Builds deploy it. Verify the deployed version answers a command and
   a `/newgame` choice, and that Telegram reports no new delivery errors or
   growing pending-update count (`getWebhookInfo`, which never returns the
   secret).

If deliveries fail afterwards, **503** means the deployed Worker lacks the
secret and **401** means Telegram holds a different value or URL. Correct the
configuration; do not disable the check, enable dev login, delete the webhook
or drop queued updates. Rolling back the code reintroduces the
unauthenticated webhook and is an explicit owner decision. A later rotation
uses the same two settings, but the single-value check rejects deliveries
between the two updates, so schedule it deliberately.

### Connect 4 (`0015` SQL and `v4` Durable Object)

`0015_connect4.sql` creates `connect4_ratings`, `connect4_games`,
`connect4_rating_history`, `connect4_group_stats` and two indexes. It uses only
`CREATE … IF NOT EXISTS`, touches no Bridge ratings or existing game data, and
requires the existing `groups` table for group-stat foreign keys. `0013` and
`0014` belong to Bridge on this branch; do not use the older feature branch's
`0013_connect4.sql` name or replay old migrations to reconcile the ledger.

The `CONNECT4_ROOM` binding and exported `Connect4Room` class are created by the
separate `v4` SQLite DO migration during normal Workers deployment. D1 SQL is
NOT automatically applied by that class migration. Inspect the remote schema,
ledger and pending list with the read-only commands above, reconcile any manual
changes, then have an authorized maintainer apply the reviewed pending SQL in
ledger order before enabling rated Connect 4. Never replay `0006_stats_reset.sql`.
The earlier `0014` production checkpoint is historical, not evidence that `0015`
is applied in the current environment.

The host-repair, optimistic Elo concurrency, results-route and accessibility
review fixes add **no further D1 or DO migrations**. Existing stored rooms repair
on load; rating snapshots are validated inside the existing D1 batch. Missing
Connect 4 tables leave results in the durable outbox for retry; empty boards are
not a substitute for migrating. After rollout, verify schema/ledger, a human
and practice room, reconnect/rematch, separate Connect 4 ratings and group stats.
Do not deploy as part of test verification.

### Omok (`0016` SQL and `v5` Durable Object)

`0016_omok.sql` adds four independent Omok tables and two indexes. The new
`OMOK_ROOM` binding/`OmokRoom` class has an appended `v5` SQLite class migration;
existing class tags and data are preserved. These are separate migration
systems: deploying the Worker does not apply the D1 SQL. Inspect schema,
ledger and pending migrations using the workflow above, then obtain release
authorization before applying reviewed pending SQL. Never replay
`0006_stats_reset.sql`. No production migration or deployment was performed
as part of Omok implementation/testing. See [Omok](omok.md) for behavior and
verification, including the missing-schema fallback.

### Word Agents (`v6` Durable Object, no SQL)

Word Agents adds the `WORDAGENTS_ROOM` binding and `WordAgentsRoom` class with
an appended `v6` SQLite class migration, applied by the normal Workers Builds
deployment. It is casual and unrated: there is **no D1 migration** and no
existing table, rating or leaderboard changes. After rollout, create a room,
confirm four players can shuffle/start, that only spymasters see the key, and
that a refresh keeps roles. No deployment was performed during testing.

### Flip 7 and 6 nimmt! (Durable Objects `v7` and `v8`, no SQL)

The combined integration adds two independent SQLite-backed room classes: `Flip7Room` via `FLIP7_ROOM` in `v7`, and `SixNimmtRoom` via `SIXNIMMT_ROOM` in `v8`. Preserve the existing migration history and verify the target has not already used either tag before deploying. Neither game needs a D1 schema change. Verify both games in the public hub and Telegram picker after rollout, including rejoining a room after a network interruption.

Cloudflare does not support a Worker version rollback across Durable Object
class lifecycle changes. Before the first combined production release, identify
the latest known-good Bridge/shared code and how to roll forward with it:
retain all existing and new Durable Object classes, bindings, and migrations,
while restoring known-good shared routes and disabling only the new lobby and
Telegram entry points if recovery is needed. Do not delete a room class or
reuse an applied migration tag. A separately approved migration-only deployment
would provide a same-class rollback target for a later game activation.
Confirm an existing Bridge room survives the code-update window and can
reconnect before calling the release complete.

### Slow Leak (`v9` Durable Object, no SQL)

Slow Leak adds the `SLOWLEAK_ROOM` binding and `SlowLeakRoom` class with an
appended `v9` SQLite class migration, applied by the normal Workers Builds
deployment. It is casual and unrated: there is **no D1 migration**, no secret
or setting to add, and no change to existing tables, ratings or leaderboards.
Verify the target has not already used `v9` before deploying; the rollback
limits above apply to this class too. After rollout, start a shift with three
players, confirm that only the saboteur sees cracked pipes and that a refresh
keeps the seat, and pick Slow Leak from `/newgame` in a group.

### Mahjong (`0017` SQL and `v11` Durable Object)

`0017_mahjong.sql` adds `mahjong_games`, `mahjong_stats` and one index, using
`CREATE … IF NOT EXISTS`; it touches no existing data. Apply it as the separate
controlled D1 step **before** merging. Without it hands still play, but results
wait in each room and retry every minute, and the boards stay empty.
`MAHJONG_ROOM`/`MahjongRoom` uses the appended `v11` SQLite class migration,
applied by Workers Builds. `v10` is skipped: a tag listed before one that is
already deployed never runs, so later classes need `v12` or higher. No secret or
setting is needed. See [Mahjong](mahjong.md#release).

### Tai Di migration (inspect current pending list)

`0012_taidi.sql` creates four Tai Di tables (`taidi_ratings`, `taidi_games`,
`taidi_rating_history`, `taidi_group_stats`) and two indexes, using
`CREATE … IF NOT EXISTS`; it touches no existing data. Like `0011`, apply it
as the separate controlled D1 step after inspecting the remote schema, ledger
and pending list. Until it is applied, Tai Di gameplay still works: results
stay in the room's durable outbox and retry every minute, and the Tai Di
leaderboard and stats APIs return empty data. Do not rely on that fallback in
place of applying the migration.
