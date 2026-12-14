# Postflop flips are decided by the highest converged EV (horsePostflopFlipsAreDecidedByConvergedEv, ships dark)

Stage 2b of the owner's no-coin-flips ruling, the successor of `horsePostflopIsPricedNeverRolled` (graded Evidence NOT
MET). New Horse option `horsePostflopFlipsAreDecidedByConvergedEv` (default OFF; nothing changes until it is
switched). With it on, postflop only: the rolled bluff sites are priced as stage 1 prices them, the size inside the
engine's own band by the same price; the main equity estimate is converged in a node-keyed stream; and the close EV
mix is replaced by the highest converged EV, always. There is no tie rule and no passive default, and no value price:
the value sites keep today's behaviour and remain owed (stage 2c), as does preflop (stage 3). It implies no other
option. One grade on held-out hands of Dec 11 and Dec 12: see
docs/horse-option-authority.d/horsePostflopFlipsAreDecidedByConvergedEv.md for the verdict.
