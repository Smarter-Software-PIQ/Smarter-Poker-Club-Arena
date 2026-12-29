---
group: Omaha
options: [omahaFacingBetEv, tokenCallPrice]
guards:
  [
    server/src/engine/anOmahaCashTinyBetCallIsNotFoldedByTheValueRule.law.test.ts,
    server/src/engine/aCallTheBarMadeAtATinyPriceIsACallAtTheEnd.law.test.ts,
    server/src/engine/aTournamentTinyBetCallIsNotFolded.law.test.ts,
    server/src/engine/everyFoldOfACallKnowsTheTinyBetLine.law.test.ts,
  ]
---

### The Omaha value rule reads a bet of 5% of the pot as a bet of 39% (hetiny28 and hetiny3, 2026-12-28)

- Symptom: hand 63190585 (Dec 22, PLO4 cash, river): a 164 big-blind pot, a bet priced at 3.6%, the Horse's own estimate 7.2%, its own bar cleared at 5.0%. The committed bar said call and the facing-bet value rule (`omahaFacingBetEv`) folded it.
- Live again, 2026-12-28, hand 63630269 (PLO5 cash, river): a king-high flush on a paired board, the last chips at a price of 14.0%, estimate 33%, bar 29% cleared. Two rules folded it, one behind the other: the paired-board fold (its older price exception would have let the hand go, but it is skipped wherever the value rule answers), and the value rule behind it. With the first repaired alone the hand still folds. Two opponents were still in, so the value rule goes on deciding it (see the repair).
- Why: `omahaBetSizeBucket` (`HorseOmahaFacingBetEv.ts`) has one bucket for every bet under 40% of the pot. Its value share and its non-value share were measured on hands of Nov 10 to 15 at the sizes people usually bet, so a bet of a twentieth of the pot is given the range of a bet of 39%.
- How it came to be: the buckets were written with the rule on 2026-11-15, when the four sizes measured were the four sizes seen. The price curve for a tiny bet (2026-11-12) changed the committed bar only; the value rule runs after it and was never asked what it does at a tiny price. The tournament repair of 2026-12-27 closed the same hole for tournaments and left cash to its own change.
- Which check missed it: no test put a call the bar had made at a tiny price in front of the value rule in cash. The census law `everyFoldOfACallKnowsTheTinyBetLine` now lists every rule that can fold such a call, and `aCallTheBarMadeAtATinyPriceIsACallAtTheEnd` reads the final action, because a law of one rule is green while the next rule folds the same call.
- Repair (no new option, no fitted number): `tokenCallBarCallStandsInOmahaCash` (`HorseTokenCallPrice.ts`). In Omaha high cash on one ordinary board, where the call is under 0.15 of the final pot and under 0.15 of the stack, or all in at a true price under 0.15, the value rule does not turn the bar's call into a fold, against ONE opponent. With two or more still in it decides as before: the Horse's own estimate runs high there (12.1% against 8.2% on exact cards in 104 tournament calls of Dec 20 to 22), and the value rule prices the third player on measured play. The independent reading that asked for this showed one recorded three-way call (price 12.9% with rake, about 7% to win against two reasonable hands) that would have lost. It can only keep a call.
- Gap (open): the cause itself. A size of its own for bets under 15% of the pot needs people's shown bets of that size; the first look found 9 on the river and 5 on the turn, too few to fit. Horses' own small bets are not used (owner, 2026-11-26: people's play only). The guard decides until then.
- Found by the hosted laws of the first push (2026-12-28): the guard was asked after the receipts of the options behind the verdict, so a kept call was recorded as 'folded' or 'called' by an option although the decision never moved (three laws of other options were red: own record both ways, own record posterior, the give-up price at indifference). That head never went live. The guard is now asked first, in tournaments too. In tournaments no option receipt could be wrong: the options behind the verdict act in cash only, but for one that is off. Only the daily counter `omaha_facing_bet_ev_fold` could count a kept call there, for at most 11 decisions between Dec 27 10 PM and Dec 28 10:50 AM. No answer changes; the laws were not touched.
