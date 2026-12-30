# funCentral

A multiplayer game hub built with Cloudflare Workers, Durable Objects,
D1 and a vanilla JavaScript frontend.

**Play:** <https://funcentral.vocs.io> ·
**Repository:** <https://github.com/vocsong/funCentral> · Default branch: `master`

## Games

| Game | URL | Play |
| --- | --- | --- |
| Floating Bridge | [/bridge/](https://funcentral.vocs.io/bridge/) | Four-player Singaporean Bridge: bid, call a secret partner and win tricks. Includes bots, spectators, Classic/2.5D views, history and replay. |
| Regicide | [/regicide/](https://funcentral.vocs.io/regicide/) | Cooperative play for 1–4 players: use suit powers to defeat all 12 royals. Includes solo mode, spectators and separate ratings/stats. |
| Tai Di | [/taidi/](https://funcentral.vocs.io/taidi/) | Big Two for 2–4 players: be first to empty your hand, with the 2 as the highest card. Includes spectators and a separate rating/stats. |
| Connect 4 | [/connect4/](https://funcentral.vocs.io/connect4/) | Two-player 1v1: drop discs and be first to connect four in a row. Includes a practice bot, spectators and a separate rating/stats. |
| Omok | `/omok/` | Two-player freestyle five in a row on a 15×15 board. Includes a practice bot, spectators, precise touch placement, keyboard navigation and separate ratings. See [Omok](docs/omok.md). |
| Mahjong | `/mahjong/` | Singapore and Hong Kong Old Style for four, with spectators and private bot practice. See [play and setup](docs/mahjong.md) and [house rules](docs/mahjong-rules.md). |
| 6 nimmt! | `/sixnimmt/` | Casual simultaneous card play for 2–10 players: avoid taking rows and finish with the lowest score. Unrated. |
| Word Agents | `/wordagents/` | Casual team word deduction for 4–12 players: spymasters give one-word clues, operatives mark and reveal, and the assassin loses instantly. Unrated. See [Word Agents](docs/wordagents/README.md). |
| Flip 7 | `/flip7/` | Push your luck for 3–12 players: draw distinct numbers, bank your points, and race to 200. Unrated. |
| Slow Leak | `/slowleak/` | Original hidden-role game for 3–10 players: pipe water to a hidden spring while saboteurs lay cracked pipe nobody else can spot. Unrated. See [Slow Leak](docs/slowleak/README.md). |

Choose a game from the hub, sign in with Telegram, create a room and share its
four-character code or invite link. All games use the same account and saved
sign-in, but their ratings and leaderboards stay separate. Old Bridge invites
such as `/#ABCD` still redirect to `/bridge/#ABCD`.

In Telegram groups, **[@funCentral_bot](https://t.me/funCentral_bot)** shows
an inline **Bridge | Regicide | Tai Di | Connect 4 | Omok | Mahjong | 6 nimmt! | Word Agents | Flip 7 | Slow Leak** choice for `/newgame`; choosing a game creates
a room in that same group. `/newbridge`, `/newregicide`, `/newtaidi` and `/newconnect4` remain typed
shortcuts; Omok adds `/newomok`, 6 nimmt! `/newsixnimmt`, Word Agents `/newwordagents`, Flip 7 `/newflip7`, and Slow Leak `/newslowleak`. Aliases `/newregicidegame`, `/newtaidigame`, `/newconnect4game`, `/newomokgame`, `/newwordagentsgame`, `/newflip7game` and `/newslowleakgame` are also supported. The registered command menu
contains `/newgame`, `/leaderboard` and `/help` (`/start` also shows help).
Mahjong also accepts `/newmahjong`, `/newmahjonggame` and `/newmahjong hk`. Group boards count eligible group members.

### Bridge rules at a glance

- Four players, 52 cards, 13 cards each. Hands with ≤4 points are redealt.
- Points: A=4, K=3, Q=2, J=1, plus one per card beyond four in a suit.
- Bid levels 1–7 with suits ordered ♣ < ♦ < ♥ < ♠ < no trump.
- The winning bidder calls a card to select a secret partner.
- Follow suit when possible; trump beats the led suit. Trump normally cannot
  be led until broken, unless only trump remains.
- Bidder and partner need `bid level + 6` tricks. Play can end before all 13
  tricks once either side has secured the result.

## Local development

Use a current supported Node.js release compatible with the locked tools
(Node.js 20.3 or newer is required by the current Wrangler dependency).

```sh
git clone https://github.com/vocsong/funCentral.git
cd funCentral
npm ci --include=dev
```

Create a local-only `.dev.vars` and initialize **local** D1 using the
[development guide](docs/development.md), then run:

```sh
npm run dev
```

Open the localhost URL printed by Wrangler. The hub is `/`, Bridge is
`/bridge/`, Regicide is `/regicide/`, Tai Di is `/taidi/` and Connect 4 is `/connect4/`. The Telegram widget does not work on
localhost; the documented dev-only login supports every game instead.

Before a PR, run `npm run test:pr` with an available Chromium browser. See
[testing](docs/testing.md) for setup, coverage and reporting requirements.

## Organization

- `src/index.ts` routes shared services and game APIs; room Durable Objects
  own authoritative gameplay and WebSocket connections.
- Bridge's established backend remains in `src/bridge.ts`, `src/game-room.ts`
  and related root modules. Its page is `static/bridge/`; existing client
  scripts and shared styles remain at the `static/` root.
- Regicide lives in `src/regicide/` and `static/regicide/`, with namespaced
  `/api/regicide/*` routes and `regicide_*` database tables.
- Tai Di lives in `src/taidi/` and `static/taidi/`, with namespaced
  `/api/taidi/*` routes and `taidi_*` database tables.
- Connect 4 lives in `src/connect4/` and `static/connect4/`, with namespaced
  `/api/connect4/*` routes and `connect4_*` database tables.
- Omok lives in `src/omok/` and `static/omok/`, with namespaced
  `/api/omok/*` routes and `omok_*` database tables.
- 6 nimmt! lives in `src/sixnimmt/` and `static/sixnimmt/`, with unrated rooms on `/api/sixnimmt/*`.
- Flip 7 lives in `src/flip7/` and `static/flip7/`, with unrated rooms on `/api/flip7/*`.
- Word Agents lives in `src/wordagents/` and `static/wordagents/`, with
  namespaced `/api/wordagents/*` routes. It is unrated and uses no D1 tables.
- Slow Leak lives in `src/slowleak/` and `static/slowleak/`, with unrated rooms
  on `/api/slowleak/*`. Its pictures are rendered from the models in `art/slowleak/`.
- Future games should follow `src/<game>/`, `static/<game>/` and
  `/api/<game>/*`, with their own room class and game-specific statistics.
  No broad reorganization of Bridge is required.

See [architecture and adding a game](docs/architecture.md) for the full map,
shared components and extension checklist. Players receive game-specific
views, not unrestricted state; spectator views are explicit exceptions
(Bridge supports watching a seat or the full board).

## Deployment and documentation

**Do not run `npm run deploy` manually.** Merge a reviewed PR to `master`;
Cloudflare Workers Builds deploys the existing `sgbridgegame` service. The
legacy service/database names are intentional: preserve existing resources,
secrets, data and public URLs. The old `sgbridgegame.vocs.workers.dev`
address stays enabled and forwards pages to `funcentral.vocs.io`. Database
migrations are a separate controlled step; see [deployment](docs/deployment.md).

The [documentation index](docs/README.md) links current guides and historical
design/screenshot evidence. Root Python files and `.env.example` belong to
the archived Telegram-bot implementation, not the current Worker runtime.
