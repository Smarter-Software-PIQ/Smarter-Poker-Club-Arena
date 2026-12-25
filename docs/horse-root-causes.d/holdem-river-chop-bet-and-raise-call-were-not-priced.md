---
group: Hold'em
options: [holdemRiverChopBetAndRaiseCallArePriced]
guards: [aHoldemRiverChopBetAndRaiseCallArePriced.law.test.ts]
---

### holdemRiverChopBetAndRaiseCallArePriced (PLO lead-20 riverraise2, 2026-12-13): a hand that could only chop was bet and then called a raise; the first fix lost on its re-raise rule and its thin people's table

- Symptom: hand f7bd67ae (2026-12-06 22:50 Chicago, NLH cash, 0.05/0.10): the board was a five-high straight; the Horse bet the pot with a hand whose best five cards were the board and called a 144 bb all-in raise it could only tie or lose to. Cost 159 bb.
- Why and how: the river bluff price took people's measured fold without asking whether the holdings that fold tie the Horse, and carried no cost for being raised off the chop; and no live option prices a call facing a river raise by a raiser without a record of his own (the live facing-bet option is first-bet only). Root cause of the first fix's loss (holdemRiverRaiseIsPricedWithTies, PR #13368, Evidence NOT MET): a re-raise kept only with the effective nuts (-219.8 bb over 9 real changes), a people's table of 19 players allowed to fold a winning straight (-147.4 bb), a 990-holding pass at every river bet (replay p99 3.39 times off), and simulated opponents that folded a tying holding as air.
- Fix: behind a new default-OFF option: a hand that beats no holding is never a value bet and bets as a bluff only when, chops counted as chops and the cost of being raised off the chop included, his fold pays; a call or fold facing a river raise is priced on his own shown raises past noise or on people's measured raises only from 30 distinct players, never folding a straight or better that beats a holding on people's table; a re-raise is today's decision; the full pass runs only where it prices.
- Guard: `aHoldemRiverChopBetAndRaiseCallArePriced.law.test.ts`, `aHoldemRiverChopBetAndRaiseCallArePricedIsFast.law.test.ts`.
- Result: not graded yet (bars hashed 2026-12-13; the grade window starts 2026-12-14 00:00 Chicago). It stays OFF.
- Gap (open): tournaments and multiway rivers are out of scope; how often a person folds a tying holding is measured only on boards that are a straight or better (n 6, refused by the 30% rule).
