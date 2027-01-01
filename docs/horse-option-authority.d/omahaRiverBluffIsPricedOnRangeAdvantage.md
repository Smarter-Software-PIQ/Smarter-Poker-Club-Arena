# omahaRiverBluffIsPricedOnRangeAdvantage: Authority For The Live Switch

**State: LIVE ON since audit #210, 2026-11-27T19:13:47Z.** Evidence NOT MET for the current source as of 2026-12-26. After the 2026-11-27 grade, `HorseOmahaRiverOpeningBet.ts`, whose river decision this option bluffs from, changed in seven commits from `51b966e26cb` (2026-11-28) to `d02ac5a7554` (2026-12-08); the option's own module `HorseOmahaOpeningBluff.ts` is unchanged. Live by the lead's ruling of 2026-12-26 (PLO lead-27; no switch change) pending a re-grade on the current source. The grade and the replay rows below describe the code before that change. A plain switch to on is refused for this file (the switch tool's check 11, AUTHORITY_EVIDENCE_NOT_MET, and the database's authority function); a `--rollback` restore that cites the sha256 of an earlier on row is admitted by design (migration 20261201101524), and by the lead's ruling of 2026-12-26 that restore is acceptable for this option: restoring the state the owner's rulings put live is not a new activation.

## Historical grade

**State: LIVE ON since audit #210, 2026-11-27T19:13:47Z.** **Evidence MET (2026-11-27): the league mirror re-run on the current code shows no significant loss on any card (this option heads-up PLO4 -0.41 +/- 1.89, PLO5 +10.38 +/- 3.54, 6-max +0.71 +/- 0.64, +3.26 +/- 0.94; with the other bluffs and the value bet heads-up +8.40 +/- 2.43, +14.86 +/- 3.86, 6-max +4.20 +/- 0.90, +5.41 +/- 1.04), the scored replay after the review fixes is 12 fixed / 0 newly wrong (6 / 1 before; this option reads the opening-bluff range table, refit on people in review t4, not the river range table refit later) and its exploit probes re-run alone show no significant loss (calling station PLO4 +0.44 +/- 0.38, PLO5 -0.02 +/- 0.09; over-folder +1.15 +/- 2.07, +9.17 +/- 3.87; balanced +2.98 +/- 2.01, +8.76 +/- 3.12); the real person's hands (+601 bb over 31 bets) were measured before the fixes and are not re-run.** Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, scopable per game (`horse.omahaGameScope.omahaRiverBluffIsPricedOnRangeAdvantage`). Built 2026-11-26 by PLO-OWNER lead-7 (session 01TLQer8), personally, on Dan's orders of 2026-11-26 (late-street bluffs are "MATH DEPENDANT, AND BLOCKER DEPENDANT, OR HAVE THE RANGE ADVANTAGE"; "the stats need to be used against human players, not horses"). This file does not authorize switching the option on: switches are made only through the shadow stage and the live-switch procedure. The audited-replay counts in this file are no evidence either way: the PLO hand audit that judged them was checked on 2026-12-25 against what the decisions earned, and it can judge none of them. The claim rests on the league cards above.

## What It Does

