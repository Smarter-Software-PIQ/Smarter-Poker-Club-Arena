-- 20270102170908_a_disabled_tournament_trigger_says_why_it_is_off.sql
--
-- A DISABLED TOURNAMENT TRIGGER SAYS WHY IT IS OFF (2027-01-02)
--
-- Seven triggers on public.tournaments are disabled. One says why. Six were
-- created disabled on 2026-09-08, to be switched on once the old engine had
-- drained, by a file that was never installed. The engine went another way, and
-- five of them would now refuse tournaments that finish correctly.
--
-- Read on production 2027-01-02, over the last 7 days: 1,451 finished events,
-- none with a tournament_finish_receipts claim and none with a
-- tournament_place_settlement_batches row, the two things those guards ask for.
-- No final table deal batch exists at all. 34 events in 30 days finished before
-- late entry closed, which the window guard would refuse.
--
-- This writes a comment on those five and changes nothing else: no trigger is
-- enabled, disabled or replaced. The sixth,
-- zzzz_freeze_finalized_tournament_prize_pool, is not commented here, because
-- part of what it was meant to stop has no other guard; that is its own change.
--
-- @live-proof: (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.tournaments'::regclass AND tgenabled='D' AND obj_description(oid,'pg_trigger') LIKE 'Keep DISABLED.%Read 2027-01-02.')=5

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

COMMENT ON TRIGGER aa_guard_tournament_completing_claim ON public.tournaments IS
  'Keep DISABLED. It wants a tournament_finish_receipts claim before COMPLETING, and the live engine has written none since 2026-09-09, so enabling it would refuse every finish. COMPLETED is held by non_satellite_completed_requires_terminal_receipt and satellite_completed_requires_settlement_receipt. Read 2027-01-02.';

COMMENT ON TRIGGER zzzz_tournaments_atomic_place_completion_guard ON public.tournaments IS
  'Keep DISABLED. It wants a tournament_place_settlement_batches row, which the live engine does not write, so enabling it would refuse every ordinary finish. SUPERSEDED by non_satellite_completed_requires_terminal_receipt, whose receipt proves the standings, the payouts, the pool and the closed escrow. Read 2027-01-02.';

COMMENT ON TRIGGER zzzzz_tournaments_atomic_final_table_deal_completion_guard ON public.tournaments IS
  'Keep DISABLED. It proves a deal from tournament_final_table_deal_batches, which has no rows; a deal now settles in fn_complete_tournament_terminal, so enabling it would refuse one. SUPERSEDED by non_satellite_completed_requires_terminal_receipt. Read 2027-01-02.';

COMMENT ON TRIGGER zzzzzz_tournaments_financial_certificate ON public.tournaments IS
  'Keep DISABLED. It wants the same tournament_finish_receipts claim the live engine no longer writes, so enabling it would refuse every finish. SUPERSEDED by non_satellite_completed_requires_terminal_receipt and satellite_completed_requires_settlement_receipt. Read 2027-01-02.';

COMMENT ON TRIGGER zzzz_tournament_pool_finalization_window_guard ON public.tournaments IS
  'Keep DISABLED. The entry window is held by fn_close_tournament_entry_window and fn_close_tournament_addon_period, the doors that finalize a running pool. Enabling this would refuse the finish of an event that plays down to a winner before late entry closes, which finalizes its pool as it settles. Read 2027-01-02.';

DO $still_off$
BEGIN
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.tournaments'::regclass AND tgenabled = 'D'
        AND tgname IN ('aa_guard_tournament_completing_claim', 'zzzz_tournaments_atomic_place_completion_guard', 'zzzzz_tournaments_atomic_final_table_deal_completion_guard', 'zzzzzz_tournaments_financial_certificate', 'zzzz_tournament_pool_finalization_window_guard')) <> 5 THEN
    RAISE EXCEPTION 'one of the five triggers is not disabled: read it again before describing it';
  END IF;
END $still_off$;

COMMIT;
