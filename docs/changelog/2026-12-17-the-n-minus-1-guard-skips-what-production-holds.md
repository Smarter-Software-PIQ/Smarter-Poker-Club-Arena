# The N-1 Guard Skips What Production Already Holds (2026-12-17)

Lane: migrations-and-release.

## What Broke

`Production's DDL guards pass before merge` (required) refused pull request #13528, the byte-exact recording of 18
Commander and World Hub migrations production already ran, with three `[n-minus-1-compat] REFUSED` lines: CHECK
constraints added without NOT VALID in 20261213110317 and 20261213203934. Production had held those constraints since
2026-12-13. A recording can never gain the two-phase form or a `-- @n-minus-1-safe:` line: its bytes are what ran.

## Cause

`scripts/ci/check-migration-n-minus-1-compat.mjs` (added in the 2026-11-28 N-1 work) judges every changed migration as
if it would be sent. A file whose version production holds is never sent again: the applier answers ALREADY-APPLIED.
`scripts/ci/plpgsql-check-changed.sh`, in the same workflow, learned this for #12438 on 2026-11-29 and reads
production's installed list; the N-1 guard, written the day before, never did.

## Fix

The guard takes `--installed <versions.txt>` and lists a changed file whose version is in it as INSTALLED instead of
judging it. `window-migrations-install-before-merge.yml` passes the capture job's `installed.txt`, read from production
itself, so a pull request cannot excuse its own new DDL. Without the list, or unreadable, every file is judged as
before.

## Pin

`tests/unit/nMinus1SkipsWhatProductionHolds.test.ts`: judged without the list or when the version is not installed,
skipped only when production holds it, the workflow passes production's list.
