# The Cleanup Gate Follows Its Migrations (2026-12-17)

Lane: club-arena-client.

## What Broke

From about 16:38 UTC every Post-Deploy E2E run stopped at the job "Installed certification cleanup protects live
tables" with `Cleanup function identity differs: public.fn_ca_prepare_post_reset_welcome_certification_fixture(uuid)`.
No production client verdict ran after that.

## Why

`scripts/ci/await-certification-cleanup-safety.mjs` admits a production verifier only when five certification cleanup
functions match pinned `md5(pg_get_functiondef(...))` values. Migration `20261217161515_hot_path_scans_fit_the_2xl_disk`
(PR #13549, installed in production while that PR was still open) redefined two of them:

| Function                                                 | Pinned                             | Production (read 2026-12-17)       |
| -------------------------------------------------------- | ---------------------------------- | ---------------------------------- |
| `fn_ca_prepare_post_reset_welcome_certification_fixture` | `c0c18ff26859194b2ad98d3186b30f1d` | `c94eeac7a2ae2e12dd65391c5a3ffb1c` |
| `fn_ca_prepare_unused_welcome_certification_board_games` | `11c2a704620600fad8b91d50f3b64e1a` | `632ea9844becc88e1e9b4e5e383ec333` |

The other three guarded definitions and the admission helper are unchanged. The gate stops at the first mismatch, so it
reported only the first. The gate had no way to follow a later redefinition except a hand-written special case
(the November 16 settlement migration had one); nothing refused a migration that changed a pinned function.

## Proof The New Definitions Still Protect Live Tables

Production's definitions were read with `pg_get_functiondef` (read-only). For each function the body was diffed against
the same function in `supabase/bootstrap/pokeriq-20261203.sql` (the pre-image). The only differences are:

1. one added comment line, `-- @lifecycle-exclusive-lock: ...` (no code);
2. one probe split in two:
   `EXISTS(SELECT 1 FROM public.hand_history h WHERE h.table_id=ANY(v_tables) OR h.tournament_id=ANY(v_tournaments))`
   became `EXISTS(... WHERE h.table_id=ANY(v_tables)) OR EXISTS(... WHERE h.tournament_id=ANY(v_tournaments))`
   (and the same with `v_board_tournaments` / `v_board_tables` in board games). `EXISTS(A OR B)` over one table is
   `EXISTS(A) OR EXISTS(B)`, so the refusal still fires on every board that dealt a hand.

Putting the old body back into production's own `pg_get_functiondef` text reproduces the pinned md5 exactly
(`c0c18ff2...` and `11c2a704...`). So every other byte, including every live-table refusal, lock and admission check,
is the definition the gate certified. Running the gate's own `PROOF_SQL` against production and passing the row to the
new `classifyProof` returns `ready`.

## The Fix

The gate now has `REDEFINITIONS`: one step per later migration that redefines a guarded function, with its version, name
and the exact post-image md5 of each function it changes. A step's pins apply only when production records that
migration in `supabase_migrations.schema_migrations` (identity checked exactly); an unrecorded step changes nothing.
The settlement special case became the first step; `20261217161515` is the second.

## Hardening

`tests/a-migration-that-redefines-a-gate-pinned-function-updates-the-gate.law.test.ts` reads every migration after the
gate's own (`20261029193107`) and refuses one that redefines a guarded function (by `CREATE FUNCTION` or by patching
`pg_get_functiondef` text and `EXECUTE`) unless the gate names it with a post-image md5 for each function it changes.
A migration that changes a pinned function and leaves the gate behind now fails before merge, not in production
verification.

Process note: `20261217161515` was installed from an open pull request, which CLAUDE.md section 2 rule 11 forbids; PR
#13549 was told about this change.
