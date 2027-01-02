# January 2, 2027: server deadlines read on the server's clock, and the add-on is one request

**What players saw.** In the 3 Chip Turbo on January 1 a player tapped the add-on and was told the period had closed. The edge log shows why: the page read the event at 11:07:41.9 PM and sent the purchase at 11:07:50.9 PM. The one minute break had closed at 11:07:40.98 PM. A player in a cash game answered Run It Twice twice after the offer had ended and was told "Accept Again" each time.

**Why.**

1. `processAddOn` read the whole event before the purchase. On a slow phone that read cost nine seconds. The offer on the screen already holds the price and the chips, and the money core refuses any other price.
2. The tap was timed on the phone's clock, so the alarm `TournamentAddOnPeopleMissed` could not tell a late tap from a lost one.
3. Auto Add-On and the Run It countdown compared a server instant with the phone's clock. In thirty days seven phones were 5 seconds to 5 minutes ahead. A phone a minute ahead never auto-bought, and a ten second Run It offer read 0 seconds.
4. The tab strip's Time Bank, sit-out and fallback discard deadlines were built from the phone's clock and read on the server's.
5. `respondToRIT` threw the engine's words away, so an ended offer looked like an answer that was lost.

**Change.** The tap sends one request when the page holds the offer. Every instant above uses `serverNow()`. An ended offer closes the panel and says so.

**What it does not change.** The add-on still ends when its break ends. By the log, this player's first request reached the database 0.9 seconds after the end.

**Guards.** `tests/there-is-one-server-clock.law.test.ts` (three more stamp names, six more pins), `tests/unit/tournamentPurchaseLiveness.test.ts`, `tests/unit/GameServerAPI.test.ts`, `tests/unit/aRefusedTableDecisionSaysSo.test.ts`.
