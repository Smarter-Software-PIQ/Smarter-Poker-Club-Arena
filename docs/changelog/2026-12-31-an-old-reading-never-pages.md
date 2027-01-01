# An old reading never pages (2026-12-31)

**What was wrong.** A collector keeps its last numbers when a read fails. That morning it paged the owner for a finished tournament, and six tournament rules were given an age limit. An audit of that fix found the same fault in 24 more rules: ten from the Spin collector (a player waiting, a prize unpaid, the fleet stalled), four for database replication, six for scheduled jobs, three for settlement and one for the money tables.

**The change.** Each of them now needs a reading less than ten minutes old. Every collector already has its own alert that fires from ten minutes, so there is no age at which nothing is said.

**What stops it.** `tournamentsAreObservable.law.test.ts` takes the list of kept numbers from each collector, so a new number or rule is covered the day it is added. `tests/monitoring/old-reading-never-pages.test.yml` and `infra/monitoring/spin-rules.test.yml` play every rule fresh, old, and going old.
