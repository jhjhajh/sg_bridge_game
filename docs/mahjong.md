# Singapore Mahjong

Open **Play Mahjong** on the hub, or `/mahjong/`. The [house rules](mahjong-rules.md) cover scoring, passing restrictions, optional settings and differences from other Singapore tables.

## At the table

- **Practise with bots** starts a private, untimed, unranked session with three computer players. You can refresh in the same tab. A session-storage key is required, and the room code alone cannot open it.
- **Create a room** signs you in with the shared Telegram widget if needed. Share the link or four-character code. Three other signed-in friends take seats. The first connected seat hosts and deals once everyone is present. In Telegram, use `/newgame` → Singapore Mahjong, `/newmahjong` or `/newmahjonggame`. Group tables start with the default rules.
- A live invite allows spectating. A viewer sees public discards, melds, bonuses, points and concealed counts. Only a winner's rack is revealed at settlement. The latest tab for an authenticated player takes over that seat. Sign back in from an invitation to reclaim your seat.
- Tap a tile, then **Discard**. Keyboard users can move between tiles with the arrow keys, toggle a selection with Space or Enter and cancel it with Escape. Choose a portrait to enlarge a player's public tiles. **Guide** explains sets and tai and offers reduced motion, higher contrast and optional tile labels. The reserve is included in the illustrated stacks. Their locations are illustrative. The centre counts playable tiles only.
- You have 15 seconds to claim in a live game. A missing reply passes. A normal turn waits for its owner. An offline seat stays reserved. If someone cannot return, the current host can abandon the hand and reset table totals, then remove disconnected seats in the lobby. Completed scores remain recorded. A spectator cannot play, deal or end a hand.

## Implementation and operation

`/api/mahjong/create` accepts JSON with optional `practice`, `minTai` and `cap`. It uses a bearer token for live tables. Only the bot command path can bind a Telegram group. `/api/mahjong/ws` derives the identity from the verified JWT or a private solo capability. Other connections are anonymous spectators. No client supplies the player ID or name. Treat socket URLs, browser traces and practice keys as credentials.

`MahjongRoom` stores the shuffled wall, hands, replies, scores and timers. It sends a separate projection to each socket. The bot uses that same projection. Submissions carry a public revision. Concurrent claimants can reply against one revision until the window closes. Each seat's first valid response locks. The room serializes mutations and commits storage plus the next alarm before broadcasting. The same alarm handles practice opponents, live deadlines, pending result retries and 30-minute empty-room cleanup. There is no production test or debug endpoint.

Only completed four-human hands contribute to net points, including zero-point draws. The board combines all supported settings. `/api/mahjong/leaderboard` reports a global top five and the caller outside it. For bot-created rooms, `/leaderboard` also counts players whose group membership Telegram verifies at settlement. An unavailable membership check excludes that player from group credit. Global credit is independent. A unique hand key guards the D1 batch against duplicates. Missing tables leave boards empty and queue result retries every minute, including after another deal. Rooms with pending results are retained.

## Local verification

Use the [development setup](development.md) and the matching Chromium build for the locked Playwright version. Tests use temporary local databases and dev identities. The live Mahjong tests bind port 4276 and save screenshots under the Playwright output directory. The test-only room subclass lives in the Vitest bundle.

```sh
npm ci --include=dev
npx vitest run tests/mahjong-engine.test.ts tests/mahjong-room.test.ts tests/mahjong-stats.test.ts --maxWorkers=1
npx playwright test tests/ui/mahjong-live.pw.js tests/ui/telegram-live.pw.js
npm run test:pr
```

## Release

Follow [deployment](deployment.md) before merging. The additive D1 migration `0017_mahjong.sql` creates `mahjong_games`, `mahjong_stats` and `idx_mahjong_points` on the existing `DB`. Check the remote ledger, schema and all pending files before the authorized maintainer applies it. Never replay `0006_stats_reset.sql`. The migration is safe to apply before the Worker update. The SQLite Durable Object migration `v11` separately adds `MAHJONG_ROOM` → `MahjongRoom` through Workers Builds. Allow for both Slow Leak (#105) and Ink & Alibi, which originally proposed `v9`. In that order the second game should use `v10` before its first deployment. Preserve every already-deployed migration in order and reconcile the tags before merge. There are no new services, R2 buckets, variables, secrets, bot tokens or BotFather steps.

The old games and ranked data are independent. To withdraw the feature after deployment, revert its entry points, routes and bot choices in a follow-up PR while keeping the DO export, implementation, binding, migration history and additive SQL intact. Drain pending results before considering any later retirement.
