# 2026-12-28: an Omaha cash Horse no longer has the value rule fold a tiny-bet call its own bar made

The cash half of the second rule of the Dec 27 tournament repair. Hand 63190585 (Dec 22, PLO4 cash): a 164 big-blind
river pot, a bet priced 3.6%, the Horse's estimate 7.2%, its own bar cleared at 5.0%; the facing-bet value rule
(`omahaFacingBetEv`) folded it. That rule prices every bet under 40% of the pot in one size bucket, so a bet of a
twentieth of the pot is read as the range of a bet of 39%. Live on Dec 28 the same rule stood behind the paired-board fold and would have folded
hand 63630269 (PLO5 cash, a flush, its last chips at 14%) after that fold was repaired.

Repair (no new option, no fitted number): in Omaha high cash on one ordinary board (no bomb pot, not Hi-Lo), when the
call is under 0.15 of the final pot and under 0.15 of the stack (or all in at a true price under 0.15), the value rule
does not turn the call the bar made into a fold (`tokenCallBarCallStandsInOmahaCash`). It can only keep a call; it adds
no bet or raise; the cash curve itself is what it was. Switching `tokenCallPrice` off turns it off. The cause itself,
the missing size bucket for bets under 15% of the pot, is recorded in
`docs/horse-root-causes.d/the-value-rule-has-no-size-bucket-for-a-tiny-bet.md` and is not closed by this guard.
