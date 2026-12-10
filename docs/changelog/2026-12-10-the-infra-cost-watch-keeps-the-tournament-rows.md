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

The first repair in PR 13100 reproduced the same tournament edit but its native
fixture replaced the tournament reader with an empty array. Production's reader
returns one row for an unrecorded day or eight rows for a recorded day. The
migration's own probe still expected exactly nineteen base and infrastructure
rows, so the required production-schema rehearsal refused that candidate with
`INFRA_PROBE` (job 149320369494). The transaction rolled back; the existing
production function remained unchanged.

The follow-up makes that probe check nineteen base and infrastructure rows plus
the actual tournament array, including an exact comparison of the appended rows.
It keeps every existing infrastructure position and numeric assertion. The
function body and post-image pin stay unchanged at 233a81f2.

`scripts/ci/test-infra-metrics-and-pinned-pace-postgres.py` now loads the actual
tournament reader and percentage helper from 073731 instead of the empty stub.
It verifies both the one-row unrecorded result (twenty total rows) and all eight
recorded rows (twenty-seven total rows), with exact values and order retained.
Independent PostgreSQL 17 proof reproduced the original stale-pin refusal and
the first repair's probe refusal, then installed the corrected file verbatim.
The probe unwinds its fixture rows, service-only grants remain intact, and
replaying the installed migration refuses at the pre-image pin. Required hosted
checks still qualify the complete candidate before a protected merge.
The existing original-alert PostgreSQL harness invokes this connected fixture
in required accounting shard four; its maintained input census and tournament
law retain that wiring. No new workflow or recurring task was added.
