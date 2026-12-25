# holdemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261214035800_horse_option_register_holdem_all_in_prize_players` (registers only, no switch row). **Evidence NOT MET**: graded once (2026-12-17 7:45 AM Chicago, window 1 = events started 2026-12-14 00:00 to 2026-12-15 00:00 Chicago, 13 events all completed, 909 candidate changes, graded tree 56ce4a48d470 on base aa14e1ae8b36) and it fails bars B1a and B16. B1a failed because the grade job's own flag-off scratch folder did not exist (the tool refused, exit 2; no comparison ran); a separate run of the same flag-off check on the graded head against its base found 0 differences of 34,254 decisions. B16 failed on the bar's own checker, which is wrong: the option's pairwise factor equals a third independent exact Malmuth-Harville on all 200 spots, and the checker valued the hero's bust one place too high (see Evidence). Every value bar passed (B4a +0.0660 +/- 0.0198 % of the pools, n 622). Bars are not re-read after a grade: the record stands as NOT MET, and a successor is a new build graded on fresh hands. Bars written and hashed on 2026-12-13 before any grade data (lane folder `plo-lead16-01BNteGa/prize2/BARS.md`, sha256 fd8f693821d65e8307d245cc5bd33a456397bd81aea8b52ce7b4079632a84a95; amendment `BARS-AMEND-1.md`, sha256 ec9fe5ce6f7c5e816e836a55e74e973d24111ec840290681d805a48b0f30a7f5, before any grade data, no threshold change). This file does not switch anything on.

Built 2026-12-13 by lane lead-20 worker prize2 (branch `agent/plo-lead20/prize2`). Successor in intent of `holdemTournamentPrizePressureIsPricedPerDecision` (graded NOT MET on bounty events only) and `holdemTournamentAllInIsPricedOnOpponentPrizeEquity`; their code is untouched, and with either of them on, that option owns its spots and this one stands down; with `holdemTournamentAllInPriceCountsTheBounty` on (default OFF, merged with Evidence NOT MET), that option owns the bounty term in bounty events and this one stands down there.

## The Defect It Answers

Lane audit `nlh7-icm-code` (Dec 13 2026, code `0c5d3fccf2a`), each item reproduced from code:

1. The bubble factor is measured against the largest other stack in the field, not the player in the pot (`IcmModel.bubbleFactor`, `HorseLogic.realIcmInputs`): on 15,254 real hero x opponent pairs at final tables the engine's factor was above the true pairwise factor in 66% and never below; a stack that covers its opponent was charged 1.586 where the true figure is 1.217 (n 7,627), a covered stack 1.516 against 1.460. Covering stacks paid more prize pressure than covered ones: the opposite of the owner's "big stacks should pressure".
2. The factor reaches decisions as an additive premium `min(0.14, (factor - 1) x 0.04)` on strength bars: 0.022 on average where the true even-money required-equity shift is 0.069 (n 15,254); factor 2.0 gives +0.04 against a true +0.167.
3. The call of a lone open-jam (20 bb or less) and the open-jam (15 bb or less) read chip-only Nash tables with a random roll at the bubble, in the money and at the final table.
4. PKO and mystery events carry no pay-jump factor on any all-in price; flat knockouts weight the prize part by every bounty ever collected (0.647 against 0.970 on the heads still in play, n 156).

The engine's exact Malmuth-Harville is right (3,054 of 3,054 evaluations equal an independent implementation) and its payouts match the places paid (567 of 567 final tables).

## What It Does

`HorseLogic.holdemTournamentAllInPrizeDecision` (the last word of the decision node, after the owner rules, beside the other prize option) prices, in No Limit Hold'em tournaments (not satellites, not All-In-Or-Fold, two or more prizes, late registration / re-entry / rebuy closed), preflop, in the prize zone (from `ceil(paid / 2)` places before the money through the final table, three or more left), at 25 big blinds effective or less:

- facing one all-in with nobody else in: call or fold, both ways;
- first in (nobody in but the blinds): jam or fold, both ways at 15 bb or less; deeper, an engine jam may be stopped;
- facing one non-all-in raise: the re-jam against the fold (both ways at 15 bb or less, stop only deeper); a call that commits the stack against the fold (stop only).

