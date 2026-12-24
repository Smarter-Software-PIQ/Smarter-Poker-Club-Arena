# An install does not read a million rows one call at a time (2026-12-24)

Four times from December 18 to 24 one merged migration was cancelled at its
statement timeout while installing, and every later migration waited behind it.
Each had passed every check, because those run on copies with no rows.

`scripts/ci/migration-cost-shape.mjs`, asked before merge and again by the
applier, now refuses two of the four shapes:

- calling a function once per row of a million-row table with nothing to bound
  the rows (`20261218170931`);
- an install-time loop whose only limit is a clock read between passes
  (`20261224043100`).

The other two (`20261218141053`, `20261222061318`) are not caught: no rule
found separated them from good files. Timing a migration's reads on production
before merge is still each author's job.

Evidence: `docs/production-alerts/evidence/merged-migration-waited-to-install/`.
