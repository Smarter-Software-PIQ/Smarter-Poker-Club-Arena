---
group: Hold'em
options: [holdemTournamentShortStackReshoveIsPriced]
guards: [aHoldemTournamentShortStackReshoveIsPriced.law.test.ts]
---

### holdemTournamentShortStackReshoveIsPriced (lead-20 reshove20, 2026-12-14): a short Horse outside the blinds answered a raise on fixed bars, not on the price of the re-shove

- Symptom: in No Limit Hold'em tournaments (Dec 6-13, hands with a person dealt in, every Horse decision priced on its own cards; lane audit exactfolds20), a Horse not in a blind folded to a raise where a call or a short re-shove alone beats folding 1,378 times (1,748 big blinds, SE 58; 12.3 prize-pool %), 628 of them at 10 big blinds or less.
- Why and how: the facing-a-raise bars of `HorsePreflop.ts` are fixed shares of the Horse's own range moved by style and stage reads; nothing prices the re-shove against what the raiser actually opens at his seat and depth and how often he and the players behind fold to a re-shove, or the call against the realisation it actually gets.
- What the measurement showed: Nov 29 - Dec 13 NLH tournament hands (fit window): the raiser's first-in range narrows from the button to early seats; the raiser folds to a re-shove almost never when it costs under 6 big blinds more and about half the time at 10-15; the blinds behind fold about four times in five.
- Fix: behind a new default-OFF option, the last step of the decision prices fold, call and all in on the measured ranges, realisation and folds (`HorseHoldemTournamentShortStackReshove.ts`, `HorseHoldemTournamentShortStackReshove.data.ts`) and answers with the best of the three where the final answer is a fold, a call or an all in.
- Result: `holdemTournamentShortStackReshoveIsPriced` was never graded and will not be (PLO lead-22 ruling, 2026-12-18): run 1 stopped at the sample minimum (393 changed on the node of 400), run 2 was refused before any hand was read (the grade worktree had lost its git registration), and the option keeps some handed answers (`holdem-tournament-short-stack-reshove-kept-a-handed-answer.md`). It stays OFF; `holdemTournamentShortStackReshoveIsPricedOnEveryAnswer` (#13603) supersedes it and is graded on hands dealt from 2026-12-18.
- Gap (open): the leak this section measured (a short Horse outside the blinds folding to a raise where a call or a re-shove beats folding) has no graded fix until the successor's grade.
