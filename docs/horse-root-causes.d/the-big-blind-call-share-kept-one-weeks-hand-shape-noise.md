---
group: Hold'em
options: [holdemTournamentBigBlindCallShareIsReplicated]
guards: [aHoldemTournamentBigBlindCallShareIsReplicated.law.test.ts]
---

### holdemTournamentBigBlindCallShareIsReplicated (nlh28, 2026-12-24): the big-blind call price kept one week's spread between hand shapes as if it were a property of the shape

- Symptom: on the seven days after its fit window the price of `holdemTournamentBigBlindCallIsPricedAtEffectiveDepth` put small pairs 1.00 +/- 0.24 big blinds above what their really played calls earned, broadway offsuit 0.38 too high and connected offsuit 0.42 too low (succ27, Dec 16-22, 19,014 calls).
- Why and how: the realised share has a term per hand shape. `fit.py` pulls each term toward 0 by a between-shape variance it estimates from the spread of the twelve shapes inside the one fit week (DerSimonian-Laird). That spread was real inside the week and gone the next: fitted on Dec 4-10 and on Dec 16-22 apart, small pairs read +0.108 then -0.288 and ace suited -0.299 then +0.102, and across the twelve shapes the two weeks' terms do not co-vary (-0.0013). The terms for blind against blind and for 12 big blinds or less do repeat.
- Why it was not caught: the fit's own check (each cell against its fit sample) is inside the fit week, and the first grade read one day. The out-of-sample halves the worker ran were halves of the same week, where the terms do agree.
- Fix (behind the option, default OFF): the price is taken with the share read without the hand-shape term for eleven shapes and with a fixed -0.081 for ace-high offsuit (the one shape negative in every period looked at: -0.103, -0.050, pooled -0.081 +/- 0.040; kept by a selection made after looking at Dec 4-23, so only hands from Dec 25 on are evidence); everything else of the parent is unchanged. No new table.
- Hardening: the law holds the copy of the price to the parent's on every class, seat group and depth, holds the share to "the parent's minus the shape term, ace-high offsuit at -0.081", and proves it never folds a hand the parent calls. The method to carry into the next fit of any share: a part is kept only as far as it repeats across two disjoint weeks (lane record `nlh28/item5/fit/fit.py`).
- Guard: the law above.
- Gap (open): the parent's fit script still estimates the between-shape variance inside one window; a refit of the parent's table should use the two-week rule. The base share itself moved from 0.759 to 0.776 between the weeks (inside its error).
