# A branch behind main still runs its engine tests

Since #14362 (02:39Z on December 25), `ci.yml` reads a new classifier answer,
`engine`, to choose between the eight Server Engine shards and the engine tests
that read the repository. A pull request runs main's workflow with its own
branch's classifier. A branch cut before #14362 publishes no `engine`, and the
empty value matched neither job. Both were skipped, and the required
`Server Engine` check failed with "unexpectedly skipped". The check was right to
refuse: no engine test had run.

It failed four alert fixes that night (#14378, #14380, #14381, #14383). One of
them stops a cashed-out player being dealt the next hand.

An empty `engine` beside `server == 'true'` now runs the eight shards, which is
what those branches ran before. The other cases are unchanged.

`tests/a-database-change-runs-the-engine-tests-that-read-it.law.test.ts` now
evaluates both jobs' real conditions for seven classifier answers. On the old
workflow it fails for the older branch: neither job runs.

The same law file wrote a temporary test into `server/src` while it ran. Tests
beside it list that tree and read every file in it, so one could meet the file
as it was removed: `vip-is-bought-with-money-only` failed that way on this
branch's first run. The probe now runs in its own temporary copy.
