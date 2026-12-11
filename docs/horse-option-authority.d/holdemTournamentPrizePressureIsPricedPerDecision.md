# holdemTournamentPrizePressureIsPricedPerDecision: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; off-only under the owner preflop range hold, no lift). Registered by migration `20261211005605_horse_option_register_holdem_tournament_prize_pressure_price`. **Evidence: NOT YET GRADED.** Its bars were written and hashed before any grade (2026-12-10 about 7:30 PM Chicago); grade Part A (flag-off and the audited scorer row) has run; grade Part B waits for its held-out slice (NLH MTTs started after Dec 10 6 PM Chicago) to reach the 60 stop changes its bars require: window 1 has completed and gave 20 (2026-12-11), so window 2 is next, eligible once every event of it has completed (earliest Dec 12 6:00 AM Chicago). This file does not authorize switching the option on.

- Graded-Code: sha256 da85515360185dfc8ab4a2d1993dffa294b0f3dce37de6afcb25e99556f0bded; files server/src/engine/HorseHoldemTournamentPrizePrice.ts, server/src/engine/HorseLogic.ts; graded 2026-12-11 on c13de4429c0f

The line above names the code the pre-registered grade is bound to. Part A ran on the build 96949ce75d7; the pre-push source-contract laws then required the price to move from around `omahaMathCoreRule` to the node's public-sized answer (c13de4429c0, decision placement only). Identity replay, the option on and off, c13de4429c0 against 96949ce75d7: 0 differences of 6,091 HVH-TRN2 nodes and 0 of 11,225 development nodes (action and amount). Part B runs on c13de4429c0.

Built 2026-12-10 by lane lead-18 worker trn-prize (branch `agent/plo-lead18/trn-prize`) on the owner's order of 2026-12-10 5:14 PM Chicago: Horses must be situationally aware of the bubble, including when it is getting close, and of the actual goal of making the money.

## The Defect It Answers

Lane worker trn-bubble (code f92efe312ee, NLH MTTs started Nov 30 to Dec 10, 407,627 regular-event decisions): the engine has the live stacks and the payout ladder, but (1) `icmRisk` measures risk against the largest other stack in the field, not the players in the hand or still to act, and turns the real Malmuth-Harville bubble factor into an additive premium min(0.14, (bf-1) x 0.04), a quarter to a seventh of the real price shift (prize-vs-chip price gap +0.15 to +0.24 near the bubble); (2) `bubblePressure`, `payJumpBubbleFactor` and the near-bubble flag are steps (1.4x, 1.15x the paid places), and `payJumpBubbleFactor` returns nothing in PKO, mystery and satellite events; (3) no postflop bet, raise or stack-off reads a prize price; (4) nothing discounts the bubble while late registration or re-entry is open; (5) the context carries no distance to the bubble, next pay jump or stack rank. First-in jams against keeping the stack, % of the pool: 1.2-1.5x -0.120 +/- 0.030 (n 1,110), 1.1-1.2x -0.199 +/- 0.050 (n 281), 1.0-1.1x -0.106 +/- 0.016 (n 207), the bubble -0.834 +/- 0.133 (n 218), while worth +0.5 to +0.85 bb in chips; against folding every hand to the bubble only 1.0-1.1x is clearly negative. Re-jams, calls and postflop stack-offs were prize-positive on average in every bucket.

## What It Does

`HorseHoldemTournamentPrizePrice.ts`, wired in `HorseLogic` (`holdemTournamentPrizePriceDecision`, run on the decision the wager_rules node leaves; after the tournament-utility node, which it does not touch). In a No Limit Hold'em MTT (regular, PKO, bounty, mystery; not satellites, not All-In-Or-Fold) with entry closed, a decision that puts the Horse's stack at risk (a first-in jam or committing open, a re-jam, a call that commits the stack, a postflop bet, raise or call for stacks) is priced against its alternative (fold, or a free check):

- the field: the context's stack vector with every table player placed by identity, one field per table per field snapshot, IcmModel's estimator (exact to 10 alive; above, the shared Plackett-Luce clock population reused by every seat and decision of the hand);
- the outcomes: everybody folds, or each player who can call is the caller, with his probability, the Horse's equity against his range (preflop: the Nash caller tables read at the caller's OWN bubble factor against the Horse, so a covered stack calls tighter; a raiser continues with the part of his raise range he would call a jam with; postflop: the deepest opponent's preflop range, the Horse's bet called by the minimum-defence share), the chips contested and the dead money;
- in prize equity (Psi) and in chips (X, the same callers at a factor of 1), with the forced bets to the next pay jump (to the money outside it; to the next higher payout inside it; busts needed / (0.39 x tables) hands) taken from every branch in which the Horse keeps chips, so a stack those forced bets would blind out cannot fold into the money and keeps gambling;
- a covered opponent's bounty in the knockout branch (`holdemTourneyBountyChipOverlay`), the Malmuth-Harville part weighted by the prize pool's share of the pools;
- a stack-off is stopped where Psi < -m and Psi - sX < -m (the prize price itself, not a disagreement about chips, makes it a loss; m = a quarter big blind of prize value plus a quarter of the estimator error); a covering stack's first-in fold becomes a jam where Psi > m and Psi - sX > m;
- while late registration, re-entry or rebuy is open the prize share is 0: nothing changes (the context carries open or closed, not the time left, so nothing finer can be known);
- with `holdemTournamentAllInIsPricedOnOpponentPrizeEquity` on, the call against an all-in (and an all-in that only calls one) is left to that option.

