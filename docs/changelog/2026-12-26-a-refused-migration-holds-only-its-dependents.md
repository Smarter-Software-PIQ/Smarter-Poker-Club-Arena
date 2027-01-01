# A refused migration holds only what may depend on it

## What happened

On December 26 at about 4:19 AM Central production refused
`20261226012415_unplayed_promo_chips_go_back_and_owners_see_who_deposits.sql`
on its own statement timeout (clean rollback). Every Apply Merged Migration run
first sends each older pending file and stopped at that refusal, so every newer
merged file failed too, for about three hours, until the file was repaired.

## Why the order was that strict

`install-older-merged-first.mjs` (incident 90972d77, 2026-11-21) installs merged
files in version order because a newer file sent over a missing older one can be
an inversion: the older `CREATE OR REPLACE` later overwrites the newer, an md5 or
chain guard refuses, or the newer file uses what the older one creates. It never
asked whether two files have anything to do with each other.

## The rule now

A newer file may be sent past an older one that is not installed only when:

1. the older file's outcome is a **proven refusal**: the applier printed its own
   `[apply] REFUSED` line, and `schema_migrations`, read again afterwards, does not
   hold the file. Exit 1 alone is not proof: a crash exits 1, and so does a file
   that committed and then failed its live proof. Those, and every UNKNOWN, stop
   the run with nothing more sent;
2. `scripts/ci/migration-independence.mjs` answers **independent**: both texts were
   read completely, and no object of either (function, table, view, trigger, type,
   policy, index, constraint, named column) appears anywhere in the other, comments,
   strings, bodies, `@replaces-md5` and `@live-proof` lines included. A table both
   only read counts, because the refused file will come back with different text;
3. it is also independent of every file that is itself waiting.

**Dependent** and **could not tell** are separate answers in the log and both wait
as before. Could not tell: SQL built at run time (`EXECUTE`, which includes every
DO block that rewrites a function), DDL in a DO block, a computed or scanned
catalog name, whole-schema statements, `CASCADE`, a `CONCURRENTLY` preamble, an
unknown statement, unbalanced quotes; and a newer file that changes rows or runs a
function it does not define while it installs.

The drain that follows a successful target applies the same test against what is
still pending below it. After a refusal nothing more is sent once the phase's three
minutes are spent, so one job never sits through two database waits. Nothing is
retried and nothing watches.

The repaired older file installs afterwards: neither the ordering step nor the
applier compares its version with the newest installed one; both ask only whether
that file is recorded.

## What it would have done on December 26

Nothing. None of the six files behind it would have passed. 20261226012415
rewrites three functions through `EXECUTE`, so what it touches cannot be proven
from its text. Read by hand, two of the six had nothing to do with it:
20261226022504 (a paid jackpot share closes its alert) and 20261226024815 (a dead
cash hand is closed on the first ask). 022504 rewrites a function through
`EXECUTE` too, so 024815 would also have waited for 022504. The other four
(024124, 044347, 044400, 045607) name tables or functions 012415 names.

On the 321 migrations of December 20 to 26, taking each in turn as the refused one
and the six files after it as waiting, 38 refusals would have let at least one file
pass. About a third of recent migrations use `EXECUTE`; that is the main limit.

Had 20261226024815 been the refused file with only 20261226044400 behind it, that
one would have installed.

## Limits

Objects reached only through another function or trigger, named in neither text,
are not seen. They cannot change which definitions end up installed; a newer file
that would run anything of the kind while it installs is could-not-tell.

## Tests

`tests/a-refused-migration-holds-only-its-dependents.law.test.ts` replays the real
December 26 files, each hazard above, and the real script with a stand-in applier
and history. `tests/an-older-merged-migration-installs-first.law.test.ts` keeps
every ordering case; its wording now names the exception. No production run was
made: the first refusal after merge is the live proof.
