# A migration the branch retired is one it has seen

The merge window holds a migration while main has a newer body of the same function that the branch
does not hold. #14259 retires `20261224105002`, which production refuses, by moving it to
`supabase/retired-unapplied`. GitHub names a moved file by its new path only, so the check read the
old one as unseen, and merging main could not clear it. Every newer migration waits behind that file,
and the engine cutover waits on the migrations.

A file the branch holds under `supabase/retired-unapplied`, and no longer under
`supabase/migrations`, now counts as seen. The list is read only when there would be a hold; if it
cannot be read, the hold stays. Which files may be retired is still decided by
`a-superseded-migration-that-never-installed-leaves-the-active-chain`.
