# 2026-12-23: a Horse option that is off says why

Every registered Horse option that is not on now carries one `- Off status:` line in its file under
`docs/horse-option-authority.d/`: dead, booked with a date, owner hold, needs a test, or acts with its parent, with the
reason. 50 options had no file and got one. `omahaRiverBluffRollIsPriced` and `holdemTournamentIcmCacheIsTableShared` no
longer claim "Evidence MET": both failed after that claim was written. No switch row and no Horse decision changes.

A law (`server/src/engine/anOffHorseOptionStatesWhy.law.test.ts`) keeps it that way,
`scripts/ops/horse-option-off-status.mjs` lists bookings whose date has passed, and the records PR of a switch-off adds
the line. Root cause: `docs/horse-root-causes.d/an-off-option-did-not-say-why.md`.
