---
group: Hold'em
options: [holdemTournamentOpenerFacingReraiseIsPriced]
guards: [aHoldemTournamentOpenerFacingReraiseIsPriced.law.test.ts]
---

### holdemTournamentOpenerFacingReraiseIsPriced (lead-20 reraise20, 2026-12-13): the opener answered a re-raise on a fixed bar, not on the price against the re-raiser

- Symptom: in No Limit Hold'em tournaments the opener folded 54.2% (333 of 614, Dec 6-13, hands with a person dealt in) to a re-raise that was not all in; 216 of those folds were wrong on the Horse's own cards by the call price alone (475 big blinds in the week; lane audit nlh7-trn-pre).
- Why and how: the facing-3-bet bars of `HorsePreflop.ts` (V73 continue width, the call and 4-bet bars) are a share of the opener's own open range, moved by style and stage reads; nothing prices the call or the all in against what the re-raiser actually holds at that depth and seat, or the realisation the call actually gets.
- What the measurement showed: 110,466 heads-up re-raises of an open (Nov 23 - Dec 13 Chicago): Horse re-raisers 3-bet about the top 20% (mean strength place 0.10) and fold to the opener's all-in 4-bet 3% under 15bb, 28% at 15-25bb, 57% at 25-40bb; the opener's call realises 0.83 of its equity (stable between halves of the window).
- Fix: behind a new default-OFF option, the last step of the decision prices fold, call and all in on the measured range, realisation and fold (`HorseHoldemTournamentOpenerReraise.ts`, `HorseHoldemTournamentOpenerReraise.data.ts`) and answers with the best of the three where the final answer is a fold, a call or an all in.
