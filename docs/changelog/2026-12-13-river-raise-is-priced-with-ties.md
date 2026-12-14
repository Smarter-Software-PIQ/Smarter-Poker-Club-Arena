# A river raise is priced with ties (holdemRiverRaiseIsPricedWithTies, default OFF)

2026-12-13, PLO lead-20 worker nlh-riverraise (lane folder plo-lead16-01BNteGa/nlh-riverraise).

Hand f7bd67ae (2026-12-06 22:50 Chicago, NLH cash): the board was a five-high straight; the Horse bet the pot with a
hand whose best five cards were the board and called a 144 bb all-in raise it could only tie or lose to.

A new default-OFF option for the heads-up NLH cash river (`HorseHoldemRiverRaiseWithTies.ts`): facing a raise, the
call is priced by the Horse's exact win, tie and loss shares against his raises (his own shown river raises once they
differ from people's by more than noise, else people's measured river raises with each player counted once, else
equilibrium), a tie returning half the pot, two-way past the error of the share; a re-raise stands only with the
effective nuts; a river bet by a hand that can only chop becomes a check unless his fold past his tying holdings pays
for it. Tournaments are out of scope. Off: identical (the flag-off check of the pushed head, count in the pull request). Registered by migration 20261213214044 (no switch
row).

Graded once, Evidence NOT MET: the hand replays as check then fold on every seed, and on real hands the board-playing
bets it turns into checks gain (18 changes, +241.7 bb), but it folded one of six winning calls of people's river raises
in the hold-out (bar 85% kept), lost to three of five simulated opponents, read a per-node cost p99 of 3.39 (bar 3),
and its rule "re-raise only with the effective nuts" cost 219.8 bb over 9 changes. Root cause:
docs/horse-root-causes.d/holdem-river-raise-was-called-by-a-hand-that-could-only-tie.md. Authority and grade:
docs/horse-option-authority.d/holdemRiverRaiseIsPricedWithTies.md.