The price (`HorseHoldemTournamentAllInPrizeAgainstThePlayers.ts`): every way the action can end (everybody folds; each opponent who can call is the caller, with his probability, the Horse's equity against his calling range, the chips the two contest and the dead money) and the fold are valued in prize equity on the real field (the context's stack vector with every table player placed by identity; exact Malmuth-Harville at 10 alive or fewer, the engine's seeded sampler above; never the table-shared population and no field cache), a bust at the place it pays, every branch that keeps chips at its chips less the forced bets to the next pay jump. Each opponent's call of a jam is the Nash caller table read at HIS OWN pairwise prize factor against the Horse (clamped 1..3): a covered stack calls a covering stack tighter. The higher value decides: no premium on a strength bar, no margin, no random draw. A stack the forced bets to the next jump would take whole is not priced (the engine's decision stands). A jam it adds passes the tournament shove cap unchanged or is not made; the owner's 20 bb call of an under-3 bb all-in is never priced.

Bounty events: #13367 (the committed-pool head) is not merged, so no bounty value is added here and the bounty term on these paths stays exactly as it is today (zero; nothing counted twice). Only the prize part is weighted: the prize pool over the prize pool plus the bounty money still in play (the live heads; an active mystery event: chests left x mean chest; before the chests open, today's pool weight); the rest of the value is linear in chips.

Receipts: `holdem_tournament_all_in_prize_priced_seen` (occurrence), and per changed decision `holdem_tournament_all_in_prize_fold_to_call`, `_call_to_fold`, `_fold_to_jam`, `_jam_to_fold` (hand receipts).

## Prior anchor

- Baseline: with no record of anyone, the opponents' calls are the solved chip push/fold equilibrium (`HorseNashPushFoldV2` caller tables) read at the caller's own prize factor, and the jammer's or raiser's range is the presumed public-action range the live all-in call price already reads (`HorseHoldemTournamentAllInCall.ts`); prize values are exact Malmuth-Harville on the payout table, not a population fit.
- Population weight: none. No population table enters the price; nothing measured on people or Horses moves a range.
- Own record: none. The price reads no opponent record, style or HUD: every opponent at the same seat, depth and prize factor is priced alike (no identity, never a person-vs-Horse label).
- No unshown cards: only the deciding Horse's own cards, public actions and amounts, and the tournament context's stacks and payouts; equities are seeded estimates against ranges.

## Evidence

One build, one grade (lane `prize2/job/grade.sh '2026-12-15 06:00:00+00'`, finished 2026-12-17 7:45 AM Chicago; verdict file `prize2/job/runs/2026-12-15/verdict.txt`, copied whole):

```
B1a FAIL | flag-off check EXIT 2
B1b PASS | 41244 nodes, 0 differ, 0 missing
B2 PASS | {"n": 8257, "ratio_median": 1.0804597701149425, "added_ms_median": 0.07000000000000006, "added_ms_p99": 0.26, "on_ms_max": 3.34, "off_ms_max": 3.33}
B3 PASS | 0 changed of 14780 nodes outside the zone
B4a PASS | n 622 mean +0.0660 SE 0.0198 (% of pools)
B4b PASS | n 331 mean +0.0901 SE 0.0243 (% of pools)
B5 PASS | n 230 mean -0.0037 SE 0.0163 (% of pools) (off arm: n 230 mean -0.0924 SE 0.0422)
B6 PASS | {"off": 327, "on": 281}
B7 PASS | {"n": 546, "stopped": 0}
B8 PASS | {"n": 2393, "off": 796, "on": 796}
B9 PASS | n 291 mean +0.0386 SE 0.0321 (% of pools)
B10 NOT JUDGEABLE | people: ('NOT JUDGEABLE', 'n 5 < 10'); without people: ('PASS', 'n 617 mean +0.0664 SE 0.0200 (% of pools)')
B11 PASS | without the most frequent Horse (0.01607717041800643): ('PASS', 'n 612 mean +0.0674 SE 0.0201 (% of pools)'); without the most frequent opponent (0.03376205787781351): ('PASS', 'n 601 mean +0.0734 SE 0.0203 (% of pools)')
B12 PASS | 39522/41088 = 0.962
B13 PASS | n 622 mean +0.0283 SE 0.0194 (% of pools)
B15 PASS | {"n": 627, "off": 216, "on": 216}
B16 FAIL | {"spots": 200, "null_both": 0, "beyond_0_01": 99, "max_abs_diff": 3.5877387304508996}
Unvalued changes (counted, not graded): [["fold>all_in|jam_add|", 274], ["all_in>fold|other|", 58], ["fold>call|jam_add|", 20], ["call>fold|other|", 10]]
VERDICT: Evidence NOT MET (B1a FAIL, B16 FAIL)
```

**B1a, the cause.** The grade job ran the repo flag-off check (`scripts/ops/horse-flag-off-check.sh`) with `--scratch prize2/tmp/fo`, a folder the job never created; the tool refused ("scratch dir ... does not exist or is not writable", exit 2) and compared nothing. B1b (option false against absent on the graded replay, 41,244 nodes, 0 differ) ran and passed. A separate run of the same check by PLO lead-21 worker icm21 on 2026-12-17, from its own worktree and its own scratch folder, on the PR's head 56ce4a48d470 against its base aa14e1ae8b36 (set full, today's switch-state file), 2026-12-17 10:33-10:45 AM Chicago: 0 differences of 34,254 decisions (17,127 states x 2 seeds; same action, amount, full decision JSON and receipts), 0 errors. This is a record of the tool fault, not a re-grade: the verdict stands.

**The three runs before it.** The first three runs of the job (windows ending Dec 15, Dec 16 and Dec 17; lane folders `prize2/job/runs/2026-12-1{5,6,7}.crashed-no-hist`): the history pull (`pull_hist.py`) lists `work/hist` before writing and the job had not created it, so the pull and every replay shard crashed (3 runs, 0 rows read, no value computed; no grade data was read in them). lead-21 added `mkdir -p work/hist` to the job (a mechanics fix, no bar touched) and the grade above is the one run that read grade data.

**B16, the checker is wrong, not the engine.** B16 compares the option's `pairwisePrizeFactor` on 200 fixed pre-Dec-14 final-table spots (`prize2/job/b16/spots.json`, sha256 f63ddc9c84b37f41f30f6cde3f383d50dc99fbc081dfb21a42c752b4fdf2290a) with the bar's checker `prize2/job/b16/b16_check.py`. A third independent exact Malmuth-Harville written by icm21 (a forward pass over the set of players already placed; a bust at the place it finishes, n-th of the n alive before the pot) agrees with the engine on 200 of 200 spots (largest difference 5.2e-14) and with the checker on 101. The 99 disagreements are exactly the spots where the hero is the smaller stack and busts when he loses: the checker values that bust at `pay[len(alive) - 1]` with `alive` counted on the stack vector AFTER the bust (hero at 0), so the busted hero collects the payout of the place one above the one he finishes in, which shrinks the loss and the factor (largest effect 3.59). The bar named this checker, so B16 fails as written; bars are not re-read after a grade. The engine's factor is pinned to an independent implementation by the law aPairwisePrizeFactorIsExactMalmuthHarville (branch `agent/plo-lead21/icm-pairwise`; the live `IcmModel.pairwiseBubbleFactor` and `HorseLogic.opponentPayJumpFactor` on the same 200 spots).

Before the grade: bars in lane folder `plo-lead16-01BNteGa/prize2/BARS.md` (sha256 fd8f693821d65e8307d245cc5bd33a456397bd81aea8b52ce7b4079632a84a95), written and hashed 2026-12-13 before any grade data. Grade runner: `prize2/job/grade.sh` (one run, the sample-sufficiency rule: whole 24-hour windows of events started from Dec 14 00:00 Chicago until the minimum is reached, at most 7). Development before the bars (data dealt before Dec 14 only, disclosed in BARS.md): one third of the trn-prize slice (NLH MTTs started Dec 11 00:00Z - Dec 13 12:00Z; 4,802 hands, 16,401 preflop Horse nodes): 0 changes outside the zone (6,010 nodes); the changes the grade can value per hand (stops, and calls of a lone all-in against the jammer's real cards) +0.058 +/- 0.024 % of the pools (n 411; regular +0.094 +/- 0.037, n 196; bounty +0.025 +/- 0.029, n 215; with a person -0.030 +/- 0.029, n 11); decide-time ratio on priced nodes median 1.14, p99 added 0.88 ms. One model fix followed (the opener's continue share against a re-jam: the measured opener fold to a jam scaled by his prize factor), re-replayed on actions only: 686 changes (all in to fold 359, fold to all in 178, call to fold 123, fold to call 26). These are development figures, not a grade.

## Replay

- Replay: NOT RUN (graded once on its own bars, 2026-12-17: Evidence NOT MET on B1a and B16; no audited-decision scorer row was part of its bars)

## Tests

`server/src/engine/aHoldemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved.law.test.ts`: the zone; the pairwise factor equal to an independent brute-force Malmuth-Harville; a covering stack's factor below the covered stack's and below the legacy largest-stack factor; the bounty-event weight; the forced bets to the next jump; registration; off is off; nothing outside the zone; every change a receipted preflop fold/call/all-in change; no random draw; the owner's short all-in call; standing down for the earlier prize options, satellites and open entry; cost at most 1.5x.

## Off Status

- Off status: dead. Its one grade (2026-12-17) was NOT MET on B1a (a tool fault) and B16.
