# The rolled bluff sites are priced, never drawn (horseBluffIsPricedNeverRolled, ships dark)

New Horse option `horseBluffIsPricedNeverRolled` (default OFF; nothing changes until it is switched). With it on, the
flop/turn bluff table, the NLH c-bet / semi-bluff / pure-bluff ladder, the heads-up and multiway river bluff tables and
the V7 barrel plan (intent, continuation, give-up) no longer roll a frequency: each bets exactly when the bet is worth
more than the check on the measured fold of the opponents in the hand, at the midpoint of its size band, and the
decision runs with the three determinism options on. Graded once on held-out Dec 9 hands: Evidence NOT MET (see
docs/horse-option-authority.d/horseBluffIsPricedNeverRolled.md).
