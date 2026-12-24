# holdemTournamentOpenerCallsAReJamOnItsMeasuredRate: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on. Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/spinsfix26/BARS.md`, sha256 `b0235a490aa0f383...`, 2026-12-22 about 10:55 PM Chicago; amendment `BARS-AMEND-1.md`, stricter only, hashed before the first commit), on hands dealt from 2026-12-23 00:00 Chicago; one grade runs once from `spinsfix26/job/grade.sh A` through the lane's grade guard (`spinsfix26/RUN-GRADE.sh A`).

Built 2026-12-22 by PLO lane worker spinsfix26 (branch `agent/plo-lead25/spins-rejam-and-bubble`) on the owner's order of 2026-12-22 to deep dive on the Spins and make sure the Horses are not making mistakes there, after the read-only audit `spins26/REPORT.md` (mistake 1) was re-tested with independent code.

## Why

A Horse opens, one player re-raises all in, the Horse folds. Production has `holdemTournamentAllInCallIsPriced` on, and that price gives anyone who moves all in over one raise the top `REJAM_WIDTH` of hands: 18% at 8 big blinds to 6% at 25, whatever the format and however many are dealt. People do it far more often in Spins and less often in heads-up Sit & Gos (hands of Nov 1 - Dec 22 2026, public actions, error clustered by person): Spins heads-up 43% +/- 7 at 10-15 bb (n 61), 32% +/- 4 at 15-20 (n 89), 23% +/- 5 at 20-25 (n 77); heads-up Sit & Gos 20% +/- 4 at 10-15 (n 56), 6% +/- 2 at 15-20 (n 144). Each person weighs his opportunities, cut so that nobody holds more than a third of a cell.

Valued on the SAME decisions, the call against the fold, against the range of the measured width that is WORST for the Horse's own hand (no strength order assumed): in Spins heads-up 20 of 85 folds lose to the call, 28.5 +/- 12.1 bb, 13.9 and 14.6 bb in the two halves of the period, and still 15 folds at the rate less one standard error. Three-handed in Spins 7 of 56 (6.1 +/- 4.7 bb: not proven alone). Heads-up Sit & Gos 1 of 24. The calls really made check the valuation: 36 calls, floor equity 0.52, real share of the pot 0.56 +/- 0.08. The people's width applied to Horse re-jammers, valued on the real cards: heads-up the turned calls earn +0.67 +/- 0.57 bb (n 37), three-handed -2.0 +/- 1.3 (n 5). Root cause: `docs/horse-root-causes.d/the-re-jam-width-was-one-line-for-every-table.md`.

## What It Does

At the one place the all-in call price picks the range of a re-jam (`HorseLogic` `roleRange`, `openerRejamWidthHere`), where the Horse made the first raise after folds (not all in), exactly one opponent moved all in over it, nobody else is in the hand or left to act and no call came before:

- E is the engine's width at his depth; r +/- s is the measured all-in re-raise rate of the cell: format, players dealt (2 or 3) and effective depth band (`HorseHoldemTournamentOpenerRejamRate.data.ts`).
- W = r - s where r - s > E; W = r + s where r + s < E; otherwise W = E. A rate inside its own error moves nothing.
- The rate of a cell weighs each person by his opportunities, cut so that nobody holds more than a third of the cell (the repository's one-player rule, built into the fit). A cell needs a weight of 30 after the cut from 5 people; a thin cell, an unmeasured format, four or more dealt: W = E.
- W is scaled by the re-jammer's own re-raise record exactly as `rejamOwnScale` reads it (past two standard errors and ten opportunities, clamp 0.5 to 3).
- The range is the top W of hands in the engine's own strength order. Nothing else of the price changes: the pot, the weight of a loss from the event's payout, the equity routine and the lock margin are the live price's.

It can turn the fold into the call and the call into the fold. It never raises. Where W = E and no own record is read the decision is untouched and no receipt fires.

Receipts: `holdem_tournament_opener_rejam_rate_seen`, `holdem_tournament_opener_rejam_rate_own_record_seen` (occurrence counters), `holdem_tournament_opener_rejam_rate_call`, `holdem_tournament_opener_rejam_rate_fold` (per hand, the changed verdict).

## Prior anchor

- Baseline: the live price's own width (18% to 6% by depth), kept wherever the measured rate is inside its error or nothing is measured.
- Population weight: the measured rate of the cell, read one standard error toward the baseline. Measured on people (public actions only), applied to every re-jammer alike.
- Own record: the re-jammer's re-raise share (`HorseOpponentExploit` posterior) where it is more than two standard errors from the population's at ten or more opportunities; any player, never his kind.
- No unshown cards: the table is a count of public actions; no card is read by the fit, the pull or the rule.

## Evidence

Not graded. Development numbers on seen hands are in "Why". Known limits: against people the changed decisions are about three a week, so the claim bar needs about six weeks of people's Spins; three-handed and Sit & Go cells act on the same rule and are judged apart; a Horse re-jammer is given the people's width until his own record says otherwise.

## Replay

- Replay: NOT RUN (the grade replays stored decisions of the window, arms off / on / off again)

## Tests

`server/src/engine/anOpenerCallsAReJamOnItsMeasuredRate.law.test.ts` (the width against an independent calculation on every cell and depth, thin cells, the own record both ways, fold to call heads-up in a Spin with its RED arm, the Sit & Go folding more, unmeasured formats and other pots untouched, off equal to absent, seeds, receipts, cost).

## Off Status

- Off status: booked 2027-01-20. spinsfix26/RUN-GRADE.sh (option A): one build, one grade, on its hashed bars; the date is the estimate of when the window holds enough changed decisions, and the lane lead sets the end.