PLO4/PLO5 cash river, heads-up, nothing to call: the price of omahaRiverBluffIsPricedOnBlockers (`HorseOmahaRiverOpeningBet.ts`, his fold from his own record, then people's population for the line and size, then equilibrium) with the RANGE ADVANTAGE as the second leg instead of blockers: the Horse's measured range for its line beats his on this texture and the hand is in the weakest share of its range that its value carries at the size.

Nothing is keyed on an account, a name or a person/Horse flag; public actions, the Horse's own cards and the known dead cards only. It changes only a final check into a bet, never a raise or a fold (owner rules: a hand that is not nut class never raises the turn or river; draws are never raised out of position). PLO4/PLO5 cash, high only, one board, no bomb pot, heads-up; PLO6, hold'em and tournaments are untouched (`server/src/engine/HorseOmahaOpeningBluff.ts`; law `anOmahaOpeningBluffIsPricedOnPeople.law.test.ts`).

## What Was Measured

Everything in `plo-lead7-01TLQer8/plo-bluffs/` (harness and outputs in that folder). Base = the live switch rows.

- Flag-off check (`scripts/ops/horse-flag-off-check.sh origin/main HEAD --set full`): 0 differences in 28,000 decisions (all four bluff options off).
- Scripted responders, all four bluff options on together, Horses ON minus OFF, bb/100, 2 seats, 100 bb, 16,000 deals, the responder's public answers served as his lifetime record (as live): calling station PLO4 +0.44 +/- 0.38, PLO5 -0.07 +/- 0.16; over-folder PLO4 +10.28 +/- 2.46, PLO5 +14.18 +/- 3.82. Without the record (the worst case: a station nobody has answers for) the station costs PLO4 -13.1 +/- 1.6, PLO5 -17.7 +/- 2.9: the record is what protects it, and it is live.
- League mirror (Horses ON against OFF, 12,000 hands): PLO4 +6.17 +/- 2.57, PLO5 +13.15 +/- 3.54 (before the review fixes; re-run on 2026-11-27 below).
- A winning PLO5 regular (a person; 2,898 recorded heads-up and multiway Horse checks of his last 7 days, public action and the deciding Horse's own cards, opponent memory from his public hands): river checks that become bets, scored against his own measured fold rate by line (woowoo/data/missed_bluffs.csv): omahaRiverBluffIsPricedOnBlockers 46 bets, +270 bb (+5.9 +/- 9.4 each); omahaRiverBluffIsPricedOnRangeAdvantage 31 bets, +601 bb (+19.4 +/- 16.2 each); the turn options 0 bets in 1,463 turn checks (the price keeps the check: against people a turn bet of 0.7 pot and more is folded to 39 to 45%, and the checks it saw kept more by checking).

## 2026-11-26 Review Fixes (t3, t4, t5)

An independent review of PR #12127 found three bugs; each is fixed at the root and held by a law (`anOmahaOpeningBluffIsPricedOnPeople.law.test.ts`, items 6 to 8; speed `anOmahaTurnBluffPriceIsFast.law.test.ts`).

- t3 (turn price): the Horse's equity when called and EV(check) were read on the big-draw sampler's own tiers, whose holdings are uniform random hands, so the turn price did not depend on how strong his range was. The sampler now also counts each sampled holding by its strength bin on the board now (the same cut as his range), and the bins are weighted by his measured, card-removed range: e_c(B) = sum p_b kappa_b e_b / sum p_b kappa_b (the bins that continue against the size), e_all = sum p_b e_b. Same draws, same seed; cost 1.03 times the work it replaces.
- t4 (owner order, people only): the range table pooled Horse and person shown hands. Refit (`scripts/ops/omaha-opening-bluff-range-fit.mjs --horses`, `HorseOmahaOpeningBluffRangeTables.json` v2-2026-11-26-people, Nov 19 18:00Z to Nov 26 17:48Z, 201,898 hands read): HIS range (`cells`, hisCell) from PEOPLE's shown hands only; the Horse's OWN range (`heroCells`, heroCell, the range-advantage leg) from the Horses' own shown hands. Decision: the Horse's own range is not a statistic about the opponent (it is what the deciding Horse holds in the role), so it is measured on the Horses that play the role and never prices his fold, his range or his answers. People cells are thin (for example plo4 turn oopcheck chk 21 shown, plo5 turn ip agg 72): each role cell shrinks by 30 pseudo-hands to a random holding (no information), never to Horse play.
- t5 (people fold fit): the fit filed an answer under 'agg' when the bettor made ANY wager on the street before; the engine reads the LAST wager. The fit now uses the engine's rule (`lineOf`, the same as `omahaPeopleFoldLineOf`) and drops answers whose recorded origin is the Horse policy (the pull now carries the origin; over the fit window no turn or river action by a non-Horse account had it, so the Horse-list filter already held). Refit `HorseOmahaPeopleFoldTables.json` v2-2026-11-26-lastwager: 27 answers moved between the agg and vsAgg cells (for example plo5 turn vsAgg c70-110 53 -> 60 answers, fold 0.396 -> 0.417); same 48 cells.
- River law (57 real audited nodes, `HorseOmahaRiverOpeningBet.realHands.law.test.ts`): bets 6, all the audit's bet (4 / 0 before the refit); the scored replay rows below are after the fixes (daily 2 fixed / 0 newly wrong, was 1 / 1; 2026-11-20..24 10 / 0, was 5 / 0).
- Probes re-run after the fixes (same harness, 2 seats, 100 bb, 16,000 deals, seed 11, his public answers as his lifetime record): all four bluff options on together, calling station PLO4 +0.44 +/- 0.38, PLO5 -0.07 +/- 0.16; over-folder PLO4 +10.11 +/- 2.09, PLO5 +9.15 +/- 3.69 bb/100 (before: +0.44 / -0.07; +10.28 / +14.18). With the river bet set (omahaRiverFirstToActBetIsPriced, omahaRiverCheckedToBetIsMeasured, omahaRiverBetFoldIsHisRecord, omahaRiverBetFoldIsPeopleMeasured) also on: station +0.40 +/- 0.39 / -5.03 +/- 1.17 (the PLO5 loss is that set's, unchanged by the fixes), over-folder +13.87 +/- 2.49 / +25.52 +/- 4.62. Logs: plo-bluffs/out/g-p5-\*.log.

## 2026-11-27 League Mirror On The People-Only River Range (lead-7)

Re-run on the PR #12127 branch head f138732911ca (river range v3-2026-11-26-people), whose code for these options and for the live base is unchanged on main at d2fe27cb1310, where #12127 merged (main's later engine changes are inside omahaFacingBetPriorIsPeopleMeasured, off in the base), with `/Volumes/SmarterWork/agent-work/shared-capacity/plo-lead7-01TLQer8/plo-postflop/src/grade.mts mirror`, run from that worktree's server/: duplicate deals, ON seats against OFF seats, swapped every pair, Hybrid cash Horses, 100 bb, 6,000 pairs = 12,000 hands a card, seed 20261126; every world learns each seat's public river fold record from its own hands and installs it as the lifetime provider, as live. Base = the live switch rows (`plo-defence/opts-live.json`). Together = omahaRiverBluffIsPricedOnBlockers + omahaRiverBluffIsPricedOnRangeAdvantage + omahaTurnBluffIsPricedOnBlockers + omahaRiverValueBetInPositionIsPriced. Logs: `plo-lead7-01TLQer8/plo-bluffs-mir/out/g-m-*.log` (heads-up) and `g-m6-*.log` (6-max).

| card (bb/100 ON - OFF)                  | PLO4 heads-up  | PLO5 heads-up   | PLO4 6-max     | PLO5 6-max     |
| --------------------------------------- | -------------- | --------------- | -------------- | -------------- |
| omahaRiverBluffIsPricedOnBlockers       | +2.54 +/- 2.30 | +8.72 +/- 3.50  | +2.99 +/- 0.92 | +3.79 +/- 0.88 |
| omahaRiverValueBetInPositionIsPriced    | -1.92 +/- 1.43 | -1.71 +/- 2.82  | -0.10 +/- 0.38 | -0.79 +/- 0.70 |
| omahaRiverBluffIsPricedOnRangeAdvantage | -0.41 +/- 1.89 | +10.38 +/- 3.54 | +0.71 +/- 0.64 | +3.26 +/- 0.94 |
| together                                | +8.40 +/- 2.43 | +14.86 +/- 3.86 | +4.20 +/- 0.90 | +5.41 +/- 1.04 |

No card is a significant loss: the lowest is omahaRiverValueBetInPositionIsPriced heads-up PLO4, -1.92 +/- 1.43 (1.3 standard errors below zero; the bar is 2).

Exploit probes, this option alone, re-run with the mirror (`plo-lead7-01TLQer8/plo-bluffs/src/grade3.mts probe`, 2 seats, 100 bb, 16,000 deals, seed 11, his public answers as his lifetime record; logs `plo-bluffs-mir/out/g-p-rra-*.log`): calling station PLO4 +0.44 +/- 0.38, PLO5 -0.02 +/- 0.09; over-folder PLO4 +1.15 +/- 2.07, PLO5 +9.17 +/- 3.87; balanced PLO4 +2.98 +/- 2.01, PLO5 +8.76 +/- 3.12 bb/100. No significant loss.

## Prior anchor

- Baseline: equilibrium, the fold a minimum-defence player gives a bet of B into P, B / (P + B); a thin people cell reads it.
- Population weight: the PEOPLE-ONLY measured fold multiplier for the game, street, the Horse's line and the size (`HorseOmahaPeopleFoldTables.json`, fit by `scripts/ops/omaha-people-fold-fit.mjs`: answers by people only, Horse answers never enter, no HUD population rows), each cell shrunk to equilibrium by the street's measured between-player k (27.8 turn, 75.9 river answers).
- Own record: the opponent's own lifetime public answers (OPPONENT-HUD x.foldToBet by size, live through omahaOpponentLifetimeHud) shrunk to the people multiplier by the same k, so his own record dominates as it grows; a player who never folds is priced as one (probe: calling station ON minus OFF +0.4 +/- 0.4 PLO4, -0.1 +/- 0.2 PLO5).
- No unshown cards: the range tables are fitted on hands shown at showdown (mucked = false), his range on people's hands only and the Horse's own range on Horses' hands only (review t4); at decision time the option reads the public table state, the deciding Horse's own cards and the opponent's public record.

## Replay

- Replay: fixed 2; newlyWrong 0; changed 2; unchanged 867; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer 5302af2ab3e; source placed verdict-only; arm RR vs off; replayed 869 of 869
- Replay: fixed 10; newlyWrong 0; changed 12; unchanged 2685; unjudged 2; set PLO-hand-audit-2026-11-20-to-24; scorer 5302af2ab3e; source placed verdict-only; arm RR vs off; replayed 2697 of 2697

## Note 2026-12-21: The Opponent Memory Of This Grade

Written by the PLO lane (lead-24 worker replayaudit24). It changes no verdict line above; the lead rules on verdicts. Record: `docs/horse-root-causes.d/a-grade-did-not-say-which-memory-it-replayed.md`.

- Memory its grade decided from: a memory built from each opponent's own public hands.
- Finding: **NOTHING TO RESTATE**. It changed no decision in the window under any memory: omahaRiverBluffIsPricedOnPeopleFolds acts first (docs/horse-option-preemption.json).
