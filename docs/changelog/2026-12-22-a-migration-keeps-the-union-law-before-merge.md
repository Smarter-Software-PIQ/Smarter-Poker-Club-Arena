# A migration keeps the union law before it merges (2026-12-22)

Owner order, Dan, 2026-12-22: harden each of the three money-integrity alerts so it cannot come back.
This is the hardening for the `fn_union_law_selftest` alert of 2026-12-18 (financial_alerts `33400283`).

## What happened then

Window migration `20261217193516` dropped the policy `union_overseer_read` from `public.table_seats`.
That was correct: a wider policy already covered every row it did. `public.fn_union_law_selftest()` still
named the dropped policy. Nothing ran the self-test between the author and production, so the nightly run
at 00:20 UTC on 2026-12-19 reported `oversight_policy_missing` and raised a critical alert.
`20261219040640` taught the self-test the covering policy, and
`tests/union-selftest-agrees-with-table-seats-policy.law.test.ts` pins that one table.

Checked again on 2026-12-22: the self-test is healthy, and a union overseer reads every live seat
(260 of 260, read as the overseer under row security).

## What was still open

The cause was general: any migration can change something the self-test names, and the first thing to
notice was production's own nightly run. The fix above covers `table_seats` only.

## What this adds

`scripts/ci/union-law-selftest-on-copy.mjs`, wired into both rehearsal jobs of
`.github/workflows/window-migrations-install-before-merge.yml` (window and ordinary):

1. Before the install, the schema-only copy's own `fn_union_law_selftest()` is run and its answer kept.
2. After the install it is run again. A breach that was not there before refuses the pull request, names
   the breach, and says to amend the self-test in the same pull request when the change is intended.

Outcomes: PASS, REFUSED (exit 1), UNKNOWN (warning and a NOT JUDGED summary line, exit 0). UNKNOWN does
not block, because the function is production's own running on a copy with no rows; if it cannot run
there, a refusal would stop every migration for a reason no author can repair. Breaches the copy already
has (no rows, no cron jobs) are in both answers and are not held against the pull request.

## Proof

`tests/a-migration-keeps-the-union-law-before-merge.law.test.ts`: the 2026-12-18 shape is refused, a
pre-existing breach passes, an unreadable answer is UNKNOWN, the command's exit codes are exercised
against a stand-in psql, and both jobs are wired before and after their install.

## Not yet proven

The workflow runs main's copy of its tooling, so the new steps first run on the next pull request with a
migration after this merges. Until that run is read, whether the self-test answers on the copy is not
known. If it reports UNKNOWN there, the check is not protecting anything yet and must be followed up.
