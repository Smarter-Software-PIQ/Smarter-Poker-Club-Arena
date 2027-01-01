---
group: Hold'em
kind: process
options: []
guards: [aSatelliteSeatEquityDecidesBeforeChips.law.test.ts]
---

### A satellite stack the rule called "locked" was only ahead, with time (gate3 saw it, bbcall3 measured it, 2026-12-28)

- Symptom: with 5 players left for 3 seats and 2,000 of 9,000 chips, a Horse folded two aces to an all-in by the rule "seat locked" (V37, #2739). A typed spot, not a real hand. The prize step's own price put the fold at 20.7% of the pool and the call at 23.5%, and kept the fold as uncertain.
- Why and how: the rule (`satelliteRead`) says "locked" when a stack is near the seats, inside them by place, and has chips for (2 x busts to go + 2) rounds of blinds. It never asks for the chance of a seat, and its words said the seat was certain. The fold of aces was meant when it was written.
- How certain it is: on 264 completed satellites of Dec 4 to 21 (Horses), such a stack that folds to a lone all-in of 12% of its stack or more gets a seat with a median chance of 0.97 by the forward simulator; 0.99 or more in 26% of 1,971 cases, under 0.90 in 12%.
- Is the fold wrong, in seats, on both real hands: mostly not. Going in is worse than folding by 0.061 +/- 0.005 with nobody left to act (672 decisions, all hands). With two aces planted where the rule folds them: worse by 0.024 +/- 0.005 against a raise that is not all in, going all in being the answer priced (269); better by 0.020 +/- 0.004 against an all-in somebody has already called (76); against an all-in over an open, too few to say (15).
- How often: the push/fold chart answers a lone all-in before this rule, so no aces or kings were folded to one (29 of 29 went in). The rule alone decided 20 of 2,821 decisions, 19 of them folds that were better than going in.
- Fix: words only. The comments now say what the rule is: ahead, with time. No code changes and no decision moves. An option for the one hole was not built: at the volume of those days it comes up about once in seven weeks.
- Gap (open): aces against an all-in that already has a caller. The seat price of the satellite all-in options leaves that node out too.
- Gap (open): the larger fault is the other way. Against a lone all-in such stacks went in 554 times and lost 0.031 seats each on average, 0.033 with nobody left to act. The successor option `satelliteAllInCallAndOpenJamArePricedInSeats` (its own booked test) covers 497 of the 554.
- Not measured: a flat call or a smaller raise with aces; players still to act were taken to fold; Horses only.
