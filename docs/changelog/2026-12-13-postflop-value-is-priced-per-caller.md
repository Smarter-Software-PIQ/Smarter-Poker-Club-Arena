# Postflop value bets are priced per caller, never rolled (horsePostflopValueIsPricedPerCaller, ships dark)

Stage 2c of the owner's no-coin-flips ruling. New Horse option `horsePostflopValueIsPricedPerCaller` (default OFF;
nothing changes until it is switched). With it on, postflop only: stage 2b's parts (the bluff price, the converged
estimate, the highest converged EV at the close V38 decisions, the bluff size by price inside the engine's band) under
this option's own name, plus the value sites priced instead of rolled: the lead, the slowplay, the third-barrel and
dangered checks, the dominated-flush check, the river block bet and overbet, thin value, the value raise and the value
sizes. Each opponent's fold share and the equity when he calls come from one model of his range on the board, the
payoff counts every set of callers, and every size of the site's own band is priced. It does not read
`omahaValueRollIsPriced`, has no tie band and no passive default, and implies no other option. Bars were hashed before
any grade data existed; the one grade runs later on hands from Dec 14 (see
docs/horse-option-authority.d/horsePostflopValueIsPricedPerCaller.md). Preflop (stage 3) is still owed.
