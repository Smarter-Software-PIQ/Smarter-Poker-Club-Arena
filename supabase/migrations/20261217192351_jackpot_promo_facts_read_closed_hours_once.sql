-- 20261217192351_jackpot_promo_facts_read_closed_hours_once.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- ============================================================================
-- JACKPOT PROMO FACTS READ CLOSED HOURS ONCE
-- ============================================================================
--
-- WHAT WAS WRONG, MEASURED ON PRODUCTION 2026-12-17
--
-- The Bad Beat Jackpot page (src/pages/BadBeatJackpotPage.tsx) calls
-- fn_bbj_promo_facts(pool) on every load, for EVERY viewer, beside
-- fn_bbj_pool_facts. As a signed-in operator (KingFish) on the Midway union
-- pool f9806a7f it took 6,725 ms (pg_stat_statements: 76 calls, 339,421 ms).
--
-- The function summed every contribution the pool ever received, twice:
--
--     sum(promo_portion)                     over all 5,271,592 rows
--     sum(promo_portion) / sum(amount) * 100 over the same rows again
--
-- and it did so even for a player who is not staff of the pool, because the
-- final SELECT joined the flow CTE before deciding to return NULLs. The pool
-- grows by about 3,050 rows a day; every row older than the current hour
-- never changes.
--
-- HOW IT GOT THIS WAY
--
-- 20261003215434_jackpot_facts_read_closed_hours_once built the per-pool,
-- per-closed-UTC-hour rollup public.bbj_pool_contribution_hours for
-- fn_bbj_pool_facts (5.6 s to 3.5 ms) and its header said that
-- "fn_bbj_promo_facts and every money path are untouched". The rollup carried
-- only count, sum(amount) and min(created_at), so the promo read had nothing
-- to read from and stayed a full scan that grew with every hand.
--
-- THE FIX
--
--   * The rollup gains two columns per closed hour: promo_total
--     (sum(promo_portion)) and promo_base (sum(amount) over the rows whose
--     promo_portion is not NULL, the denominator of the observed rate). NULL
--     means "not summed yet".
--   * One filler, fn_bbj_pool_hours_fill(pool, cut), now owns writing the
--     rollup: missing closed hours (with their promo sums), and at most 72
--     not-yet-summed hours per call, oldest first, under the same per-pool
--     advisory key the invalidation triggers take. fn_bbj_pool_facts (every
--     jackpot-page viewer) and fn_bbj_promo_facts both call it, so the hours
--     cached before this migration are summed within the first page loads.
--   * fn_bbj_promo_facts answers a caller who is not staff of the pool's club
--     or union without reading any contribution. For staff it reads summed
--     closed hours from the rollup, any hour still not summed from its own
--     rows (an hour-bounded range read that disappears once healed), and the
--     open tail (created_at >= cut) live. Same signature, same columns, same
--     NULL-for-non-staff contract, same purse and sweep reads, same rounding.
--     VOLATILE because it may fill the rollup.
--   * Sums of hourly sums of numeric are exact, so contributed_all_time and
--     observed_rate_pct are the same numbers the full scan gave.
--
-- Invalidation is unchanged: a contribution stamped before the current hour
-- drops the pool's cached hours from that hour onward, and any UPDATE, DELETE
-- or TRUNCATE of bbj_contributions drops the pool's rollup; the next read
-- refills those hours with the promo columns included.
--
-- LOCKS AND TIME
--
-- Nothing is backfilled at install: the applier's ordinary transaction budget
-- is 12 s and one pass over the 6.46M contributions is 7.0 s cold. The
-- install is two metadata-only ADD COLUMNs on the small reporting rollup
-- (about 6,200 rows, never read by a money path) and three function swaps.
-- bbj_contributions is not touched; the hand path never waits.
-- ============================================================================

