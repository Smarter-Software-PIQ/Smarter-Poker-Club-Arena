# holdemTournamentRejamCallReadsPrecomputedRange: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261210083706_horse_option_register_holdem_tournament_rejam_precomputed_ra`. **Evidence NOT MET** for switch-on under the repository's rule (no replay row from `server/scripts/audited-decision-replay.ts`: that scorer has no tournament adapter). Its one pre-registered lane grade (2026-12-10, lane record below) passed every bar: the same decisions as `holdemTournamentRejamCallReadsMeasuredRange` on every replayed node, that option's chip results reproduced exactly, and the speed bar it failed now passes. It has effect only together with a Hold'em tournament raise-defence option; this file does not switch anything on.

Built 2026-12-10 by PLO lead-17 worker nlh-rejam2 (branch `agent/plo-lead17/nlh-rejam2`, build commit `762663ad4d3d`), the successor of `holdemTournamentRejamCallReadsMeasuredRange` (PR #13062), which passed every bar of its grade except the speed bar's maximum clause (one node of 1,176 at 29.6 ms against 25 ms).

## What It Does

The predecessor's decision, unchanged: with `holdemTournamentHeadsUpBigBlindDefenceIsPriced`, `holdemTournamentBlindDefenceIsPriced` or `holdemTournamentCommittedRaiseIsPriced` on, the preflop all-in call facing a jam over a non-all-in open or 3-bet reads the measured re-jam range (`HorseHoldemTournamentRejamRange`: shown re-jams, each player once, by depth, seat and first-raise size; the jammer's own re-raise record past two standard errors), never the solved jam range. See `docs/horse-option-authority.d/holdemTournamentRejamCallReadsMeasuredRange.md` for the range, the fit and the defect it answers.

What differs is cost only:

- The cell ranges are stored once at module load (`server/src/engine/HorseHoldemTournamentRejamRangePrecomputed.ts`), built by `measuredRejamRange` itself, and handed out as a copy per read. A range stretched by the jammer's own record is still built per decision by `measuredRejamRange`.
- The per-hand receipt's option-off look runs no second Monte Carlo. Where the decision's price needed one (an overcall scenario or two ranges in the pot), the look reuses the decision's own priced scenarios with each equity moved by the re-jammer's class-table equity ratio (option-off range over measured range). The decision's price is untouched. On the replay the predecessor ran 7.08 Monte Carlo calls (18,346 iterations) per applicable node against 4.67 (12,579) for the blind-defence option alone.
- Its own receipt names: `holdem_tournament_rejam_precomputed_range_seen`, `_own_record_seen`, `_unmeasured_seen`, and the per-hand `holdem_tournament_rejam_precomputed_call` / `_fold`. On 29 of 1,176 applicable replay nodes the per-hand receipt differs from the predecessor's (the option-off look is the class-table ratio, not a second Monte Carlo); decisions never do.

## Latency Root Cause

The predecessor's slow nodes are not slow nodes: the 29.56 ms node of its grade and the 17.97 ms node of its timing re-run (a different node) re-time at 2-5 ms per decision when replayed alone, five times each; the blind-defence option alone had its own 29.07 ms node and live play a 19.36 ms node in the same run. The replay process's heap takes Mark-Compact pauses of 60-116 ms (`--trace-gc`; the timed call covers three seeds, so 20-39 ms per decision), and with the shared Mac loaded (load 50-270, swap in use) scavenges stretched to 20-188 ms. The option's own deterministic cost was the receipt's second Monte Carlo (decide time 1.24x the blind-defence option on lone pots, 1.39x with a caller behind; `holdemRangeEquity` is about half of decide time). This option removes that cost; it cannot remove the harness's garbage collection, so the maximum stays a wall-clock reading on a shared machine.

## Evidence (one grade, bars hashed before any replay of the option)

Lane record `plo-lead16-01BNteGa/nlh-rejam2/`: `BARS.md` (sha256 `9b44096c...32543ab7`), `LOG.md`, `job/runs/grade-762663ad4d/summary.grade.json`, `job/runs/all-762663ad4d/flagoff.json`. Same nodes, driver (sha256 `73bddc33...`), switch rows, seeds and grader as the predecessor's grade (grader renamed for the receipt names only). Grade part 2026-12-02 00:00 to 2026-12-09 23:30 Chicago, 21,385 recorded Horse decisions, 0 errors.

