# 2026-12-18 - a step-away across a Lightning conversion is never stranded

`LIGHTNING_STRANDED_ANCHOR_SEAT` fired on NLH 1.00/2.00 Lightning (warning
4:20 PM, critical 4:45 PM, cleared 5:02 PM, America/Chicago): horse
`be61d864` sat on anchor seat `08ed8b12` (table `d90b1d6a`), sitting out, with
no pool session, from 4:14:51 PM until the seat was cashed out at 5:02:00 PM.

**How it happened.** At 4:13:35 PM the horse played its last NLH hand and
HorseSessionRotator sent it on an ordinary step-away (`engine.sitOut(true)`,
30 s to 3 min). At 4:14:51 PM the game turned Lightning; the conversion enters
only seats that are playing, so this seat got no pool session (correct). When
the step-away ended, `engine.sitOut(false)` set the engine's memory to
playing and asked `fn_cash_seat_sitout(..., false)`, whose I'm Back branch
raised `SESSION_CHANGED` for any Lightning seat without an open pool session.
The row stayed sitting out and could never be sat back in; the engine's memory
said playing, so the parked anchor's five-minute sit-out clock never ran.
Nothing stood the seat up for 47 minutes. It happens only when a step-away (or
any sit-out) straddles a conversion: once in the last seven days.

**Not the Backup refusal.** Backup run 50398928236 refused `68d5f0b846ad` for
sixteen `never_entered` seats of the same game, a seed artifact (a copied
Lightning game has no pool) fixed in #13706. The Backup check
(`_query_lightning_eviction_invariants`) skips sitting-out seats, so this seat
was never part of that refusal, and the check is unchanged.

**Fix, held two ways.**

1. `20261219020347`: I'm Back on a Lightning anchor that is sitting out with no
   open pool session clears the sit-out and enters the pool through
   `fn_lightning_pool_enter` (every gate: responsible gaming, restrictions,
   closed joins, the open cash session, live eligibility) in the same
   transaction. If that door refuses, `SESSION_CHANGED` is raised as before and
   the seat stays sitting out: never playing without a pool. A seat barred from
   the game is refused as before. Pre-image md5 pinned, post-image checked equal
   to the three declared replacements, grants unchanged. Rehearsed on the
   schema-only copy: the sit-back returns a pool session anchored on the seat,
   one open session after the deferred trigger, a barred seat is refused and
   stays sitting out.
2. `ServerTableEngineBase.restoreRefusedSitBack`: a sit-back the database
   refuses with a declared refusal (P2S01, P2S02) puts the engine's memory
   back to sitting out, so the ordinary five-minute clock cashes the seat out
   instead of holding it.

Law: `server/src/engine/aRefusedSitBackKeepsTheSitOutClock.law.test.ts` (fails
on the old engine; pins the migration's shape).

**A version production already held.** The fix was first reserved as
`20261219002107`, the same second another lane installed `scheduled_job_watch`
straight into production under that version (no file in the repo). The installer
answers "already installed?" by version, so the fix would have merged and been
skipped as ALREADY-APPLIED, and the window rehearsal skipped it for the same
reason. It moved to `20261219020347`, and
`scripts/ci/check-migration-version-free-in-production.mjs` now refuses, in the
window rehearsal's ordinary job before merge, any migration whose version
production records under another name (law:
`tests/a-migration-version-production-holds-for-another-is-not-free.law.test.ts`).
