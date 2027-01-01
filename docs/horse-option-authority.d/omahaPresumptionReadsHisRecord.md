# omahaPresumptionReadsHisRecord: Authority For The Live Switch

**State: OFF** (dark: source default OFF, read `=== true`; registered by migration `20261209005549_horse_option_register_presumption_reads_his_record`; no switch row). **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5 (2026-12-08).** Graded once on commit 57d22e24c0 against bars written and hashed before the grade (`plo-lead16-01BNteGa/stackoff/grade/BARS.md`, sha256 5b77c77462a6a0268f9bed33f86c53b131f8abb0f507802ae1a08e6dbe78f87f): every bar that could be measured passed, but the bars on people with 300 or fewer hands (B3) had too few changed decisions to judge, and the audited Replay row (B7) was not run. Built by PLO lead-16 worker stackoff (session 01BNteGa).

## The Owner's Orders It Rests On (verbatim)

- 2026-12-08 6:29 PM CST: players keep coming in and destroying the PLO games and something is wrong.
- 2026-12-08 6:33 PM CST: "WHY ARE THEY USING BLANKET RULES, INSTEAD OF USING REAL TIME DATA ON THE PLAYER?!" For this lane this ruling supersedes the 2026-10-27 directive "tag them all aggressive" (the presumption in `presumedAggressorRead`).

## What It Does

PLO4/PLO5 cash (tables and Lightning), flop, turn and river; never preflop, a tournament or PLO6. Where `presumedAggressorRead` would supply a maniac raise read to an opponent (`plo_opponent_presumed_aggressive`), the presumption's own claim, "he raises at least MANIAC_MIN_RAISE_WIDTH (0.35) of hands preflop", is tested at its posterior probability on his own evidence:

- evidence: his lifetime `pf.pfr` count in this game from the decision's HUD packet (every table size; the packet production already attaches while `omahaOpponentLifetimeHud` is on), or the worker's decayed pfr / hands summed over every table size of this game and mode; the larger of the two, never added;
- prior: people's per-player lifetime preflop raise rate, each player counted once (opponent_hud_profiles 2026-12-08, people with 20+ opportunities: PLO4 mean 0.239 sd 0.160 over 52 players, PLO5 0.268 sd 0.197 over 32), as a Beta prior by method of moments; not the pooled hand rate (PLO5 0.538, dominated by one very frequent player);
- kept when P(pfr >= 0.35) >= 0.5 (more likely than not; neither side gets the benefit of the doubt), withheld otherwise. A player with no record anywhere is read at the people prior alone (P = 0.31 in PLO5): no presumption.

A player whose own read already engages the maniac width, or disproves the presumption, is untouched. Downstream (aggressiveBettorPressure raise floor and value bar, the wide call-down, the V53 pressure value raise) reads what this leaves: a measured maniac keeps every pressure line. Identity never enters; one formula for every opponent, person or Horse. Module `server/src/engine/HorseOmahaPresumptionMeasured.ts`; site `HorseMind.opponentRead`.

## Why The Earlier Replacements Did Not Hold

