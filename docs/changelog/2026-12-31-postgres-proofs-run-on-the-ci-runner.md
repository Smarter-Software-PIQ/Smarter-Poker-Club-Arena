# PostgreSQL proofs run on the CI runner again

**What happened.** The CI runner image now ships PostgreSQL 18. Test files that listed versions up to 16 or 17 found nothing. Some skipped, some returned early with a pass, and their job stayed green (run 53054739212).

**The change.** One finder, `tests/helpers/postgresBin.ts`, reads the installed versions from the machine instead of a list. In CI a missing PostgreSQL is a failure. Every test that skipped or passed without a server now uses it.

**What stops it.** `tests/a-postgres-proof-is-never-skipped-in-ci.law.test.ts`.
