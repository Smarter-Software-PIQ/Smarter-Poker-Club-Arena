# A turn call against an all-in is final (omahaTurnCallAgainstAnAllInIsFinal, default OFF)

2026-12-10, PLO lead-18 worker turn-gap (lane folder plo-lead16-01BNteGa/turn-gap).

The PLO4/PLO5 facing-bet verdict priced a turn call against an all-in bettor (everyone else all in too) as if the
bettor could still bet the river: realization 0.85 / 0.92 and the turn caps. New option
`omahaTurnCallAgainstAnAllInIsFinal` (default OFF, PLO4/PLO5 cash, turn) makes that spot final at its source
(`omahaFacingBetEvSpot`, `omahaNobodyCanBetAfterTheCall`). Off: byte-identical. Registered by migration
20261210224551 (no switch row). Root cause: docs/horse-root-causes.d/a-turn-call-against-an-all-in-was-priced-as-if-betting-continued.md.
Authority and grade: docs/horse-option-authority.d/omahaTurnCallAgainstAnAllInIsFinal.md.

Found while diagnosing the 51 off-price folds against the most frequent PLO5 person that stay folds with
omahaFacingBetPriorIsPeopleMeasured on (lead-18 guard ledger). That diagnosis found the ledger overstated most of
them; see the authority file for what this option does and does not change.
