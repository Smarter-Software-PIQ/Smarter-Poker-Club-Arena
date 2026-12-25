# Re-judging with the opener's answer to an all-in read by price and position: result

> **Status, recorded 2026-12-18 (lead-20 ruling of 2026-12-13): the reading "11 of 11 RobustlyPriced nodes clear" is WITHDRAWN.** An independent rebuild found 8 cleared, 3 depending and 0 not cleared on today's opponents (restricted view; 3 of 11 in the full view), and 2 cleared, 3 depending and 6 not cleared on the opponents who played the HVH48-E hands, before 2026-11-22. The table below is correct for its own window, which lies entirely after that date. No supersession follows from it. See `docs/audits/2026-12-18-closed-unmerged-horse-builds.md`, section 5. The text below is unchanged.

2026-12-11, PLO lead-19 worker bd3 (lane folder `plo-lead16-01BNteGa/bd3/rejudge/`). Plan: `PLAN.txt` in this folder (the lane file `PLAN.md`, byte for byte; a `.txt` so no formatter rewrites it), sha256
`86dc343bbf272deb2780475363ab5c886fb33f7d820ab618a6f491900771e893`, written and hashed before any node was judged with the
corrected cell. One judging run per set. Nothing here changes a law, the scorer, an authority row or a switch.

## What was wrong

HVH-TRN2's method prices the hero's all-in from the opener's measured answer, read from a cell keyed on role, players
behind, and the depth bucket of the opener's own effective stack. It does not read what the all-in costs him. Measured on
public actions with each player counted once (2026-11-20 to 12-09 Chicago, 28,901 first-in openers answering one all-in
re-raise, three or more dealt), a Horse opener's fold share runs from 0-7% at a price under 0.32 to 80-94% at 0.44 and
over, and at one price differs by position (0.36-0.38: four or more behind 18%, three behind 45%, the button 64%). The
pooled cell gives a 9 big blind jam and a 25 big blind jam into the same deep opener the same fold share.

## The one change

