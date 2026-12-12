# Interactive Doors and Commander RPCs Are Not Unrun Checks (2026-12-12)

Drift incident `5725b8a4-1376-4f5c-8f1b-692c28bf294d` (`fn_ca_orphaned_checks_watch`, opened 2026-12-12 06:18 UTC) appeared on the 2026-12-12 Daily Digest as `"1 drift incidents are open past their deadline"`.

## Why It Broke

`public.fn_ca_orphaned_checks()` flagged three functions added on 2026-12-11:

1. `public.commander_floor_sandbox_audit(p_venue integer)` (`20261211203500`): Club Commander's service-role single-venue sandbox probe RPC (`GET /api/commander/floor/sandbox-status`). `fn_ca_orphaned_checks()` excluded `trivia_` and `pnm_` prefixes and non-`fn_` `_v<digits>` World Hub RPCs, but omitted the `commander_` product prefix.
2. `public.fn_ca_integrity_review_queue(p_club_id, p_kind, p_days, p_max_hands)` and `public.fn_ca_integrity_escalate_pair(p_club_id, p_kind, p_player_a, p_player_b, p_severity, p_note)` (`20261211150730` + `20261211232145`): `authenticated`-executable Club Arena operator UI doors gated on `public.fn_caller_session_is_live()` and `fn_ca_can_review_club_integrity_queue(p_club_id)`.

Neither repo had a build-time CI law scanning new migration functions against `fn_ca_orphaned_checks()` before merge.

## Root-Cause Fix & Hardening

- **Migration `supabase/migrations/20261212160015_interactive_doors_and_commander_rpcs_are_not_unrun_checks.sql`**:
  - Pins live pre-image `b1b9c861edafb4fcede097c9f00738e7` and verifies post-image `017f27b1667e17a378553ff7cc7b5b98`.
  - Structurally excludes `^commander_` product RPCs and `authenticated`-executable RPCs invoking `fn_caller_session_is_live()` (while keeping `service_role`-only posture audits and every older rule fully intact).
  - Inserts idempotent audit-trail rows in `public.ca_check_sweep_exemptions` for all three functions.
- **Build-time CI law (`tests/an-interactive-door-or-commander-rpc-is-not-an-unrun-check.law.test.ts`)**: fails Vitest/CI before merge if any migration from `20261211` onward adds an unscheduled, uncalled, unexempted check function.
- **Native PostgreSQL 17 proof (`scripts/ci/test-orphaned-checks-and-sms-registry-scrub-postgres.py`, run in `Incident class proofs`)**: verifies red-before on all three functions, green-after on `20261212160015`, structural exclusion of future unexempted `commander_*` and `authenticated` `fn_caller_session_is_live()` doors, continued detection of genuine unscheduled Club Arena checks AND `service_role`-only posture audits mentioning `fn_caller_session_is_live`, and automatic closure of drift incident `5725b8a4` + its `financial_alerts` mirror by `fn_ca_orphaned_checks_watch()`.
