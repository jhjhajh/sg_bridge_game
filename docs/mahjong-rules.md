# Singapore Mahjong at funCentral

This is a four-seat, points-only house game. At a new table East deals, then turns pass to South, West, North and back to East. The dealer stays on a win or a draw. Otherwise the next seat becomes East. After four changes of dealer, the round wind advances through East, South, West and North.

## Your first hand

Make **four sets and one pair**. A set can be a chi (three consecutive numbers in one suit), a pong (three identical tiles) or a kong (four identical tiles). A kong counts as one set. Thirteen Wonders is the other winning shape. Your hand must also reach the table minimum, normally **one tai**. For a first tai, try a set of dragons, a matching wind set, a seat flower or an animal.

- Each player receives thirteen playable tiles. East draws one extra to start. Draws and replacements happen automatically. The last draw is included in your hand.
- On your turn choose a tile to discard, declare a legal kong or take a win. After chi or pong, discard without drawing.
- **Win outranks kong, then pong, then chi.** Only the next player can chi. For competing wins the first eligible seat to the right of the discarder wins, regardless of network order. A claim is final once sent. Seats with no choice pass automatically.
- You cannot take back a tile identical to your own latest discard until you take another turn. If a discard goes by, you cannot win, pong or kong on another copy until then either. Chi is allowed after skipping another player's discard.
- Call kong with three concealed copies and a discard, or declare four concealed copies after drawing. You may also upgrade an exposed pong after drawing. Another player can **rob an upgrade** to win before it completes. A concealed kong stays face down to everyone else unless its owner wins.
- The 148 tiles comprise four copies each of 27 suited tiles and seven honours, plus eight flowers/seasons and four animals. Bonuses are set aside face up. Their replacements and kong supplements come from the back of the wall, including chains of bonus tiles. The display counts playable tiles only. The final 15 stay untouched. The last playable draw allows a win but no discard. Otherwise the hand is a draw, including when that tile is a bonus.

## How to count tai

Choose a minimum of **1 or 2** and a cap of **5 or 10** at creation. Defaults are 1 and 5. For ambiguous hands the server chooses the highest scoring interpretation. Add the applicable items, then cap once. The result lists the uncapped components.

| Feature | Tai |
| --- | ---: |
| Cat, mouse, rooster, centipede | 1 each |
| Flower or season matching the seat number (East 1 through North 4) | 1 each |
| All four flowers, all four seasons or all four animals | 1 extra per complete group |
| Dragon set, seat wind set or round wind set | 1 each, both winds count when identical |
| Four chi with eligible eyes and wait, no bonus tiles (Ping Hu) | 4 |
| Same shape with any flower, season or animal | 1 instead |
| All pong or kong | 2 |
| One suit with honours / one suit alone / only honours | 2 / 4 / 4 |
| Only terminals (1 or 9) and honours, with both present / only terminals | 2 / 9 |
| Two dragon sets and a dragon pair / all three dragon sets | 3 / 7 total for dragons |
| Three wind sets and a wind pair / all four wind sets | 4 / 12 total for winds |
| Thirteen Wonders (every 1 and 9, every honour and a duplicate of one of these) | 8 |
| Win on a bonus or kong replacement, a natural last draw, or a robbed upgrade | 1 |

For Ping Hu and the one-tai all-chi variant, the eyes (pair) cannot be dragons, the seat wind or the prevailing wind. A win on discard requires a multiple wait. Before the discard, at least one other distinct tile kind must also complete a standard shape without requiring a fifth copy in the player's tiles. This check ignores tai, other hands and tile availability elsewhere. A self-draw may complete a single wait.

### Exchanging points

Start with one point and double it once per counted tai. At three tai that is eight points. On a discard the shooter pays sixteen and the other two opponents pay eight each. On a self-draw all three pay sixteen each. Thirteen Wonders always pays like a self-draw. A draw moves no points. The four changes always sum to zero.

### Choices that vary between tables

There is no universal Singapore house sheet. This table keeps complete hands as the requirement for a win except Thirteen Wonders. There is no seven-pairs award, instant flower win or theft, automatic dragon/wind win, immediate side payment for a kong or bonus pair, fresh-tile liability, extra tai for ordinary self-draw or concealment, or special first-turn award. Concealed kongs cannot be robbed. The last draw ends the hand without a kong. A draw retains the dealer even if a kong was declared. A uniform shuffle replaces dice and cutting the physical wall. These choices also apply in practice.

## Sources for the house rules

The primary reference for priorities, minimum, cap, multiple waits, scoring values and settlement is [Singapore Mahjong Rules](https://www.singaporemahjong.com/rules/). The [Singaporean Mahjong reference sheet](https://www.mahjongpictureguide.com/pdf/Singaporean-Reference.pdf) provides a second interpretation of skipped discards, animal tiles, last draws and optional awards. The [Singapore Polytechnic Graduates’ Guild competition rules](https://www.spgg.org.sg/web/content/114907/) also specify the 15-tile reserve and show how event-specific liability rules differ. The [Singaporean Mahjong scoring guide, pp. 15–16](https://cdn.tabletopia.com/games/singapore-mahjong/rules/singaporean-mahjong-scoring-rules/en#page=15) distinguishes robbing an upgrade from claiming a discard and separates last-tile and replacement awards.
