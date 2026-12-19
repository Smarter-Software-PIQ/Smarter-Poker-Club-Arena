-- 20261210094722_orphan_watch_exempts_the_reward_integrity_owner_report_rpc.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- fn_ca_orphaned_checks_watch opened drift incident 778d0d84 on 2026-12-10
-- 06:18Z (alerts fn_ca_orphaned_checks_watch and its drift_incident mirror):
-- "1 integrity check function(s) exist that nothing ever runs" naming
-- public.reward_integrity_snapshot_v1(p_streak_hashes text[], p_mission_hashes text[]).
--
-- That function is not an unscheduled check. World Hub installed it on
-- 2026-12-09 (World Hub migrations 20261209165352 / 20261209173628, installed
-- here as 20261209173053 / 20261209174204) as the read-only reporting RPC behind
-- the owner route /api/admin/diamond-liability (src/lib/rewards/financialIntegrity.mjs,
-- docs/FINANCIAL-INTEGRITY-DELIVERY-2026-12-09.md). It runs when an admin opens
-- that page, behind admin and second-factor authorization; it returns a
-- snapshot and has no verdict for a sweep to act on. Its name matches the
-- watch's "integrity" pattern and its array arguments are not on the watch's
-- door-argument list, so the watch counted it.
--
-- The watch's own instruction for this case is an exemption with a reason.
-- This is a reader, like fn_ca_integrity_flags / _hands / _identity_links,
-- which are exempt for the same reason. Nothing else changes: the watch, its
-- pattern and every other candidate stay as they are.

BEGIN;

INSERT INTO public.ca_check_sweep_exemptions (proname, reason, added_at)
VALUES
  ('reward_integrity_snapshot_v1',
   'World Hub owner-report RPC behind /api/admin/diamond-liability (admin + second factor): a read-only snapshot an operator asks for, not a fleet-wide sweep. Nothing to schedule.',
   now())
ON CONFLICT (proname) DO NOTHING;

COMMIT;
