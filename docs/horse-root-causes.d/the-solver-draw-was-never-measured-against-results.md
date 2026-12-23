---
group: Process Defects Found On The Way
options: [v29GtoFlop, v30GtoTurnRiver]
kind: process
guards: [server/src/engine/aSolverDrawCanBeReadBack.law.test.ts]
---

### The solver's drawn checks and bets ran from Aug 29 to Dec 22 without being measured against results (measured 2026-12-22 by PLO lead-24 worker store24)

- Symptom: heads-up, with the betting lead and nothing to call, a No Limit cash Horse draws its check or bet from the solver's stored shares (`gtoStreetAdvice` in `HorseLogic.decidePostflop`). Nobody knew whether that costs chips against people who call too much. A first look (Dec 14 to 22, 277 draws) said the drawn bets earned +0.29 +/- 0.20 pots more than the drawn checks, as if the store left value behind.
- What the full sample says: it does not. 1,584 draws against 94 people since Sep 3: bet minus check +0.03 +/- 0.07 pots (-0.8 +/- 2.3 bb). The 1,326 draws before the first look's week, which that look never saw: +0.04 +/- 0.08. Against Horses (8,038 draws, Nov 1 to Dec 13): -0.01 +/- 0.04. No hand-strength class passes the bar written before the results were read (hands in the top 12%: +0.06 +/- 0.22). The Horse's own rules would bet 81% where the store bets 43%; choosing by them instead of the draw is worth +0.02 +/- 0.04 pots a decision. Reading half-pot flop bets as drawn bets too (chip rounding in small pots) gives -0.01 +/- 0.07. No option was built and the store stays as it is.
- Why the first look was wrong: rules after the draw turn some drawn checks into bets (`holdem_premium_postflop_bet`, the people-priced turn and river bluffs), more often with strong hands, and it counted those as drawn bets. Horses bet 4 to 8 points more than the stored share, a warning that was not checked. Without the cleaning the same simple estimate over all 1,810 draws is +0.41 +/- 0.10; with it, +0.07 +/- 0.08.
- Why nobody had measured it: the store went live on Aug 29 and 30 before any option had to be graded on results. Its launch checks were mechanical (cells correct, receipts firing, an empty store changes nothing). The solver agreement benchmark measures likeness to the solver, not chips. It has no switch, so no grade calendar listed it. And the replay the grades use had no store at all until #13971, so every replay of these spots judged other play.
- Fix: a weekly read (lane runbook, `store24/weekly.sh`) replays each draw with the check and the bet forced, keeps only the hands where the draw decides, refuses to give a result when the live share or the hand strength is out of balance, and prints drawn bet minus drawn check by strength and street.
- Guard: `aSolverDrawCanBeReadBack.law.test.ts` keeps a draw readable: receipt, a drawn check stays a check, drawn bet sizes inside the ranges the read uses.
- Gap (open): two lines looked positive among about 35 and were not in the bar, so they are written down before new hands are read: good hands (better than 60% of holdings) against people who fold to half or more of postflop bets, +0.25 +/- 0.07 pots (n 416, 35 people), and the turn, +0.30 +/- 0.14 (n 285, 68 people). They are judged only on hands after Dec 22.
- Gap (open): the live decision record does not say that the store decided or which share it read; the read has to replay the hand to know.
