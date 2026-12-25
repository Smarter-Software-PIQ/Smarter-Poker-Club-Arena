# omahaRiverBluffIsPricedOnBlockers: Authority For The Live Switch

**State: LIVE ON since audit #204, 2026-11-27T10:30:49Z.** **Evidence MET (2026-11-27, river range refit on people only): the league mirror re-run on the people-only range shows no loss on any card (this option heads-up PLO4 +2.54 +/- 2.30, PLO5 +8.72 +/- 3.50, 6-max +2.99 +/- 0.92, +3.79 +/- 0.88; with the other bluffs and the value bet heads-up +8.40 +/- 2.43, +14.86 +/- 3.86, 6-max +4.20 +/- 0.90, +5.41 +/- 1.04), the audited replay bar passes in both audits on the people-only range (33 fixed / 6 newly wrong: daily 6 / 2, 2026-11-20..24 27 / 4) and no exploit probe re-run on it is a significant loss (calling station PLO4 +0.41 +/- 0.38, PLO5 -0.12 +/- 0.11; over-folder +8.04 +/- 2.20, +14.60 +/- 3.90; balanced +10.08 +/- 2.37, +8.05 +/- 3.64).** This file does not authorize switching the option on: switches are made only by the lead through the delivery path.

Built 2026-11-26 by PLO-OWNER lead-7 lane plo-postflop (session 01TLQer8) for the audit finding that Horse river bets take the pot 61-68% of the time against people while the Horses rarely bluff the river (daily audit 2026-11-25T230000Z Tier B first-to-act nodes: river under-bluff, in and out of position). The option is registered, default off (read `=== true`), switchable live and scopable per game (`horse.omahaGameScope.omahaRiverBluffIsPricedOnBlockers`).

## What It Does

PLO4/PLO5 cash (tables and Lightning), high only, one board, no bomb pot, heads-up river with nothing to call: the opponent checked to the Horse, or the Horse acts first (`server/src/engine/HorseOmahaRiverOpeningBet.ts`). In the wager_rules node, after omahaRiverCheckedToBetIsMeasured and before the river current-nuts floor: a final CHECK with no value bet becomes the best-priced bluff only when BOTH (math) EV(bet) - EV(check) exceeds the binomial error of his fold rate times d EV / d fold, with his fold share read on his range after the Horse's own cards are removed, AND (blockers) that card-removed fold share is above his fold share without them: the Horse's cards remove more of his continuing hands than of his folding hands (nut blockers). EV(check) = showdown share x pot x (1 - rake) (first to act this is an upper bound, so it never favours a bluff); EV(bet B) = f' x pot x (1 - rake) + (1 - f') x (e_c x (pot + 2B) x (1 - rake) - B); a raise is scored as a call the Horse loses. It changes only a check into a bet, never a raise. Receipt `omaha_river_bluff_priced`.

His range: the measured strength histogram of a heads-up river checker (`HorseOmahaRiverOpeningRangeTables.json`, cell `checkfirst` after his check, `ipstart` when the Horse acts first, each split by whether the turn had a wager), fitted by `scripts/ops/omaha-river-opening-range-fit.mjs --horses` from PEOPLE's shown hands only in PLO4/PLO5 cash hand_history Nov 19 18:00Z to Nov 26 17:48Z (hole cards of showdown entries with mucked = false only; no Horse hand; a checker who later folded or mucked counts as a weak hand; each game cell shrunk by 30 pseudo-hands to a random holding). Card removal is exact: the strength bins are cut on the board's holdings, and each bin's weight is moved by the share of its holdings the Horse's cards and the known dead cards leave him. He folds the weakest share of his range.

## 2026-11-26 People Fold And Reachability (lead-7)

