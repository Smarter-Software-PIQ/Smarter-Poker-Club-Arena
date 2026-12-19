# 2026-12-18 - a Backup copy taken while Lightning runs refused a healthy build

Backup run 50398928236 refused `68d5f0b846ad` with
`lightning_eviction_invariants_failed`: sixteen seats of NLH 1.00/2.00 Lightning,
every one `never_entered`. Production was healthy at the same time: every seat
of both running Lightning games had its pool session.

**Cause.** The seed copies a Lightning game and its horses' seats, but not its
pool (`lightning_pool_session` matches the extractor's `session` exclusion, and
its hands and reservations stay in production). A game copied in `lightning`
therefore had seats with no pool. No certified copy since the check arrived on
December 13 had been taken while a Lightning game ran; prime time now runs
Lightning every evening, so every evening certification would have been refused.

**Fix.** `cmd_seed` returns such a game to `must_move` on the isolated copy,
the state production gives a game whose pool has closed: next epoch, Lightning's
own table halt lifted, no seat or stack touched. The engine under test converts
it to Lightning itself. A game that has an open pool session is left as copied,
and the stranded-seat check is unchanged.