Continuous: no step at 1.15x, 1.4x or any line; far from the money the prize equity is nearly linear in chips and nothing changes. No randomness (seeded Monte Carlo), the same arithmetic for every opponent.

Receipts: `holdem_tournament_prize_price_stop_seen`, `holdem_tournament_prize_price_add_seen` (no per-hand rule receipt: an off-only option may not name one).

## Evidence (one grade in two parts, bars written and hashed before either)

Lane record `plo-lead16-01BNteGa/trn-prize/`: `BARS.md` (sha256 `d903b5a54143981640e2c4dae6ee2c33a1fc6b9f391c5aef5bdeb2debfae82b6`), runs `job/runs/partA/` and `job/runs/partB/`.

Held-out slice (fixed in the bars): every NLH MTT (not satellites, not All-In-Or-Fold) started at or after 2026-12-11 00:00Z and completed, in whole windows (the first 12 hours, then whole days) until 60 stop changes are counted from replay actions alone, at most 3 windows; zone hands (players left at most twice the paid places, the money included) and a 1-in-15 chip-stage control.

| bar                      | result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1a flag-off (Part A)    | `horse-flag-off-check.sh` full set, base 433e9981622 vs 96949ce75d7: EXIT 0, 0 differences of 34,254 decisions (3,127 recorded real tournament). PASS                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| B14 audited row (Part A) | HVH-TRN2 restricted view: changed 4, fixed 0, newly wrong 3, unjudged 1 (row below). Recorded, no threshold                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| B1b, B2-B13 (Part B)     | NOT YET RUN: the held-out slice is not yet sufficient. Window 1 (NLH MTTs started 2026-12-11 00:00Z to 12:00Z: 7 events, all completed) replayed once on c13de4429c0 (tree df09399af43, Dec 11 9:40-9:54 AM Chicago, `run_partB.sh '2026-12-11 12:00:00+00'`, exit 4): 20 stop changes counted from replay actions, below the 60 the bars require, so no value was computed and no bar was judged. Next: window 2 (started to 2026-12-12 12:00Z), eligible once every event of it has completed, earliest Dec 12 6:00 AM Chicago; window 3 (to 2026-12-13 12:00Z) is the last, after which under-minimum bars are NOT JUDGEABLE |

Development only (not evidence; tournaments started Nov 30 to Dec 10 6 PM Chicago, nlh-icm-g2's lane slice, 11,189 nodes in 17 events): 68 changes, none with more than twice the paid places left; stops valued EV-adjusted +0.33 +/- 0.30% of the pool each (n 50); first-in jams within 1.5x the money -0.164 +/- 0.101 off and -0.124 +/- 0.087 on (n 152); 0 of 236 must-gamble stack-offs stopped; covering-stack first-in aggression 399 to 412 of 549; decide time on the nodes it priced: median ratio 1.32, added p99 2.29 ms.

## Prior anchor

- Baseline: Malmuth-Harville prize equity on the context's stacks and the event's payouts; Nash caller tables (HorseNashPushFoldV2) for the opponents' calls, at their own bubble factor.
- Population weight: none fitted. One measured constant: 0.39 busts per table-hand within 1.5x the money (4,855 busts in 12,444 table-hands, development data).
- Own record: not read by this price.
- No unshown cards: none read; the grade uses only cards recorded for the Horse (and all-in equities ca_hand_facts recorded).

## Replay

- Replay: fixed 0; newlyWrong 3; changed 4; unchanged 6071; unjudged 1; set HVH-TRN2 restricted; scorer 97e608bb4fe; source placed verdict-only; arm on vs off; replayed 6075 of 7657
- Replay: fixed 0; newlyWrong 2; changed 4; unchanged 6071; unjudged 1; set HVH-TRN2 full; scorer 97e608bb4fe; source placed verdict-only; arm on vs off; replayed 6075 of 7657

The audit judges verdicts without a prize model (verdict-only; it declares no EV model); its one-street price on the 3 priced changes read +0.54 bb (mean 0.18, SE 0.15). The context of the audited nodes was rebuilt as nlh-icm-g2's `build_trn2_ctx.py` did; the scorer ran in a scratch tree whose only change lifts this option's hold.

## Tests

`server/src/engine/aHoldemTournamentPrizePressureIsPricedPerDecision.law.test.ts` (removing the forced bets to the next pay jump fails it; removing the entry-open rule fails it: proven), `server/src/engine/aHoldemTournamentPrizePressureIsPricedPerDecisionIsFast.law.test.ts`.
