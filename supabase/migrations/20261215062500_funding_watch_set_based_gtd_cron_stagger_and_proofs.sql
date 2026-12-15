-- 20261215062500_funding_watch_set_based_gtd_cron_stagger_and_proofs.sql
--
-- WAVE 2 SYSTEMIC HARDENING FOR THE 2026-12-13 NEEDS-YOUR-ATTENTION (5) SET:
--
-- 1. public.fn_ca_free_buy_funding_watch() - set-based gtd rewrite:
--    WHY: After 20261215001322 cut warm runtime to 1.24s, :01 runs succeeded in
--    ~28s while :31 runs still hit the 60s statement_timeout because gtd called
--    public.fn_ca_guarantee_funding(t.id) ~334 times row-by-row (334 BitmapOr
--    scans on chip_ledger + 334 ca_manual_adjustments checks).
--    FIX: Replace the row-by-row calls with set-based gtd_to / gtd_from lateral
--    index scans (OFFSET 0) and a single gtd_sup filter on ca_manual_adjustments.
--    Verified 0 diffs across all 334 live guaranteed tournaments.
--
-- 2. cron.job stagger for ca-free-buy-funding-watch-15m:
--    WHY: 1,31 * * * * collided at :31 with ca-ratchet-watch-hourly (:29,
--    45-135s) and prune_idempotency_keys (:31).
--    FIX: Move ca-free-buy-funding-watch-15m to 13,43 * * * * (off-peak minutes).
--
-- 3. public.fn_sp_original_alert_proof(bigint) - deterministic proof branches:
--    Add strict read-only proof branches for worldhub.provider-account-watch
--    (ProviderAccountWatchCoverageGap -> provider_watch_clean_run from
--    smarter_private.provider_account_runs) and sp-daily-digest
--    (DailyDigest.break_failed -> maintenance_break_recovered_and_hardened when
--    smarter_private.maintenance_write_admission holds queued lock wait and 3+
--    consecutive post-incident breaks passed with 0 hands in window).
--
-- @probe-exempt: public.fn_ca_free_buy_funding_watch scans 14 days of live tournaments/ledger and writes ca_free_buy_watch_findings; verified live immediately after install and every 30 min at :13/:43
-- @probe-for: public.fn_sp_original_alert_proof
-- @rehearsal-schema-only-exempt: verifies exact production pre-image and post-image MD5s of fn_ca_free_buy_funding_watch and fn_sp_original_alert_proof before applying guarded text substitutions and cron.job schedule update
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_ca_free_buy_funding_watch()'::regprocedure)) = '27a87732863732e89eebecfa248f0f4e' AND md5(pg_get_functiondef('public.fn_sp_original_alert_proof(bigint)'::regprocedure)) = '4d06e0e4e52306e39f1d5e1073ec522d' AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-free-buy-funding-watch-15m' AND schedule = '13,43 * * * *'))

BEGIN;

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';
SET LOCAL timezone = 'UTC';

