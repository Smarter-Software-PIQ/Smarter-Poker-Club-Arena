# 2026-12-27: the rehearsal copy has a migration history

**What broke.** Since #14734 a changed ordinary migration is rehearsed inside production's real applier claim. The
claim's trigger reads `supabase_migrations.schema_migrations`. That schema belongs to the platform and is not dumped, so
the copy does not have it. The first pull request with an ordinary migration after that merge (#14738) was refused with
`relation "supabase_migrations.schema_migrations" does not exist`, and every later one would have been.

**Fix.** `rehearse-window-queue.sh` creates the table on the copy, empty and with production's columns, when it is
missing. `plpgsql-check-changed.sh` has done the same since November 21.

**Checked.** `test-window-queue-rehearsal.sh` case 7 installs a changed ordinary file through the claim on a copy without
that schema. It fails with the same error without the fix, and all seven cases pass with it.
