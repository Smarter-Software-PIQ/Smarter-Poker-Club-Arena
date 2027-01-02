# The Checks Say What Is True (2027-01-02)

Production was fine in each of these; the check was not.

| What was red                                                                      | Why                                                                                                                                                                                          | What changed                                                                                                          |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Post-Deploy E2E, "cashier function drift" (53301341121, 53289261443, 53282180934) | The cashier contract was read from the published commit. Migrations are installed from main while the check runs, and an older commit cannot know them.                                      | It reads main's contract; a contract it cannot fetch is an error, never the older copy.                               |
| Club Pages After Publish (53303831694, 53285922717)                               | Club Settings tells an owner why the club cannot be closed while its Horses are out. The certificate plays with that club's Horses at the same time.                                         | That one sentence, on that one page, word for word as the database says it, is not a fault.                           |
| Club Create Certification (53275397811)                                           | A newer publish replaced the app during the check. It was called a failure because the newer app lacked the commit that had retained the older one, a commit with nothing for the app in it. | A certificate stands down for a newer app on main. The publisher's own rule is unchanged.                             |
| A machine that never got the code (three runs)                                    | A run that was cancelled before it had a machine, or was already running again, lists no jobs.                                                                                               | Both have nothing to do. A failed run without jobs is still "could not tell".                                         |
| CI on main, client shard 1 (53307236786)                                          | The tests that read the clock were dealt by alphabet, and each machine ran the same files at all six hours. One had the 3 minute Cashier file six times: 22 minutes in a 20 minute step.     | They are dealt by recorded time, and a machine takes another share at each hour. Every file still runs at every hour. |

Nothing ran about twenty `node --test` files. `scripts/ci/tests-nobody-runs.mjs` finds the ones no workflow, package
script or other test runs, and runs them; a new one needs no line anywhere. One had failed since its guard was deleted
and is removed. `tests/notification-publication.test.mjs` needs PostgreSQL 17 and now runs where that is installed.

Issue #15842: the days December 30, 31 and January 1 are anchored. Issue #15430: the engine test times are refreshed.