-- @live-proof: (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.bbj_pool_contribution_hours'::regclass AND attname IN ('promo_total', 'promo_base') AND NOT attisdropped) = 2
-- @live-proof: (SELECT l.lanname FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.oid = 'public.fn_bbj_promo_facts(uuid)'::regprocedure) = 'plpgsql' AND position('fn_bbj_pool_hours_fill' in pg_get_functiondef('public.fn_bbj_promo_facts(uuid)'::regprocedure)) > 0
-- @live-proof: position('fn_bbj_pool_hours_fill' in pg_get_functiondef('public.fn_bbj_pool_facts(uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_bbj_pool_hours_fill(uuid, timestamp with time zone)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- 1. The rollup learns the promo sums. NULL = not summed yet.
ALTER TABLE public.bbj_pool_contribution_hours
  ADD COLUMN promo_total numeric,
  ADD COLUMN promo_base  numeric;
COMMENT ON COLUMN public.bbj_pool_contribution_hours.promo_total IS
  'sum(promo_portion) of the hour''s contributions. NULL until summed; fn_bbj_pool_hours_fill sums such hours.';
COMMENT ON COLUMN public.bbj_pool_contribution_hours.promo_base IS
  'sum(amount) of the hour''s contributions whose promo_portion is not NULL (the observed-rate denominator). NULL until summed.';

-- 2. The one writer of the rollup.
CREATE OR REPLACE FUNCTION public.fn_bbj_pool_hours_fill(p_pool_id uuid, p_cut timestamptz)
 RETURNS void
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_last  timestamptz;
  v_holes boolean;
BEGIN
  IF p_pool_id IS NULL OR p_cut IS NULL THEN
    RETURN;
  END IF;

  SELECT max(h.hour_start),
         bool_or(h.promo_total IS NULL OR h.promo_base IS NULL)
    INTO v_last, v_holes
    FROM public.bbj_pool_contribution_hours h
   WHERE h.pool_id = p_pool_id AND h.hour_start < p_cut;

  IF NOT COALESCE(v_holes, false) AND v_last IS NOT NULL AND v_last >= p_cut - interval '1 hour' THEN
    RETURN;  -- every closed hour present and summed: the common path
  END IF;

  -- Re-read under the pool's key (a backdated contribution or another reader
  -- may have moved it), and read the contributions with this statement's
  -- snapshot, taken after the key.
  PERFORM pg_advisory_xact_lock(hashtextextended('bbj-facts-hours:' || p_pool_id::text, 0));
  SELECT max(h.hour_start) INTO v_last
    FROM public.bbj_pool_contribution_hours h
   WHERE h.pool_id = p_pool_id AND h.hour_start < p_cut;

  -- Missing closed hours, promo sums included.
  IF v_last IS NULL OR v_last < p_cut - interval '1 hour' THEN
    INSERT INTO public.bbj_pool_contribution_hours
           (pool_id, hour_start, hands, total, first_at, promo_total, promo_base)
    SELECT c.pool_id, date_trunc('hour', c.created_at, 'UTC'),
           count(*), COALESCE(sum(c.amount), 0), min(c.created_at),
           COALESCE(sum(c.promo_portion), 0),
           COALESCE(sum(c.amount) FILTER (WHERE c.promo_portion IS NOT NULL), 0)
      FROM public.bbj_contributions c
     WHERE c.pool_id = p_pool_id
       AND c.created_at >= COALESCE(v_last + interval '1 hour', '-infinity'::timestamptz)
       AND c.created_at < p_cut
     GROUP BY c.pool_id, date_trunc('hour', c.created_at, 'UTC')
    ON CONFLICT (pool_id, hour_start) DO NOTHING;
  END IF;

  -- Hours cached before the promo sums existed: sum up to 72 of them per
  -- call, oldest first, each from its own hour of rows (an hour-bounded range
  -- of idx_bbj_contrib_pool_facts). Count and sum are re-taken with them.
  UPDATE public.bbj_pool_contribution_hours h
     SET hands = s.hands, total = s.total, first_at = COALESCE(s.first_at, h.first_at),
         promo_total = s.promo_total, promo_base = s.promo_base, computed_at = now()
    FROM (
      SELECT n.hour_start,
             count(c.pool_id) AS hands,
             COALESCE(sum(c.amount), 0) AS total,
             min(c.created_at) AS first_at,
             COALESCE(sum(c.promo_portion), 0) AS promo_total,
             COALESCE(sum(c.amount) FILTER (WHERE c.promo_portion IS NOT NULL), 0) AS promo_base
        FROM (SELECT hh.hour_start
                FROM public.bbj_pool_contribution_hours hh
               WHERE hh.pool_id = p_pool_id AND hh.hour_start < p_cut
                 AND (hh.promo_total IS NULL OR hh.promo_base IS NULL)
               ORDER BY hh.hour_start
               LIMIT 72) n
        LEFT JOIN public.bbj_contributions c
          ON c.pool_id = p_pool_id
         AND c.created_at >= n.hour_start
         AND c.created_at < n.hour_start + interval '1 hour'
       GROUP BY n.hour_start
    ) s
   WHERE h.pool_id = p_pool_id AND h.hour_start = s.hour_start;
END;
$function$;
COMMENT ON FUNCTION public.fn_bbj_pool_hours_fill(uuid, timestamptz) IS
  'Sole writer of bbj_pool_contribution_hours: fills missing closed UTC hours before p_cut and sums up to 72 hours whose promo sums are NULL, under the pool''s bbj-facts-hours advisory key. Internal; called by fn_bbj_pool_facts and fn_bbj_promo_facts.';
REVOKE ALL ON FUNCTION public.fn_bbj_pool_hours_fill(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_bbj_pool_hours_fill(uuid, timestamptz) TO service_role;

-- 3. Pool facts: same signature, return shape, owner, grants and answers.
CREATE OR REPLACE FUNCTION public.fn_bbj_pool_facts(p_pool_id uuid)
 RETURNS TABLE(hands_contributed bigint, total_contributed numeric, first_contribution_at timestamp with time zone)
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_cut   timestamptz := date_trunc('hour', now() - interval '15 minutes', 'UTC');
  v_hands bigint; v_total numeric; v_first timestamptz;
  l_hands bigint; l_total numeric; l_first timestamptz;
BEGIN
  -- Who may ask is unchanged: a signed-in player (the jackpot page) or the
  -- service.
  IF COALESCE(auth.role(), 'service_role') NOT IN ('authenticated', 'service_role') THEN
    RAISE EXCEPTION 'jackpot facts require a signed-in caller' USING ERRCODE = '42501';
  END IF;
  IF p_pool_id IS NULL THEN
    RETURN QUERY SELECT 0::bigint, ROUND(0::numeric, 2), NULL::timestamptz;
    RETURN;
  END IF;

  PERFORM public.fn_bbj_pool_hours_fill(p_pool_id, v_cut);

  SELECT COALESCE(sum(h.hands), 0), COALESCE(sum(h.total), 0), min(h.first_at)
    INTO v_hands, v_total, v_first
    FROM public.bbj_pool_contribution_hours h
   WHERE h.pool_id = p_pool_id AND h.hour_start < v_cut;

  SELECT count(*), COALESCE(sum(c.amount), 0), min(c.created_at)
    INTO l_hands, l_total, l_first
    FROM public.bbj_contributions c
   WHERE c.pool_id = p_pool_id AND c.created_at >= v_cut;

  RETURN QUERY SELECT (v_hands + l_hands)::bigint,
                      ROUND(v_total + l_total, 2),
                      LEAST(v_first, l_first);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_bbj_pool_facts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_bbj_pool_facts(uuid) TO authenticated, service_role;

-- 4. Promo facts: same signature, columns and NULL-for-non-staff contract.
CREATE OR REPLACE FUNCTION public.fn_bbj_promo_facts(p_pool_id uuid)
 RETURNS TABLE(is_operator boolean, purse_kind text, purse_available numeric, pool_staged numeric, contributed_all_time numeric, swept_all_time numeric, observed_rate_pct numeric)
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_cut       timestamptz := date_trunc('hour', now() - interval '15 minutes', 'UTC');
  v_club_id   uuid;
  v_union_id  uuid;
  v_staged    numeric;
  v_operator  boolean;
  v_available numeric;
  v_swept     numeric;
  h_promo numeric; h_base numeric;
  n_promo numeric; n_base numeric;
  l_promo numeric; l_base numeric;
  v_promo numeric; v_base numeric;
BEGIN
  SELECT bp.club_id, bp.union_id, COALESCE(bp.promo_balance, 0)
    INTO v_club_id, v_union_id, v_staged
    FROM public.bbj_pools bp WHERE bp.id = p_pool_id;
  IF NOT FOUND THEN
    RETURN;  -- no such pool: no row, as before
  END IF;

  -- Operator data: staff of the pool's club, or of any club in its union.
  v_operator := auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.clubs c
       WHERE (c.id = v_club_id OR (v_union_id IS NOT NULL AND c.union_id = v_union_id))
         AND public.fn_is_club_admin_uid(c.id)
    );
  IF NOT v_operator THEN
    -- NULL, never zero, for a caller who may not see it; nothing is read.
    RETURN QUERY SELECT false, NULL::text, NULL::numeric, NULL::numeric,
                        NULL::numeric, NULL::numeric, NULL::numeric;
    RETURN;
  END IF;

  -- The purse: union -> union_wallets.promo_wallet, standalone club ->
  -- clubs.promo_balance. Never the pool's staging slot.
  IF v_union_id IS NOT NULL THEN
    SELECT COALESCE(uw.promo_wallet, 0) INTO v_available
      FROM public.union_wallets uw WHERE uw.union_id = v_union_id;
  ELSE
    SELECT COALESCE(c.promo_balance, 0) INTO v_available
      FROM public.clubs c WHERE c.id = v_club_id;
  END IF;

  -- Swept to the purse. A union join closure counts its promo part only.
  v_swept :=
      COALESCE((SELECT sum(t.amount) FROM public.union_wallet_transactions t
                 WHERE t.tx_type = 'bbj_promo_sweep'
                   AND v_union_id IS NOT NULL AND t.union_id = v_union_id), 0)
    + COALESCE((SELECT sum(CASE WHEN t.metadata->>'reason' = 'union_join'
                                THEN COALESCE((t.metadata->>'bbj_promo')::numeric, 0) ELSE t.amount END)
                  FROM public.chip_transactions t
                 WHERE t.transaction_type = 'bbj_promo_sweep'
                   AND v_union_id IS NULL AND t.club_id = v_club_id), 0);

  -- Contributed and the OBSERVED rate: closed hours from the rollup, the open
  -- tail live. Rows from before the triple bank carry NULL promo_portion and
  -- stay out of the rate's base (x.promo_portion IS NOT NULL).
  PERFORM public.fn_bbj_pool_hours_fill(p_pool_id, v_cut);

  SELECT COALESCE(sum(h.promo_total), 0), COALESCE(sum(h.promo_base), 0)
    INTO h_promo, h_base
    FROM public.bbj_pool_contribution_hours h
   WHERE h.pool_id = p_pool_id AND h.hour_start < v_cut
     AND h.promo_total IS NOT NULL AND h.promo_base IS NOT NULL;

  -- A closed hour the filler has not summed yet is read from its own rows.
  SELECT COALESCE(sum(x.promo_portion), 0),
         COALESCE(sum(x.amount) FILTER (WHERE x.promo_portion IS NOT NULL), 0)
    INTO n_promo, n_base
    FROM public.bbj_pool_contribution_hours h
    JOIN public.bbj_contributions x
      ON x.pool_id = p_pool_id
     AND x.created_at >= h.hour_start
     AND x.created_at < h.hour_start + interval '1 hour'
   WHERE h.pool_id = p_pool_id AND h.hour_start < v_cut
     AND (h.promo_total IS NULL OR h.promo_base IS NULL);

  SELECT COALESCE(sum(x.promo_portion), 0),
         COALESCE(sum(x.amount) FILTER (WHERE x.promo_portion IS NOT NULL), 0)
    INTO l_promo, l_base
    FROM public.bbj_contributions x
   WHERE x.pool_id = p_pool_id AND x.created_at >= v_cut;

  v_promo := h_promo + n_promo + l_promo;
  v_base  := h_base + n_base + l_base;

  RETURN QUERY SELECT true,
         CASE WHEN v_union_id IS NOT NULL THEN 'union' ELSE 'club' END,
         ROUND(v_available, 2),
         ROUND(v_staged, 2),
         ROUND(v_promo, 2),
         ROUND(v_swept, 2),
         ROUND(CASE WHEN v_base > 0 THEN v_promo / v_base * 100 ELSE 0 END, 2);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_bbj_promo_facts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_bbj_promo_facts(uuid) TO authenticated, service_role;

-- Run all three new bodies inside the install transaction, always undone.
-- The filler runs against the Midway pool with a cut before any contribution
-- (its locked insert and heal paths run and find nothing); the two readers
-- run for KINGS CLUB's pool, which has no contributions, as its owner, so the
-- operator branch and every rollup read execute without summing real rows.
-- @probe-for: public.fn_bbj_pool_hours_fill
-- @probe-for: public.fn_bbj_pool_facts
-- @probe-for: public.fn_bbj_promo_facts
DO $probe$
BEGIN
  PERFORM public.fn_bbj_pool_hours_fill('f9806a7f-e7a2-47d2-a676-36336e3a5337'::uuid, '2000-01-01T00:00:00Z'::timestamptz);
  PERFORM set_config('request.jwt.claims',
    '{"sub":"47965354-0e56-43ef-931c-ddaab82af765","role":"authenticated"}', true);
  PERFORM * FROM public.fn_bbj_pool_facts('6077bff0-68a6-4323-96f0-75adf012340e'::uuid);
  PERFORM * FROM public.fn_bbj_promo_facts('6077bff0-68a6-4323-96f0-75adf012340e'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
