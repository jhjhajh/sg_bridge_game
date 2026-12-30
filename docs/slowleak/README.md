# Slow Leak

Slow Leak is an original funCentral game for 3–10 players, in the spirit of classic hidden-traitor games. Its rules text, card mix, names and artwork were made for funCentral, and it is not a copy of any published game.

A dig crew pipes water from the pump down to a hidden spring before the tank runs dry. One to three of them are saboteurs, and only saboteurs can see which pipes are cracked. The game is casual and unrated: no D1 tables, no leaderboard and no bots.

![A shift on a desktop screen: the tank and camp above ground, copper pipes running down to three boarded-up wells, and a hand of five cards](screenshots/shift-desktop.png)

| On a phone | The same shift for a saboteur | Role card |
| --- | --- | --- |
| ![Phone view of a crew member placing a T-pipe](screenshots/shift-phone.png) | ![Phone view of a saboteur, with cracks showing on a pipe and a card](screenshots/saboteur-phone.png) | ![Role card reading You’re a saboteur](screenshots/role-saboteur.png) |

## Rules in short

The full rules are in the game under **How to Play** (`#modal-rules` in `static/slowleak/index.html`). That text is what players are promised, so change it together with the engine.

- **Goal.** The site is a 7×7 grid with the pump at D1 and three wells at A7, D7 and G7. One is the spring and two are dry. The crew win the moment water reaches the spring. The saboteurs win if the tank, which is also the deck, runs out first.
- **Your turn** is one action, then a refill to five cards: lay a pipe, use a tool, or bin one or two cards face down. A pipe must join pipe that already holds water, and every side that touches other pipe must match. Ends may run off the site or up against a well.
- **Cracked pipes.** One pipe in five is cracked. Crew cannot tell, even in their own hand, so a burst is suspicious but never proof.
- **Tools.** A padlock stops a player laying pipe until a key, or binning two cards, breaks it. A rod looks into one unopened well. A wrench fixes a burst pipe for good or takes any pipe out. A badge check shows one player’s role.
- **Talk and point.** What a rod or badge check showed can be told to everyone once, truthfully or not. Anyone can point at one other player at any time, in public.
- **Last lap.** When the last card leaves the tank, everyone gets exactly one more turn.

| Players | Saboteurs | Cards in the tank |
| --- | --- | --- |
| 3 | 1 | 42 |
| 4 | 1 | 36 |
| 5 | 2 | 54 |
| 6 | 2 | 40 |
| 7 | 2 | 37 |
| 8 | 3 | 44 |
| 9 | 3 | 38 |
| 10 | 3 | 36 |

The tank is counted after everyone has been dealt five cards. Badge checks are only in the deck with five or more players, because one would settle a smaller game.

These numbers are `TABLE` in `src/slowleak/engine.ts`. They were tuned with a throwaway simulation of simple bots until its crews won about half their shifts at every size. That is not evidence from real players, so expect to adjust them once people have played.

### Points

- Crew win: 2 for each crew member. Saboteurs win: 3 for each saboteur.
- Each crew member who is pointing at a saboteur when the shift ends: 1, win or lose.
- Points add up over the shifts played in a room. They belong to a player for as long as the room exists, so leaving, being removed or coming back keeps them. They are stored only there, so they go when the room does.
- A shift the host ends early scores nothing.

## Water, cracks and bursts

Whenever the site changes, `settle` in the engine works it out in this order:

1. Water runs from the pump, left, right and down, through every channel it can reach. A crossover and a double bend each hold two separate channels.
2. A cracked pipe behaves like a sound one until the channel holding water touches more than one neighbour it joins (pipe, the pump or a well). Then it bursts. When several would fail at once they go one at a time, in the order the water reaches them, nearest the pump first. A pipe that a nearer burst has cut off neither bursts nor gives itself away.
3. A burst pipe is a dead end: its sides no longer join each other. It counts against whoever laid it.
4. Only then do wells open. A cracked pipe beside a well therefore bursts before the water can get in. A dry well opens for everyone and play goes on; the spring ends the shift.

A repair sends water on, so it can cause the next burst or win the shift.

## What each player is sent

The room is the authority. `gameView` in the engine is the only projection a client ever receives.

- **Crew** get their own role and hand, and whatever their own rod or badge check showed.
- **Saboteurs** also get the names of the other saboteurs and every crack, on the site and in their own hand. They do not know the spring.
- **Watchers** get only what is public. That includes how many saboteurs there are.
- Everything is laid open when the shift ends.

Three details keep the secrets safe and are easy to break:

- Legal squares are sent with each pipe card, so `placements` must never depend on `cracked`.
- Cards are numbered after the shuffle, so an id says nothing about the card.
- The log goes to everyone exactly as it is stored, so an event must never carry a secret.

## Rooms

- Creating a room or taking a seat needs the shared Telegram sign-in. Signed-out visitors can watch with the invite and sign in from the lobby without losing it. Someone who arrives during a shift stays a watcher until they ask for a seat.
- The first player seated is the host, and the first connected player stands in while they are offline. The host starts a shift (three or more players, everyone online), removes players between shifts, and can end a shift early. A removed player can watch but not come back.
- Seats are locked during a shift. A reload keeps the seat. Opening the room in a second tab moves the seat there, and the first tab can take it back.
- Laying, using a tool, binning and skipping carry the `gameId` and `revision` the player was looking at. Pointing and telling are “quiet”: they are saved and sent out without changing the revision, so they never spoil the turn someone is taking.
- Another seated player may skip a stalled turn after 120 seconds, or 30 seconds after the player whose turn it is lost their connection. Those 30 seconds count from the drop, even if it came before their turn, so a refresh is safe.
- Deals use `crypto.getRandomValues`. There is no seed or debug endpoint, not even in development.
- A 30-minute clean-up alarm stays armed for as long as the room exists, and only deletes a room nobody is connected to.

