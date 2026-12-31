---
group: Over-Folding In Hold'em
options: [tokenCallPrice]
guards:
  [
    server/src/engine/aHoldemCashSliverCallIsNotFolded.law.test.ts,
    server/src/engine/everyFoldOfACallKnowsTheTinyBetLine.law.test.ts,
  ]
---

### A Hold'em cash Horse folded a river call for a five-hundredth of the pot (hetiny3, 2026-12-28)

- Symptom: 14 recorded cash river folds of Dec 15 to 22 at a price of 0.0005 to 0.011, against one opponent (62985356, 63180607, 63209247, 62827123 are the law's). The Horse bet the river and was put all in for a chip fraction more.
- Why: the committed bar is the price plus premiums sized for a stack-off (the flat margin, the all-in commitment bar, the scare margin, the shades). At a price near zero they are the whole bar. Tournaments and Omaha cash have the shrinking premium (`tokenCallRequiredEquity`); Hold'em cash was left out.
- Why not the same curve: the draft that gave cash the curve at every price under 0.15 was read on exact cards first. 11 closing river calls won 0 and lost 4.2 big blinds in all; the lead's mark said not built. With chips behind or two or more opponents nothing was shown either way.
- Repair (`HorseHoldemCashSliverCall.ts`, the last step of the wager rules on a Hold'em cash fold): one opponent, after the flop, the call closes the betting, a true price of 0.02 or less: the fold becomes the call, unless no hand the opponent can hold loses to the Horse's or ties with it.
- What it stands on: the owner's order of Dec 27 and arithmetic with a capped loss. It is NOT shown that these calls win.
- The exception is close to empty: of 300,000 random rivers none had a hand that beats or ties nothing (an opponent can hold the same ranks). In practice every such call is made.
- Authority: lead-28's ruling of 2026-12-28 on the owner's order. Scope AFTER THE FLOP ONLY; Hold'em cash folds before the flop at such a price are a named gap, not covered and not measured here.
- Cap: a standing count of every such call from its release; 50 big blinds lost, or 300 calls without one win, and it is taken out.
- Which check missed it: nothing asked the FINAL answer of a Hold'em cash node what the call costs. The step reads the final fold of the wager rules, whichever rule made it.
- Gap (open): prices of 0.02 to 0.15, two or more opponents, chips behind, and folds before the flop in Hold'em cash.