- `omahaNeutralUnknown` (owner directive 2026-11-13): removed the presumption for every unknown player without reading any record; failed its evaluation and is off-only (`OPTION_SWITCH_OFF_ONLY`, 2026-11-14).
- `omahaOpponentLifetimeHudDecides` (OPPONENT-HUD-9, 2026-11-21): replaced the whole opponent read with the lifetime record; graded NOT MET on 2026-11-26 (its prior was a 99.5% Horse population, 23 audited strengths broke, decisions over 50 ms). It is off, so the lifetime packet attached to 43,989 decisions on Dec 8 was never read by the presumption.
- `opponentRecordIsOnePerPlayer` (#12717): rebuilt every read on one record; graded NOT MET (removed calls realised about 0 in PLO4 and +9 bb in PLO5 without the most frequent player).
- This option keeps their sound parts (the lifetime packet as evidence, a people prior) and changes only the presumption, testing its own claim.

## Receipts

`omaha_presumption_measured_withheld` (the presumption was withheld), `omaha_presumption_measured_kept` (it stood on his evidence), per hand `omaha_presumption_measured_decided` (HAND_OPTION_RULE_RECEIPTS; before none, after the action of the outermost decision in which it withheld). With the option off none fires.

## Tests

`anOmahaPresumptionReadsHisRecord.law.test.ts` (9): pure verdict (maniac kept, ordinary raiser and no-record withheld, WooWoo-like PLO5 record kept, PLO6 null, sources never added); through `HorseMind.opponentRead` (off presumes an ordinary raiser with a long record; on withholds it, receipted; no record withheld; a simulated maniac at 0.60 over 50 hands keeps a read identical to off; the worker-counter route over table sizes; PLO6 untouched; the decide option is scoped postflop PLO4/PLO5 cash). Removing the withholding branch fails 3 of them (proven 2026-12-08). Cost: `anOmahaPresumptionReadsHisRecordIsFast.law.test.ts` (ratio 1.00 / 0.97, limit 1.5, 6 applicable decisions). Server tsc 0.

## Grade (one build, one grade, commit 57d22e24c0)

Replay: memory-ON real-node replay with the as-of lifetime HUD packet (production writer), the as-of HorseMind memory and the production bet-read learner (lane script `stackoff/grade/grade.mts`, adapted from plo-lead7 l14-seatjoin `rep/rrec.mts`); inputs Nov 13 - Dec 4 people hands and Nov 20 - Dec 4 Horse nodes with a live person (11,469 nodes, 4,038 PLO4/PLO5 postflop), 30 seeds (101-130), live switch rows of 2026-12-08; arms off vs on. 0 errors. Output `stackoff/grade/grade.jsonl`, scored by `stackoff/grade/score.py` (`SCORE.txt`).

| Bar                                                                                                               | Recorded                                                                                                                                                                                                                  | Verdict               |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| B1 flag-off (`scripts/ops/horse-flag-off-check.sh origin/main HEAD --set full`, base 2775e5f121, head cfbaaa4b43) | 0 differences in 34,254 decisions (17,127 states x 2 seeds; action, amount, full decision JSON and receipts)                                                                                                              | PASS                  |
| B2 scope                                                                                                          | 0 changed node-seeds preflop and 0 outside PLO4/PLO5; every changed node carries `omaha_presumption_measured_withheld` (0 changes where it did not fire)                                                                  | PASS                  |
| B3a <=300 hands, facing a raise flop/turn, >= 60% less aggressive (min 20 changed node-seeds)                     | 1 changed node-seed of 690 (1 less aggressive)                                                                                                                                                                            | NOT MET (too few)     |
| B3b <=300 hands, removed continues mean realised <= +1 SE (min 15 nodes)                                          | 2 nodes, -30.24 +/- 22.24 bb                                                                                                                                                                                              | NOT MET (too few)     |
| B3c <=300 hands, shown hindsight newly wrong <= fixed (min 10 judged)                                             | 0 judged (changes are raise/call and bet/check, not fold/continue)                                                                                                                                                        | NOT MET (too few)     |
| B4a measured maniacs (lifetime PFR >= 0.35 over 100+), changed <= 2% of node-seeds                                | 0.75% (469 of 62,640); in those hands the withheld reads were other opponents' (debug: the maniac's own read is evidenced, never presumed)                                                                                | PASS                  |
| B4b 300+ hands: removed continues <= +1 SE, or changed <= 2%                                                      | -19.30 +/- 28.59 bb (n 10); changed 1.15%                                                                                                                                                                                 | PASS                  |
| B4c simulated maniac kept, BlackB-like and no-record withheld                                                     | law test                                                                                                                                                                                                                  | PASS                  |
| B5 Horse-vs-Horse control (plo-health Horse-only job, 400 hands Dec 8, 3,484 nodes, seeds 1/7/42, no HUD packet)  | 0 errors; preflop 0 changed; postflop 135 of 4,899 node-seeds changed (2.76%: 74 less, 61 more aggressive), 218 size-only; withheld at 1,491 of 1,633 postflop nodes (Horses' own raise rates are below the maniac width) | report (no threshold) |
| B6 cost p95 on <= off + 1 ms                                                                                      | p95 4.76 / 4.76 ms, p50 1.03 / 1.03                                                                                                                                                                                       | PASS                  |
| B7 audited Replay row                                                                                             | not run in the grade: the placed audit sets were not found then; they exist (Off Status)                                                                                                                                  | NOT MET               |
| B8 trigger c94452c2 ord 9                                                                                         | off raise / raise / call (V53 pressure value raise); on call / call / call                                                                                                                                                | PASS                  |

What the grade says: with the lifetime packet installed, the option changes 1.20% of PLO4/PLO5 postflop node-seeds against people (1,459 of 121,140): 732 less aggressive and 727 more aggressive, plus 2,499 size-only changes. Against people with 300 or fewer hands of the game, 1.38%. It removes 13 continues in all (mean realised of those recorded continues -20.19 +/- 21.91 bb) and adds 4. The presumption therefore moves few decisions against people once his record is read; the replay cannot tell whether those few are better, and the trigger node is fixed.

## Limits

- The replay's lifetime record starts on Nov 13 (production's starts at each player's first hand), so lifetime counts are smaller than live.
- Preflop is unchanged (`maniac_pressure_preflop` still reads the presumption).
- The 0.5 keep probability and the people prior are stated, not tuned; nothing was tuned after the grade.

## Replay

- Replay: NOT RUN (the placed audited-decision node sets were not found at the grade; corrected 2026-12-25: they exist, see Off Status; the held-out memory-ON replay above is the decision grade)

## Off Status

- Off status: needs a test. Its own bars stand and B3 (people with 300 or fewer hands) blocks it: 1 changed node-seed of 690 in its grade, 20 needed; the hands of 2026-12-19 to 12-25 hold 76 such decisions, about 460 are needed. B7 can be run: the placed audit sets exist (HVH48-A, B and D, and four PLO hand-audit sets of 2026-11-20 to 25). It must be a run with opponent memory on, and the node harness does not carry the lifetime HUD packet this option reads first.