## Code map

| Part | Job |
| --- | --- |
| `src/slowleak/engine.ts` | Pure rules, the deal and `gameView`; no Cloudflare APIs |
| `src/slowleak/room.ts` | `SlowLeakRoom`: seats, turn guard, skipping, points, presence and clean-up |
| `static/slowleak/slowleak.js` | The client: shows the view it was sent and sends intents |
| `static/slowleak/site.js` | Paints pipes, running water, bursts and wells on one canvas |
| `static/slowleak/art.js` | Sprites for the page, and the channel shapes the painter follows |
| `static/slowleak/sheet.js`, `static/slowleak/art/` | Generated by the packer; do not edit by hand |
| `art/slowleak/` | Blender sources and the packer; not deployed |

- **Routes:** `/slowleak/`, `POST /api/slowleak/create`, `/api/slowleak/ws`.
- **Room:** `SLOWLEAK_ROOM` / `SlowLeakRoom`, added by Durable Object migration `v9`. No D1 migration.
- **Telegram:** `/newslowleak` (alias `/newslowleakgame`) and the `/newgame` chooser.

The canvas is only a picture. Each square is a real button on top of it. The painter compares every scene with the last one to decide what to animate, and tells the client how long a burst or an opening well takes to show, so that sounds and messages wait for the water. If the sprite sheet has not loaded, pipes are drawn in plain copper and the game still plays.

`SHAPE` in `art.js` repeats the engine’s pipe shapes. Change both together.

## Accessibility

- Every square has a full spoken description: position, pipe, who laid it, whether it holds water, and which sides it joins. The site is one tab stop. Arrow keys move around it, Enter places a pipe, Enter again or R turns it, and Esc puts the card back.
- Hints, the last move and messages are polite live regions. Dialogs keep the keyboard inside, make the page behind them inert, close on Esc and hand focus back.
- Colour is never the only cue. A crack is drawn as a fracture and named in words, and the hint line says who laid a pipe.
- **Hide role** covers the role, partners, cracks and anything learned, in the spoken names too, so a phone can lie on the table. It stays covered through a reload until the player shows it again.
- With reduced motion the site is one still picture per change and the page has no running animations. Sound is off until switched on.

## Checks

```sh
npm run test:slowleak       # rules and the real room (Vitest, SQLite Durable Object)
npm run test:slowleak:ui    # browser fixtures, then live play on a local Worker (port 4266)
npm run test:pr             # always, before merge
```

[Testing](../testing.md) says what each suite covers. To take a picture on this page again, name its scene:

```sh
PLAYWRIGHT_CHANNEL=chrome node tests/ui/slowleak-capture.cjs docs/slowleak/screenshots shift-desktop
```

Names match in part. Without one the script takes every scene, which is useful for a review but more than this page needs. It shows the real page with positions from the real engine and fixed deals. It is not live play, and Chromium’s phone emulation does not verify Safari, Telegram’s in-app browser or a physical phone.

![Results after a crew win: a geyser banner, each player’s role and points, and the lies that were told](screenshots/results-crew.png)

## Artwork

![Home page with the Slow Leak logo built from copper pipework above a scene of the dig](screenshots/home-desktop.png)

Every picture is an original model, built in code and rendered with [Blender](https://www.blender.org/) 5 (Cycles). You only need Blender, and Python with Pillow, to change the pictures. Running, testing and deploying the game need neither.

| Script in `art/slowleak/` | Renders |
| --- | --- |
| `pipes.py` | Pipes and their shadows, pump, valve wheel, burst, repair plate and the two role emblems |
| `ground.py` | The dig site, the three states of a well and the water tank |
| `tools.py` | Tools, card faces, padlock chains and the pointing glove |
| `crew.py` | The ten portraits, both role cards and both results banners |
| `hero.py` | Logo, home page scene and hub tile |

`common.py` holds the camera, lights and materials they share. One unit is one square of the site and the light comes from the top left. Keep to that, or sprites stop lining up. The glass in a pipe is left empty on purpose: the game draws the water.

The rendered PNGs are not in the repository, and the packer rebuilds the whole sheet from them. So render everything once, into a folder outside the checkout, and after that only what you change:

```sh
export SLOWLEAK_ART_OUT=/path/to/slowleak-renders        # PowerShell: $env:SLOWLEAK_ART_OUT = '...'
for scene in pipes ground tools crew hero; do blender -b -P art/slowleak/$scene.py; done

blender -b -P art/slowleak/tools.py -- tool-wrench --draft   # a quick look at one picture
blender -b -P art/slowleak/tools.py -- tool-wrench           # the final version
python art/slowleak/pack.py "$SLOWLEAK_ART_OUT"
```

- Names match in part, so `-- pipe-tee` renders all four T-pipes with their shadows.
- An NVIDIA card is used when there is one, otherwise the processor. The first run on a card compiles Blender’s kernels and can take several minutes; after that a sprite takes seconds.
- `pack.py --partial` fills gaps with magenta stand-ins. Never commit a sheet made that way.
- The packer writes `sheet.js` and `sheet.webp` as a pair. When pictures change, raise the `?v=` number wherever they are used, or returning players may get the old ones: `index.html`, `slowleak.css`, `art.js` and `slowleak.js`, plus `static/index.html` for the hub tile.
