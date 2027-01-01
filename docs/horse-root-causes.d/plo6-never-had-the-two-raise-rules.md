---
group: Omaha Six Cards (lead-28, 2026-12-28)
options: [plo6NonNutRaiseBecomesTheCall]
guards: [server/src/engine/aPlo6RaiseThatIsNotTheNutsBecomesTheCall.law.test.ts]
---

### PLO6 never had the owner's two raise rules (bettor3, 2026-12-28)

Asked: which rules that stop bad raises are missing in PLO6 tournaments. The answer is wider: they are missing in PLO6 cash as well.

- Symptom: heads-up against people, Dec 13 to 27, 5 of 9 PLO6 cash raises on the turn or river were made without the nuts (hands 62899889, 62964217 twice, 63467963, 63491934) and 1 of 11 flop raises was a draw out of position. PLO6 tournaments: 2 raises, neither of that kind.
- Why it broke: `omahaTurnRiverRaiseNeedsNuts` and `omahaNoDrawRaiseOutOfPosition` ask `omahaStrategyGameInScope`, which admits PLO6 only with `omahaStrategyInPlo6`. That option was held on 2026-11-16 because it opens 27 options at once and its review is owed. Two rules that need no six-card number were held with twenty-five others that do. In tournaments `omahaTournamentExtensionSpot` refuses six cards a second time.
- Which check missed it: the laws of both rules test PLO4 and PLO5 and assert that PLO6 is untouched. No list said which owner rules a game does not have.
- Fix (default OFF): `plo6NonNutRaiseBecomesTheCall`, the same two rules for six cards in cash and tournaments, returning the call and never a fold.
- Guard: the law checks both rules, the all-in form, the exact call, every excluded game, and that the receipt validator admits the call only where the rule itself refuses the raise.
- Gap (open): the facing-bet price, the paired-board price exception and the out-of-position checks are still missing for six cards. They need six-card numbers.
