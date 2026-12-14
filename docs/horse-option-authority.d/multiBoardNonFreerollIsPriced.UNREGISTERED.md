# multiBoardNonFreerollIsPriced: authority for the live switch (unregistered / dark)

**State: OFF in source (read `=== true`), held in `OPTION_SWITCH_REFUSED` (zero SQL migrations, zero switch rows), not yet registered in the SQL option switch (registration rides the switch-list route and rename to `multiBoardNonFreerollIsPriced.md`). Evidence NOT MET.** Rows of `docs/HORSE-DECISION-CHANGE-EVIDENCE.md` met: mechanism, scope, receipts-designed, tests, off-identity, and paired multi-board bomb-pot hard-safety evaluation (`0` illegal / `0` Pot-Limit cap violations / `0` exceptions / `0` single-board diffs / `0` freeroll diffs across `2,400` paired non-freeroll multi-board + `300` single-board + `150` freeroll control spots); real-human production multi-board sample size is below the declared `n >= 20` people-decision activation bar; no live evidence. Real-hand grade 2026-12-11 (lane lead-18, bars 71558f1f; see "Real-Hand Grade 2026-12-11"): Evidence NOT MET.

Criteria declared before code edit or evaluation run: `/Volumes/SmarterWork/agent-work/extreme-capacity/hd-abe2654e/criteria/CRITERIA-MULTIBOARD-NONFREEROLL-PRICED.md` (sha256 `d1b8241343934988b71cd564fde816902746565988b71d37f223c9f5718dac72`, HORSE DECISIONS lane 2026-11-22).

## What it replaces

Three unowned fixed-cliff / hash-coin-flip branches in `server/src/engine/HorseLogic.ts` on multi-board non-freeroll hands (`v86 && multiBoard36 && boardEq36.length >= 2 && lockShare36 < 1 / nBoards36`):

1. `v86_multiboard_dead_half_fold`: fixed blanket fold `potFrac36 >= 0.6 && minBoardEq86 < 0.18 && maxBoardEq86 < 0.88` (which folded profitable calls when average equity across boards exceeded pot odds + risk utility, e.g., 85%/15% = 50% total equity vs a 0.6x pot bet needing 27.3%).
2. `v86_multiboard_or_plo8` facing-bet raise: fixed hash coin flip `!isRiver && !raisedAfterAggr && potFrac36 <= 1.0 && boardEq >= 0.8 && minBoardEq >= 0.32 && v86Hash01 < 0.78` with hash-randomized sizing `0.88 + v86Hash01 * 0.12`.
3. `v86_multiboard_or_plo8` open bet: fixed hash coin flip `!isRiver && barrelPlan !== true && lockShare36 < 1 / nBoards36 && boardEq >= 0.78 && minBoardEq >= 0.32 && v86Hash01 < 0.85` with hash-randomized sizing `0.78 + v86Hash01 * 0.14`.

## How each decision is priced

- Pure deterministic module `server/src/engine/HorseMultiBoardNonFreerollPriced.ts` (zero `fastRandom()` draw, zero `v86Hash01()`, zero opponent hole cards, zero `opponentHud/` import).
- Average multi-board equity: `E_avg = mean(boardEq36)`.
- Risk-adjusted utility with `heroBubbleFactor` (`bf >= 1`): `U(e, pot, wager, bf) = e * (pot + wager) - (1 - e) * bf * wager` (reduces identically to `e * (pot + 2 * wager) - wager` at `bf = 1`).
- **Facing-bet non-freeroll (`v86 && multiBoard36 && boardEq36.length >= 2 && lockShare36 < 1 / nBoards36`):** Applies continuous non-river `deadBoardRealizationPenalty` (`0` strictly on river and `0` when calling all-in; never a hard cliff fold) to compute `EV(call) = U(E_call_realized, P0, effCall, bf)` vs `EV(fold) = 0`, and compares legal candidate raise-TO sizes (`0.75x`, `1.00x (pot + toCall)`, effective max, and max-legal / all-in — strictly respecting `minRaise`, effective stack, Pot-Limit cap `currentBet + pot + toCall`, and `!raisedAfterAggr`) via `EV(raise, r) = F_raise(r) * pot + (1 - F_raise(r)) * U(E_called_raise(r), P0, effWager, bf)` using unclamped top-MDF quantile continuing-range equity and shrunk fold-to-raise priors (`holdemEmpiricalPriors.ts` + `ExploitCounters`). Selects `argmax { EV(fold)=0, EV(call), max_r EV(raise, r) }`.
- **Open / checked-to non-freeroll (`v86 && multiBoard36 && !isRiver && barrelPlan !== true && lockShare36 < 1 / nBoards36`):** Compares legal candidate bet sizes (`0.50`, `0.75`, `1.00`, geometric, max-legal / all-in — strictly bounded by `minBet`, `heroStack`, and Pot-Limit `pot` cap) against check using shrunk fold and `betWhenCheckedTo` priors, unclamped top-MDF quantile calling-range equity tightening, continuous free-card equity erosion across boards (`0` on river), and `heroBubbleFactor`. Bets the highest-EV legal size iff `max EV(bet, b) > EV(check)`; otherwise checks.
- OFF / unset / false, all single-board hands (`!multiBoard36`), and all freeroll hands (`lockShare36 >= 1 / nBoards36`) remain 100% byte-identical to `origin/main` (including exact `fastRandom()` stream).

