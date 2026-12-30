# funCentral documentation

## Current guides

| Guide | Use it for |
| --- | --- |
| [Project README](../README.md) | Games, public links and getting started |
| [Architecture](architecture.md) | Hub/game/shared-service boundaries, code map, persistence and adding a game |
| [Development](development.md) | Locked dependencies, local-only configuration/login and local database setup |
| [Testing](testing.md) | Required PR runner, focused checks, local ports and honest coverage reporting |
| [Deployment](deployment.md) | Workers Builds releases, existing resources/secrets and safe migration workflow |
| [Bridge rating](bridge-rating.md) | Skill rating plan, shadow trial, evaluation queries and the season-close runbook |
| [Mahjong](mahjong.md) | Play, private practice, signed rooms, scoring, tests and release notes |
| [Omok](omok.md) | Rules, touch/keyboard controls, multiplayer architecture and release requirements |
| [Omok verification](omok-verification.md) | Implementation checks, current screenshots and coverage limits |
| [Omok review](omok-review.md) | Independent shared-path/security review, timing fixes and final validation |
| [Word Agents](wordagents/README.md) | Team word-deduction rules, room authority, UI and release notes |
| [Word Agents screenshots](wordagents/screenshots/QA.md) | Current desktop/phone captures from real local rounds and their limits |
| [Slow Leak](slowleak/README.md) | Hidden-role rules, what each player is sent, room behaviour, canvas client and how the artwork is rendered |
| [Contributor code notes](../CLAUDE.md) / [agent rules](../AGENTS.md) | Repository conventions and GitNexus requirements |

The current application is the multi-game Worker, not the root archived
Python Telegram bot. Current commands come from `package.json` and the
checked-in scripts/config. Preserve Bridge's existing backend paths/API
compatibility while adding games in their own namespaces.

## Feature context and historical evidence

These documents and their screenshots/validation results describe the work
at the time they were written. They are retained rather than rewritten as
new hub/Regicide findings. They are **not current setup instructions or proof
that the present revision passed a check**.

| Material | Context |
| --- | --- |
| [Identity recovery](identity-recovery.md) | Bridge identity/name recovery behavior and the scope of its validation; not a claim that every game uses the same client implementation |
| [Hand layout](hand-layout/README.md) | Desktop hand layout and original screenshot evidence |
| [Hand fan](hand-fan/README.md) | Curved-hand design/input investigation and integration notes |
| [Table view](table-view/README.md) | Optional 2.5D Bridge presentation and captures |
| [Combined UI](combined-ui/README.md) | Hand/selection/table-view integration evidence |
| [Card drag](card-drag/README.md) | Drag interaction work and recorded validation |
| [Chat/input](chat-input/README.md) | Chat/input review and before/after captures |
| [UI polish](ui-polish/README.md) | Table-drag/lobby polish and recorded validation |
| [Regicide UI](regicide-ui/README.md) | Regicide board/forecast/animation revamp with before/after captures and clips |
| [Bridge and hub UI](bridge-ui/README.md) | Hub tiles/hero and Bridge table, contract strip, lobby, bidding and results refresh with before/after captures |
| [Tai Di UI](taidi-ui/README.md) | Tai Di seated table, hand/hint/sort UX, responsive layouts and results revamp with before/after captures and clips |
| [Dated design specs](superpowers/specs/) | Original feature designs, including single-game auth, leaderboards and group integration |
| [Dated implementation plans](superpowers/plans/) | Historical task plans, not a current migration/release checklist |
| [Feature notes](../features/) | Dated feature/change notes and their original context |

Historical documents may refer to Bridge at `/`, former product names,
old port numbers, a single-game Telegram command menu or manual deployment
snippets. In the current app, `/` is the funCentral hub, `/newgame` is an
inline game chooser, and releases use a PR merge to `master` and Workers
Builds. Use the current guides above for commands and resource operations;
never replay historical destructive database/reset instructions.

Root Python source, `requirements.txt`, Docker files, `start_local.sh` and
`.env.example` are archived reference material. Their presence does not add
a Python service to the current Worker deployment.
