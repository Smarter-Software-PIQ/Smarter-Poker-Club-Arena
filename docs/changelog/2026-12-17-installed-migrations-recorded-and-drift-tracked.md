# Eighteen Direct Applies Recorded, And Drift Named Within The Hour (2026-12-17)

Lane: migrations-and-release.

## What Broke

`Installed and merged migrations agree` (`.github/workflows/migration-ledger-reconciled.yml`, step
`check-applied-migrations-are-recorded.mjs --fail --grace-hours 24`) failed on every pull request and every push to
main from about 2026-12-13 16:36 UTC: production held 18 migrations that no file on Club Arena, World Hub or Club
Commander `main` carried.

| Version | Name | What it did | Where the recorded bytes came from |
| --- | --- | --- | --- |
| 20261212163655 | commander_test_week_20261212_auto_runner | `smarter_private.commander_test_week_tick()` and pg_cron job `commander-test-week-auto-runner` (every 2 minutes) | production only |
| 20261212172402 | commander_test_week_20261212_varied_runner | replaces that tick function | production only |
| 20261213042741 | commander_seat_open_calls | `commander_seat_open_calls` table and four seat-open RPCs | author file `20261213043000_commander_seat_open_calls.sql`, Commander branch `agent/01a26d11/seat-open-delivery`, byte-identical |
| 20261213051243 | commander_automatic_seat_call_sms_opt_in | SMS opt-in in `commander_claim_seat_open_call` | author file `20261213044000_...`, same branch, byte-identical |
| 20261213062417 | commander_seat_open_call_privileges | grants on the seat-open table | author file `20261213053000_...`, same branch, byte-identical |
| 20261213103345 | commander_seat_open_sms_readiness | SMS readiness in `commander_release_seat_occupancy` | author file `20261213060000_...`, same branch, byte-identical |
| 20261213103347 | commander_prelude_inbound_receipts | `commander_sms_inbound_receipts` and `commander_sms_join_waitlist` | author file `20261213061000_...`, same branch, byte-identical |
| 20261213110317 | expand_commander_tournament_types_for_template_library | widens a CHECK on `commander_tournaments` | production only |
| 20261213173105 | commander_r7_deadlock_rpcs_and_invites_delete | three Commander floor RPCs | production only (a split of Commander main's 20261213170000) |
| 20261213173121 | commander_r7_invites_and_closed_games_constraints | RLS and constraints for the same change | production only (the other half) |
| 20261213203934 | commander_rewards_engine_v2_schema_and_tables | reward tiers, two reward tables | production only (a condensed form of Commander main's 20261213110000) |
| 20261213204033 | commander_rewards_engine_v2_rpcs | three reward RPCs | production only |
| 20261213230528 | commander_member_ops_17_suite | enrollment and member-merge RPCs, `commander_sister_exclusion_hashes` | production only |
| 20261213230722 | commander_phase5_forensic_hardening | `commander_adjust_card_minutes`, `log_audit_event` | production only |
| 20261213230947 | commander_merge_rpc_audit_category_fix | audit category in `commander_merge_duplicate_members` | production only |
| 20261214040354 | commander_enroll_member_bundle_checkout | `commander_enroll_member_bundle` | production only |
| 20261215022636 | club_invite_chip_offers_table | World Hub KINGS CLUB invite offers table | production only (World Hub recorded the combined change as its 20261215022753) |
| 20261215022659 | club_invite_chip_offers_claim_rpc_and_seed | `fn_claim_club_invite_chip_offers` and the 19 pending 25-chip offers | production only |

Every file is the exact bytes of `array_to_string(statements, chr(10))` and hashes to
`public.fn_ca_migration_text(<version>)`; each has a row in `scripts/ci/recorded-migrations.manifest.json` with what
production holds for every guard finding. Nothing is replayed: the applier answers ALREADY-APPLIED for each version.

## The Exact Cause

Every one of the 18 history rows has `created_by` = the owner's Supabase account: they were applied through the Supabase
management API (the MCP `apply_migration`) by agent sessions, not by the merged-main installer, which inserts its own
history row with no `created_by` under `application_name = apply-recorded-migration`. Two lanes did it:

- the Club Commander lanes (the seat-open delivery session `agent/01a26d11`, the same session as Club Arena PR #13334,
  and the R7, rewards v2, member ops and phase 5 work of 2026-12-12 to 12-14). Their files either never merged (the
  seat-open branch) or were committed to Commander main under a different version and a different shape (split or
  condensed), so no name or version matched;
- the World Hub Phase 24 KINGS CLUB invite lane, which applied the table and the claim RPC separately and then recorded
  only a third, combined file under a later version.

CLAUDE.md section 2 rule 11 already forbade this in Club Arena, but the rule lives in this repository, the applying
lanes work in the sibling repositories, and the only signal was this repository's pull-request check after its 24-hour
grace: the drift was invisible for a day and then blocked every Club Arena pull request with no applier named. The
twice-daily `Applied Migrations Are Recorded` issue (#6782) was no reader either: its count was
`grep -cE '^[0-9]{14}'` against lines indented by two spaces, so it always read 0, and `|| echo "?"` appended a second
line, so every comment said "Still drifting (~0\n?)".

## The Fix

- 18 byte-exact recordings and their manifest rows.
- `20261217154244_index_the_commander_foreign_keys_the_direct_applies_left_uni.sql`: three foreign-key columns those
  applies created without an index (`commander_sms_inbound_receipts.venue_id`,
  `commander_reward_point_adjustments.member_id`, `commander_reward_tier_events.member_id`, read unindexed on production)
  get one, built CONCURRENTLY. The recordings cannot gain a line, so the index is a forward migration and
  `tests/unit/newMigrationsSecurityDefinerAndFkIndex.law.test.ts` requires it to cover each grandfathered recording.
- `tests/phase4-db-headroom-and-migration-hygiene.law.test.ts` no longer asks a verified recording the three apply-time
  rules (one transaction, `SET LOCAL lock_timeout`, concurrent index builds), exactly as
  `tests/unit/aMergedMigrationIsInstallable.test.ts` already did: a recording is never sent.

- `scripts/ci/check-ui-dollar.mjs` reads a verified recording as history, exactly as it reads a file before
  `SQL_SINCE`: its bytes can never change, so its copy is judged on the live catalog and written in the manifest row.
  20261214040354 still writes `Buy-In: $%s` into `commander_cash_transactions.notes`, a Club Commander venue's
  real-money cash ledger that no Club Arena surface reads; that live text belongs to the Commander lane and is named in
  its manifest row. Pinned by `tests/unit/aRecordingIsJudgedOnTheLiveCatalog.test.ts`.
- `Production's DDL guards pass before merge` refused two recordings for CHECK constraints production had held since
  2026-12-13; the N-1 guard now skips a version production holds (separate pull request, see
  `docs/changelog/2026-12-17-the-n-minus-1-guard-skips-what-production-holds.md`), because that check runs main's code.

## Hardening: Why Not A Database Refusal

A database control was examined and is not safe. The management API session logs in as `postgres` with
`application_name = 'mgmt-api'`, and it is the ROUTINE install route of World Hub and Club Commander (268 history rows
since 2026-12-01 carry `created_by`) as well as the owner's own dashboard and MCP tool. An event trigger refusing
management-API DDL without a recorded reason would refuse every sibling-repository install the moment it landed, in
repositories this lane cannot change in the same release, and a trigger cannot know whether the applier will record the
file afterwards, which is the obligation that was missed. Existing triggers (`ca_release_freeze_refuses_mgmt_api_ddl`,
`ca_live_tables_refuse_manual_ddl`) already refuse it where it is dangerous.

So the control is in the repository, where the obligation is:

- `scripts/ci/installed-migration-drift-issue.mjs` and the new job `installed_migrations_have_files` in
  `production-integrity-audit.yml` (its existing hourly timer, no new timer) keep ONE `migration-drift` issue naming
  every installed version with no file older than an hour, when it was applied (Chicago), the identity that applied it
  (from `schema_migrations.created_by`), the lane its name points to and the hours left before it fails every pull
  request; the first clean run closes it. The applying lane now has about 23 hours of named warning instead of none.
- The twice-daily workflow's count reads the indented gap lines and says "?" only when the log is unreadable.

## Rehearsal From A Cloud Session

`scripts/dev/rehearse-migration.sh` stripped `GH_TOKEN` before every `gh` call and read the repository with
`gh repo view` (GraphQL). In a cloud session the ambient token is the only identity and GraphQL is refused, so every run
ended "UNKNOWN: the repository could not be read from GitHub". It now decides exactly as `scripts/agent-push.sh` does
(strip the token only when `gh` has its own login, so the owner's Mac is unchanged) and reads the repository over REST.
Pinned by `tests/unit/rehearsalUsesTheAmbientTokenInTheCloud.test.ts`.

## Pins

- `tests/unit/installedMigrationDriftIssue.test.ts`
- `tests/unit/rehearsalUsesTheAmbientTokenInTheCloud.test.ts`
- `tests/unit/newMigrationsSecurityDefinerAndFkIndex.law.test.ts` (new case)
- `scripts/ci/spent-dss-recording.mjs` `DSS_WORKFLOW_SHA256` moved with the one changed COUNT line.

## Left For Their Owners

- pg_cron `commander-test-week-auto-runner` still runs every two minutes (Commander lane decides whether the test week
  continues).
- 19 KINGS CLUB invite offers (475.00) are all still `pending` (World Hub lane).
- `commander_enroll_member_bundle` still writes a dollar sign into the Commander venue cash ledger note (Commander lane).