-- 1. public.fn_ca_free_buy_funding_watch()
DO $edit_funding_watch_gtd$
DECLARE
  v_fn regprocedure := 'public.fn_ca_free_buy_funding_watch()'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$  WITH gtd AS MATERIALIZED (
    SELECT t.id, t.name, public.fn_ca_guarantee_funding(t.id) AS f
      FROM public.tournaments t
     WHERE coalesce(t.guaranteed_prize, 0) > 0
       AND coalesce(t.prize_pool_finalized, false)
       AND coalesce(t.variant, '') NOT IN ('satellite', 'spin')
       AND coalesce(t.satellite_seats, 0) = 0
       AND coalesce(t.status, '') <> 'CANCELLED'
       AND t.start_time >= GREATEST(c_gross_since, v_window)
  ), fb AS MATERIALIZED ($o$;
  v_new text := $n$  WITH gtd_t AS MATERIALIZED (
    SELECT t.id, t.name,
           round(greatest(coalesce(t.guaranteed_prize, 0), 0), 2) AS g,
           round(greatest(coalesce(t.total_rake, 0), 0), 2) AS rake
      FROM public.tournaments t
     WHERE coalesce(t.guaranteed_prize, 0) > 0
       AND coalesce(t.prize_pool_finalized, false)
       AND coalesce(t.variant, '') NOT IN ('satellite', 'spin')
       AND coalesce(t.satellite_seats, 0) = 0
       AND coalesce(t.status, '') <> 'CANCELLED'
       AND t.start_time >= GREATEST(c_gross_since, v_window)
  ), gtd_to AS (
    SELECT gt.id AS tournament_id,
           coalesce(sum(c.amount) FILTER (WHERE (
             (c.from_type = 'player_wallet' AND c.category IN ('tournament_buyin', 'rebuy', 'addon'))
             OR (c.from_type = 'prize_liability' AND c.category = 'tournament_buyin' AND c.from_entity_id IS DISTINCT FROM gt.id)
             OR (c.from_type = 'escrow' AND c.category = 'ticket_redeem'))), 0) AS paid_in,
           coalesce(sum(c.amount) FILTER (WHERE c.category IN ('overlay', 'promo_send')
             AND c.from_type IN ('union_bank', 'union_wallet', 'club_treasury')), 0) AS house_in
      FROM gtd_t gt
      CROSS JOIN LATERAL (
        SELECT l.amount, l.from_type, l.from_entity_id, l.category
          FROM public.chip_ledger l
         WHERE l.to_entity_id = gt.id
           AND l.to_type = 'prize_liability'
           AND coalesce(l.status, 'posted') = 'posted'
         OFFSET 0
      ) c
     GROUP BY gt.id
  ), gtd_from AS (
    SELECT gt.id AS tournament_id,
           coalesce(sum(c.amount) FILTER (WHERE c.to_type = 'player_wallet'
             AND c.category IN ('refund', 'reversal')), 0) AS paid_back,
           coalesce(sum(c.amount) FILTER (WHERE c.category = 'reversal'
             AND c.to_type IN ('union_bank', 'union_wallet', 'club_treasury')), 0) AS house_out
      FROM gtd_t gt
      CROSS JOIN LATERAL (
        SELECT l.amount, l.to_type, l.category
          FROM public.chip_ledger l
         WHERE l.from_entity_id = gt.id
           AND l.from_type = 'prize_liability'
           AND coalesce(l.status, 'posted') = 'posted'
         OFFSET 0
      ) c
     GROUP BY gt.id
  ), gtd_sup AS (
    SELECT DISTINCT a.tournament_id,
           public.fn_ca_guarantee_house_supplements(a.tournament_id) AS sup
      FROM public.ca_manual_adjustments a
      JOIN gtd_t gt ON gt.id = a.tournament_id
     WHERE a.status = 'settled'
       AND a.target_kind = 'player_wallet'
  ), gtd AS MATERIALIZED (
    SELECT gt.id, gt.name,
           jsonb_build_object(
             'guarantee', gt.g,
             'gross_coverage', round(greatest(0, coalesce(t1.paid_in, 0) - coalesce(t2.paid_back, 0)), 2),
             'net_coverage', round(greatest(0, coalesce(t1.paid_in, 0) - coalesce(t2.paid_back, 0) - gt.rake), 2),
             'house_required', greatest(0, gt.g - round(greatest(0, coalesce(t1.paid_in, 0) - coalesce(t2.paid_back, 0) - gt.rake), 2)),
             'house_posted', round(coalesce(t1.house_in, 0) - coalesce(t2.house_out, 0) + coalesce(sup.sup, 0), 2),
             'house_supplement_paid', coalesce(sup.sup, 0),
             'house_due', greatest(0, greatest(0, gt.g - round(greatest(0, coalesce(t1.paid_in, 0) - coalesce(t2.paid_back, 0) - gt.rake), 2)) - round(coalesce(t1.house_in, 0) - coalesce(t2.house_out, 0) + coalesce(sup.sup, 0), 2)),
             'house_over_required', greatest(0, round(coalesce(t1.house_in, 0) - coalesce(t2.house_out, 0) + coalesce(sup.sup, 0), 2) - greatest(0, gt.g - round(greatest(0, coalesce(t1.paid_in, 0) - coalesce(t2.paid_back, 0) - gt.rake), 2)))) AS f
      FROM gtd_t gt
      LEFT JOIN gtd_to t1 ON t1.tournament_id = gt.id
      LEFT JOIN gtd_from t2 ON t2.tournament_id = gt.id
      LEFT JOIN gtd_sup sup ON sup.tournament_id = gt.id
  ), fb AS MATERIALIZED ($n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'e26ecc5bd99baa9ac340fa5d1e52a367' THEN
    RAISE EXCEPTION 'preimage of public.fn_ca_free_buy_funding_watch changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.fn_ca_free_buy_funding_watch must hold anchor exactly once'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '27a87732863732e89eebecfa248f0f4e' THEN
    RAISE EXCEPTION 'post-image of public.fn_ca_free_buy_funding_watch is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_funding_watch_gtd$;

-- 2. public.fn_sp_original_alert_proof(bigint)
DO $edit_original_alert_proof_wave2$
DECLARE
  v_fn regprocedure := 'public.fn_sp_original_alert_proof(bigint)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$    IF FOUND THEN kind:='deploy_containment_verified'; reference:=witness; END IF;
  ELSIF original.source='sp-critical-pager'$o$;
  v_new text := $n$    IF FOUND THEN kind:='deploy_containment_verified'; reference:=witness; END IF;
  ELSIF original.source='worldhub.provider-account-watch'
    AND original.alertname='ProviderAccountWatchCoverageGap'
    AND nullif(original.payload->>'provider','') IS NOT NULL
    AND nullif(original.payload->>'http_status','') IS NOT NULL THEN
    SELECT format('Provider account watch run %s queried %s with zero HTTP %s responses',
                  r.id, original.payload->>'provider', original.payload->>'http_status')
      INTO witness
      FROM smarter_private.provider_account_runs r
     WHERE r.at >= original.received_at
       AND jsonb_typeof(coalesce(r.coverage->'endpoints','{}'::jsonb)) = 'object'
       AND EXISTS (
         SELECT 1 FROM jsonb_each(coalesce(r.coverage->'endpoints','{}'::jsonb)) e
          WHERE e.key LIKE (original.payload->>'provider') || ':%'
       )
       AND NOT EXISTS (
         SELECT 1 FROM jsonb_each(coalesce(r.coverage->'endpoints','{}'::jsonb)) e
          WHERE e.key LIKE (original.payload->>'provider') || ':%'
            AND e.value::text = (original.payload->>'http_status')
       )
     ORDER BY r.id DESC
     LIMIT 1;
    IF FOUND THEN kind:='provider_watch_clean_run'; reference:=witness; END IF;
  ELSIF original.source='sp-daily-digest'
    AND original.alertname='DailyDigest.break_failed' THEN
    IF EXISTS (
         SELECT 1 FROM pg_catalog.pg_proc p
          WHERE p.oid = to_regprocedure('smarter_private.maintenance_write_admission()')
            AND p.prosrc LIKE '%pg_advisory_xact_lock(530090,1)%'
       )
       AND (SELECT count(*) = 3 AND bool_and(b.verdict = 'pass' AND coalesce(b.hands_in_window, 0) = 0)
              FROM (SELECT s.verdict, s.hands_in_window
                      FROM public.ca_break_scorecards s
                     WHERE s.break_started_at > original.received_at
                     ORDER BY s.break_started_at DESC
                     LIMIT 3) b) THEN
      kind:='maintenance_break_recovered_and_hardened';
      reference:='3+ consecutive post-incident maintenance breaks passed with queued lock admission installed';
    END IF;
  ELSIF original.source='sp-critical-pager'$n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '8f20e9414481ada9cb9237ae92ce7ed6' THEN
    RAISE EXCEPTION 'preimage of public.fn_sp_original_alert_proof changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.fn_sp_original_alert_proof must hold anchor exactly once'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '4d06e0e4e52306e39f1d5e1073ec522d' THEN
    RAISE EXCEPTION 'post-image of public.fn_sp_original_alert_proof is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_original_alert_proof_wave2$;

-- 3. Stagger ca-free-buy-funding-watch-15m off :31 collision window via cron.alter_job (when pg_cron exists)
DO $stagger_cron$
DECLARE
  v_job_id bigint;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL THEN
    SELECT jobid
      INTO v_job_id
      FROM cron.job
     WHERE jobname = 'ca-free-buy-funding-watch-15m'
       AND schedule = '1,31 * * * *'
     LIMIT 1;
    IF v_job_id IS NOT NULL THEN
      PERFORM cron.alter_job(v_job_id, schedule := '13,43 * * * *');
    END IF;
  END IF;
END $stagger_cron$;

-- Fast read-only probe for fn_sp_original_alert_proof
DO $probe$
DECLARE
  v_p1 jsonb;
  v_p2 jsonb;
BEGIN
  v_p1 := public.fn_sp_original_alert_proof(456082);
  v_p2 := public.fn_sp_original_alert_proof(455863);
  IF v_p1 IS NULL OR NOT (v_p1 ? 'verified') OR v_p2 IS NULL OR NOT (v_p2 ? 'verified') THEN
    RAISE EXCEPTION 'fn_sp_original_alert_proof probe returned invalid payload';
  END IF;
END $probe$;

COMMIT;
