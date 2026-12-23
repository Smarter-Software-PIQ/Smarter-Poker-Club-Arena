---
group: Hold'em
options: [holdemCashWeakPairTurnCallIsPriced]
guards: [aHoldemCashWeakPairTurnCallIsPriced.law.test.ts]
---

### holdemCashWeakPairTurnCallIsPriced (cashtwo25, 2026-12-22): a weak pair called turn wagers without reading what a wager of that size holds

- Symptom: in No Limit Hold'em cash a Horse with a pair below the top board card called a turn bet of 3/4 pot or more and lost 17 +/- 4.5 big blinds a call (n 200, every card known); facing a raise 34 +/- 9 (n 99). The same hand calling under 0.4 pot earned +3.6 +/- 0.9.
- Why and how: the decision comes from the reference (the record says only "reference": no named rule made it). There the call compares the hand's equity against a generic opponent range with the pot odds. The size of the wager enters the odds but not the range, so a big bet looks only a little dearer, while in fact a turn bet of 0.7 to 1.1 pots is in the top fifth of holdings 66% of the time (77% when the bettor also bet the flop) against 31% under 0.4 pot. And the call is priced as if the hand saw the showdown for free: a weak pair's turn call turns only about 0.6 of its raw equity into chips, because the river is still to be bet.
- Why it was not caught: the facing-bet options that do read size and line (`holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced`, `holdemFacingBetIsTwoSidedAndRecencyPriced`) are off and ungraded, and were built on the few turn bets people showed. No audit split turn calls by the size of the bet until the week of Dec 15.
- Fix (behind the option, default OFF): the call of a weak pair is priced on the measured range of that wager and the measured realization of such calls, the river dealt out; at or under 0 it is a fold.
- Hardening: the law holds the price to an independent calculation from the table, holds the fit's strength regions to the decision's, and proves that a better hand is never priced and a fold or raise never changed; the reference-node ledger lists the stage; the table declares its window and has a recorded reproduction, so a stale table is named before a switch.
- Guard: the law above.
- Gap (open): pots with three or more players, the river, no-pair hands, and people's own turn ranges (337 wagers by a person in 18 days, cards mostly unseen).
