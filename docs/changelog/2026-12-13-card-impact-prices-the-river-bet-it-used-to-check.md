# Card impact prices the river bet it used to check (omahaCardImpactRiverBetIsPriced, ships dark)

New Horse option `omahaCardImpactRiverBetIsPriced` (default OFF; nothing changes until it is switched). With it and
`omahaCardImpact` on, a PLO4/PLO5 cash river bet that card impact does not class as a value bet is no longer checked
whatever its price: it is priced beside the check and the value bets by card impact's own EV (fold equity, called,
raised) and stands when it is worth at least as much. Not graded yet (window from 2026-12-14 00:00 Chicago; see
docs/horse-option-authority.d/omahaCardImpactRiverBetIsPriced.md).
