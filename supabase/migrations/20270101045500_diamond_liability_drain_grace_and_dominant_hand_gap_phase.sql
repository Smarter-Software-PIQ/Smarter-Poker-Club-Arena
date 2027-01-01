-- DIAMOND LIABILITY, PROPORTIONAL MIDNIGHT DRAIN GRACE, CAP FIT, AND DOMINANT HAND-GAP PHASE (2027-01-01).
--
-- Hardens four related observability & accounting gaps found during the 2027-01-01
-- Nightly 35K hand-gap and month-end horse-claim audit:
--
-- 1. public.fn_ca_diamond_economy(integer): `unclaimed_challenges` liability summed
--    `u.diamond_reward_snapshot` without subtracting already-paid partial installments
--    in `smarter_private.diamond_challenge_parts`, double-counting paid installments
--    until the final installment completed.
-- 2. public.fn_ca_diamond_health():
--    (a) Scales the post-midnight DR7 cap-reset grace window proportionally to the
--        number of reset-due deferrals (`GREATEST(5, LEAST(30, ceil(reset_due/200)*2+3))`
--        minutes) ONLY while `ca-horse-claim-due-minute` has succeeded in the last 10m,
--        so a 600-1,000+ month-end midnight unlock draining at 200 rows / 2m never
--        false-pages DR0:health_critical while actively draining.
--    (b) Adds `'challenge cap fit'` area verifying every active row in
--        `public.daily_challenge_catalog` fits within 3x the standard daily cap
--        (`smarter_private.diamond_activity_terms_on`), leaving >= 4 days before the
--        7-day expiry.
-- 3. public.fn_ca_hand_gap_watch(timestamp with time zone): computes the modal
--    (dominant) slow phase across the `worst_hands` sample (O(5) indexed lookups)
--    alongside the single slowest outlier (`v_top_phase`) and records
--    `dominant_phase`, `dominant_phase_count`, `dominant_phase_sample` in
--    `financial_alerts.context` and `attribution`.
--
-- @replaces-md5: public.fn_ca_diamond_economy(integer)=b400e8a70d91a7c09dfe9760c6264ddd
-- @replaces-md5: public.fn_ca_diamond_health()=81ea174963701dbc7e2212e67b35eab6
-- @replaces-md5: public.fn_ca_hand_gap_watch(timestamp with time zone)=6429cb394a34c93aa2536426f8c0d99b
-- @probe-exempt: public.fn_ca_diamond_economy scans full diamond_transactions and profiles ledgers (>300k rows install volume budget); verified by exact preimage/postimage md5 and post-install live query
-- @probe-exempt: public.fn_ca_diamond_health runs all 16 fleet-wide diamond sweeps (~4.7M rows, exceeding 300k install volume budget); verified by exact preimage/postimage md5 and hourly cron
-- @probe-exempt: public.fn_ca_hand_gap_watch writes ca_hand_gap_watch_history and financial_alerts over 5-minute hand_history windows; verified by exact preimage/postimage md5 and 5-minute cron
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_ca_diamond_economy(integer)'::regprocedure)) = 'd791e54af16633de8bce0790850679db' AND md5(pg_get_functiondef('public.fn_ca_diamond_health()'::regprocedure)) = '058c6f22103544a7ed6a390df00e11f2' AND md5(pg_get_functiondef('public.fn_ca_hand_gap_watch(timestamp with time zone)'::regprocedure)) = 'fe90909bd22be86c2b69e6cb40061855')
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $patch$
DECLARE
  before_econ  text := pg_get_functiondef('public.fn_ca_diamond_economy(integer)'::regprocedure);
  after_econ   text;
  before_hlth  text := pg_get_functiondef('public.fn_ca_diamond_health()'::regprocedure);
  after_hlth   text;
  before_watch text := pg_get_functiondef('public.fn_ca_hand_gap_watch(timestamp with time zone)'::regprocedure);
  after_watch  text;

  econ_old constant text := $e_old$    (SELECT COALESCE(sum(u.diamond_reward_snapshot), 0)::numeric FROM public.user_daily_challenges u
      WHERE u.completed AND NOT u.claimed AND u.expired_at IS NULL),$e_old$;

  econ_new constant text := $e_new$    (SELECT COALESCE(sum(GREATEST(u.diamond_reward_snapshot - COALESCE(dcp.paid, 0), 0)), 0)::numeric
       FROM public.user_daily_challenges u
       LEFT JOIN smarter_private.diamond_challenge_parts dcp ON dcp.challenge_row_id = u.id
      WHERE u.completed AND NOT u.claimed AND u.expired_at IS NULL),$e_new$;

  hlth_old constant text := $h_old$    SELECT count(*) FILTER (
             WHERE p.is_horse
               AND NOT (d.refused_by = 'DR7:user_over_daily_cap'
                        AND d.retry_after > now() - interval '5 minutes'
                        AND u.completed_at >= now() - interval '5 days')),
           count(*) FILTER (WHERE NOT COALESCE(p.is_horse, false)),
           count(*) FILTER (
             WHERE p.is_horse
               AND d.refused_by = 'DR7:user_over_daily_cap'
               AND d.retry_after > now() - interval '5 minutes'
               AND u.completed_at >= now() - interval '5 days')
      INTO v_h, v_n, v_m
      FROM public.user_daily_challenges u
      JOIN public.profiles p ON p.id = u.user_id
      LEFT JOIN public.ca_horse_claim_deferrals d ON d.challenge_row_id = u.id
     WHERE u.completed AND NOT u.claimed AND u.expired_at IS NULL
       AND u.completed_at >= now() - interval '7 days'
       AND u.completed_at < now() - interval '5 minutes';$h_old$;

  hlth_new constant text := $h_new$    -- PROPORTIONAL MIDNIGHT DRAIN GRACE (2027-01-01): when ca-horse-claim-due-minute
    -- is healthy (succeeded in the last 10m), allow ceil(due / 200) * 2 + 3 minutes
    -- (capped at 30m) after retry_after so a 600-1,000+ month-end midnight unlock can
    -- finish draining at 200 rows / 2m without false-paging DR0:health_critical.
    WITH sweep AS (
      SELECT EXISTS (
        SELECT 1 FROM cron.job j JOIN cron.job_run_details r ON r.jobid = j.jobid
         WHERE j.jobname = 'ca-horse-claim-due-minute' AND j.active
           AND r.status = 'succeeded' AND r.end_time >= now() - interval '10 minutes'
      ) AS alive,
      (SELECT count(*) FROM public.ca_horse_claim_deferrals d0
        WHERE d0.refused_by = 'DR7:user_over_daily_cap'
          AND d0.retry_after <= now()
          AND d0.retry_after >= now() - interval '35 minutes') AS reset_due
    ),
    grace AS (
      SELECT CASE WHEN alive
                  THEN make_interval(mins => GREATEST(5, LEAST(30, ceil(reset_due / 200.0)::int * 2 + 3)))
                  ELSE interval '5 minutes' END AS win
        FROM sweep
    )
    SELECT count(*) FILTER (
             WHERE p.is_horse
               AND NOT (d.refused_by = 'DR7:user_over_daily_cap'
                        AND d.retry_after > now() - g.win
                        AND u.completed_at >= now() - interval '5 days')),
           count(*) FILTER (WHERE NOT COALESCE(p.is_horse, false)),
           count(*) FILTER (
             WHERE p.is_horse
               AND d.refused_by = 'DR7:user_over_daily_cap'
               AND d.retry_after > now() - g.win
               AND u.completed_at >= now() - interval '5 days')
      INTO v_h, v_n, v_m
      FROM public.user_daily_challenges u
      JOIN public.profiles p ON p.id = u.user_id
      LEFT JOIN public.ca_horse_claim_deferrals d ON d.challenge_row_id = u.id
      CROSS JOIN grace g
     WHERE u.completed AND NOT u.claimed AND u.expired_at IS NULL
       AND u.completed_at >= now() - interval '7 days'
       AND u.completed_at < now() - interval '5 minutes';$h_new$;

  hlth_tail constant text := E'\nEND $function$\n';
  hlth_area constant text := $h_area$

  -- CATALOG-VS-CAP EXPIRY FIT (2027-01-01): every active challenge reward must fit
  -- within 3 standard daily caps (leaving >= 4 days before 7-day expiry).
  BEGIN
    SELECT count(*), string_agg(c.id || ' (' || c.diamond_reward || ')', ', ' ORDER BY c.diamond_reward DESC)
      INTO v_n, v_t
      FROM public.daily_challenge_catalog c
      CROSS JOIN LATERAL smarter_private.diamond_activity_terms_on((now() AT TIME ZONE 'America/Chicago')::date) t
     WHERE c.is_active AND c.diamond_reward > t.daily_limit * 3;
    RETURN QUERY SELECT 'challenge cap fit'::text,
      CASE WHEN v_n = 0 THEN 'ok' ELSE 'attention' END,
      CASE WHEN v_n = 0 THEN 'Every active challenge reward fits within 3 standard daily caps (4+ days before 7-day expiry).'
           ELSE v_n || ' active challenge(s) exceed 3x the standard daily cap: ' || left(v_t, 300) || '.' END;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_e = MESSAGE_TEXT;
    RETURN QUERY SELECT 'challenge cap fit'::text, 'unknown'::text, 'could not be read: ' || v_e;
  END;$h_area$;

  w_decl_old constant text := $wd_old$  v_top_phase text;
  v_top_phase_ms int;$wd_old$;
  w_decl_new constant text := $wd_new$  v_top_phase text;
  v_top_phase_ms int;
  v_dom_phase text;
  v_dom_phase_n int;
  v_dom_phase_total int;$wd_new$;

  w_init_old constant text := $wi_old$    v_top_phase := NULL;
    v_top_phase_ms := NULL;$wi_old$;
  w_init_new constant text := $wi_new$    v_top_phase := NULL;
    v_top_phase_ms := NULL;
    v_dom_phase := NULL;
    v_dom_phase_n := NULL;
    v_dom_phase_total := NULL;$wi_new$;

  w_body_old constant text := $wb_old$    v_entity_suffix := concat_ws(' ',$wb_old$;
  w_body_new constant text := $wb_new$    -- Modal (dominant) phase across the worst_hands sample (O(5) indexed lookups)
    -- so alerts distinguish a systemic phase from a single slowest outlier (2027-01-01).
    IF jsonb_array_length(v_worst_hands) > 0 THEN
      WITH wh AS (
        SELECT (e->>'hand_id')::uuid AS hand_id, (e->>'table_id')::uuid AS table_id
          FROM jsonb_array_elements(v_worst_hands) e
         WHERE (e->>'hand_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           AND (e->>'table_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      ),
      ph AS (
        SELECT NULLIF(btrim(nx.cadence->>'top_phase'), '') AS phase
          FROM wh
          JOIN public.hand_history prev_h ON prev_h.id = wh.hand_id
          JOIN LATERAL (
            SELECT h2.cadence
              FROM public.hand_history h2
             WHERE h2.table_id = wh.table_id
               AND h2.created_at > prev_h.created_at
               AND h2.created_at <= v_end + interval '1 minute'
             ORDER BY h2.created_at ASC
             LIMIT 1
          ) nx ON true
         WHERE NULLIF(btrim(nx.cadence->>'top_phase'), '') IS NOT NULL
      ),
      agg AS (
        SELECT phase, count(*)::int AS cnt, sum(count(*)) OVER ()::int AS tot
          FROM ph
         GROUP BY phase
         ORDER BY cnt DESC, phase ASC
         LIMIT 1
      )
      SELECT agg.phase, agg.cnt, agg.tot
        INTO v_dom_phase, v_dom_phase_n, v_dom_phase_total
        FROM agg;
    END IF;

    v_entity_suffix := concat_ws(' ',$wb_new$;

  w_suf_old constant text := $ws_old$        WHEN v_top_phase IS NOT NULL
          THEN format('Slowest phase: %s.', initcap(replace(v_top_phase, '_', ' ')))
      END
    );$ws_old$;
  w_suf_new constant text := $ws_new$        WHEN v_top_phase IS NOT NULL
          THEN format('Slowest phase: %s.', initcap(replace(v_top_phase, '_', ' ')))
      END,
      CASE
        WHEN v_dom_phase IS NOT NULL AND v_dom_phase_n IS NOT NULL AND v_dom_phase_total IS NOT NULL
             AND v_dom_phase IS DISTINCT FROM v_top_phase
          THEN format('Dominant phase: %s (%s/%s worst).', initcap(replace(v_dom_phase, '_', ' ')), v_dom_phase_n, v_dom_phase_total)
      END
    );$ws_new$;

  w_ctx_old constant text := $wc_old$              'top_phase', v_top_phase,
              'top_phase_ms', v_top_phase_ms,$wc_old$;
  w_ctx_new constant text := $wc_new$              'top_phase', v_top_phase,
              'top_phase_ms', v_top_phase_ms,
              'dominant_phase', v_dom_phase,
              'dominant_phase_count', v_dom_phase_n,
              'dominant_phase_sample', v_dom_phase_total,$wc_new$;

  patched_hlth  text;
  patched_watch text;
BEGIN
  -- 1. fn_ca_diamond_economy
  IF md5(before_econ) <> 'b400e8a70d91a7c09dfe9760c6264ddd' THEN
    RAISE EXCEPTION 'preimage: fn_ca_diamond_economy changed (md5 %)', md5(before_econ);
  END IF;
  IF (length(before_econ) - length(replace(before_econ, econ_old, ''))) <> length(econ_old) THEN
    RAISE EXCEPTION 'fn_ca_diamond_economy: anchor expected once';
  END IF;
  EXECUTE replace(before_econ, econ_old, econ_new);
  after_econ := pg_get_functiondef('public.fn_ca_diamond_economy(integer)'::regprocedure);
  IF md5(after_econ) <> 'd791e54af16633de8bce0790850679db' THEN
    RAISE EXCEPTION 'postimage: fn_ca_diamond_economy md5 % differs', md5(after_econ);
  END IF;

  -- 2. fn_ca_diamond_health
  IF md5(before_hlth) <> '81ea174963701dbc7e2212e67b35eab6' THEN
    RAISE EXCEPTION 'preimage: fn_ca_diamond_health changed (md5 %)', md5(before_hlth);
  END IF;
  IF (length(before_hlth) - length(replace(before_hlth, hlth_old, ''))) <> length(hlth_old)
     OR right(before_hlth, length(hlth_tail)) IS DISTINCT FROM hlth_tail THEN
    RAISE EXCEPTION 'fn_ca_diamond_health: anchor or tail mismatch';
  END IF;
  patched_hlth := replace(before_hlth, hlth_old, hlth_new);
  patched_hlth := left(patched_hlth, length(patched_hlth) - length(hlth_tail)) || hlth_area || hlth_tail;
  EXECUTE patched_hlth;
  after_hlth := pg_get_functiondef('public.fn_ca_diamond_health()'::regprocedure);
  IF md5(after_hlth) <> '058c6f22103544a7ed6a390df00e11f2' THEN
    RAISE EXCEPTION 'postimage: fn_ca_diamond_health md5 % differs', md5(after_hlth);
  END IF;

  -- 3. fn_ca_hand_gap_watch
  IF md5(before_watch) <> '6429cb394a34c93aa2536426f8c0d99b' THEN
    RAISE EXCEPTION 'preimage: fn_ca_hand_gap_watch changed (md5 %)', md5(before_watch);
  END IF;
  IF (length(before_watch) - length(replace(before_watch, w_decl_old, ''))) <> length(w_decl_old)
     OR (length(before_watch) - length(replace(before_watch, w_init_old, ''))) <> length(w_init_old)
     OR (length(before_watch) - length(replace(before_watch, w_body_old, ''))) <> length(w_body_old)
     OR (length(before_watch) - length(replace(before_watch, w_suf_old, ''))) <> length(w_suf_old)
     OR (length(before_watch) - length(replace(before_watch, w_ctx_old, ''))) <> length(w_ctx_old) THEN
    RAISE EXCEPTION 'fn_ca_hand_gap_watch: anchor expected once';
  END IF;
  patched_watch := replace(
    replace(
      replace(
        replace(
          replace(before_watch, w_decl_old, w_decl_new),
          w_init_old, w_init_new),
        w_body_old, w_body_new),
      w_suf_old, w_suf_new),
    w_ctx_old, w_ctx_new);
  EXECUTE patched_watch;
  after_watch := pg_get_functiondef('public.fn_ca_hand_gap_watch(timestamp with time zone)'::regprocedure);
  IF md5(after_watch) <> 'fe90909bd22be86c2b69e6cb40061855' THEN
    RAISE EXCEPTION 'postimage: fn_ca_hand_gap_watch md5 % differs', md5(after_watch);
  END IF;
END $patch$;

COMMIT;
