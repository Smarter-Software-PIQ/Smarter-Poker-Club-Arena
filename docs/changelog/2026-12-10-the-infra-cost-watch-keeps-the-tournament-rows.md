# The Infra Cost Watch Keeps The Tournament Rows

Date: 2026-12-10

## What Broke

PR 13081 (migration 20261210073731) and PR 13070 (migration 20261210133823) both changed `public.fn_sp_digest_cost_watch`. They merged three seconds apart.

- 073731 installed first. It added the tournament rows to the Cost Watch with one edit to the `'rows', v_rows,` line, leaving production at md5 1fc60874.
- 133823 had been written against the body from before that edit (pin 81009bb2). The applier therefore refused it on every run with `INFRA_COST_WATCH_PREIMAGE_DRIFT`.
- The applier installs older pending ordinary files first, so every ordinary migration merged after it waited behind it. That included the security migration 20261210154224.

## The Fix

133823 never installed, so it is repaired in place; the applier sends the merged bytes of an uninstalled file.

- Its full body now keeps 073731's line: `'rows', v_rows || public.fn_sp_digest_tournament_watch(p_day),`.
- Its pre-image pin is production's current md5, 1fc608742dec51f8d5b86c8f087949c2.
- Its post-image pin is 233a81f248aa04e068a42b3fecb15cbf, computed on PostgreSQL 16 from the repaired body.

Production's current body was reproduced exactly from 20261207170249 plus that one-line edit, giving 1fc60874. Without this, installing 133823 would have deleted the tournament rows from the digest.

`scripts/ci/test-infra-metrics-and-pinned-pace-postgres.py` now applies the same tournament edit before installing the file, then checks that the rows survive. All 10 checks pass.
