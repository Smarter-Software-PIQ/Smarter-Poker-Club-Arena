# The migration rehearsal has a history table

Since #14734 (1:18 PM Chicago, December 27) a pull request's own ordinary migration is rehearsed under the installer's
claim. The claim's triggers read `supabase_migrations.schema_migrations`, which the schema copy leaves out, so every such
pull request was refused with "relation supabase_migrations.schema_migrations does not exist", whatever it changed.

`rehearse-window-queue.sh` now gives the copy that table, empty and with production's columns, before the first file.
`test-window-queue-rehearsal.sh` case 7 installs a file under production's own claim triggers on a copy without the
table, and proves a file that fires the claim check early is still refused.

The first version gave the plain role too few rights on that table, so the next step of the same job (the PL/pgSQL
check, which asks for the table itself) was refused. It now has all of them, and case 7 runs that step's own statement.
