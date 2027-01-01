# A fix is proved on the body the migrations leave (2026-12-31)

**What was wrong.** The December 31 database fixes were each undone by a later migration in a scratch copy, one at a time. Nine of them went unnoticed: the Diamond burn, tournament statistics, the unpaid jackpot drop, the cheat-timing check, the recovery notice, the intended wait, the refused private close, the private refund time, and the private Spin wait when its rule was kept in words only. Their proofs install the one migration that made the fix, so a later one that writes the function again without it stayed green. Three more were held by a word search alone. The workflows that run the scripts are not required checks.

**The change.** Every one of those proofs now runs in a required check on the function as all migrations together leave it, and refuses the body the fix replaced. A private match's close is played beside the rule that refused it 14 times.

**Found beside it.** Five older PostgreSQL proofs had never run in CI. Their tests looked for PostgreSQL 17, pg_cron or a database on port 54322 on a runner that has none of them, and passed; or only read the words of a script nothing started. They cover rebuy and add-on money, the Monday payout minute, the ante past the last blind level, the lease heartbeat and shared hand links. A required job runs them now, and a sixth starts its own server.

**What stops it.** `tests/a-fix-is-proved-on-the-body-the-migrations-leave.law.test.ts` and `tests/a-postgres-proof-is-never-skipped-in-ci.law.test.ts`.
