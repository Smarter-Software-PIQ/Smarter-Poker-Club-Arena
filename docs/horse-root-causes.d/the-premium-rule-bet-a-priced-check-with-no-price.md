---
group: Hold'em
options: [holdemPremiumPostflopBetIsPriced]
guards: [aHoldemPremiumPostflopBetIsPriced.law.test.ts]
---

### holdemPremiumPostflopBetIsPriced (nlh28, 2026-12-24): the premium rule turned a check into a bet or an all-in with no price

- Symptom: in No Limit Hold'em cash a Horse with top pair top kicker (ace-king) put 152 big blinds all in on the river over the decision's own priced check and lost them (hand 56c8c151, the audit of the new players' hands). Over 1,096 recorded conversions (Dec 14-23) the rule's bet as played was worth no more than checking the hand down (-1.0 +/- 2.6 bb); its all-in conversions were worth 27.1 +/- 6.1 bb less (n 76, both halves), while its flop bets with a set earned (+23.9 +/- 7.7).
- Why and how: `holdemPremiumAggression` runs after every priced layer of the decision. Postflop it asks three things: is the decision a check, is the hand an overpair QQ+, a set or better with QQ+, or AK with top pair or better, and has the board "passed" the hand (four to a flush or straight). Then it bets half or two thirds of the pot, and all in when that is most of the stack. The opponent's range, his record, the size of the stack behind and the price of the check never enter. It stands aside only for two named priced checks (`horseSlowplayPricedPending`, the tournament aggression price), so every other priced check is overridden.
- Why it was not caught: the rule is an owner ruling of 2026-10-25 (a set checked down on the river), written before the opening prices existed, and its law pins that it always bets. The lane judge prices the bet above the check on these decisions, the all-ins included, so no audit flagged it; `blanketnlh25`'s register listed it as unmeasured and covered by nothing.
- Fix (behind the option, default OFF): in a cash game the rule's postflop wager stands only where the engine's opening price of that wager, at the rule's own size, is above its price of the check on the same decision; with no price the check stands, at the decision and at the commit door. The rule's all-in conversion has no price (the opening price is not a price of who calls a whole stack), so there the check stands.
- Hardening: the law holds, over a grid of hands, boards, depths, seats, lines and opponent records, that the decision is the wager exactly where the price is above the check and the check everywhere else, that both happen, that nothing is added where the rule does not act, that a tournament and a non-check pass through, and that nothing is drawn from the shared random stream.
- Guard: the law above.
- Gap (open): the rule's preflop forms (under the owner's preflop range hold; the tournament ones are fenced against priced all-in answers by `holdemPricedAllInAnswerStandsOverUnpricedRules`), tournaments postflop, and three or more players on the flop (no price exists; the check stands).
