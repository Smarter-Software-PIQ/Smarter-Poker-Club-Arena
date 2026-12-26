# A Dropped Function Re-checks Its Callers (2026-12-23)

On 2026-05-13 a cleanup dropped `calculate_session_comps(uuid)` as unused. A
trigger function still called it. PostgreSQL records no dependency for a call
made inside a function body, so the drop succeeded, and every Club Commander
checkout was rolled back until December.

The plpgsql_check rehearsal re-checked a body when a table it reads changed. It
did not look at a dropped function, so the same file would have passed today.
`plpgsql-check-changed.sh` now reads `DROP FUNCTION` in the changed migrations
and re-checks every body that calls a dropped name, against the same baseline:
an error that was there before the install stays a record, a new one fails. A
SQL-language caller, which plpgsql_check cannot read, fails when no function has
that name any more.

Dropping a function together with its callers passes, and so does dropping and
recreating it. The workflow proves all three on fixtures
(`fixtures/plpgsql-check/dropped-function/`), the first of them the May drop.

Limits: a call written inside a dynamic `EXECUTE` string is not proved, and the
rehearsal sees only the functions in its schema copy.