## Receipts & Tests

- Receipts (`HorseDataLedger.ts`): `v86_multiboard_priced_fold`, `v86_multiboard_priced_call`, `v86_multiboard_priced_raise`, `v86_multiboard_priced_open_bet`, `v86_multiboard_priced_open_check`.
- Dedicated law (`docs/laws.d/server-src-engine-AMultiBoardNonFreerollIsPriced.md`): `server/src/engine/AMultiBoardNonFreerollIsPriced.law.test.ts` (`14/14` passing).
- League refusal (`HorseLeague.ts` `UNMEASURABLE_MATCHUPS`): `multiboard_non_freeroll_is_priced` (`HorseLeague` deals single-board hands only).

## Real-Hand Grade 2026-12-11 (lane lead-18 worker grade3; bars sha256 71558f1fed0310897b5c5b2ec60c86ef8f2f940e6b00e6b2f1fc733f2560fbfb, written and hashed before any data)

One pre-registered grade of the code on origin/main eb1efa4bb9a. This option's module and HorseLogic are unchanged on the main this file is committed to. Lane record: `plo-lead16-01BNteGa/grade3/C-multiboard/` (BARS.md, out/scoreC.json).

- Slice: every Horse postflop decision at a two-board node (publicNode.boardCount >= 2) of PLO hands with a person and a Horse, created 2026-11-13 06:00Z to 2026-12-11 06:00Z. That is 373 hands, all bomb pots, and 4,232 nodes, plus 300 single-board PLO4/PLO5 cash control nodes. Memory was set as of each decision (PLO history from Nov 6, `--betread-hand-asof`, as-of HUD), with the live switch rows and seeds 1, 7 and 42. The registry refuses this unregistered option as an arm, so an uncommitted scratch copy of the replay harness handed `multiBoardNonFreerollIsPriced: true` to the brain. No engine file was touched.
- The option changed 469 of the 4,232 two-board decisions (modal over 3 seeds). By kind: fold -> call 167, raise -> check 133, raise -> raise (size) 68, check -> raise 30, call -> fold 25, raise -> call 17, jam -> call 13, call -> raise 12 and other 4. Priced receipts: open check 1,779, fold 1,182, call 764, open bet 113, raise 39.
- C1 chips per changed decision, from the decision onward (valued when one modal action folds and the live action continued): **-12.21 +/- 8.95 bb (n 37). NOT MET** (bar: mean - 2 SE >= 0). Of these, call -> fold -17.63 +/- 8.27 (n 19) and fold -> call -6.49 +/- 16.39 (n 18). People in the hand -15.10 +/- 12.95 (n 25); Horses only -6.19 +/- 6.49 (n 12). One person is seated at 3,909 of the 4,232 two-board nodes: with him -11.27 +/- 9.45 (n 35), without him -28.56 (n 2, not judgeable). 432 changed decisions are not valued (bet/check, size and the 149 fold -> call changes where the live Horse folded).
- C2 PLO hand-audit packs (HVH48-A and HVH48-B placed nodes, memory off, seeds 1,7,42): HVH48-A 0 changed. HVH48-B 10 changed (its table set holds some bomb pots): 5 fixed and 5 newly wrong (priced call 4/2, priced fold 3/0, priced open check 0/3). Pooled 5 / 5 with 10 judged: MET. The committed scorer refuses an unregistered arm, so these counts come from an uncommitted scratch scoring tree whose only scorer change lets this one option name through. No scorer commit names them, so they are not written as Replay rows.
- C3 value-only bettor sim: NOT JUDGEABLE. SparringLeague deals no two-board hand, so the option cannot act there.
- C4 scope: 0 of 300 single-board control nodes changed. 21 of the 267 two-board nodes where the off arm took the V36 freeroll branch in at least one seed did change (receipts v36_freeroll_bet 13, v36_freeroll_raise 8). NOT MET as pre-registered. The freeroll test (lockShare >= 1/boards) sits on a Monte Carlo board equity, so these nodes are freeroll in some seeds and priced in others.
- C5 speed (replay per decision, median of 3 runs of 301 two-board nodes): p50 on/off 1.00, p99 0.98. MET.
- C6 flag-off identity: holds on main (latest recorded 0 differences of 34,254); not re-run.
- Reported: the five two-board flop folds that turn-gap (lane LOG 2026-12-10) counted as off-price (4 hands, about +83 bb). The option also folds all five, in 3 of 3 seeds (`v86_multiboard_priced_fold`), so it does not recover them.

