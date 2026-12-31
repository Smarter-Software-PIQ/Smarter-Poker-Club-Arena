---
group: Over-Folding In PLO
options: [v81OmahaBigBetCalls, v84OmahaRiverReraiseCalls, v87DeepDiveDiscipline]
guards:
  [
    server/src/engine/aBigBetCellLeavesATinyPriceToTheBrain.law.test.ts,
    server/src/engine/aCallTheBarMadeAtATinyPriceIsACallAtTheEnd.law.test.ts,
    server/src/engine/everyFoldOfACallKnowsTheTinyBetLine.law.test.ts,
  ]
---

### The big-bet cells read the bet and never what the call costs (hetiny3, 2026-12-28)

- Symptom: hand 63185082 (Dec 22, PLO6 cash, river): 41.8 big blinds left, facing a bet of the whole pot (238), to win 278 with the last 41.8: a price of 13%. The Horse's own estimate was 68% and its bar (15%) cleared. The PLO6 big-bet cell folded the call.
- Why: `v87Plo6BigBetCell` asks for a bet of 0.9 of the pot, over 20 big blinds and a hand class, and has no price test at all. Two cells beside it (`v81Cell`, `v84Cell`) start at a price of 0.13, two points under the token line. `v86OmahaUnderboatOrDominatedFold` starts at 0.16.
- How it came to be: the cells were measured on hands where the stacks were deep, where a pot-sized bet costs a third of the final pot. Nobody asked them about a stack that is short against the pot. The same shape as the paired-board fold, repaired the same day.
- Which check missed it: the census of rules that can fold a call listed the stage `omaha_big_bet_call_fold` by one name; five rules live inside it. It now names them, and a new one that runs before the token line, or is not named, turns the law red.
- Repair (no new option, no fitted number): `omahaBigBetCallFoldCells` hands back a call at a token price before any cell runs (`tokenCallIsATokenOfPotAndStack` on `pairedBoardCallablePrice`, the one line and the one price). The cells' own numbers are unchanged. It can only keep a call. Against one opponent only: with two or more still in the cells decide as before, because the Horse's own estimate runs high there and no price against the whole field has been shown for Omaha.
- How rare: one decision in 10,698 at small prices on Dec 20 to 22. It is not shown that these calls win: the estimate of a PLO6 river runs high.
