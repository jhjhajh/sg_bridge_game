# Mahjong

Choose **Singapore** or **Hong Kong Old Style** on the home screen before creating a table or practising. A live invitation always loads the host's profile. It stays fixed through reconnects and rematches. Play is for points only.

| Profile | Wall | Minimum and cap | End of wall | Discard win |
| --- | --- | --- | --- | --- |
| Singapore (default) | 148 tiles, 15 reserved | 1 or 2 tai, cap of 5 or 10 | Last draw, no discard | Discarder alone pays for the whole table |
| Hong Kong Old Style | 144 tiles, 14 reserved | 3 faan, cap of 13 | Final discard can win | Discarder alone pays on the half-laak scale |

Hong Kong uses no animals and has its own passing, bonus, dealer rotation and scoring rules. The house guide lists exceptions, including the Singapore Thirteen Wonders payout and instant payouts. There is no Riichi, Taiwanese 16-tile or real-money mode.

Open **Play Mahjong** on the hub, or `/mahjong/`. The [house rules](mahjong-rules.md) cover scoring, passing restrictions, optional settings and differences from other Singapore tables.

## Learn Mahjong

Choose a ruleset, then **Learn Mahjong** to play one guided East hand. Find a suit, choose discards, claim a chi, pong and kong, and see the bonus replacements, win and itemized settlement. Restart or exit at any time. **Skip to practice** and the final practice button deal a fresh, untimed hand with three bots. **Practise with bots** and **Play multiplayer** bypass the lesson.

The read-only `GET /api/mahjong/lesson` takes only the selected rules. It constructs a fixed example using the real engine, then returns East’s views and suggested moves. It cannot read or change a room or write a score. Lesson decisions remain on the device.

## Sound, reminders and leaving

- Sound starts off. Enable **Sound effects and turn reminders** in Guide, or use **Sound** / **Mute** in the lesson. This device remembers the preference when local storage is available. Short Web Audio effects accompany draws, discards, accepted claims, wins and reminders. They need a gesture in the current page. A muted or backgrounded browser may stay silent.
- On your normal turn a visual reminder appears once after 45 seconds. Practice and live turns remain untimed. The lesson has no timer. Live claims still use the existing 15-second clock.
- At 60 seconds another seated player can **Nudge** the connected current player once for that turn. The server checks the seat, revision, elapsed time, recipient connection and shared limit. Reconnecting cannot reset that limit. Only the recipient gets the message, and reminder sounds are at least 30 seconds apart. There are no external notifications or permissions.
- **Exit** disconnects without surrendering your seat. Reopen the room while it is available. **Abandon game** asks first. In the lesson it closes the example. In practice it ends your private room and removes the saved hand. Neither changes ranked scores.
- Turn timestamps and the nudge flag are optional fields in existing room storage. An older active turn starts its reminder clock on the first save after upgrade. No new alarm, binding, schema, third-party service or bot setting is required for these controls.

## Ending a live hand together

Any seated player can choose **Vote to end** on a normal turn. Confirming starts a one-minute ballot and casts the proposer’s Yes. Cancelling the confirmation sends nothing. Everyone keeps playing. The strip above the tiles shows Yes and No totals, the time remaining and your choice. During a timed claim, resolve the claim first. A win or draw immediately closes the ballot and settles normally.

- Three distinct Yes votes out of the four fixed seats return everyone to the lobby and reset table scores. The unfinished hand is unranked. There is no additional penalty. Completed results and pending leaderboard writes stay intact.
- No host override, spectator votes, automatic votes or vote changes. At least three seated players must be connected to propose or vote Yes. An explicit vote still counts after a disconnect. If fewer than three are reachable the table stays open under its usual inactivity policy.
- Two No votes, proposer cancellation or expiry close the ballot without ending play. Only one proposal may start per table every two minutes. A new hand has no inherited votes. **Exit** disconnects just you. It never casts a vote.
- The existing room saves the ballot, expiry, cooldown and a replay-prevention token with its state. Only seated clients receive ballot data, including their own reply and the totals. No extra binding, SQL, DO migration or notification service is needed. Existing rooms initialize the optional fields on their next save. Older clients cannot use the former offline-host shortcut. Refresh to get the vote controls.

## At the table

- **Practise with bots** starts a private, untimed, unranked session with three computer players. You can refresh in the same tab. A session-storage key is required, and the room code alone cannot open it.
- **Play multiplayer** signs you in with the shared Telegram widget if needed. Share the link or four-character code. Three other signed-in friends take seats. The first connected seat hosts and deals once everyone is present. In Telegram, use `/newgame` → Singapore Mahjong, `/newmahjong` or `/newmahjonggame`. These group commands start a Singapore table. Type `/newmahjong hk` for Hong Kong Old Style.
- A live invite allows spectating. A viewer sees public discards, melds, bonuses, points and concealed counts. Only a winner's rack is revealed at settlement. The latest tab for an authenticated player takes over that seat. Sign back in from an invitation to reclaim your seat.
- Tap a tile, then **Discard**. Keyboard users can move between tiles with the arrow keys, toggle a selection with Space or Enter and cancel it with Escape. Choose a portrait to enlarge a player's public tiles. **Guide** explains sets and scoring and offers reduced motion, higher contrast and optional tile labels. The reserve is included in the illustrated stacks. Their locations are illustrative. The centre counts playable tiles only.
- You have 15 seconds to claim in a live game. A missing reply passes. A normal turn waits for its owner. An offline seat stays reserved. After a successful three-player vote the host may remove disconnected seats in the lobby. Completed scores remain recorded. A spectator cannot play, deal or end a hand.

## Implementation and operation