**Verdict: Evidence NOT MET** (C1 and C4 fail; C3 not judgeable).

## Replay

Machine-read (README.md, "The Replay row").

- Replay: NOT RUN (no committed-scorer row: the scorer refuses an unregistered arm; the 2026-12-11 real-hand grade scored HVH48-A/B in an uncommitted scratch tree, counts in "Real-Hand Grade 2026-12-11"; the 2026-11-22 paired multi-board bomb-pot NLH/PLO4 safety and synthetic EV evaluation is recorded in prose below and in `/Volumes/SmarterWork/agent-work/extreme-capacity/hd-abe2654e/v86-multiboard/REPORT.md`)

### Paired Multi-Board Bomb-Pot Evaluation (seeds `1, 7, 42`, zero hole cards / zero hand IDs)

| Bucket        | Paired Spots | Illegal (OFF / ON) | PL Cap Viol (ON) | Dead-Half Saved | Action-Kind / Sizing Diffs | OFF Receipts (`or_plo8` / `dead_half`) | ON Receipts (`open_bet` / `open_check` / `call` / `raise` / `fold`) | Synthetic EV Delta (ON - OFF, bb)           |
| ------------- | ------------ | ------------------ | ---------------- | --------------- | -------------------------- | -------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------- |
| `nlh_open`    | 600          | 0 / 0              | 0                | 0               | 150 / 287                  | 239 / 0                                | 376 / 124 / 0 / 0 / 0                                               | `+3.520 +/- 0.770 bb` (`+2,112.23 bb`)      |
| `nlh_facing`  | 600          | 0 / 0              | 0                | 14              | 107 / 83                   | 134 / 19                               | 0 / 0 / 188 / 122 / 9                                               | `+7.274 +/- 1.617 bb` (`+4,364.30 bb`)      |
| `plo4_open`   | 600          | 0 / 0              | 0                | 0               | 96 / 269                   | 115 / 0                                | 300 / 129 / 0 / 0 / 0                                               | `+2.899 +/- 0.262 bb` (`+1,739.17 bb`)      |
| `plo4_facing` | 600          | 0 / 0              | 0                | 136             | 240 / 95                   | 86 / 160                               | 0 / 0 / 380 / 190 / 30                                              | `+7.192 +/- 0.657 bb` (`+4,315.16 bb`)      |
| **Pooled**    | **2,400**    | **0 / 0**          | **0**            | **150**         | **593 / 734**              | **574 / 179**                          | **676 / 253 / 568 / 312 / 39**                                      | **`+5.221 +/- 0.483 bb` (`+12,530.86 bb`)** |

Controls across seeds `1, 7, 42`: single-board (`300` paired NLH + PLO4 spots) = `0` decision diffs, `0` `fastRandom()` diffs; freeroll (`150` paired NLH + PLO4 spots) = `0` decision diffs, `0` `fastRandom()` diffs. Verdict: **Hard safety PASS**, strongly positive synthetic paired EV in every bucket, **stays strictly DARK (`OPTION_SWITCH_REFUSED`, `Evidence NOT MET`)** until live/replay real-human multi-board evidence reaches `n >= 20`.
