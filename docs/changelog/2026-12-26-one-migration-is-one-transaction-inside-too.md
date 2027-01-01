# One migration is one transaction, inside too

`20261227002853` (promo chips never expire, #14655) merged at 10:13 PM Central on December 26 and was refused at install:
`migration_applier_claim_unrecorded`. Nothing of it was applied, and every migration that sorts after it waited behind it.

**Why.** The file held two transactions. The applier records a migration in the one transaction it sends, so the file's
first `COMMIT;` ended that transaction before the record was written, and the database refused it. The author needed the
split because `ALTER TABLE` refuses a table whose deferred checks are still waiting after an `UPDATE`.

**Why it merged.** The shared rule asked only that a file opens with `BEGIN;` and closes with `COMMIT;`.

**Now.** The file is one transaction: it runs that one waiting check by name (`SET CONSTRAINTS ... IMMEDIATE`) before the
`ALTER TABLE`. `migrationTransactionShape` counts the `COMMIT;` statements outside function bodies and refuses any number
but one, so the merge check and the applier give the same answer. No other file since November 1 has the shape.
