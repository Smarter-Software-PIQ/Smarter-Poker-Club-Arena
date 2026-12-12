---
group: Zero Bluffs And Random Bluffs In PLO
options: [horseBluffIsPricedNeverRolled]
guards: [aHorseBluffIsPricedNeverRolled.law.test.ts]
---

### horseBluffIsPricedNeverRolled

- Symptom: with the three determinism options on (horseCoreEvIsDeterministic, preflopDecisionIsDeterministic, horseEstimatesAreSeededPerNode) about 1,031 Horse decisions a day in hands with a person (534 with a person live at the node) still changed their action with the random draw (Dec 10, 20 seeds; lane census nocoin19/CENSUS.md).
- Why and how: the bluff layers were written as FREQUENCIES: a per-class bet probability rolled against a random number, with a size drawn from a band (the flop/turn bluff table, the NLH c-bet / semi-bluff / pure-bluff ladder, the heads-up and multiway river tables, the V7 barrel-plan intent, continuation and give-up). A frequency is a mixed strategy; at a single node it is a coin flip, and none of these sites priced the bet against the check on the opponent actually in the hand.
- Fix: horseBluffIsPricedNeverRolled (default OFF): each site keeps its eligibility and size band, takes the band's midpoint, and bets exactly when F P + (1 - F)(eqCalled (P + 2s) - s) beats eq P, F the product of each live opponent's measured fold (per-player people table on PLO turn/river, his own record everywhere); the plan intent is the next street's price. Its decision runs with the three determinism options on.
- Guard: aHorseBluffIsPricedNeverRolled.law.test.ts (one action over 12 strategy seeds at every priced spot; never fires off), aHorseBluffIsPricedNeverRolledIsFast.law.test.ts.
- Gap (open): the value-side rolls (V7 thin value, V8 value raise, V2 slowplay, V4, V1 donk/lead, V6 block) and the NLH tournament preflop draws still roll (about 547 a day with the option on, Dec 10); they need a value price on the caller's continuing range, not this bluff price.
