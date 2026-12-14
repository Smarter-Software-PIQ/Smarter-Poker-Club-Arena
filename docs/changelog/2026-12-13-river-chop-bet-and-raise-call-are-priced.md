# A river chop-only bet and a call of a river raise are priced (holdemRiverChopBetAndRaiseCallArePriced, default OFF)

2026-12-13, PLO lead-20 worker riverraise2 (lane folder plo-lead16-01BNteGa/riverraise2). Successor of
holdemRiverRaiseIsPricedWithTies (PR #13368, Evidence NOT MET).

Hand f7bd67ae (2026-12-06 22:50 Chicago, NLH cash): the board was a five-high straight; the Horse bet the pot with a
hand whose best five cards were the board and called a 144 bb all-in raise it could only tie or lose to.

A new default-OFF option for the heads-up NLH cash river (`HorseHoldemRiverChopAndRaise.ts`): a hand that beats no
holding is never a value bet and bets as a bluff only when his fold pays with chops counted as chops and the cost of
being raised off the chop included; a call or a fold facing a river raise is priced by exact win and tie shares on his
own shown raises past noise, or on people's measured river-raise showdowns only from 30 distinct players, never
folding a straight or better that beats a holding on people's table; a re-raise is today's decision. Tournaments are
out of scope. Off: identical (flag-off check of the pushed head in the pull request). Registered by migration
20261214040341 (no switch row). Not graded yet: bars hashed 2026-12-13, one grade on hands from 2026-12-14 00:00
Chicago (earliest about 2027-01-20). Authority: docs/horse-option-authority.d/holdemRiverChopBetAndRaiseCallArePriced.md.
