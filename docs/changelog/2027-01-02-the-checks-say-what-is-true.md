# The Checks Say What Is True (2027-01-02)

Production was fine in each of these; the check was not.

| What was red                                        | Why                                                                                                                                                                                          | What changed                                                                                                          |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Club Pages After Publish (53303831694, 53285922717) | Club Settings tells an owner why the club cannot be closed while its Horses are out. The certificate plays with that club's Horses at the same time.                                         | That one sentence, on that one page, word for word as the database says it, is not a fault.                           |
| Club Create Certification (53275397811)             | A newer publish replaced the app during the check. It was called a failure because the newer app lacked the commit that had retained the older one, a commit with nothing for the app in it. | A certificate stands down for a newer app on main. The publisher's own rule is unchanged.                             |
| A machine that never got the code (three runs)      | A run that was cancelled before it had a machine, or was already running again, lists no jobs.                                                                                               | Both have nothing to do. A failed run without jobs is still "could not tell".                                         |
| CI on main, client shard 1 (53307236786)            | The tests that read the clock were dealt by alphabet, and each machine ran the same files at all six hours. One had the 3 minute Cashier file six times: 22 minutes in a 20 minute step.     | They are dealt by recorded time, and a machine takes another share at each hour. Every file still runs at every hour. |

Nothing ran about twenty `node --test` files. `scripts/ci/tests-nobody-runs.mjs` finds the ones no workflow, package
script or other test runs, and runs them; a new one needs no line anywhere. One had failed since its guard was deleted
and is removed. `tests/notification-publication.test.mjs` looked for PostgreSQL only where the
Ops Mac keeps it, and now takes the one the machine has.

Issue #15842: the days December 30, 31 and January 1 are anchored.

Post-Deploy E2E's "cashier function drift" had the same kind of cause: the contract of an older published commit read
against a database that follows main. #15913 repaired it the same morning.

Dealt this way the clock tests finished, and found one: `tests/unit/tableConfigMttTabOwnerRules.test.tsx` failed from the
hour the day's tournaments close, because #15905 added a second warning to the page and the test expected only one. It
would have failed for everybody that night.

The card artwork observer in `tests/e2e/hero-cards-no-glitch.spec.ts` says "unknown" when the machine draws its frames too
far apart, and that was called a failure: a busy machine refused this very change twice in a row. It now looks again, at
most five times. Artwork that is not ready, a missing card or any other reason still fails at the first look, and five
slow looks fail too.