His fold for the bluff is now read size by size from his own record, then PEOPLE's measured population for the Horse's line and the size (`HorseOmahaPeopleFold.ts`; answers by people only), then equilibrium, each shrunk to the next by k = 75.9 river answers; the value bet keeps equilibrium moved by his record. The blocker leg is read on every size that clears its margin (the best of those is bet), not only on the best size overall. Before, with the equilibrium prior a pure bluff was worth exactly the check, so the bluff fired once in 254 missed spots of a winning regular. Measured on the current code in `plo-lead7-01TLQer8/plo-bluffs/` (scored replay rows below; probes and mirror with the other bluff options in omahaRiverBluffIsPricedOnRangeAdvantage.md).

## What Was Measured

All offline (no switch row, no database write); scratch folder `plo-lead7-01TLQer8/plo-postflop/` (BUILD.md, every table). Base = the live switch rows of 2026-11-26 05:45Z.

- League mirror (`/Volumes/SmarterWork/agent-work/shared-capacity/plo-lead7-01TLQer8/plo-postflop/src/grade.mts mirror`: duplicate deals, ON seats against OFF seats, swapped every pair, Hybrid cash Horses, 6,000 pairs = 12,000 hands a card, seed 20261126; every world learns each seat's public river fold record from its own hands and installs it as the lifetime provider, as live): see the table below.
- Exploit probes (`/Volumes/SmarterWork/agent-work/shared-capacity/plo-lead7-01TLQer8/plo-postflop/src/grade.mts probe`: seat 0 scripted, every Horse ON against every Horse OFF on the same deals, heads-up 100 bb, 6,000 deals, seed 20261127): caller (calls every postflop bet, never bets), folder (folds every river bet unless beaten by under 10% of holdings), balanced (defends the river to the minimum defence with its strongest hands), trapper (checks every river, raises the pot with near-nuts, calls the top third).
- Audited real decisions (`/Volumes/SmarterWork/agent-work/shared-capacity/plo-lead7-01TLQer8/plo-postflop/src/lead7-node-replay.ts`, a copy of scripts/audited-node-option-replay.ts that also installs an as-of public river fold record from public answers of Nov 17-26; seeds 1,7,42; memory off; the audits' tier-A postflop nodes placed by `/Volumes/SmarterWork/agent-work/shared-capacity/plo-lead7-01TLQer8/plo-postflop/src/build-job.py`): the verdict-only scorer rows under Replay, and the EV of the arm's action against the off arm's on the audits' own pricing (hand-audit-plo lib/grade.mjs, shown cards only).
- Real heads-up river states (Nov 23-26, 14,576 nodes, public snapshot and the deciding Horse's own cards).
- Speed: 1,271 applicable real spots (531 at 200 bb or deeper), decide with both options on p50 2.35 / p95 3.40 / max 4.78 ms; added by the options p95 1.13 / max 1.88 ms; 0 over 50 ms.
- Flag-off: see the PR (scripts/ops/horse-flag-off-check.sh origin/main HEAD --set full).

| card                       | bb/100 ON - OFF                   |
| -------------------------- | --------------------------------- |
| PLO4 heads-up              | +4.87 +/- 1.92                    |
| PLO5 heads-up              | +4.63 +/- 3.21                    |
| PLO4 6-max                 | +2.14 +/- 0.86                    |
| PLO5 6-max                 | +1.49 +/- 0.83                    |
| probe caller PLO4 / PLO5   | +0.12 +/- 0.19 / +0.04 +/- 0.04   |
| probe folder PLO4 / PLO5   | +14.73 +/- 4.55 / +14.46 +/- 6.75 |
| probe balanced PLO4 / PLO5 | +0.75 +/- 4.08 / +5.32 +/- 6.01   |
| probe trapper PLO4 / PLO5  | -3.38 +/- 4.17 / +2.79 +/- 5.65   |

Audited real decisions, EV on the audits' pricing (shown cards only): daily 2026-11-25 5 changed, 3 fixed / 0 newly wrong, +61.4 bb; 2026-11-20..24 23 changed, 18 fixed / 1 newly wrong, +144.6 bb. (Grades are with v2's checking range, shared with omahaRiverValueBetInPositionIsPriced: his own river bet rate moves it.) With no record (equilibrium prior) it bluffs only on a large blocker gain: on 14,576 real heads-up river states replayed without records it made no bluff. Untouched by construction: every call, fold and raise, every street but the river.

## 2026-11-26 Review Fixes (t3, t4, t5)

An independent review of PR #12127 found three bugs; each is fixed at the root and held by a law (`anOmahaOpeningBluffIsPricedOnPeople.law.test.ts`, items 6 to 8; speed `anOmahaTurnBluffPriceIsFast.law.test.ts`).

- t3 (turn price): the Horse's equity when called and EV(check) were read on the big-draw sampler's own tiers, whose holdings are uniform random hands, so the turn price did not depend on how strong his range was. The sampler now also counts each sampled holding by its strength bin on the board now (the same cut as his range), and the bins are weighted by his measured, card-removed range: e_c(B) = sum p_b kappa_b e_b / sum p_b kappa_b (the bins that continue against the size), e_all = sum p_b e_b. Same draws, same seed; cost 1.03 times the work it replaces.
- t4 (owner order, people only): the range table pooled Horse and person shown hands. Refit (`scripts/ops/omaha-opening-bluff-range-fit.mjs --horses`, `HorseOmahaOpeningBluffRangeTables.json` v2-2026-11-26-people, Nov 19 18:00Z to Nov 26 17:48Z, 201,898 hands read): HIS range (`cells`, hisCell) from PEOPLE's shown hands only; the Horse's OWN range (`heroCells`, heroCell, the range-advantage leg) from the Horses' own shown hands. Decision: the Horse's own range is not a statistic about the opponent (it is what the deciding Horse holds in the role), so it is measured on the Horses that play the role and never prices his fold, his range or his answers. People cells are thin (for example plo4 turn oopcheck chk 21 shown, plo5 turn ip agg 72): each role cell shrinks by 30 pseudo-hands to a random holding (no information), never to Horse play.
- t5 (people fold fit): the fit filed an answer under 'agg' when the bettor made ANY wager on the street before; the engine reads the LAST wager. The fit now uses the engine's rule (`lineOf`, the same as `omahaPeopleFoldLineOf`) and drops answers whose recorded origin is the Horse policy (the pull now carries the origin; over the fit window no turn or river action by a non-Horse account had it, so the Horse-list filter already held). Refit `HorseOmahaPeopleFoldTables.json` v2-2026-11-26-lastwager: 27 answers moved between the agg and vsAgg cells (for example plo5 turn vsAgg c70-110 53 -> 60 answers, fold 0.396 -> 0.417); same 48 cells.
- This option reads the people fold table (t5 refit) and not the opening-bluff range table: after the fixes the scored replay is unchanged (rows below, 9 / 4 and 29 / 7) and the 57-node river law is unchanged (29 bets: 27 the audit's bet, 2 newly wrong; without his record 25: 23 / 2). Its own river range table (`HorseOmahaRiverOpeningRangeTables.json`) was still the pooled fit at this point: refit on people only in the next section.
- Probes re-run after the fixes (same harness, 2 seats, 100 bb, 16,000 deals, seed 11, his public answers as his lifetime record): all four bluff options on together, calling station PLO4 +0.44 +/- 0.38, PLO5 -0.07 +/- 0.16; over-folder PLO4 +10.11 +/- 2.09, PLO5 +9.15 +/- 3.69 bb/100 (before: +0.44 / -0.07; +10.28 / +14.18). With the river bet set (omahaRiverFirstToActBetIsPriced, omahaRiverCheckedToBetIsMeasured, omahaRiverBetFoldIsHisRecord, omahaRiverBetFoldIsPeopleMeasured) also on: station +0.40 +/- 0.39 / -5.03 +/- 1.17 (the PLO5 loss is that set's, unchanged by the fixes), over-folder +13.87 +/- 2.49 / +25.52 +/- 4.62. Logs: plo-bluffs/out/g-p5-\*.log.

## 2026-11-26 River Range On People Only (lead-7)

Owner order 2026-11-26 12:21 PM Chicago: every statistic about an opponent is measured on people only. `HorseOmahaRiverOpeningRangeTables.json` (his river range and his river betting rate, read by this option and by omahaRiverValueBetInPositionIsPriced) pooled Horse and person shown hands. `scripts/ops/omaha-river-opening-range-fit.mjs` now takes `--horses` (profiles.is_horse, read-only) and keeps two families, never pooled: `cells` and `rates` from people's shown hands and people's own river actions only, each game cell shrunk by 30 pseudo-hands to a random holding (never to Horse play); `heroCells` from the Horses' own hands, which the engine never reads. Refit v3-2026-11-26-people on the pull of Nov 19 18:00Z to Nov 26 17:48Z (201,898 hands read, 25,526 heads-up rivers). People cells are thin: shown hands plo4 checkfirst 71, ipstart 87, oopstart 84; plo5 303, 197, 357 (the pooled fit had 4,933 / 5,842 / 8,469 and 3,480 / 4,508 / 6,215). People's first-to-act river wager rate is 0.29 (plo4, n 173) and 0.32 (plo5, n 696), against 0.52 and 0.55 pooled. Law: `anOmahaOpeningBluffIsPricedOnPeople.law.test.ts` item 9 (a Horse's shown hand changes no opponent cell or rate; an unshown hand counts only as not shown; the engine reads only `cells`).

Re-graded on the people-only range (scratch `plo-lead7-01TLQer8/river-range/`): the 57-node real-hands river law, 25 bets, 23 the audit's bet, 2 newly wrong (was 29 / 27 / 2); without his record 24 / 22 / 2 (was 25 / 23 / 2); scored replay rows below (was 9 / 4 and 29 / 7). Exploit probes, this option alone (2 seats, 100 bb, 16,000 deals, seed 11): calling station PLO4 +0.41 +/- 0.38, PLO5 -0.12 +/- 0.11; over-folder PLO4 +8.04 +/- 2.20, PLO5 +14.60 +/- 3.90; balanced PLO4 +10.08 +/- 2.37, PLO5 +8.05 +/- 3.64 bb/100. Flag-off: 0 differences in 28,000 (base 71c1a7c8, set full). League mirror: re-run on the people-only range on 2026-11-27 (next section).

## 2026-11-27 League Mirror On The People-Only River Range (lead-7)

Re-run on the PR #12127 branch head f138732911ca (river range v3-2026-11-26-people), whose code for these options and for the live base is unchanged on main at d2fe27cb1310, where #12127 merged (main's later engine changes are inside omahaFacingBetPriorIsPeopleMeasured, off in the base), with `/Volumes/SmarterWork/agent-work/shared-capacity/plo-lead7-01TLQer8/plo-postflop/src/grade.mts mirror`, run from that worktree's server/: duplicate deals, ON seats against OFF seats, swapped every pair, Hybrid cash Horses, 100 bb, 6,000 pairs = 12,000 hands a card, seed 20261126; every world learns each seat's public river fold record from its own hands and installs it as the lifetime provider, as live. Base = the live switch rows (`plo-defence/opts-live.json`). Together = omahaRiverBluffIsPricedOnBlockers + omahaRiverBluffIsPricedOnRangeAdvantage + omahaTurnBluffIsPricedOnBlockers + omahaRiverValueBetInPositionIsPriced. Logs: `plo-lead7-01TLQer8/plo-bluffs-mir/out/g-m-*.log` (heads-up) and `g-m6-*.log` (6-max).

| card (bb/100 ON - OFF)                  | PLO4 heads-up  | PLO5 heads-up   | PLO4 6-max     | PLO5 6-max     |
| --------------------------------------- | -------------- | --------------- | -------------- | -------------- |
| omahaRiverBluffIsPricedOnBlockers       | +2.54 +/- 2.30 | +8.72 +/- 3.50  | +2.99 +/- 0.92 | +3.79 +/- 0.88 |
| omahaRiverValueBetInPositionIsPriced    | -1.92 +/- 1.43 | -1.71 +/- 2.82  | -0.10 +/- 0.38 | -0.79 +/- 0.70 |
| omahaRiverBluffIsPricedOnRangeAdvantage | -0.41 +/- 1.89 | +10.38 +/- 3.54 | +0.71 +/- 0.64 | +3.26 +/- 0.94 |
| together                                | +8.40 +/- 2.43 | +14.86 +/- 3.86 | +4.20 +/- 0.90 | +5.41 +/- 1.04 |

No card is a significant loss: the lowest is omahaRiverValueBetInPositionIsPriced heads-up PLO4, -1.92 +/- 1.43 (1.3 standard errors below zero; the bar is 2).

## Prior anchor

- Baseline: with no record, his fold share against a bet B into a pot P is the equilibrium minimum defence, B / (P + B).
- Own record: his lifetime public river fold record (OPPONENT-HUD `x.foldToBet` small and big, through `HorseMind.omahaStrongHandCheckRecordsOf`) moves it by m = (F + k g) / (E + k g): F his folds, E the folds equilibrium expects on the sizes he faced (1/3 small, 1/2 big), k = 75.9 river answers (the measured between-player prior of HorseOmahaStrongHandCheck), g = 0.4. The record dominates as it grows.
- Population weight: the range SHAPE (which hands a checker holds) is the measured PEOPLE-only table (no Horse hand, each game cell shrunk to a random holding); for the bluff, his fold is people's measured fold for the Horse's line and size (answers by people only, `HorseOmahaPeopleFoldTables.json`), shrunk to equilibrium by k = 75.9 and moved by his record; no Horse answer enters.
- No unshown cards: the table is fitted from shown cards only; the decision reads the public state, the Horse's own cards and the known dead cards.

## Replay

- Replay: fixed 6; newlyWrong 2; changed 8; unchanged 861; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer 5302af2ab3e; source placed verdict-only; arm RBB vs off; replayed 869 of 869
- Replay: fixed 27; newlyWrong 4; changed 33; unchanged 2664; unjudged 2; set PLO-hand-audit-2026-11-20-to-24; scorer 5302af2ab3e; source placed verdict-only; arm RBB vs off; replayed 2697 of 2697
- Note (2026-11-26, river range refit on people only, v3-2026-11-26-people): arm RBB is this option alone, the opponent's public river fold and unopened-wager records as of the decision installed for every arm (seeds 1,7,42); sets are the PLO hand audits' tier-A postflop nodes placed at their node; verdict-only. Before the refit (pooled range): 9 / 4 and 29 / 7.

## Note 2026-12-21: The Opponent Memory Of This Grade

Written by the PLO lane (lead-24 worker replayaudit24). It changes no verdict line above; the lead rules on verdicts. Record: `docs/horse-root-causes.d/a-grade-did-not-say-which-memory-it-replayed.md`.

- Memory its grade decided from: no opponent memory at all (a river fold record of Nov 17 to 26 was installed).
- Read again on seen hands (people cash hands Nov 22 to Dec 21 2026, 173,613 Horse decisions, today's switches, production against production without this option, changes that repeat over 15 seeds): changed decisions 29 with the pooled memory and no lifetime profile (how the lane's guard replays ran until this date), 55 with what a live Horse holds (his own view restarted at every engine boot, the opponents' lifetime profiles, the shown-bet records, the published settings); 24 are the same, 4 disappear, 30 appear, 1 become another action.
- Chips against people per changed decision, from the decision on: +1.9 +/- 6.7 bb (n 2) then, +9.3 +/- 5.2 bb (n 31) now; without the most frequent person none valued then, none valued now; against Horses +4.2 +/- 13.5 bb (n 2) now.
- Against no opponent memory at all (Nov 28 to Dec 21): 20 changes without memory, 39 with what a live Horse holds, 17 the same.
- Finding: **CANNOT TELL (restated for information)**. River decisions with nothing to call do not reproduce live yet (excess +4.6% +/- 0.7, n 1,302).
