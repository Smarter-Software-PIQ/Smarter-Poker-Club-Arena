-- 20261216170723_money_integrity_accounting_timeouts_and_disposal_alerts
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-16 17:07:23 UTC.
--
-- Permanent root-cause database fixes and hardening for the Dec 12-16, 2026
-- money-integrity daily summaries and operational digest alerts:
--
-- 1. union_accounting_scheduler 4-minute statement_timeout (Dec 15 09:44 CT,
--    alert ad10e145 / f0b3d67f, job 272 run 5114447):
--    Live EXPLAIN (ANALYZE, BUFFERS) proved two root causes:
--    (a) fn_process_weekly_accounting_scope(uuid, uuid) scans ALL 2,042,796
--        standalone rows in public.accounting_cash_rake_sources three times per
--        :40 tick (cash_clubs, standalone_earned, and second-loop cash_candidates)
--        AND materializes all 298,605 standalone tournament fee rows (2,471,019
--        buffers / 19.7 GB / 11.75s warm, 90-180s cold) in its second loop
--        because 20261022150614 only clamped loop 1's tournament branch.
--        Replacing both cash branches with per-club index-only LIMIT 1 lookups
--        on existing accounting_cash_rake_sources_club_coordinator_earned
--        (ORDER BY s.club_id ASC, s.coordinator_union_id ASC, s.earned_at ASC)
--        drops the cash discovery scan to 1.99 ms / 465 buffers (0 heap fetches,
--        0 new indexes on 21.9M-row table). Applying loop 1's settlement-floor
--        clamp to loop 2's tournament branch cuts loop 2 from 2,471,019 buffers
--        to 36,666 all-clubs (6.3 ms / 380 buffers per single-club visit).
--    (b) fn_accounting_week_clubs sequentially scans public.accounting_rakeback_period_calculations
--        (20,808 rows) 13x/hour because no index covers
--        (coordinator_union_id, period_start, period_end). Adding a covering
--        index CONCURRENTLY eliminates that repeated Seq Scan.
--
-- 2. fn_ca_hand_gap_watch (Dec 12-16 recurring cash/fold 2.6-8.3s pauses in
--    horse_top_ups & leave_pending) and cashout latency:
--    public.ca_promo_profit_custody only indexes (grant_id, ...) and
--    (club_id, user_id, kind, entity_id), while fn_ca_promo_profit_cashout,
--    fn_ca_promo_follow_seat_move, and fn_ca_promo_profit_capture_cash filter
--    by (kind, entity_id) / (user_id, kind, entity_id) without club_id.
--    Adding idx_ca_promo_profit_custody_kind_entity_user_cover and sibling
--    idx_ca_promo_integrity_custody_user_kind_entity_cover (zero prefix
--    duplication with existing ca_promo_integrity_place) eliminates full table
--    scans on every cash hand and cashout.
--
-- 3. ServerTableEngine.authoritative_hand_semantic_refusal (Dec 15 02:40Z
--    1872dbfe/#62639320 & 14:17Z 3e72b6c5/#62659694) sibling timeout alignment:
--    20261215160638 lowered 3 cashout RPCs to statement_timeout='10s' (strictly
--    below Node's 15s client abort timeout). Eight sibling seat/departure/
--    funding/cashout RPCs still ran at statement_timeout='30s' or unset,
--    allowing Postgres to commit a seat mutation AFTER Node aborted the HTTP
--    request. All 8 are pinned to SET statement_timeout = '10s'.
--
-- 4. OpenClaw /cron/anti-cheat-multi-account timeouts (detect_multi_account_v3,
--    49s max -> 25s worker abort):
--    staff_devices scanned all 67,055 rows of anti_cheat_device_sightings
--    calling fn_anti_cheat_never_flag per row (54,947 buffers, 1,107 ms avg /
--    49s max). Restricting to window_devices -> device_users -> staff_users
--    before checking staff_devices drops the query to 1,835 buffers / 62.5 ms,
--    and tightens statement_timeout from 60s to 18s (below the 25s worker cap).
--
-- 5. sp_prune_horse_hand_review_receipts 8s boot timeout storm (2.44M retained
--    >32d receipts):
--    Since 20261012173138 gated sp_prune_horse_hand_reviews() on adaptive
--    disposal certificates, all 2,443,136 receipts >32d still have live review
--    rows. LIMIT 25000 AFTER NOT EXISTS scanned all 2,443,136 rows (7,952,922
--    buffers / 63 GB / 14.38s -> 8s statement_timeout crash on every boot).
--    Materializing a bounded oldest-first window (LIMIT 5000) BEFORE the
--    NOT EXISTS anti-join (deleting at most 2,000 per call) cuts worst-case
--    execution from 14,381 ms / 7.95M buffers to 29.4 ms / 16,488 buffers
--    (490x faster), and pins statement_timeout='20s' on both prune functions.
--
-- 6. Self-closing disposed zero-chip refused hand alerts & aged-out drift
--    incident upgrades (9fdcd72e, a14bd541; alerts cb780aa5, fa7fa493,
--    b3ffdc48, d3dfd8d8):
--    Wave 12 (20261215195800) self-heals zero-chip cashout-before-deal hand
--    submissions into smarter_private.hand_submission_disposals, but
--    fn_resolve_settled_financial_alerts only closed Class 4 accepted commits,
--    leaving disposed zero-chip alerts unresolved and their drift incidents
--    aged out past deadline (aged_out_unverified). Adding Class 4B closes
--    refused-hand alerts backed by a durable zero-chip disposal receipt + live
--    zero-commit/zero-history/zero-handoff/zero-permit proof, upgrades any
--    aged_out_unverified ca_drift_incidents twin to verified_remeasured, and
--    classifies rolled_back exact-seat-generation-missing post-hand alerts as
--    'warning' (never 'info' and never skipped) in fn_ca_financial_alert_to_incident.
--
-- @probe-exempt: public.fn_process_weekly_accounting_scope runs live weekly accounting scheduler visits and acquires coordinator advisory locks; verified by live EXPLAIN (ANALYZE, BUFFERS) row parity plus exact PG17 pre/post MD5 pins.
-- @probe-exempt: public.fn_ca_financial_alert_to_incident trigger function (RETURNS trigger, cannot be invoked directly via PERFORM outside DML); exact anchored patch and warning/critical severity routing verified on PostgreSQL 17 with pre/post MD5 pins.
-- @probe-exempt: public.sp_prune_horse_hand_review_receipts zero-arg pruner with statement_timeout=20s (>12s install budget); bounded LIMIT 5000 candidate window and 2000 delete cap verified by live EXPLAIN (29.4 ms) and PG17 behavioral test.
-- @live-proof: EXISTS (SELECT 1 FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid WHERE c.relname = 'idx_ca_promo_profit_custody_kind_entity_user_cover' AND i.indisvalid)
-- @live-proof: EXISTS (SELECT 1 FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid WHERE c.relname = 'idx_ca_promo_integrity_custody_user_kind_entity_cover' AND i.indisvalid)
-- @live-proof: EXISTS (SELECT 1 FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid WHERE c.relname = 'idx_accounting_rakeback_period_calcs_coord_window' AND i.indisvalid)
-- @live-proof: (SELECT proconfig FROM pg_proc WHERE oid = 'public.atomic_table_buyin(uuid,uuid,integer,numeric,boolean,uuid,uuid)'::regprocedure) @> ARRAY['statement_timeout=10s']
-- @live-proof: (SELECT proconfig FROM pg_proc WHERE oid = 'public.atomic_table_rebuy(uuid,uuid,numeric,uuid)'::regprocedure) @> ARRAY['statement_timeout=10s']
-- @live-proof: (SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_cashout_operation_receipt_v2(uuid,uuid,text,uuid,numeric,uuid,text)'::regprocedure) @> ARRAY['statement_timeout=10s']
-- @live-proof: (SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_horse_fund_from_treasury(uuid,uuid,numeric,uuid)'::regprocedure) @> ARRAY['statement_timeout=10s']
-- @live-proof: (SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)'::regprocedure) @> ARRAY['statement_timeout=10s']
-- @live-proof: (SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_poker_diamond_cashout(uuid,uuid,integer)'::regprocedure) @> ARRAY['statement_timeout=10s']
-- @live-proof: (SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_request_admin_seat_departure(uuid,uuid,integer,uuid,uuid,uuid,text)'::regprocedure) @> ARRAY['statement_timeout=10s']
-- @live-proof: (SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_request_seat_departure(uuid,uuid,integer,uuid,text)'::regprocedure) @> ARRAY['statement_timeout=10s']
-- @live-proof: (SELECT proconfig FROM pg_proc WHERE oid = 'public.detect_multi_account_v3(timestamptz,timestamptz)'::regprocedure) @> ARRAY['statement_timeout=18s']
-- @live-proof: (SELECT proconfig FROM pg_proc WHERE oid = 'public.sp_prune_horse_hand_review_receipts()'::regprocedure) @> ARRAY['statement_timeout=20s']
-- @live-proof: (SELECT proconfig FROM pg_proc WHERE oid = 'public.sp_prune_horse_hand_reviews()'::regprocedure) @> ARRAY['statement_timeout=20s']
-- @live-proof: position('exact_original_disposed_zero_chip' in pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure)) > 0
-- @live-proof: position('exact seat generation missing or replaced%' in pg_get_functiondef('public.fn_ca_financial_alert_to_incident()'::regprocedure)) > 0
-- @live-proof: position('ORDER BY s.club_id ASC, s.coordinator_union_id ASC, s.earned_at ASC' in pg_get_functiondef('public.fn_process_weekly_accounting_scope(uuid,uuid)'::regprocedure)) > 0
-- @live-proof: position('bde248beb85bc06e976176c87d4226b3' in pg_get_functiondef('smarter_private.weekly_payout_eligible_scopes(timestamptz,timestamptz)'::regprocedure)) > 0

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_profit_custody_kind_entity_user_cover
  ON public.ca_promo_profit_custody (kind, entity_id, user_id)
  INCLUDE (club_id, grant_id, amount)
  WHERE amount > 0;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_integrity_custody_user_kind_entity_cover
  ON public.ca_promo_integrity_custody (user_id, kind, entity_id)
  INCLUDE (club_id, case_id, amount)
  WHERE amount > 0;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_accounting_rakeback_period_calcs_coord_window
  ON public.accounting_rakeback_period_calculations (coordinator_union_id, period_start, period_end)
  INCLUDE (club_id);

BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';

-- =============================================================================
-- 0. Verify all three concurrent covering indexes completed cleanly and validly
-- =============================================================================
DO $verify_idx$
DECLARE
  v_idx text;
  v_ok boolean;
BEGIN
  FOREACH v_idx IN ARRAY ARRAY[
    'idx_ca_promo_profit_custody_kind_entity_user_cover',
    'idx_ca_promo_integrity_custody_user_kind_entity_cover',
    'idx_accounting_rakeback_period_calcs_coord_window'
  ] LOOP
    SELECT (i.indisvalid AND i.indisready AND i.indislive)
      INTO v_ok
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_index i ON i.indexrelid = c.oid
     WHERE n.nspname = 'public'
       AND c.relname = v_idx;
    IF v_ok IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'concurrent index % missing or invalid (ok=%)', v_idx, v_ok;
    END IF;
  END LOOP;
END $verify_idx$;

-- =============================================================================
-- 1. Pre-image MD5 guards on all 14 functions modified by this migration
-- =============================================================================
DO $preimage$
DECLARE
  v_sig text;
  v_expected text;
  v_actual text;
BEGIN
  FOR v_sig, v_expected IN
    VALUES
      ('public.atomic_table_buyin(uuid,uuid,integer,numeric,boolean,uuid,uuid)', 'edd4c652280ff95272a8403813ed2912'),
      ('public.atomic_table_rebuy(uuid,uuid,numeric,uuid)', '2a05339c9329ce9fcbefbc1ab72901f5'),
      ('public.detect_multi_account_v3(timestamp with time zone,timestamp with time zone)', '642cff3c38ea99ed8fc35e44951a0576'),
      ('public.fn_ca_financial_alert_to_incident()', 'b771ffd8f509edac6108ca5417852530'),
      ('public.fn_cashout_operation_receipt_v2(uuid,uuid,text,uuid,numeric,uuid,text)', 'c9af51f246a9be79c7b79c49b760e9a9'),
      ('public.fn_horse_fund_from_treasury(uuid,uuid,numeric,uuid)', 'e1a7be4df8e73826123c2f6ba7750067'),
      ('public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)', '7bff4fe8020f767aea5253b5e29d54a3'),
      ('public.fn_poker_diamond_cashout(uuid,uuid,integer)', '86a1c1ed0233ef041695241509514c32'),
      ('public.fn_process_weekly_accounting_scope(uuid,uuid)', 'a98e1f9462ebc956279eef816bee3bc6'),
      ('public.fn_request_admin_seat_departure(uuid,uuid,integer,uuid,uuid,uuid,text)', '6c075482ab0ca0badf7bd469117d6090'),
      ('public.fn_request_seat_departure(uuid,uuid,integer,uuid,text)', 'bda3b1de63da242c52c0280eda84abbc'),
      ('public.fn_resolve_settled_financial_alerts(boolean,integer)', '14539479592386716aca39731a6730bd'),
      ('public.sp_prune_horse_hand_review_receipts()', '2edec0d670237828915a3ddc63afe4f7'),
      ('public.sp_prune_horse_hand_reviews()', 'd7114a63f1e6ebfb1794c319444f0a38'),
      ('smarter_private.weekly_payout_eligible_scopes(timestamp with time zone,timestamp with time zone)', 'e51624f516c2e9ef11ce70ceac462e77')
  LOOP
    SELECT md5(pg_get_functiondef(v_sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM v_expected THEN
      RAISE EXCEPTION 'preimage_mismatch for %: expected %, actual %', v_sig, v_expected, v_actual;
    END IF;
  END LOOP;
END $preimage$;

-- =============================================================================
-- 2. fn_process_weekly_accounting_scope(uuid, uuid):
--    Eliminate 3x full standalone cash scans and loop 2's 298k-row tournament
--    materialization via per-club index-only LIMIT 1 lookups and settlement
--    floor clamping.
-- =============================================================================
DO $patch_weekly_scope$
DECLARE
  v_src text;
  v_new text;
  v_old1 text;
  v_rep1 text;
  v_old2 text;
  v_rep2 text;
BEGIN
  SELECT pg_get_functiondef('public.fn_process_weekly_accounting_scope(uuid,uuid)'::regprocedure)
    INTO v_src;

  v_old1 := $old1$        WITH cash_clubs AS MATERIALIZED (
          SELECT DISTINCT s.club_id FROM public.accounting_cash_rake_sources s
          WHERE s.coordinator_union_id IS NULL AND s.earned_at<v_to
        ), cash_cutoffs AS MATERIALIZED (
          SELECT c.club_id,public.fn_ca_launch_accounting_cutoff('club',c.club_id) AS cutoff FROM cash_clubs c
        ), standalone_earned AS (
          SELECT s.club_id,s.earned_at FROM public.accounting_cash_rake_sources s
          LEFT JOIN cash_cutoffs c ON c.club_id=s.club_id
          WHERE s.coordinator_union_id IS NULL AND s.earned_at<v_to
            AND CASE WHEN c.cutoff IS NULL THEN true
              ELSE s.earned_at IS NOT NULL AND isfinite(s.earned_at) AND s.earned_at>=c.cutoff END$old1$;

  v_rep1 := $rep1$        WITH standalone_earned AS (
          -- STANDALONE CASH EARNINGS ARE READ PER CLUB BY INDEX-ONLY LIMIT 1 (20261216170723):
          -- avoids scanning all 2M+ standalone cash rows twice per tick by probing
          -- accounting_cash_rake_sources_club_coordinator_earned per non-union club.
          SELECT cc.id AS club_id, ce.earned_at FROM public.clubs cc
          CROSS JOIN LATERAL (SELECT public.fn_ca_launch_accounting_cutoff('club', cc.id) AS cutoff OFFSET 0) cf
          CROSS JOIN LATERAL (
            SELECT s.earned_at AS m
              FROM public.accounting_cash_rake_sources s
             WHERE s.club_id = cc.id
               AND s.coordinator_union_id IS NULL
               AND s.earned_at >= COALESCE(cf.cutoff, '-infinity'::timestamptz)
               AND s.earned_at < v_to
               AND (cf.cutoff IS NULL OR isfinite(s.earned_at))
             ORDER BY s.club_id ASC, s.coordinator_union_id ASC, s.earned_at ASC
             LIMIT 1
          ) cm
          CROSS JOIN LATERAL (
            SELECT cm.m AS earned_at
            UNION ALL
            (SELECT s.earned_at
               FROM public.accounting_cash_rake_sources s
              WHERE NOT isfinite(cm.m)
                AND s.club_id = cc.id
                AND s.coordinator_union_id IS NULL
                AND s.earned_at > '-infinity'::timestamptz
                AND s.earned_at < v_to
                AND isfinite(s.earned_at)
              ORDER BY s.club_id ASC, s.coordinator_union_id ASC, s.earned_at ASC
              LIMIT 1)
          ) ce
          WHERE cc.is_union IS NOT TRUE$rep1$;

  IF (length(v_src) - length(replace(v_src, v_old1, ''))) / length(v_old1) <> 1 THEN
    RAISE EXCEPTION 'patch_weekly_scope anchor 1 count <> 1';
  END IF;
  v_new := replace(v_src, v_old1, v_rep1);

  v_old2 := $old2$      WITH cash_candidates AS MATERIALIZED (
 SELECT s.club_id,s.earned_at FROM public.accounting_cash_rake_sources s
 WHERE s.coordinator_union_id IS NULL AND s.earned_at<v_to AND (p_club_id IS NULL OR s.club_id=p_club_id)
), tournament_candidates AS MATERIALIZED (
 SELECT s.club_id,s.charged_at,s.union_id,s.rake_credit,rs.recognized_at,rs.disposition,rs.rake_credit AS recognized_rake_credit,
 r.status AS recognition_status,r.recognized_at AS recognition_at,r.union_id AS recognition_union_id
 FROM public.accounting_tournament_fee_sources s
 JOIN public.accounting_tournament_recognized_sources rs ON rs.source_id=s.id AND rs.tournament_id=s.tournament_id
 JOIN public.accounting_tournament_fee_recognitions r ON r.tournament_id=s.tournament_id
 WHERE s.coordinator_union_id IS NULL AND rs.recognized_at<v_to AND (p_club_id IS NULL OR s.club_id=p_club_id)
), earning_clubs AS MATERIALIZED (
 SELECT e.club_id FROM (SELECT c.club_id FROM cash_candidates c UNION ALL SELECT t.club_id FROM tournament_candidates t)e GROUP BY e.club_id
), earning_cutoffs AS MATERIALIZED (
 SELECT c.club_id,public.fn_ca_launch_accounting_cutoff('club',c.club_id) AS cutoff FROM earning_clubs c
), accepted_earnings AS (
 SELECT s.club_id,s.earned_at FROM cash_candidates s
 LEFT JOIN earning_cutoffs b ON b.club_id=s.club_id
 WHERE CASE WHEN b.cutoff IS NULL THEN true ELSE s.earned_at IS NOT NULL AND isfinite(s.earned_at) AND s.earned_at>=b.cutoff END
 UNION ALL
 SELECT s.club_id,s.recognized_at AS earned_at FROM tournament_candidates s
 LEFT JOIN earning_cutoffs b ON b.club_id=s.club_id
 WHERE CASE WHEN b.cutoff IS NULL THEN true ELSE s.charged_at IS NOT NULL AND isfinite(s.charged_at) AND s.charged_at>=b.cutoff END
 AND CASE WHEN b.cutoff IS NULL THEN true ELSE s.recognized_at IS NOT NULL AND isfinite(s.recognized_at) AND s.recognized_at>=b.cutoff END
 AND s.disposition='earned' AND s.recognition_status='recognized'
 AND s.recognized_rake_credit=s.rake_credit AND s.recognized_at=s.recognition_at
 AND NOT s.union_id IS DISTINCT FROM s.recognition_union_id$old2$;

  v_rep2 := $rep2$      WITH accepted_earnings AS (
        -- LOOP 2 INDEX-ONLY CASH + SETTLEMENT-FLOOR CLAMPED TOURNAMENT READ (20261216170723):
        -- eliminates the 2M-row standalone cash materialization and 298k-row
        -- standalone tournament materialization (2.47M buffers / 11.75s warm,
        -- 90-180s cold) that timed out job 272 at 4m on 2026-12-15.
        SELECT cc.id AS club_id, ce.earned_at FROM public.clubs cc
        CROSS JOIN LATERAL (SELECT public.fn_ca_launch_accounting_cutoff('club', cc.id) AS cutoff OFFSET 0) cf
        CROSS JOIN LATERAL (
          SELECT s.earned_at AS m
            FROM public.accounting_cash_rake_sources s
           WHERE s.club_id = cc.id
             AND s.coordinator_union_id IS NULL
             AND s.earned_at >= COALESCE(cf.cutoff, '-infinity'::timestamptz)
             AND s.earned_at < v_to
             AND (cf.cutoff IS NULL OR isfinite(s.earned_at))
           ORDER BY s.club_id ASC, s.coordinator_union_id ASC, s.earned_at ASC
           LIMIT 1
        ) cm
        CROSS JOIN LATERAL (
          SELECT cm.m AS earned_at
          UNION ALL
          (SELECT s.earned_at
             FROM public.accounting_cash_rake_sources s
            WHERE NOT isfinite(cm.m)
              AND s.club_id = cc.id
              AND s.coordinator_union_id IS NULL
              AND s.earned_at > '-infinity'::timestamptz
              AND s.earned_at < v_to
              AND isfinite(s.earned_at)
            ORDER BY s.club_id ASC, s.coordinator_union_id ASC, s.earned_at ASC
            LIMIT 1)
        ) ce
        WHERE cc.is_union IS NOT TRUE AND (p_club_id IS NULL OR cc.id = p_club_id)
        UNION ALL
        SELECT tc.id AS club_id, te.earned_at FROM public.clubs tc
        CROSS JOIN LATERAL (SELECT public.fn_club_settlement_floor_week(tc.id) AS floor) tf
        CROSS JOIN LATERAL (SELECT CASE WHEN tf.floor IS NOT NULL AND EXISTS(SELECT 1
            FROM (SELECT s.id, s.tournament_id, s.club_id, s.union_id, s.charged_at, s.rake_credit FROM public.accounting_tournament_fee_sources s
                   WHERE s.club_id = tc.id AND s.coordinator_union_id IS NULL OFFSET 0) s
            JOIN public.accounting_tournament_recognized_sources rs ON rs.source_id = s.id AND rs.tournament_id = s.tournament_id
            JOIN public.accounting_tournament_fee_recognitions r ON r.tournament_id = s.tournament_id
            LEFT JOIN public.fn_ca_launch_accounting_club_cutoffs() bd(club_id, cutoff_at) ON bd.club_id = s.club_id
            WHERE (bd.cutoff_at IS NULL OR s.charged_at IS NOT NULL AND isfinite(s.charged_at) AND s.charged_at >= bd.cutoff_at)
              AND (bd.cutoff_at IS NULL OR rs.recognized_at IS NOT NULL AND isfinite(rs.recognized_at) AND rs.recognized_at >= bd.cutoff_at)
              AND rs.disposition = 'earned' AND r.status = 'recognized' AND rs.rake_credit = s.rake_credit AND rs.recognized_at = r.recognized_at
              AND NOT s.union_id IS DISTINCT FROM r.union_id AND rs.recognized_at < v_to AND rs.recognized_at < tf.floor)
          THEN tf.floor END AS clamp) tk
        CROSS JOIN LATERAL (
          SELECT tk.clamp AS earned_at WHERE tk.clamp IS NOT NULL
          UNION ALL
          SELECT tm.earned_at FROM (SELECT min(rs.recognized_at) AS m, min(rs.recognized_at) FILTER(WHERE isfinite(rs.recognized_at)) AS mf
            FROM (SELECT s.id, s.tournament_id, s.club_id, s.union_id, s.charged_at, s.rake_credit FROM public.accounting_tournament_fee_sources s
                   WHERE s.club_id = tc.id AND s.coordinator_union_id IS NULL OFFSET 0) s
            JOIN public.accounting_tournament_recognized_sources rs ON rs.source_id = s.id AND rs.tournament_id = s.tournament_id
            JOIN public.accounting_tournament_fee_recognitions r ON r.tournament_id = s.tournament_id
            LEFT JOIN public.fn_ca_launch_accounting_club_cutoffs() bd(club_id, cutoff_at) ON bd.club_id = s.club_id
            WHERE tk.clamp IS NULL AND (bd.cutoff_at IS NULL OR s.charged_at IS NOT NULL AND isfinite(s.charged_at) AND s.charged_at >= bd.cutoff_at)
              AND (bd.cutoff_at IS NULL OR rs.recognized_at IS NOT NULL AND isfinite(rs.recognized_at) AND rs.recognized_at >= bd.cutoff_at)
              AND rs.disposition = 'earned' AND r.status = 'recognized' AND rs.rake_credit = s.rake_credit AND rs.recognized_at = r.recognized_at
              AND NOT s.union_id IS DISTINCT FROM r.union_id AND rs.recognized_at < v_to) ta
          CROSS JOIN LATERAL (VALUES(ta.m), (ta.mf)) tm(earned_at) WHERE tm.earned_at IS NOT NULL) te
        WHERE tc.is_union IS NOT TRUE AND (p_club_id IS NULL OR tc.id = p_club_id)$rep2$;

  IF (length(v_new) - length(replace(v_new, v_old2, ''))) / length(v_old2) <> 1 THEN
    RAISE EXCEPTION 'patch_weekly_scope anchor 2 count <> 1';
  END IF;
  v_new := replace(v_new, v_old2, v_rep2);

  IF v_new = v_src THEN
    RAISE EXCEPTION 'patch_weekly_scope produced no change';
  END IF;

  EXECUTE v_new;
END $patch_weekly_scope$;

REVOKE ALL ON FUNCTION public.fn_process_weekly_accounting_scope(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- =============================================================================
-- 2b. smarter_private.weekly_payout_eligible_scopes(timestamptz, timestamptz):
--     Keep the sibling weekly-payout discovery helper in lockstep with
--     fn_process_weekly_accounting_scope (eliminates the same 2M-row cash scan
--     and advances its pinned fn_process_weekly_accounting_scope MD5).
-- =============================================================================
DO $patch_weekly_eligible_scopes$
DECLARE
  v_src text;
  v_new text;
  v_old_pin text;
  v_rep_pin text;
  v_old_cash text;
  v_rep_cash text;
BEGIN
  SELECT pg_get_functiondef('smarter_private.weekly_payout_eligible_scopes(timestamp with time zone,timestamp with time zone)'::regprocedure)
    INTO v_src;

  v_old_pin := $oldp$IF md5(pg_get_functiondef('public.fn_process_weekly_accounting_scope(uuid,uuid)'::regprocedure))<>'a98e1f9462ebc956279eef816bee3bc6'$oldp$;
  v_rep_pin := $repp$IF md5(pg_get_functiondef('public.fn_process_weekly_accounting_scope(uuid,uuid)'::regprocedure))<>'bde248beb85bc06e976176c87d4226b3'$repp$;

  IF (length(v_src) - length(replace(v_src, v_old_pin, ''))) / length(v_old_pin) <> 1 THEN
    RAISE EXCEPTION 'patch_weekly_eligible_scopes pin anchor count <> 1';
  END IF;
  v_new := replace(v_src, v_old_pin, v_rep_pin);

  v_old_cash := $oldc$WITH cash_clubs AS MATERIALIZED (
          SELECT DISTINCT s.club_id FROM public.accounting_cash_rake_sources s
          WHERE s.coordinator_union_id IS NULL AND s.earned_at<v_to
        ), cash_cutoffs AS MATERIALIZED (
          SELECT c.club_id,public.fn_ca_launch_accounting_cutoff('club',c.club_id) AS cutoff FROM cash_clubs c
        ), standalone_earned AS (
          SELECT s.club_id,s.earned_at FROM public.accounting_cash_rake_sources s
          LEFT JOIN cash_cutoffs c ON c.club_id=s.club_id
          WHERE s.coordinator_union_id IS NULL AND s.earned_at<v_to
            AND CASE WHEN c.cutoff IS NULL THEN true
              ELSE s.earned_at IS NOT NULL AND isfinite(s.earned_at) AND s.earned_at>=c.cutoff END$oldc$;

  v_rep_cash := $repc$WITH standalone_earned AS (
          -- STANDALONE CASH EARNINGS ARE READ PER CLUB BY INDEX-ONLY LIMIT 1 (20261216170723):
          -- keeps weekly_payout_eligible_scopes in exact lockstep with
          -- fn_process_weekly_accounting_scope and eliminates the 2M-row cash scan.
          SELECT cc.id AS club_id, ce.earned_at FROM public.clubs cc
          CROSS JOIN LATERAL (SELECT public.fn_ca_launch_accounting_cutoff('club', cc.id) AS cutoff OFFSET 0) cf
          CROSS JOIN LATERAL (
            SELECT s.earned_at AS m
              FROM public.accounting_cash_rake_sources s
             WHERE s.club_id = cc.id
               AND s.coordinator_union_id IS NULL
               AND s.earned_at >= COALESCE(cf.cutoff, '-infinity'::timestamptz)
               AND s.earned_at < v_to
               AND (cf.cutoff IS NULL OR isfinite(s.earned_at))
             ORDER BY s.club_id ASC, s.coordinator_union_id ASC, s.earned_at ASC
             LIMIT 1
          ) cm
          CROSS JOIN LATERAL (
            SELECT cm.m AS earned_at
            UNION ALL
            (SELECT s.earned_at
               FROM public.accounting_cash_rake_sources s
              WHERE NOT isfinite(cm.m)
                AND s.club_id = cc.id
                AND s.coordinator_union_id IS NULL
                AND s.earned_at > '-infinity'::timestamptz
                AND s.earned_at < v_to
                AND isfinite(s.earned_at)
              ORDER BY s.club_id ASC, s.coordinator_union_id ASC, s.earned_at ASC
              LIMIT 1)
          ) ce
          WHERE cc.is_union IS NOT TRUE$repc$;

  IF (length(v_new) - length(replace(v_new, v_old_cash, ''))) / length(v_old_cash) <> 1 THEN
    RAISE EXCEPTION 'patch_weekly_eligible_scopes cash anchor count <> 1';
  END IF;
  v_new := replace(v_new, v_old_cash, v_rep_cash);

  EXECUTE v_new;
END $patch_weekly_eligible_scopes$;

REVOKE ALL ON FUNCTION smarter_private.weekly_payout_eligible_scopes(timestamp with time zone, timestamp with time zone)
  FROM PUBLIC, anon, authenticated, service_role;

-- =============================================================================
-- 3. detect_multi_account_v3: scope staff_devices to window_devices first
--    (54,947 -> 1,835 buffers; 1,107ms avg / 49s max -> 62.5ms) and pin
--    statement_timeout = '18s' (strictly below the 25s OpenClaw worker timeout)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.detect_multi_account_v3(
  p_since timestamp with time zone,
  p_until timestamp with time zone DEFAULT now()
)
RETURNS TABLE(
  user_a uuid,
  user_b uuid,
  severity text,
  evidence text[],
  shared_devices integer,
  shared_ips integer,
  ips text[],
  shared_hands integer,
  hand_numbers bigint[]
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '18s'
AS $function$
  WITH raw AS (
    SELECT a.user_id, a.ip_address AS ip,
           floor(extract(epoch FROM a.created_at) / 10800)::bigint AS bucket
    FROM public.action_audit_logs a
    WHERE a.created_at >= p_since AND a.created_at < p_until
      AND a.ip_address IS NOT NULL
      AND a.user_id IS NOT NULL
      AND a.ip_address ~ '^[0-9]{1,3}(\.[0-9]{1,3}){3}$'
    GROUP BY 1, 2, 3
    UNION
    SELECT s.user_id, s.ip, floor(extract(epoch FROM s.last_seen) / 10800)::bigint
    FROM public.anti_cheat_device_sightings s
    WHERE s.last_seen >= p_since AND s.last_seen < p_until
      AND s.ip ~ '^[0-9]{1,3}(\.[0-9]{1,3}){3}$'
  ), window_sightings AS MATERIALIZED (
    SELECT s.user_id, s.device_id
    FROM public.anti_cheat_device_sightings s
    WHERE s.last_seen >= p_since AND s.last_seen < p_until
  ), users AS (
    SELECT user_id FROM raw
    UNION
    SELECT user_id FROM window_sightings
  ), eligible AS (
    SELECT u.user_id FROM users u
    WHERE NOT public.fn_anti_cheat_never_flag(u.user_id)
      AND NOT EXISTS (SELECT 1 FROM public.anti_cheat_exemptions x
                      WHERE x.player_id = u.user_id AND x.flag_type = 'multi_account')
  ), ips_ok AS (
    SELECT d.ip FROM (SELECT DISTINCT ip FROM raw WHERE pg_input_is_valid(ip, 'inet')) d
    WHERE NOT EXISTS (SELECT 1 FROM public.anti_cheat_shared_ip_ranges r
                      WHERE r.cidr >>= d.ip::inet)
  ), ev AS (
    SELECT r.* FROM raw r JOIN ips_ok USING (ip) JOIN eligible USING (user_id)
  ), ipn AS (
    SELECT ip FROM ev GROUP BY ip HAVING count(DISTINCT user_id) BETWEEN 2 AND 5
  ), ui AS (
    SELECT DISTINCT e.user_id, e.ip FROM ev e JOIN ipn USING (ip)
  ), ip_pairs AS (
    SELECT a.user_id AS ua, b.user_id AS ub, count(*)::int AS n_ips,
           array_agg(a.ip ORDER BY a.ip) AS ip_list
    FROM ui a JOIN ui b ON a.ip = b.ip AND a.user_id < b.user_id
    GROUP BY 1, 2
  ), copresent AS (
    SELECT DISTINCT a.user_id AS ua, b.user_id AS ub, a.bucket
    FROM ev a JOIN ev b
      ON a.ip = b.ip AND a.user_id < b.user_id
     AND b.bucket BETWEEN a.bucket - 1 AND a.bucket + 1
    JOIN ipn ON ipn.ip = a.ip
  ), window_devices AS MATERIALIZED (
    SELECT DISTINCT ws.device_id
    FROM window_sightings ws
    JOIN eligible USING (user_id)
  ), device_users AS MATERIALIZED (
    SELECT DISTINCT s.device_id, s.user_id
    FROM window_devices wd
    JOIN public.anti_cheat_device_sightings s ON s.device_id = wd.device_id
  ), staff_users AS MATERIALIZED (
    SELECT DISTINCT du.user_id
    FROM (SELECT DISTINCT user_id FROM device_users) du
    WHERE public.fn_anti_cheat_never_flag(du.user_id)
  ), staff_devices AS (
    SELECT DISTINCT du.device_id
    FROM device_users du
    JOIN staff_users su ON su.user_id = du.user_id
  ), dev AS (
    SELECT DISTINCT s.user_id, s.device_id
    FROM window_sightings s
    JOIN eligible USING (user_id)
    WHERE NOT EXISTS (SELECT 1 FROM staff_devices sd WHERE sd.device_id = s.device_id)
  ), dev_pairs AS (
    SELECT a.user_id AS ua, b.user_id AS ub, count(DISTINCT a.device_id)::int AS n_dev
    FROM dev a JOIN dev b ON a.device_id = b.device_id AND a.user_id < b.user_id
    GROUP BY 1, 2
  ), cand AS (
    SELECT coalesce(d.ua, i.ua) AS ua, coalesce(d.ub, i.ub) AS ub,
           coalesce(d.n_dev, 0) AS n_dev,
           coalesce(i.n_ips, 0) AS n_ips,
           coalesce(i.ip_list, '{}'::text[]) AS ip_list
    FROM dev_pairs d FULL JOIN ip_pairs i ON i.ua = d.ua AND i.ub = d.ub
  ), hands AS (
    SELECT c.ua, c.ub, h.hand_number,
           floor(extract(epoch FROM h.created_at) / 10800)::bigint AS bucket
    FROM cand c
    CROSS JOIN LATERAL (
      SELECT hh.hand_number, hh.created_at
      FROM public.hand_history hh
      WHERE hh.players @> jsonb_build_array(jsonb_build_object('userId', c.ua::text))
        AND hh.players @> jsonb_build_array(jsonb_build_object('userId', c.ub::text))
        AND hh.created_at >= p_since AND hh.created_at < p_until
      ORDER BY hh.created_at DESC
      LIMIT 500
    ) h
  ), hand_counts AS (
    SELECT h.ua, h.ub,
           count(*)::int AS any_hands,
           count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM copresent cp
             WHERE cp.ua = h.ua AND cp.ub = h.ub
               AND h.bucket BETWEEN cp.bucket - 1 AND cp.bucket + 1))::int AS copresent_hands,
           (array_agg(h.hand_number ORDER BY h.hand_number DESC))[1:10] AS sample
    FROM hands h
    GROUP BY 1, 2
  ), verdict AS (
    SELECT c.*, coalesce(hc.any_hands, 0) AS any_hands,
           coalesce(hc.copresent_hands, 0) AS copresent_hands,
           coalesce(hc.sample, '{}'::bigint[]) AS sample
    FROM cand c LEFT JOIN hand_counts hc ON hc.ua = c.ua AND hc.ub = c.ub
  )
  SELECT v.ua, v.ub,
         CASE
           WHEN v.n_dev > 0 AND v.any_hands > 0 THEN 'critical'
           WHEN v.n_dev > 0 OR v.copresent_hands > 0 THEN 'high'
           ELSE 'medium'
         END,
         array_remove(ARRAY[
           CASE WHEN v.n_dev > 0 THEN 'same_device' END,
           CASE WHEN (v.n_dev > 0 AND v.any_hands > 0) OR v.copresent_hands > 0
                THEN 'same_hands' END,
           CASE WHEN v.n_ips >= 2 THEN 'shared_household_ips'
                WHEN v.n_ips = 1 THEN 'shared_household_ip' END
         ], NULL),
         v.n_dev, v.n_ips, v.ip_list,
         CASE WHEN v.n_dev > 0 THEN v.any_hands ELSE v.copresent_hands END,
         v.sample
  FROM verdict v
  WHERE v.n_dev > 0 OR v.copresent_hands > 0 OR v.n_ips >= 2;
$function$;

REVOKE ALL ON FUNCTION public.detect_multi_account_v3(timestamp with time zone, timestamp with time zone)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.detect_multi_account_v3(timestamp with time zone, timestamp with time zone)
  TO service_role;

-- =============================================================================
-- 4. sp_prune_horse_hand_review_receipts & sp_prune_horse_hand_reviews:
--    Bound the candidate scan BEFORE NOT EXISTS (5,000 oldest >32d receipts,
--    deleting at most 2,000 per call) so retained reviews never force a 2.44M-
--    row / 63 GB anti-join scan into an 8s statement_timeout crash.
-- =============================================================================
CREATE OR REPLACE FUNCTION public.sp_prune_horse_hand_review_receipts()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
SET statement_timeout TO '20s'
AS $function$
DECLARE
  v_n integer;
BEGIN
  -- Scan at most 5,000 oldest >32d receipts before anti-joining
  -- horse_hand_reviews, deleting at most 2,000 orphaned receipts per call.
  -- fn_hhr_record_atomic refuses to apply a hand played more than 30 days
  -- ago, so no resend can ever need a receipt removed here.
  WITH candidates AS MATERIALIZED (
    SELECT c.hand_id, c.horse_user_id
      FROM public.horse_hand_review_receipts c
     WHERE c.rollup_day < (pg_catalog.now() AT TIME ZONE 'UTC')::date - 32
     ORDER BY c.rollup_day ASC
     LIMIT 5000
  ), old AS (
    SELECT c.hand_id, c.horse_user_id
      FROM candidates c
     WHERE NOT EXISTS (
       SELECT 1 FROM public.horse_hand_reviews v
        WHERE v.hand_id = c.hand_id
          AND v.horse_user_id = c.horse_user_id
     )
     LIMIT 2000
  )
  DELETE FROM public.horse_hand_review_receipts r
   USING old
   WHERE r.hand_id = old.hand_id AND r.horse_user_id = old.horse_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $function$;

REVOKE ALL ON FUNCTION public.sp_prune_horse_hand_review_receipts()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sp_prune_horse_hand_review_receipts()
  TO service_role;

ALTER FUNCTION public.sp_prune_horse_hand_reviews()
  SET statement_timeout = '20s';

-- =============================================================================
-- 5. Align 8 sibling seat/departure/funding/cashout RPCs to statement_timeout=10s
--    (strictly below Node's 15s DEFAULT_CLIENT_TIMEOUT_MS)
-- =============================================================================
ALTER FUNCTION public.atomic_table_buyin(uuid, uuid, integer, numeric, boolean, uuid, uuid)
  SET statement_timeout = '10s';
ALTER FUNCTION public.atomic_table_rebuy(uuid, uuid, numeric, uuid)
  SET statement_timeout = '10s';
ALTER FUNCTION public.fn_cashout_operation_receipt_v2(uuid, uuid, text, uuid, numeric, uuid, text)
  SET statement_timeout = '10s';
ALTER FUNCTION public.fn_horse_fund_from_treasury(uuid, uuid, numeric, uuid)
  SET statement_timeout = '10s';
ALTER FUNCTION public.fn_lightning_request_room_departure(uuid, uuid, uuid, integer, uuid, boolean)
  SET statement_timeout = '10s';
ALTER FUNCTION public.fn_poker_diamond_cashout(uuid, uuid, integer)
  SET statement_timeout = '10s';
ALTER FUNCTION public.fn_request_admin_seat_departure(uuid, uuid, integer, uuid, uuid, uuid, text)
  SET statement_timeout = '10s';
ALTER FUNCTION public.fn_request_seat_departure(uuid, uuid, integer, uuid, text)
  SET statement_timeout = '10s';

-- =============================================================================
-- 6. fn_resolve_settled_financial_alerts(boolean, integer):
--    Add Class 4B closing refused-hand alerts proven disposed with zero durable
--    hand effects in smarter_private.hand_submission_disposals, and upgrading
--    aged_out_unverified ca_drift_incidents twins to verified_remeasured.
-- =============================================================================
DO $patch_resolve_alerts$
DECLARE
  v_src text;
  v_new text;
  v_a1 text;
  v_r1 text;
  v_a2 text;
  v_r2 text;
  v_a3 text;
  v_r3 text;
  v_a4 text;
  v_r4 text;
BEGIN
  SELECT pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure)
    INTO v_src;

  v_a1 := $a1$  v_cron_twins integer := 0;
  v_proven_over jsonb;$a1$;
  v_r1 := $r1$  v_cron_twins integer := 0;
  v_disposed integer := 0;
  v_disposed_ids uuid[] := '{}';
  v_disposed_twins integer := 0;
  v_proven_over jsonb;$r1$;

  IF (length(v_src) - length(replace(v_src, v_a1, ''))) / length(v_a1) <> 1 THEN
    RAISE EXCEPTION 'patch_resolve_alerts anchor 1 count <> 1';
  END IF;
  v_new := replace(v_src, v_a1, v_r1);

  v_a2 := $a2$  v_released := COALESCE(array_length(v_rel_ids, 1), 0);

  -- CLASS 5: a tournament operational alarm whose condition has ended. A$a2$;
  v_r2 := $r2$  v_released := COALESCE(array_length(v_rel_ids, 1), 0);

  -- CLASS 4B (2026-12-16): exact original refused cash hand proven disposed
  -- with zero durable effects in smarter_private.hand_submission_disposals.
  -- Requires exact hand_request_identity_v1 match, a durable zero-credit
  -- disposal receipt of an explicitly proved zero-chip kind, and live proof
  -- that no commit, hand_history, handoff, or active permit exists.
  SELECT COALESCE(array_agg(id), '{}') INTO v_disposed_ids FROM (
    SELECT a.id
      FROM public.financial_alerts a
      JOIN smarter_private.hand_submission_disposals d ON
        d.submission_id = CASE WHEN (a.context->'hand_request_identity_v1'->>'hand_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
          THEN (a.context->'hand_request_identity_v1'->>'hand_id')::uuid END
     WHERE a.resolved IS NOT TRUE
       AND a.source IN ('postHandTasks.hand_history_failed',
                        'ServerTableEngine.authoritative_hand_semantic_refusal')
       AND jsonb_typeof(a.context) = 'object'
       AND a.context->>'channel' = 'server_rpc'
       AND jsonb_typeof(a.context->'hand_request_identity_v1') = 'object'
       AND a.context->'hand_request_identity_v1'->'version' = '1'::jsonb
       AND jsonb_typeof(a.context->'hand_request_identity_v1'->'table_id') = 'string'
       AND jsonb_typeof(a.context->'hand_request_identity_v1'->'hand_id') = 'string'
       AND jsonb_typeof(a.context->'hand_request_identity_v1'->'hand_number') = 'number'
       AND lower(a.context->>'table_id') = lower(a.context->'hand_request_identity_v1'->>'table_id')
       AND a.context->'hand_number' = a.context->'hand_request_identity_v1'->'hand_number'
       AND d.table_id = CASE
         WHEN (a.context->'hand_request_identity_v1'->>'table_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
         THEN (a.context->'hand_request_identity_v1'->>'table_id')::uuid END
       AND d.hand_number = CASE
         WHEN (a.context->'hand_request_identity_v1'->>'hand_number') ~ '^[1-9][0-9]{6,15}$'
         THEN CASE WHEN (a.context->'hand_request_identity_v1'->>'hand_number')::bigint <= 9007199254740991
           THEN (a.context->'hand_request_identity_v1'->>'hand_number')::bigint END END
       AND d.receipt_id IS NOT NULL
       AND jsonb_typeof(d.expected) = 'object'
       AND d.expected->>'kind' IN (
         'request_can_never_apply',
         'refused_cashout_race_seat_generation_missing',
         'refused_retained_submission_seats_closed'
       )
       AND (d.expected->'credit' IS NULL
            OR (jsonb_typeof(d.expected->'credit') = 'number' AND (d.expected->>'credit')::numeric = 0))
       AND NOT EXISTS (
         SELECT 1 FROM public.hand_atomic_commits c
          WHERE c.table_id = d.table_id AND c.hand_number = d.hand_number
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.hand_history hh
          WHERE hh.table_id = d.table_id AND hh.hand_number = d.hand_number
       )
       AND NOT EXISTS (
         SELECT 1 FROM smarter_private.hand_submission_handoffs h
          WHERE h.submission_id = d.submission_id
       )
       AND NOT EXISTS (
         SELECT 1 FROM smarter_private.f06_hand_permits p
          WHERE p.table_id = d.table_id AND p.hand_number = d.hand_number
            AND p.state IN ('reserved', 'accepted')
       )
     ORDER BY a.created_at, a.id
     LIMIT p_limit
  ) s;
  v_disposed := COALESCE(array_length(v_disposed_ids, 1), 0);

  -- CLASS 5: a tournament operational alarm whose condition has ended. A$r2$;

  IF (length(v_new) - length(replace(v_new, v_a2, ''))) / length(v_a2) <> 1 THEN
    RAISE EXCEPTION 'patch_resolve_alerts anchor 2 count <> 1';
  END IF;
  v_new := replace(v_new, v_a2, v_r2);

  v_a3 := $a3$    SELECT COALESCE(array_agg(id), '{}') INTO v_rel_ids FROM changed;
    v_released := COALESCE(array_length(v_rel_ids, 1), 0);
  END IF;

  SELECT COALESCE(array_agg(proof.id), '{}') INTO v_receipted_ids$a3$;
  v_r3 := $r3$    SELECT COALESCE(array_agg(id), '{}') INTO v_rel_ids FROM changed;
    v_released := COALESCE(array_length(v_rel_ids, 1), 0);

    WITH disposed_changed AS (
      UPDATE public.financial_alerts a
         SET resolved = true, resolved_at = now(),
             resolution = 'Exact refused hand ' || d.submission_id::text || ' at table ' || d.table_id::text || ' (#' || d.hand_number::text || ') was durably disposed (receipt ' || d.receipt_id::text || ', kind ' || (d.expected->>'kind') || ') with zero chips moved and zero durable commit/history/handoff/permit rows.',
             context = COALESCE(a.context, '{}'::jsonb) || jsonb_build_object(
               'resolution', 'Exact refused hand ' || d.submission_id::text || ' at table ' || d.table_id::text || ' (#' || d.hand_number::text || ') was durably disposed (receipt ' || d.receipt_id::text || ', kind ' || (d.expected->>'kind') || ') with zero chips moved and zero durable commit/history/handoff/permit rows.',
               'resolved_by_fn', 'fn_resolve_settled_financial_alerts',
               'resolved_on', now(),
               'hand_outcome_resolution_v1', jsonb_build_object(
                 'version', 1, 'kind', 'exact_original_disposed_zero_chip',
                 'financial_alert_id', a.id,
                 'hand_id', d.submission_id, 'table_id', d.table_id,
                 'hand_number', d.hand_number,
                 'disposal_receipt_id', d.receipt_id,
                 'disposal_kind', d.expected->>'kind',
                 'disposed_at', COALESCE(d.expected->>'disposed_at', d.created_at::text),
                 'zero_chips_moved', true))
        FROM smarter_private.hand_submission_disposals d
       WHERE a.id = ANY(v_disposed_ids)
         AND a.resolved IS NOT TRUE
         AND a.source IN ('postHandTasks.hand_history_failed',
                          'ServerTableEngine.authoritative_hand_semantic_refusal')
         AND jsonb_typeof(a.context) = 'object'
         AND a.context->>'channel' = 'server_rpc'
         AND jsonb_typeof(a.context->'hand_request_identity_v1') = 'object'
         AND a.context->'hand_request_identity_v1'->'version' = '1'::jsonb
         AND jsonb_typeof(a.context->'hand_request_identity_v1'->'table_id') = 'string'
         AND jsonb_typeof(a.context->'hand_request_identity_v1'->'hand_id') = 'string'
         AND jsonb_typeof(a.context->'hand_request_identity_v1'->'hand_number') = 'number'
         AND lower(a.context->>'table_id') = lower(a.context->'hand_request_identity_v1'->>'table_id')
         AND a.context->'hand_number' = a.context->'hand_request_identity_v1'->'hand_number'
         AND d.submission_id = CASE
           WHEN (a.context->'hand_request_identity_v1'->>'hand_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
           THEN (a.context->'hand_request_identity_v1'->>'hand_id')::uuid END
         AND d.table_id = CASE
           WHEN (a.context->'hand_request_identity_v1'->>'table_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
           THEN (a.context->'hand_request_identity_v1'->>'table_id')::uuid END
         AND d.hand_number = CASE
           WHEN (a.context->'hand_request_identity_v1'->>'hand_number') ~ '^[1-9][0-9]{6,15}$'
           THEN CASE WHEN (a.context->'hand_request_identity_v1'->>'hand_number')::bigint <= 9007199254740991
             THEN (a.context->'hand_request_identity_v1'->>'hand_number')::bigint END END
         AND d.receipt_id IS NOT NULL
         AND jsonb_typeof(d.expected) = 'object'
         AND d.expected->>'kind' IN (
           'request_can_never_apply',
           'refused_cashout_race_seat_generation_missing',
           'refused_retained_submission_seats_closed'
         )
         AND (d.expected->'credit' IS NULL
              OR (jsonb_typeof(d.expected->'credit') = 'number' AND (d.expected->>'credit')::numeric = 0))
         AND NOT EXISTS (
           SELECT 1 FROM public.hand_atomic_commits c
            WHERE c.table_id = d.table_id AND c.hand_number = d.hand_number
         )
         AND NOT EXISTS (
           SELECT 1 FROM public.hand_history hh
            WHERE hh.table_id = d.table_id AND hh.hand_number = d.hand_number
         )
         AND NOT EXISTS (
           SELECT 1 FROM smarter_private.hand_submission_handoffs h
            WHERE h.submission_id = d.submission_id
         )
         AND NOT EXISTS (
           SELECT 1 FROM smarter_private.f06_hand_permits p
            WHERE p.table_id = d.table_id AND p.hand_number = d.hand_number
              AND p.state IN ('reserved', 'accepted')
         )
      RETURNING a.id
    )
    SELECT COALESCE(array_agg(id), '{}') INTO v_disposed_ids FROM disposed_changed;
    v_disposed := COALESCE(array_length(v_disposed_ids, 1), 0);

    WITH disposed_twins AS (
      UPDATE public.ca_drift_incidents i
         SET closure_basis = 'verified_remeasured',
             root_cause = 'Established by durable zero-chip disposal receipt ' || d.receipt_id::text
               || ' (' || (d.expected->>'kind') || ') for refused hand #' || d.hand_number::text
               || ' (' || d.submission_id::text || ') at table ' || d.table_id::text
               || ': zero chips moved and no hand_atomic_commits, hand_history, handoff, or active permit exists.',
             correction_ref = 'verified: re-measured by fn_resolve_settled_financial_alerts class 4B at '
               || now()::text || '; disposal receipt ' || d.receipt_id::text,
             resolution = 'RE-MEASURED AND CLEARED. This closure replaces an aged-out retirement with direct re-measurement of smarter_private.hand_submission_disposals confirming zero chips moved and zero durable hand rows.',
             metadata = COALESCE(i.metadata, '{}'::jsonb) || jsonb_build_object(
               'disposed_hand_remeasurement_v1', jsonb_build_object(
                 'version', 1,
                 'upgraded_by', 'fn_resolve_settled_financial_alerts',
                 'upgraded_on', now(),
                 'financial_alert_id', a.id,
                 'disposal_receipt_id', d.receipt_id,
                 'disposal_kind', d.expected->>'kind',
                 'superseded_closure_basis', i.closure_basis,
                 'superseded_correction_ref', i.correction_ref))
        FROM public.financial_alerts a
        JOIN smarter_private.hand_submission_disposals d
          ON d.submission_id = (a.context->'hand_request_identity_v1'->>'hand_id')::uuid
         AND d.table_id = (a.context->'hand_request_identity_v1'->>'table_id')::uuid
         AND d.hand_number = (a.context->'hand_request_identity_v1'->>'hand_number')::bigint
       WHERE a.id = ANY(v_disposed_ids)
         AND a.resolved IS TRUE
         AND i.metadata->>'alert_id' = a.id::text
         AND i.source = 'financial_alerts:' || a.source
         AND i.status = 'resolved'
         AND i.closure_basis = 'aged_out_unverified'
      RETURNING i.id
    )
    SELECT COALESCE(count(*), 0)::integer INTO v_disposed_twins FROM disposed_twins;
  END IF;

  SELECT COALESCE(array_agg(proof.id), '{}') INTO v_receipted_ids$r3$;

  IF (length(v_new) - length(replace(v_new, v_a3, ''))) / length(v_a3) <> 1 THEN
    RAISE EXCEPTION 'patch_resolve_alerts anchor 3 count <> 1';
  END IF;
  v_new := replace(v_new, v_a3, v_r3);

  v_a4 := $a4$    'refused_hand_released', v_released,
    'tournament_condition_ended', v_ops,$a4$;
  v_r4 := $r4$    'refused_hand_released', v_released,
    'refused_hand_disposed', v_disposed,
    'disposed_hand_incident_twins_upgraded', v_disposed_twins,
    'tournament_condition_ended', v_ops,$r4$;

  IF (length(v_new) - length(replace(v_new, v_a4, ''))) / length(v_a4) <> 1 THEN
    RAISE EXCEPTION 'patch_resolve_alerts anchor 4 count <> 1';
  END IF;
  v_new := replace(v_new, v_a4, v_r4);

  v_a4 := $a5$    'total', v_paid + v_overpaid + v_settled + v_released + v_ops + v_fin + v_unk + v_drift + v_receipted + v_operational,$a5$;
  v_r4 := $r5$    'total', v_paid + v_overpaid + v_settled + v_released + v_disposed + v_ops + v_fin + v_unk + v_drift + v_receipted + v_operational,$r5$;

  IF (length(v_new) - length(replace(v_new, v_a4, ''))) / length(v_a4) <> 1 THEN
    RAISE EXCEPTION 'patch_resolve_alerts anchor 5 count <> 1';
  END IF;
  v_new := replace(v_new, v_a4, v_r4);

  IF position('Tournament.satellite_qualifiers_refused_repeatedly' in v_new) = 0
     OR position('tournament.real_time_payout_refused' in v_new) = 0
     OR position('tournament_satellite_settlements' in v_new) = 0 THEN
    RAISE EXCEPTION 'patch_resolve_alerts lost receipt-proven satellite or payout closure branch';
  END IF;

  EXECUTE v_new;
END $patch_resolve_alerts$;

REVOKE ALL ON FUNCTION public.fn_resolve_settled_financial_alerts(boolean, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_resolve_settled_financial_alerts(boolean, integer)
  TO service_role;

-- =============================================================================
-- 7. fn_ca_financial_alert_to_incident():
--    Classify rolled_back cashout-before-deal seat-generation refusals on
--    postHandTasks.hand_history_failed as 'warning' (never 'info' and never
--    skipped), matching lease_proof_expired / hand_lease_stale.
-- =============================================================================
DO $patch_alert_trigger$
DECLARE
  v_src text;
  v_new text;
  v_anchor text;
  v_rep text;
BEGIN
  PERFORM public.fn_ca_declare_guard_redefinition(
    'fn_ca_financial_alert_to_incident',
    'migration 20261216170723_money_integrity_accounting_timeouts_and_disposal_alerts'
  );

  SELECT pg_get_functiondef('public.fn_ca_financial_alert_to_incident()'::regprocedure)
    INTO v_src;

  v_anchor := $anc$      WHEN NEW.source = 'postHandTasks.hand_history_failed'
           AND split_part(COALESCE(NEW.context->>'error', ''), ')', 1)
               IN ('atomic hand commit refused (lease_proof_expired',
                   'atomic hand commit refused (hand_lease_stale')
        THEN 'warning'$anc$;

  v_rep := $rep$      WHEN NEW.source = 'postHandTasks.hand_history_failed'
           AND split_part(COALESCE(NEW.context->>'error', ''), ')', 1)
               IN ('atomic hand commit refused (lease_proof_expired',
                   'atomic hand commit refused (hand_lease_stale')
        THEN 'warning'
      /* A CASH HAND REFUSED WHOLE FOR A CASHOUT-BEFORE-DEAL SEAT GENERATION RACE
         IS A WARNING (2026-12-16). fn_ca_commit_hand_settlement rolled back
         before writing a single chip, and Wave 12 disposes the dead submission
         after 2 minutes (which Class 4B of fn_resolve_settled_financial_alerts
         closes on the durable disposal receipt). Warning, not critical and
         never info: it still opens, pages, and stays tracked until closed on
         its receipt. Every other refusal keeps the branch below. */
      WHEN NEW.source = 'postHandTasks.hand_history_failed'
           AND COALESCE(NEW.context->>'error', '')
               LIKE 'atomic hand commit refused (rolled_back): exact seat generation missing or replaced%'
        THEN 'warning'$rep$;

  IF (length(v_src) - length(replace(v_src, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'patch_alert_trigger anchor count <> 1';
  END IF;
  v_new := replace(v_src, v_anchor, v_rep);
  EXECUTE v_new;
END $patch_alert_trigger$;

REVOKE ALL ON FUNCTION public.fn_ca_financial_alert_to_incident()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_financial_alert_to_incident()
  TO service_role;

-- =============================================================================
-- 8. Post-image MD5 assertions for all 14 functions
-- =============================================================================
DO $postimage$
DECLARE
  v_sig text;
  v_expected text;
  v_actual text;
BEGIN
  FOR v_sig, v_expected IN
    VALUES
      ('public.atomic_table_buyin(uuid,uuid,integer,numeric,boolean,uuid,uuid)', '39c48c7f0c6b2fd3e66cd8d2f894ad76'),
      ('public.atomic_table_rebuy(uuid,uuid,numeric,uuid)', 'b3e309ab599d45134af8b99304cf7424'),
      ('public.detect_multi_account_v3(timestamp with time zone,timestamp with time zone)', '6379f10332f0167b237c98414570826f'),
      ('public.fn_ca_financial_alert_to_incident()', '402fa9a83825f4bac746d0a6441da282'),
      ('public.fn_cashout_operation_receipt_v2(uuid,uuid,text,uuid,numeric,uuid,text)', 'd137a64011687047343c75bbc35a9340'),
      ('public.fn_horse_fund_from_treasury(uuid,uuid,numeric,uuid)', '38bea9d4fc2d8aa2131b162006f130d4'),
      ('public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)', 'a91f93ead6c7298e615750cee5f2d0c8'),
      ('public.fn_poker_diamond_cashout(uuid,uuid,integer)', 'b6a2f1b9229e7ed96b4757afba22000e'),
      ('public.fn_process_weekly_accounting_scope(uuid,uuid)', 'bde248beb85bc06e976176c87d4226b3'),
      ('public.fn_request_admin_seat_departure(uuid,uuid,integer,uuid,uuid,uuid,text)', '6bd179a4037c35d06c4b3275ae077617'),
      ('public.fn_request_seat_departure(uuid,uuid,integer,uuid,text)', 'd0b3d3d60ce46b3ce10a62a2befde087'),
      ('public.fn_resolve_settled_financial_alerts(boolean,integer)', '9d9f6db8c66b9cf45017c0148e842b9e'),
      ('public.sp_prune_horse_hand_review_receipts()', '9e7287d88fa18197f788d6b850530682'),
      ('public.sp_prune_horse_hand_reviews()', 'c0ff6fce77727b17288008d241114b62'),
      ('smarter_private.weekly_payout_eligible_scopes(timestamp with time zone,timestamp with time zone)', '23783e7577cc0f086678d728f25dd488')
  LOOP
    SELECT md5(pg_get_functiondef(v_sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM v_expected THEN
      RAISE EXCEPTION 'postimage_mismatch for %: expected %, actual %', v_sig, v_expected, v_actual;
    END IF;
  END LOOP;
END $postimage$;

-- =============================================================================
-- 9. Unwound pre-commit function probe (proves PL/pgSQL body executes cleanly)
-- =============================================================================
-- @probe-for: public.fn_resolve_settled_financial_alerts
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_resolve_settled_financial_alerts(false, 5);
  IF v_res IS NULL OR NOT (v_res ? 'refused_hand_disposed') OR NOT (v_res ? 'disposed_hand_incident_twins_upgraded') THEN
    RAISE EXCEPTION 'fn_resolve_settled_financial_alerts probe missing Class 4B keys: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.weekly_payout_eligible_scopes
DO $probe$
DECLARE
  v_cnt integer;
BEGIN
  SELECT count(*) INTO v_cnt
    FROM smarter_private.weekly_payout_eligible_scopes(
      '1970-01-01 00:00:00+00'::timestamptz,
      '1970-01-01 00:00:00+00'::timestamptz
    );
  IF v_cnt IS NULL THEN
    RAISE EXCEPTION 'weekly_payout_eligible_scopes probe returned null count';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