When the hero's all-in is priced and the responder is the first-in, non-all-in opener with nobody else in, his fold share
is read from a table keyed on (Horse or person, his players behind when he opened: 1, 2, 3, 4+, the price the all-in lays
him in ten buckets), with the audit's own per-player mean, refusal thresholds (8 players, 30%), own-record rule and
fallback (position dropped, then the audit's original cell). Everything else is the audit's frozen method and data. Two
tables, so that no judged node is inside its own measurement: Table E (2026-11-20 to 12-09; 28,901 events; sha256
`51d987d0...`) for the HVH48-E nodes of 2026-11-18/19, Table T (2026-11-20 to 11-30 plus 2026-12-10 to 12-11 noon; 7,888
events; sha256 `7b654e6e...`) for the HVH-TRN2 nodes of 2026-12-01 to 09. Tools: `tools/mkcell.py`, `tools/pjudge.py`
(the auditor's `judge.py` run unchanged with that one lookup replaced), `tools/reportE.py`, `tools/reportT.py`.

## Pipeline checks (unpatched, before judging): both pass

- The whole HVH-TRN2 selection re-judged with the tools unchanged: 7,657 of 7,657 rows equal the frozen pack; the node
  files are byte-identical (sha256 `84b64ccf...` full, `b47ee8ff...` restricted).
- The 66 HVH48-E scored nodes re-exported and judged unpatched: 66 of 66 equal evidence2's record (verdict and prices).

## Job A: RobustlyPriced's 11 HVH48-E newly-wrong nodes (Table E, judged once)

| view                                                 | pooled cell (evidence2)    | corrected cell               |
| ---------------------------------------------------- | -------------------------- | ---------------------------- |
| restricted (fold / call / all in), the pass rule     | 9 cleared / 2 confirmed    | **11 cleared / 0 confirmed** |
| full (all actions), reported                         | 3 cleared / 8 confirmed    | 3 cleared / 8 confirmed      |
| option against the recorded action, beyond tolerance | 0 worse, 7 equal, 4 better | 0 worse, 5 equal, 6 better   |

By the pre-registered primary rule the 11 are CLEARED. The two nodes evidence2 left uncleared (`f0d45a99`, `f4c3a8fc`):
the pooled cell gave the opener a fold share of 0.669 and 0.513; at the prices those jams lay him (0.333 and 0.30, four or
more behind) the corrected cell gives 0.008 and 0.000, and the all-in goes from +1.83 and +1.82 big blinds to -1.50 and
-0.47, below the option's call (+0.35 and +0.64). The full view does not move: on 8 of the 11 its best action is a
non-all-in 3-bet priced on a fold share that reads a size bucket but not the price or the position, which this plan did
not correct (stated in the plan). RobustlyPriced's 3 fixed nodes: restricted 2 of 3 cleared before, 3 of 3 after.

| node                     | change         | call  | all in, pooled cell | all in, corrected | fold share pooled -> corrected (price, players behind) | restricted view, pooled -> corrected |
| ------------------------ | -------------- | ----- | ------------------- | ----------------- | ------------------------------------------------------ | ------------------------------------ |
| `0c095001` (newly wrong) | call -> all in | +1.81 | +2.08               | +2.97             | 0.669 -> 0.889 (0.427, 1)                              | cleared -> cleared                   |
| `f0d45a99` (newly wrong) | fold -> call   | +0.35 | +1.83               | -1.50             | 0.669 -> 0.007 (0.333, 4+)                             | confirmed -> cleared                 |
| `6f801d7f` (newly wrong) | fold -> all in | -0.13 | +4.39               | +4.39             | a person opened: original cell kept                    | cleared -> cleared                   |
| `323b227e` (newly wrong) | fold -> all in | +0.18 | +5.13               | +5.13             | a person opened: original cell kept                    | cleared -> cleared                   |
| `67eea4ad` (newly wrong) | fold -> call   | +0.48 | +0.71               | -0.53             | 0.414 -> 0.035 (0.358, 4+)                             | cleared -> cleared                   |
| `f4c3a8fc` (newly wrong) | fold -> call   | +0.64 | +1.82               | -0.47             | 0.513 -> 0.000 (0.300, 4+)                             | confirmed -> cleared                 |
| `1a4d26c3` (fixed)       | fold -> call   | +0.47 | +1.64               | +0.18             | 0.414 -> 0.002 (0.088, 4+)                             | confirmed -> cleared                 |
| `6f17ef6c` (newly wrong) | fold -> all in | +0.29 | +0.43               | +0.74             | 0.513 -> 0.622 (0.401, 4+)                             | cleared -> cleared                   |
| `9e60d0f8` (newly wrong) | fold -> call   | +0.53 | -0.06               | -0.68             | 0.127 -> 0.002 (0.262, 4+)                             | cleared -> cleared                   |
| `a051d15b` (fixed)       | fold -> call   | +1.30 | +1.68               | +1.34             | 0.127 -> 0.002 (0.162, 4+)                             | cleared -> cleared                   |
| `7bb5d5ba` (newly wrong) | fold -> call   | +0.45 | +0.10               | +0.09             | 0.414 -> 0.410 (0.382, 4+)                             | cleared -> cleared                   |
| `2f071ef7` (newly wrong) | call -> all in | +0.99 | +1.03               | +1.01             | 0.414 -> 0.410 (0.382, 4+)                             | cleared -> cleared                   |
| `b0c8cccc` (newly wrong) | fold -> call   | +0.42 | +0.83               | -1.09             | 0.414 -> 0.000 (0.316, 4+)                             | cleared -> cleared                   |
| `cbcd9aae` (fixed)       | fold -> call   | +1.78 | +2.21               | +2.08             | 0.127 -> 0.002 (0.190, 4+)                             | cleared -> cleared                   |

Prices in big blinds relative to folding. Two nodes have a person as the opener: people cells refuse (32 events) and the
audit's original cell is kept, as the plan says.

## Job B: the method is not lenient (both pre-registered tests pass)

- B1, BlindDefenceIsPriced's 59 HVH48-E newly-wrong nodes (52 judged): restricted view cleared 37 of 52 with the pooled
  cell, **31 of 52 (59.6%)** with the corrected one (the limit was under 90%); option worse than the recorded action 13
  before, 16 after; of the 11 call -> fold changes (the class the lane's real-hand record shows losing) 8 are judged worse
  before and 8 after (the limit was at least 8). The corrected cell confirms more of the control, not fewer.
- B2, the whole HVH-TRN2 judged set (Table T), restricted view: MISTAKE share 22.7% before (929 of 4,090), **32.2%**
  after (1,316 of 4,090): 1.42 times the original (the limit was at least 0.85 times). 466 CORRECT verdicts become
  MISTAKE, 79 MISTAKE become CORRECT.

## Job C: how much of the audit sets moves

HVH-TRN2, corrected cell against the frozen pack:

|                                         | full view                               | restricted view                                                |
| --------------------------------------- | --------------------------------------- | -------------------------------------------------------------- |
| judged                                  | 5,000                                   | 4,090                                                          |
| verdicts that flip                      | 108 (2.2%): 54 each way                 | **545 (13.3%)**: 466 CORRECT -> MISTAKE, 79 MISTAKE -> CORRECT |
| all-in price moved by more than 0.01 bb | 2,464 rows (up 1,602, down 862)         | 2,125 rows (up 1,435, down 690)                                |
| size of the move                        | median 1.50 bb, 90th percentile 7.18 bb | median 1.59 bb, 90th percentile 7.46 bb                        |

Restricted-view flips by stratum: blinds facing a raise at 25 bb or less 253 of 963; facing a raise at 25-40 bb 192 of
503; facing a raise deeper 60 of 501; non-blind facing a raise at 25 bb or less 40 of 445; facing a jam 0 of 888; first in
0 of 790. By recorded action: fold 338 of 2,214, call 187 of 881, all in 20 of 995. Of the 466 new MISTAKEs, 452 are
decisions where the all-in is now the better action (late openers and jams that lay a price of 0.40 and more fold far
more than the pooled cell says). By table: nine-or-fewer-handed with four or more dealt 319 of 3,071; three-handed 112 of
578; heads-up 114 of 441.

What each option's HVH-TRN2 row WOULD read against the corrected node files (the committed scorer, unchanged, on the
replays already recorded; NOT authority rows, written into no authority doc):

| option                                                                | restricted, frozen pack | restricted, corrected cell | full, frozen | full, corrected |
| --------------------------------------------------------------------- | ----------------------- | -------------------------- | ------------ | --------------- |
| holdemTournamentBlindDefenceIsRobustlyPriced                          | 211 / 52                | 225 / 44                   | 211 / 10     | 225 / 9         |
| holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds                | 200 / 52                | 218 / 44                   | 200 / 10     | 218 / 9         |
| holdemTournamentBlindDefenceIsPriced                                  | 206 / 92                | 221 / 70                   | 211 / 48     | 226 / 45        |
| holdemTournamentRejamCallReadsPrecomputedRange (against BlindDefence) | 1 / 7                   | 1 / 7                      | 1 / 7        | 1 / 7           |
| satelliteSeatEquityDecidesExactly                                     | 9 / 14                  | 9 / 14                     | 10 / 21      | 10 / 21         |
| holdemTournamentShortHandedBlindsReadTheOpener                        | 23 / 52                 | **39 / 23**                | 23 / 21      | 39 / 22         |

(fixed / newly wrong.) One option's gate reading changes sign (ShortHanded: fails on the frozen pack, would pass on the
corrected one); none goes from pass to fail.

HVH48-E: its own verdicts come from a different audit (fold and call only, a flat 0.72 realisation, no response cell), so a
flip "under the corrected cell" exists only for nodes re-judged with the HVH-TRN2 method: the 66 scored nodes above. Of
those, the all-in price moved on 60; the restricted reading of an option's action changed on 2 of RobustlyPriced's 11 and
on 6 of BlindDefence's 52 (37 cleared before, 31 after).

## Limits

- The corrected cell changes only the answer to an ALL-IN. The answer to a non-all-in raise still reads a coarse size
  bucket and neither price nor position; the full view is therefore still priced on the uncorrected kind of cell.
- The table is measured at tables of three or more. Heads-up nodes (441 judged, 114 flips, every one CORRECT -> MISTAKE)
  read the small-blind-opener row of that table; a heads-up opener may answer differently. Without the heads-up nodes the
  restricted view flips 431 of 3,649 (11.8%).
- People: 32 of the 28,901 events have a person as the opener, so every people cell refuses and the audit's original cell
  answers (110 of the 3,774 HVH-TRN2 lookups the cell touched).
- The last price bucket is open-ended (0.44 and over); deep jams all read it.
- Table T is smaller than Table E (7,888 events against 28,901); its position rows at cheap prices hold 10 to 60 players.
- No realised-chip evidence is added here; bd3's held-out grade (PR #13207) checked the same fold table against 932 real
  jams of 2026-12-10/11 (four or more behind, price under 0.34: 0 folds in 116; the table says 0.3%).
