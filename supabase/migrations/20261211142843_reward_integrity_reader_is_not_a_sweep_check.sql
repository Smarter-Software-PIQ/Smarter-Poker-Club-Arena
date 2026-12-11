-- 20261211142843_reward_integrity_reader_is_not_a_sweep_check
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-11 14:28:43 UTC.
--
-- WHAT WAS WRONG
--
-- fn_ca_orphaned_checks() flags every *_integrity_* function that no cron job,
-- no fn_ca_conservation_sweep call and no exemption accounts for. Since
-- 2026-12-09 it has flagged public.reward_integrity_snapshot_v1(text[],text[]),
-- and fn_ca_orphaned_checks_watch() opened a drift incident for it every day:
-- 778d0d84 (2026-12-10, later retired as aged_out_unverified, which the daily
-- digest then reported as "1 drift incidents are open past their deadline")
-- and e1bedf07 (2026-12-11, open).
--
-- That function is not a Club Arena ledger sweep. It is the World Hub owner
-- reporting reader added by World Hub #3818 / #3819 (2026-12-09,
-- supabase/migrations/20261209165352_reward_integrity_snapshot.sql there): a
-- read-only, service-role, caller-driven snapshot of reward receipts that takes
-- the caller's streak and mission hashes. Nothing should schedule it. This is
-- the same disposition 20261125163000 gave the two World Hub Trivia readers.
--
-- WHAT THIS CHANGES
--
-- One exemption row with the reason. The watcher then finds nothing orphaned
-- and closes its open incident itself, as it did for a1fb53c2 (verified_remeasured).
-- No chips, rows of money or functions change.
--
-- @live-proof: EXISTS (SELECT 1 FROM public.ca_check_sweep_exemptions WHERE proname = 'reward_integrity_snapshot_v1') AND NOT EXISTS (SELECT 1 FROM public.fn_ca_orphaned_checks() o WHERE o.proname = 'reward_integrity_snapshot_v1')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

INSERT INTO public.ca_check_sweep_exemptions (proname, reason)
VALUES (
  'reward_integrity_snapshot_v1',
  'World Hub owner reporting reader (World Hub #3818/#3819): read-only, service-role, caller-driven reward receipt snapshot taking the caller''s streak and mission hashes, not a Club Arena ledger sweep check'
)
ON CONFLICT (proname) DO NOTHING;

COMMIT;