`/api/mahjong/create` accepts JSON with optional `profile` (`sg` by default or `hk`), `practice`, `minTai` and `cap`. Hong Kong fixes the numeric fields at 3 and 13. Other combinations are rejected. The same wire field `tai` carries faan for Hong Kong. Creation uses a bearer token for live tables. Only the bot command path can bind a Telegram group. `/api/mahjong/ws` derives the identity from the verified JWT or a private solo capability. Other connections are anonymous spectators. No client supplies the player ID or name. Treat socket URLs, browser traces and practice keys as credentials.

`MahjongRoom` stores the shuffled wall, hands, replies, scores and timers. It sends a separate projection to each socket. The bot uses that same projection. Submissions carry a public revision. Concurrent claimants can reply against one revision until the window closes. Each seat's first valid response locks. The room serializes mutations and commits storage plus the next alarm before broadcasting. The same alarm handles practice opponents, live deadlines, pending result retries and 30-minute empty-room cleanup. There is no production test or debug endpoint.

Only completed four-human hands contribute to net points, including zero-point draws. The shared board ranks Singapore and Hong Kong separately by rounded rating, then shows net points and the win, draw and game counts. Equal displayed ratings share a rank. Points and then player ID stabilize ordering. A dash indicates no rated decision, below rated players and ordered by points. The Singapore board combines its minimum and cap options. `/api/mahjong/leaderboard?profile=sg` and `/api/mahjong/leaderboard?profile=hk` each report a global top five and the caller outside it. Omitting the profile selects Singapore. For bot-created rooms, `/leaderboard` also counts players whose group membership Telegram verifies at settlement. A membership check that fails or takes over five seconds excludes that player from group credit. The limit keeps a slow Telegram from holding up the claim clock, which shares the room's alarm. Global credit is independent. Only when all four are verified members does the separate group rating change. A partial group can still earn its existing points and game counts. A unique hand key guards the D1 batch against duplicates. Missing tables leave boards empty and queue result retries every minute, including after another deal. Rooms with pending results are retained.


### How to read a rating

Open Leaderboard and choose Mahjong, then Singapore or Hong Kong. The count under each rating is its history version, starting at zero and advancing once per rated hand. Earlier points and draws count toward games only. The main number estimates how consistently you finish ahead of others. Net points show the actual game score. In a first hand of +24, −8, −8, −8, the winner reaches 1,006 and the other three reach 998. Doubling all four scores changes the points but gives the same ratings.

A completed hand is the settlement unit because the host can stop after any hand. Like Tai Di, start at 1,000 and compare each player against the other three using their pre-hand ratings. Higher net points score 1, equal points ½, lower points 0. Expected score against each opponent is `1/(1+10^((opponent−own)/400))`. Add 12 times the average actual minus expected score, keeping fractional precision. The smaller fixed K limits the effect of one lucky draw. This is a house estimate, especially noisy in small or repeated fields, without placement bonuses or collusion detection. Wall exhaustion leaves every rating unchanged.

D1 appends the four next versions per eligible pool in the same batch as points and the unique completion marker. Duplicate markers suppress every write. Conflicting player versions abort the batch and trigger fresh calculations, with durable room retry on persistent failure. Concurrent hands count in commit order. History holds profile, scope, player, version, game ID, points and before/after ratings only. Keep it private.

## Local verification

Use the [development setup](development.md) and the matching Chromium build for the locked Playwright version. Tests use temporary local databases and dev identities. The live Mahjong tests use ports 4276 and 4294 and save screenshots under the Playwright output directory. The first suite uses normal shuffles. For reproducible claims and scoring in both profiles, the second suite supplies known shuffle values only in the local test bundle, driving two real Chromium pages and two authenticated socket clients through legal moves. No test control or fixed shuffle is exposed by the production Worker. A separate Vitest-only room subclass provides explicit race and retry fixtures.

```sh
npm ci --include=dev
npx vitest run tests/mahjong-engine.test.ts tests/mahjong-hk.test.ts tests/mahjong-lesson.test.ts tests/mahjong-room.test.ts tests/mahjong-stats.test.ts tests/mahjong-auth.test.ts --maxWorkers=1
npx playwright test tests/ui/mahjong-live.pw.js tests/ui/mahjong-profiles.pw.js tests/ui/mahjong-lesson.pw.js tests/ui/telegram-live.pw.js
npm run test:pr
```

## Release

Follow [deployment](deployment.md) before merging. The additive D1 migration `0017_mahjong.sql` creates `mahjong_games`, `mahjong_stats` and `idx_mahjong_points` on the existing `DB`. On a database with 0017 recorded, do not replay it. Apply only `0018_mahjong_ratings.sql`, before the Worker update. It adds only `mahjong_rating_history` with unique game/player and player/version keys. Preserve both tables and history on rollback. Old markers and totals have no reconstructed ratings. Check the remote ledger, schema and all pending files before the authorized maintainer applies it. Never replay `0006_stats_reset.sql`. The migration is safe to apply before the Worker update. The SQLite Durable Object migration `v11` separately adds `MAHJONG_ROOM` → `MahjongRoom` through Workers Builds. Slow Leak holds `v9` and `v10` is skipped. Cloudflare applies the tags listed after the last one it deployed, so any class added later, including Ink & Alibi, needs a tag after `v11` and an entry below it. Preserve every already-deployed migration in order. There are no new services, R2 buckets, variables, secrets, bot tokens or BotFather steps.

The old games and ranked data are independent. To withdraw the feature after deployment, revert its entry points, routes and bot choices in a follow-up PR while keeping the DO export, implementation, binding, migration history and additive SQL intact. Drain pending results before considering any later retirement.
