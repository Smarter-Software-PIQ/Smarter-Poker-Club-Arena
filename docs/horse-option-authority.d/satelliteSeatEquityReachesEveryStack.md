# satelliteSeatEquityReachesEveryStack: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; off-only under the owner preflop range hold, no lift). Registered by migration `20261211001605_horse_option_register_satellite_seat_equity_reaches_every_st`. Built on the tree of `satelliteSeatEquityDecidesExactly` (PR #13088, not yet on main). **Evidence NOT MET**: its one pre-registered grade (2026-12-10, 6:15 PM Chicago, commit `70d275583f0`) passed the primary prize bar (stopped stack-offs of stacks under the seat line gained +0.88 +/- 0.26% of the seat pool each, n 52) and failed two bars: speed (p99 3.32 against 3) and must-gamble stacks (6 of 20 continues of stacks that could not fold into a seat were stopped, bar 10%). This file does not authorize switching the option on.

- Graded-Code: sha256 2e6b1d33d1d8f28ce6d334cf4a188aaef50b65838ed9444e9d959b3cc60b708c; files server/src/engine/HorseLogic.ts, server/src/engine/HorseSatelliteSeatEquity.ts; graded 2026-12-11 on 70d275583f00

Built 2026-12-10 by PLO lead-18 worker trn-bubble (branch `agent/plo-lead18/trn-bubble-satellite-every-stack`) on the owner's order of 2026-12-10 5:14 PM Chicago: Horses must be situationally aware of the bubble, including when it is getting close, and of the actual goal of making the money.

## The Defect It Answers

The seat frame of `satelliteSeatEquityDecidesExactly` prices seat holders only (`satelliteSeatField` returns nothing for a stack whose place is outside the seats). A stack under the seat line that can still reach a seat by folding (its chips above the blind runway outlast enough of the field) kept the chip paths: `payJumpBubbleFactor` returns nothing in a satellite, so the Nash push/fold tables and the all-in call price answer in chips. Measured before this build (lane worker trn-bubble, `job/an_sat.py`, NLH satellites started Nov 30 to Dec 10 12:00Z, the Horse's real cards, all-in equity against the real calling hand, Malmuth-Harville on the flat seat ladder): within 1.2 times the seats, first-in jams of stacks under the line that could fold into a seat lost 0.89 +/- 0.10% of the seat pool each against keeping the stack (n 314) and 0.26 +/- 0.12% even against folding every hand until the seats while paying every blind; stacks that could not fold in gained by jamming.

## What It Does

On, the seat frame runs for every stack near the seats (1.6 players per seat or fewer, or three busts or fewer to go) with entry closed, not only a seat holder: the same verdicts (`satelliteSeatVerdictFacingAllInOnce`, `satelliteSeatVerdictOpenOnce`, the exact heads-up equity first) on the same seat equity (`HorseSatelliteSeatEquity`: Plackett-Luce on the stacks above the blind runway, the award ladder in seats). For a stack under the seat line seat equity may only STOP a stack-off: a call of an all-in or a first-in raise or jam becomes a fold where folding reaches a seat with more seat equity; a call verdict leaves the decision to the paths it always had (the frame never adds a call or a jam). A seat holder is decided exactly as `satelliteSeatEquityDecidesExactly` decides it.

Receipt: `satellite_seat_equity_under_line_seen` (no per-hand rule receipt: an off-only option may not name one).

## Evidence (one grade, bars written and hashed before the replay)

Lane record `plo-lead16-01BNteGa/trn-bubble/`: `BARS.md` (sha256 `d85ec90d2f986b994d05553e4591049f1d47de90ced41ce7458f4db561774b6c`), run `job/sat/runs/grade-70d275583f/`. Held-out slice fixed before the grade: the 10 NLH satellites started after 2026-12-10 12:00Z and completed by 2026-12-11 00:05Z (3,710 hands, Horse-only), never seen by the measurement above. Every Horse preflop decision whose real hole cards are known (shown, or recorded for players who put chips in; no re-deal): 2,893 nodes (668 seat holders near the seats, 189 under the line, 436 near with entry open, 1,600 far, a 15% sample), plus the 323 non-satellite control decisions of `satelliteSeatEquityDecidesExactly`'s grade. Arms off (production switch rows of 2026-12-10), exact, on; seeds 1, 7, 42.

| bar                 | result                                                                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1 flag-off         | repo check (full, base d2ec9cc02af): see the line below; the grade job on the parent tree: off and exact identical on 2,893 of 2,893 nodes. PASS     |
| B2 speed            | under-line and holder nodes, on / exact decide time: median 0.97, p99 3.32 (bar 3); slowest on 16.8 ms against 3 x the slowest exact (50.5 ms). FAIL |
| B3 prize (primary)  | under-line stops: n 52, +0.88 +/- 0.26% of the seat pool each against keeping the stack (mean - 2 SE = +0.37). PASS                                  |
| B4 robust           | the same stops against folding until the seats paying every blind: +0.20 +/- 0.32 (n 49). PASS                                                       |
| B5 must-gamble kept | continues of stacks that could not fold into a seat: 6 of 20 stopped (bar 10%). FAIL                                                                 |
| B6 holders          | 0 of 668 differ from `satelliteSeatEquityDecidesExactly`. PASS                                                                                       |
| B7 chip stages      | 0 of 2,036 far or entry-open nodes changed; 0 of 323 control decisions. PASS                                                                         |
| B8 never adds       | 0 calls or jams added. PASS                                                                                                                          |
| B9 fidelity         | off reproduces 2,648 of 2,893 recorded actions (91.5%). PASS                                                                                         |
| B10 people          | no person in the slice: NOT JUDGEABLE                                                                                                                |
| B12 dominant Horse  | without the most frequent Horse (3 changes): +0.82 +/- 0.26 (n 49). PASS                                                                             |

It changed 70 of 189 under-the-line decisions (all stops; of the 52 graded, 46 jams, 4 calls and 2 raises; 18 not graded because the exact arm did not reproduce the recorded action) and nothing else. Limits: 10 events in one afternoon and evening, Horse-vs-Horse; the "could not fold into a seat" split of B5 is the grader's estimate (expected forced bets until the seats against the stack), not the engine's runway; a non-all-in raise is valued by its realized end stacks.

## Prior anchor

- Baseline: seat equity (Plackett-Luce on the stacks above the blind runway, `HorseSatelliteSeatEquity`), the same arithmetic for every stack and every opponent.
- Population weight: none fitted.
- Own record: not read by this price.
- No unshown cards: none read; the grade used only the Horse's recorded cards.

## Replay

- Replay: NOT RUN (no audited decision set holds satellite decisions; the lane replay above is 2,893 recorded satellite decisions with real cards and 323 control decisions)

## Tests

`server/src/engine/aSatelliteSeatEquityReachesEveryStack.law.test.ts`.

## Off Status

- Off status: dead. Its one grade failed the speed bar and the must-gamble bar. It is also under the owner's preflop range hold.
