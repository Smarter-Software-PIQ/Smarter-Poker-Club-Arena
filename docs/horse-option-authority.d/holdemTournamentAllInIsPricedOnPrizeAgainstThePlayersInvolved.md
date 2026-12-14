# holdemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261214035800_horse_option_register_holdem_all_in_prize_players` (registers only, no switch row). **Evidence NOT MET** (not graded yet): its one grade runs on held-out hands dealt from 2026-12-14 00:00 Chicago under bars written and hashed on 2026-12-13 before any grade data (lane folder `plo-lead16-01BNteGa/prize2/BARS.md`, sha256 fd8f693821d65e8307d245cc5bd33a456397bd81aea8b52ce7b4079632a84a95). This file does not switch anything on.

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

Not graded. Bars: lane folder `plo-lead16-01BNteGa/prize2/BARS.md` (sha256 fd8f693821d65e8307d245cc5bd33a456397bd81aea8b52ce7b4079632a84a95), written and hashed 2026-12-13 before any grade data. Grade runner: `prize2/job/grade.sh` (one run, the sample-sufficiency rule: whole 24-hour windows of events started from Dec 14 00:00 Chicago until the minimum is reached, at most 7). Development before the bars (data dealt before Dec 14 only, disclosed in BARS.md): one third of the trn-prize slice (NLH MTTs started Dec 11 00:00Z - Dec 13 12:00Z; 4,802 hands, 16,401 preflop Horse nodes): 0 changes outside the zone (6,010 nodes); the changes the grade can value per hand (stops, and calls of a lone all-in against the jammer's real cards) +0.058 +/- 0.024 % of the pools (n 411; regular +0.094 +/- 0.037, n 196; bounty +0.025 +/- 0.029, n 215; with a person -0.030 +/- 0.029, n 11); decide-time ratio on priced nodes median 1.14, p99 added 0.88 ms. One model fix followed (the opener's continue share against a re-jam: the measured opener fold to a jam scaled by his prize factor), re-replayed on actions only: 686 changes (all in to fold 359, fold to all in 178, call to fold 123, fold to call 26). These are development figures, not a grade.

## Replay

- Replay: NOT RUN (not graded yet; the grade window opens 2026-12-14 00:00 Chicago)

## Tests

`server/src/engine/aHoldemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved.law.test.ts`: the zone; the pairwise factor equal to an independent brute-force Malmuth-Harville; a covering stack's factor below the covered stack's and below the legacy largest-stack factor; the bounty-event weight; the forced bets to the next jump; registration; off is off; nothing outside the zone; every change a receipted preflop fold/call/all-in change; no random draw; the owner's short all-in call; standing down for the earlier prize options, satellites and open entry; cost at most 1.5x.