| bar                              | result                                                                                                                                                                                                                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I0 identity with the predecessor | same 1,176 applicable nodes; 0 action or amount differences on them and on all 21,385 nodes PASS                                                                                                                                                                           |
| R0 flag-off                      | 0 differences on 43,879 nodes in off, blind defence, heads-up, committed raise, all three, short stack against the predecessor's flag-off run (itself 0 against origin/main); this option alone equals live play on all 43,879; repo flag-off check: see the lane LOG PASS |
| R1 scope                         | 241 changes vs the blind-defence option, all preflop re-jam nodes, 0 errors PASS                                                                                                                                                                                           |
| R2 minimum 40                    | 158 PASS                                                                                                                                                                                                                                                                   |
| R3a re-jam nodes vs base         | +0.380 +/- 0.289 bb (n 158), fixed 70 / newly wrong 46 PASS                                                                                                                                                                                                                |
| R3b re-jam nodes vs live         | -0.278 +/- 0.453 (n 84) PASS                                                                                                                                                                                                                                               |
| R4 combined vs live              | +0.517 +/- 0.070 (n 1,093) PASS; people +0.246 +/- 0.222 (n 77, 15 people, top 23%), without the top person +0.059 +/- 0.255 (n 59), a person always calls -0.034 +/- 0.241 PASS                                                                                           |
| R5 simulated re-jammers vs live  | always-wide +0.014 +/- 0.040, premium-only +0.020 +/- 0.022 (n 1,059) PASS                                                                                                                                                                                                 |
| R6 speed, 1,176 applicable nodes | p95 2.96 ms, max 19.05 ms, none over 50; over the base median 1.003, p99 1.70 PASS (the predecessor in the same run: p95 4.13, max 13.13)                                                                                                                                  |
| R7 guard                         | the predecessor's law 12/12; this option's law 7/7; halving one stored weight fails 4 PASS                                                                                                                                                                                 |

What is proven: the predecessor's decisions at lower cost; the max clause passed in this run. What is not proven: that the wall-clock maximum stays under 25 ms on every run of a loaded machine (the predecessor itself measured 13.1 ms in this same run; garbage-collection pauses dominate the tail); the own-record read (2 of 1,176 grade nodes: the jammer's record is present on every node, but the re-raise share lives in a 30-hand half-life window whose opportunities rarely clear two standard errors); prize pressure in chips (chip EV only). Every limit of the predecessor's authority doc stands.

## Heads-Up Re-Grade On This Infrastructure

`holdemTournamentHeadsUpBigBlindDefenceIsPriced` re-graded once with this option on in both arms (bars `BARS-HU.md`, sha256 `f87b3491...`; nlh-decisions' grader and bars unchanged, all 43,879 nodes): still NOT MET (B2: the big blind's fold share under 12bb moves 82.9% to 82.6%; B3: +0.153 +/- 0.305, n 170). Its re-raise nodes go from -0.567 +/- 0.259 (n 239) to +0.151 +/- 0.322 (n 160).

## Replay

- Replay: NOT RUN (the committed audited-decision scorer has no tournament adapter; the option's grade is the lane real-hand replay above)

- Graded-Code: sha256 83d990856a230ab261b5f89cbc35b6c874e97c2f328d1017ec5d9b26ca0d046a; files server/src/engine/HorseHoldemTournamentRejamRangePrecomputed.ts, server/src/engine/HorseHoldemTournamentRejamRange.ts, server/src/engine/HorseHoldemTournamentRejamRange.data.ts; graded 2026-12-10 on 762663ad4d3d

## Tests

`server/src/engine/aHoldemTournamentRejamCallReadsThePrecomputedRange.law.test.ts` (table identity on every cell and scale, decision identity with the predecessor through `HorseLogic.decide`, off is off, receipts, cost) and the predecessor's `aHoldemTournamentRejamCallReadsTheMeasuredRange.law.test.ts`.
