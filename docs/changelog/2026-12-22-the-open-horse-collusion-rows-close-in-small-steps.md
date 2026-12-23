# 2026-12-22: the open Horse collusion rows close in small steps

Owner ruling (Dan, 2026-12-22): "there can never be collusion if its against a horse".

## What was left

`20261222170143` made `collusion_tracking` refuse a pair that includes a Horse and
closed 36,000 old rows. Measured on production at 19:18 UTC, 390,058 were still
open: 380,422 TIMING_CORRELATION, 9,621 CHIP_DUMP, 10 WIN_RATE_ANOMALY, 5 SOFT_PLAY.

## What changed

Migration `20261222195000` adds `smarter_private.collusion_horse_rows_close_step`
and the pg_cron job `collusion-horse-rows-close-once`. The job closes 10,000 rows
a run with a 3 second budget, every second minute from :06 to :48, so it stays out
of the hourly break and the engine window. Closed rows keep their history (`cleared`,
with the reason in `notes`). The first run that finds nothing left unschedules the job.

The 48 open rows between two people are not touched. They are the owner's to decide.

`docs/BANKROLL-CHALLENGE-RULES.md` said any unreleased `ca_promo_integrity_cases`
row ends a Bankroll Challenge. It now states the rule installed by `20261222170143`:
only a proven, strictly heads-up case above zero between two people counts.

## After it finishes

The job is listed in `docs/attestation/cron-roster.tsv` because the roster law asks
for it. When it has removed itself, a follow-up change takes it off that list.

Pinned by `tests/the-open-horse-collusion-rows-close-in-small-steps.law.test.ts`
(real PostgreSQL).
