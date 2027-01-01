---
group: Over-Folding In PLO
options: [v58Plo6RiverNuts, v59Plo6RiverUnpaired]
guards:
  [
    server/src/engine/thePlo6RiverNutRulesLeaveACheapCall.law.test.ts,
    server/src/engine/everyFoldOfACallKnowsTheTinyBetLine.law.test.ts,
  ]
---

### The PLO6 river nut rules folded a call at a token price (bettor3, 2026-12-28)

Found by hetiny3's census of rules that can fold a call: 63297519 (cash, a bet of 0.30 at a price of 12%, the Horse's estimate 46% to 51%; V59 folded a call the value rule had made) and 62983289 (a price of 14%).

- Symptom: facing a small river bet in PLO6 the Horse chose to call and the last rule folded.
- Why it broke: V58 and V59 (2026-10-25) were measured on river bets of ordinary size. They ask how often one random hand beats the Horse, never who bet or how little. For cheap calls they got their own line, 0.10 of the final pot. The engine's one token line (0.15 of the pot, for a token of the stack) came on 2026-11-12 in another rule, and nobody asked these two whether they knew it.
- What was measured, the rule written and hashed before any value (lane record `bettor3/v58/V58-READ-RULE.md`): all 2,793 PLO6 river decisions of a Horse facing a wager on the banked days Dec 23 to 27, each Horse's own record, Horses only for the value, exact cards. The two rules folded 348 calls. At a token price against one opponent: 5 priced, +102.6 bb a call, SE 28.0, 4 of 5 won. At every other price against one opponent: 268 priced, **-9.2 bb a call, SE 3.0**. With more opponents: 34 priced, -15.1 bb, SE 6.5, and no token call among them. The price program gave the recorded end stack in 396 of 397 calls really made.
- Fix (live, no option): against one opponent the one token line is read (`plo6RiverTokenCallStands`, on the call the Horse can make), beside the rules' own 0.10. Fold to call only; a raise there becomes the call, as under 0.10. The rest of both rules is unchanged, because it is right.
- Every reader of "would the live rule fold here" reads the same line: `plo6RiverLiveFoldTest` (the check on the decision worker's reply and two pricing rules) and the two river look-aheads.
- What the figure rests on: Horses only on both sides, five hands at four tables, one of them a tournament hand counted in chips, not in prize money. It says nothing about people.
- Gap (open): five calls are few. The direction is clear and the size is not. In all five somebody was all in: the bettor in three, the Horse by the call in two.
- Gap (open): with two or more opponents no such call was seen, so nothing is claimed and nothing changed.
- Gap (open): five more calls priced 0.10 to 0.15 cost 15% of the stack or more: two won, three lost. They stay folded.
- Lesson: a new line in one rule is not known to the others. The census (`docs/horse-tiny-bet-census.d`) asks each of them by name.
