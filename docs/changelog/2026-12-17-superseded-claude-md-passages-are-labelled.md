# Superseded CLAUDE.md Passages Are Labelled (2026-12-17)

## What Broke

`CLAUDE.md` carried timing passages that read as live orders next to the owner orders that replaced them: section 13 said "Routine server updates activate at **04:00 America/Chicago only**" a few lines below the November 21, 2026 order for a certified cutover every three hours; the November 6 direction ("may activate ONLY in the 04:00-04:05 ... window") appeared twice, at the top and in section 13; the engine-restart pointer and section 2 rule 8 said the engine resets once a day at 04:00.

## Cause

Each later order (November 20 and 21) was added above the older text with a "read every 04:00 as each cycle" note instead of marking the older passages, so an agent reading one paragraph in isolation got the superseded rule.

## Fix

Six minimal labels, no order or law deleted: the two November 6 copies say their 04:00-only timing is superseded by the November 20 and 21 orders; the engine-restart pointer and section 2 rule 8 point at the three-hourly cutover; in section 13 the October 20 activation paragraph is marked SUPERSEDED TIMING, the October 20 preparation paragraph HISTORY, and the October 2026 hourly-to-daily transition paragraph HISTORY (its last DDL-exclusion and scorecard sentences stay current). Window migrations, the nightly schema freeze and the other 04:00-anchor rules are unchanged and still current.

## Verification

Every test that reads `CLAUDE.md` (27 files, 1,370 tests) passes; `node scripts/ci/check-doctrine-freshness.mjs` reports no retired instruction.
