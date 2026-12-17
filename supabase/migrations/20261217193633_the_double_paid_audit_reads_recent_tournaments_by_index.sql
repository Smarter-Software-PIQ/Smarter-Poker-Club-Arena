-- 20261217193633_the_double_paid_audit_reads_recent_tournaments_by_index
-- @live-proof: (SELECT count(*) = 1 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'idx_tournaments_ended_at' AND i.indisvalid AND i.indisready AND i.indislive) AND (SELECT l.lanname = 'plpgsql' AND 'plan_cache_mode=force_custom_plan' = ANY (p.proconfig) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE p.oid = 'public.fn_tournament_double_paid_obligations(integer)'::regprocedure)
--
-- THE DOUBLE-PAID AUDIT READS RECENT TOURNAMENTS BY INDEX
--
-- Owner lead (Dec 16-17, 2XL since Dec 13): "something reads through a
-- 1.2 GB wallet table start to finish a few times an hour".
--
-- Measured read-only on production 2026-12-17 (counters reset by the
-- Dec 13 restart onto the 2XL):
--   public.wallet_credit_idempotency  358 MB heap + 827 MB indexes = 1.19 GB,
--     about 2.16M rows, 321 sequential scans, 236M rows read by them.
--   pg_stat_statements: the engine's reconciler pass calls
--     fn_tournament_double_paid_obligations(p_hours => 24) through PostgREST
--     (FeeReconciler.auditDoublePaidObligations): 92 calls, 3.2 s mean,
--     300,591 blocks per call, 5.48M of them read from disk.
--
-- Root cause. The function is LANGUAGE sql with SECURITY DEFINER and SET, so
-- PostgreSQL never inlines it and plans its body with p_hours as an unknown
-- parameter. "t.ended_at > now() - make_interval(hours => p_hours)" is then
-- estimated at one third of all 1M tournaments, and EXPLAIN (GENERIC_PLAN)
-- of the body on production is a three-way parallel hash join:
--   Parallel Seq Scan on wallet_credit_idempotency   (all 2.16M keys)
--   Parallel Seq Scan on tournament_payouts           (402 MB)
--   Parallel Seq Scan on tournaments                  (1.57 GB)
-- A parallel scan counts once per process, so each call is three scans of
-- the wallet table: 92 calls x 3 = 276 of the 321. Even with the hours
-- known, tournaments has no index on ended_at alone (only partial ones per
-- status or variant), so a custom plan still read the 1.57 GB heap.
-- The audit has run on every reconciler pass since September; the heap
-- stopped fitting in cache when the Dec 13 2XL move halved memory.
--
-- Fix, with results unchanged:
--   1. idx_tournaments_ended_at, a plain btree on tournaments(ended_at),
--      built CONCURRENTLY (tournaments about 200k pages, under the 1.5M-page
--      ordinary bound; same shape as idx_tournaments_created_at, 20261217164152).
--   2. The function becomes plpgsql running the SAME query through RETURN
--      QUERY with plan_cache_mode = force_custom_plan, so every call is
--      planned with its own hours: the recent tournaments by the new index,
--      their payouts by idx_tournament_payouts_tournament, each key probed
--      by equality on wallet_credit_idempotency_key_pattern_idx.
--   Same columns, same row order (ORDER BY 8 DESC), same now() (transaction
--   start in both languages), same security definer, search path and grants.
--   #variable_conflict use_column keeps every column reference meaning the
--   table column it meant in the sql body.
--
-- Hardening: tests/the-double-paid-audit-reads-recent-tournaments-by-index.law.test.ts
-- and tests/unit/theDoublePaidAuditReadsRecentTournamentsByIndex.pg.test.ts
-- (same answer as the old body on seeded data, and the plan reads no table
-- in full). Changelog:
-- docs/changelog/2026-12-17-the-double-paid-audit-reads-recent-tournaments-by-index.md

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournaments_ended_at
  ON public.tournaments (ended_at);

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $guard$
DECLARE
  v_md5 text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
                  WHERE c.relname = 'idx_tournaments_ended_at'
                    AND c.relnamespace = 'public'::regnamespace
                    AND i.indisvalid AND i.indisready) THEN
    RAISE EXCEPTION 'idx_tournaments_ended_at is missing or invalid';
  END IF;

  SELECT md5(p.prosrc) INTO v_md5
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.fn_tournament_double_paid_obligations(integer)');
  -- b4ac29d1...: the sql body live on production 2026-12-17.
  -- 05e0b920...: this file's own plpgsql body, so a rerun is a no-op.
  IF v_md5 IS NULL OR v_md5 NOT IN ('b4ac29d18cf384d6a6094c8c3bdda09a', '05e0b920c70daedd7fbc44687faad948') THEN
    RAISE EXCEPTION 'fn_tournament_double_paid_obligations(integer) is not the measured body (md5 %)', v_md5;
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.fn_tournament_double_paid_obligations(p_hours integer DEFAULT 24)
 RETURNS TABLE(tournament_id uuid, tournament_name text, player_id uuid, finish_position integer, amount numeric, payments bigint, sources text, excess_chips numeric, last_paid_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
#variable_conflict use_column
BEGIN
  RETURN QUERY
    WITH prize_side AS (
      -- The prize ladder and the three paths that top it up. Bounty sources are
      -- deliberately absent: repeated equal bounty payments are correct.
      SELECT p.tournament_id, p.user_id, p.position, p.amount, p.source, p.paid_at
        FROM public.tournament_payouts p
        JOIN public.tournaments t ON t.id = p.tournament_id
       WHERE p.source IN ('structure', 'reconcile', 'overlay_backpay', 'spin_backpay')
         AND p.user_id IS NOT NULL
         -- Planned with this call's own hours (force_custom_plan), so the
         -- recent tournaments come from idx_tournaments_ended_at, never from
         -- a read of the whole table.
         AND t.ended_at > now() - make_interval(hours => GREATEST(COALESCE(p_hours, 24), 1))
         -- A PAYMENT IS A REGISTERED CREDIT. The key in wallet_credit_idempotency
         -- is what fn_credit_player_wallet_once spends to move the chips; a
         -- payout row without one records a payment that never happened, and
         -- counting it as a second payment accuses a player of being overpaid
         -- with money they never received.
         AND p.idempotency_key IS NOT NULL
         AND EXISTS (SELECT 1 FROM public.wallet_credit_idempotency w
                      WHERE w.key = p.idempotency_key)
    )
    SELECT ps.tournament_id,
           t.name,
           ps.user_id,
           ps.position,
           ps.amount,
           count(*)                                              AS payments,
           string_agg(DISTINCT ps.source, '+' ORDER BY ps.source) AS sources,
           round(ps.amount * (count(*) - 1), 2)                  AS excess_chips,
           max(ps.paid_at)                                       AS last_paid_at
      FROM prize_side ps
      JOIN public.tournaments t ON t.id = ps.tournament_id
     GROUP BY ps.tournament_id, t.name, ps.user_id, ps.position, ps.amount
    HAVING count(*) > 1
       -- More than one DISTINCT source is what makes it two repairers rather
       -- than one path legitimately paying an amount that happens to repeat.
       AND count(DISTINCT ps.source) > 1
     ORDER BY 8 DESC;
END;
$function$;

-- Runs the new body once, over the real last 24 hours, inside a subtransaction
-- that is always undone; any error but the sentinel rolls the migration back.
-- @probe-for: public.fn_tournament_double_paid_obligations
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_tournament_double_paid_obligations(24);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE ALL ON FUNCTION public.fn_tournament_double_paid_obligations(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_tournament_double_paid_obligations(integer) TO service_role;

COMMIT;
