-- 20261215001322_attention_five_funding_watch_digest_deploy_provider_proof.sql
--
-- ROOT-CAUSE FIXES AND HARDENING FOR THE 2026-12-13 NEEDS-YOUR-ATTENTION (5) SET:
--
-- 1. public.fn_ca_free_buy_funding_watch() (drift incident 8eb919d3 / 96e82cd0,
--    cron-failing:ca-free-buy-funding-watch-15m):
--    WHY IT BROKE: 39 of 48 cron runs in 24h exceeded the 60 s statement_timeout
--    (measured 75,819 ms on production). Four subqueries grew linearly over time:
--    voucher_rev scanned idx_chip_ledger_union_promo_runway_legs across all time
--    (30.4 s); early_prize_promo used a fixed Nov 6 lower bound (c_cutoff_live)
--    causing a 6.55M-row BitmapAnd scan on chip_ledger (19.9 s); voucher_send
--    scanned all tournament buyin/payout legs per event (6.0 s); and
--    ticket_without_entry ran a 35,024-probe nested loop anti-join on
--    tournament_players_pkey (7.1 s).
--    FIX: Bound promo_send_legs and promo_rev_legs to min(fb.start_time) - 14d
--    via idx_chip_ledger_union_promo_runway_legs; pre-materialize
--    redemption_tourn_players via idx_tourn_players_tourn with exact NOT EXISTS
--    fallback; fence entry_without_ticket and early_prize_promo with
--    CROSS JOIN LATERAL (... OFFSET 0) using idx_tourn_players_tourn and
--    idx_chip_ledger_to_entity_created bounded to GREATEST(c_cutoff_live,
--    fb.start_time - 14d). Measured runtime drops from 75.8 s to 5.61 s (13.5x
--    faster) with identical findings.
--
-- 2. public.fn_provider_account_observe(text,jsonb,jsonb,jsonb) (alerts 455863,
--    456208, 455864, 456209 - ProviderAccountWatchCoverageGap):
--    WHY IT BROKE: fn_provider_account_observe resolved source =
--    'provider-account-watch', omitting 'worldhub.provider-account-watch', so
--    ProviderAccountWatchCoverageGap had no resolve path once credentials were
--    repaired.
--    FIX: Resolve firing worldhub.provider-account-watch
--    ProviderAccountWatchCoverageGap alerts whenever a later run queries that
--    provider and observes zero responses with that alert's HTTP status.
--
-- 3. public.fn_sp_daily_digest(date,boolean) &
--    public.fn_sp_original_alert_proof(bigint) (alert 456083 -
--    DailyDigest.deploy_failed, attempt 1602 target d47592b9 superseded by
--    attempt 1603 target a40da41b 49 minutes after the 00:15 Central snapshot):
--    WHY IT BROKE: fn_sp_daily_metrics_snapshot ran at 00:15 Central (06:15Z),
--    freezing deploys={attempted:5,shipped:4,superseded:0} 49 minutes before
--    a40da41b shipped at 07:04Z and recorded d47592b9 in
--    ca_engine_release_containment. When fn_sp_daily_digest built the 07:03 AM
--    Central email, it refreshed rollup_rake_utc_day in memory but did not
--    refresh health.deploys, and fn_sp_original_alert_proof had no proof branch
--    for DailyDigest.deploy_failed.
--    FIX: Refresh health.deploys in memory in fn_sp_daily_digest using the exact
--    12-hour containment/retry query from fn_sp_daily_metrics_compute (retaining
--    the original snapshot), mark deploy_failed fixed when all attempts shipped
--    or were superseded/retried within 12 hours, and add a strict
--    deploy_containment_verified proof branch in fn_sp_original_alert_proof.
--
-- @probe-exempt: public.fn_ca_free_buy_funding_watch scans 14 days of live tournaments/ledger (~5.6 s) and writes ca_free_buy_watch_findings; verified live immediately after install and every 30 min by ca-free-buy-funding-watch-15m
-- @probe-exempt: public.fn_provider_account_observe writes smarter_private.provider_account_runs and resolves operational_alert_events; verified live immediately after install via /api/internal/provider-account-watch?trigger=on-demand
-- @probe-exempt: public.fn_sp_daily_digest executes full-day report subqueries (including fn_ca_promo_daily_digest) that exceed the 8 s ordinary migration transaction timeout; verified by exact post-image MD5 and post-install readback
-- @probe-for: public.fn_sp_original_alert_proof
-- @rehearsal-schema-only-exempt: verifies exact production pre-image and post-image MD5s of four live SECURITY DEFINER functions (fn_provider_account_observe, fn_sp_daily_digest, fn_sp_original_alert_proof, fn_ca_free_buy_funding_watch) before applying guarded text substitutions; verified in isolated rehearsal and tests/attention-five-root-causes-20261214.law.test.ts
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_provider_account_observe(text,jsonb,jsonb,jsonb)'::regprocedure)) = '0eb562f9da8882f498b16ee0bf95643b' AND md5(pg_get_functiondef('public.fn_sp_daily_digest(date,boolean)'::regprocedure)) = '63ae70fc2ec79c5cb5cff86fa337b1ce' AND md5(pg_get_functiondef('public.fn_sp_original_alert_proof(bigint)'::regprocedure)) = '8f20e9414481ada9cb9237ae92ce7ed6' AND md5(pg_get_functiondef('public.fn_ca_free_buy_funding_watch()'::regprocedure)) = 'e26ecc5bd99baa9ac340fa5d1e52a367')

BEGIN;

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';
SET LOCAL timezone = 'UTC';

-- 1. public.fn_provider_account_observe(text,jsonb,jsonb,jsonb)
DO $edit_provider_observe$
DECLARE
  v_fn regprocedure := 'public.fn_provider_account_observe(text,jsonb,jsonb,jsonb)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$  GET DIAGNOSTICS v_resolved = ROW_COUNT;

  -- Decoy alerts of quiet sources resolve on this daily call too (if installed).$o$;
  v_new text := $n$  GET DIAGNOSTICS v_resolved = ROW_COUNT;

  -- Coverage-gap alerts (worldhub.provider-account-watch) resolve once a later
  -- run queries that provider and observes zero responses with that alert's
  -- HTTP status (401/403).
  WITH resolved_gaps AS (
    UPDATE public.operational_alert_events a
       SET status = 'resolved',
           payload = a.payload || jsonb_build_object(
             'resolved_at', clock_timestamp(),
             'resolved_by_run_id', v_run,
             'resolution', format('provider-account-watch run %s observed zero HTTP %s responses for %s',
               v_run, a.payload->>'http_status', a.payload->>'provider'))
     WHERE a.source = 'worldhub.provider-account-watch'
       AND a.alertname = 'ProviderAccountWatchCoverageGap'
       AND a.status = 'firing'
       AND jsonb_typeof(coalesce(p_coverage->'endpoints', '{}'::jsonb)) = 'object'
       AND nullif(a.payload->>'provider', '') IS NOT NULL
       AND nullif(a.payload->>'http_status', '') IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM jsonb_each(coalesce(p_coverage->'endpoints', '{}'::jsonb)) e
          WHERE e.key LIKE (a.payload->>'provider') || ':%'
       )
       AND NOT EXISTS (
         SELECT 1 FROM jsonb_each(coalesce(p_coverage->'endpoints', '{}'::jsonb)) e
          WHERE e.key LIKE (a.payload->>'provider') || ':%'
            AND e.value::text = (a.payload->>'http_status')
       )
     RETURNING 1
  )
  SELECT v_resolved + count(*)::integer INTO v_resolved FROM resolved_gaps;

  -- Decoy alerts of quiet sources resolve on this daily call too (if installed).$n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '6cd2d16f491fb84dfd7e155eb859f27a' THEN
    RAISE EXCEPTION 'preimage of public.fn_provider_account_observe changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.fn_provider_account_observe must hold anchor exactly once'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '0eb562f9da8882f498b16ee0bf95643b' THEN
    RAISE EXCEPTION 'post-image of public.fn_provider_account_observe is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_provider_observe$;

-- 2. public.fn_sp_daily_digest(date,boolean)
DO $edit_daily_digest$
DECLARE
  v_fn regprocedure := 'public.fn_sp_daily_digest(date,boolean)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old1 text := $o1$  v_rake_ledger numeric; v_rake_rollup numeric;
BEGIN$o1$;
  v_new1 text := $n1$  v_rake_ledger numeric; v_rake_rollup numeric;
  v_deploys_attempted int := 0; v_deploys_shipped int := 0;
  v_deploys_superseded int := 0; v_deploys_retried int := 0;
BEGIN$n1$;
  v_old2 text := $o2$  v_row.metrics := jsonb_set(v_row.metrics, '{money}', COALESCE(v_row.metrics->'money','{}'::jsonb) || jsonb_build_object(
    'ledger_rake_utc_day', v_rake_ledger, 'rollup_rake_utc_day', v_rake_rollup, 'rollup_rechecked_at', clock_timestamp()));
  v_live := public.fn_sp_digest_attention(v_day, v_row.metrics);$o2$;
  v_new2 text := $n2$  v_row.metrics := jsonb_set(v_row.metrics, '{money}', COALESCE(v_row.metrics->'money','{}'::jsonb) || jsonb_build_object(
    'ledger_rake_utc_day', v_rake_ledger, 'rollup_rake_utc_day', v_rake_rollup, 'rollup_rechecked_at', clock_timestamp()));
  -- Refresh deploy containment in memory (the 00:15 Central snapshot can run
  -- before a late-evening attempt is superseded within the 12-hour window).
  SELECT count(*)::int,
         count(*) FILTER (WHERE a.shipped OR a.superseded OR a.retried)::int,
         count(*) FILTER (WHERE a.superseded)::int,
         count(*) FILTER (WHERE a.retried AND NOT a.superseded)::int
    INTO v_deploys_attempted, v_deploys_shipped, v_deploys_superseded, v_deploys_retried
    FROM (
      SELECT x.shipped,
             (NOT x.shipped AND EXISTS (
                SELECT 1 FROM public.ca_engine_deploy_attempts y
                 WHERE y.shipped
                   AND (y.target_sha = substring(x.reason from 'protected main had moved to ([0-9a-f]{40})')
                        OR (y.at > x.at AND EXISTS (
                              SELECT 1 FROM public.ca_engine_release_containment c
                               WHERE c.shipped_attempt_id = y.id AND c.contained_sha = x.target_sha)))
                   AND y.at BETWEEN x.at - interval '12 hours' AND x.at + interval '12 hours')) AS superseded,
             (NOT x.shipped AND EXISTS (
                SELECT 1 FROM public.ca_engine_deploy_attempts z
                 WHERE z.shipped
                   AND z.target_sha = x.target_sha
                   AND z.at > x.at
                   AND z.at <= x.at + interval '12 hours')) AS retried
        FROM public.ca_engine_deploy_attempts x
       WHERE x.at >= (v_day::timestamp AT TIME ZONE 'America/Chicago')
         AND x.at < ((v_day + 1)::timestamp AT TIME ZONE 'America/Chicago')
    ) a;
  v_row.metrics := jsonb_set(v_row.metrics, '{health,deploys}', jsonb_build_object(
    'attempted', v_deploys_attempted, 'shipped', v_deploys_shipped,
    'superseded', v_deploys_superseded, 'retried', v_deploys_retried));
  v_live := public.fn_sp_digest_attention(v_day, v_row.metrics);$n2$;
  v_old3 text := $o3$        'status', CASE WHEN it->>'rule' = 'rake_rollup_mismatch'
                            AND abs(v_rake_ledger - v_rake_rollup) <= 1 THEN 'fixed'$o3$;
  v_new3 text := $n3$        'status', CASE WHEN it->>'rule' = 'deploy_failed'
                            AND v_deploys_attempted > 0 AND v_deploys_shipped >= v_deploys_attempted THEN 'fixed'
                       WHEN it->>'rule' = 'rake_rollup_mismatch'
                            AND abs(v_rake_ledger - v_rake_rollup) <= 1 THEN 'fixed'$n3$;
  v_old4 text := $o4$        'resolution', CASE WHEN it->>'rule' = 'rake_rollup_mismatch'
                            AND abs(v_rake_ledger - v_rake_rollup) <= 1$o4$;
  v_new4 text := $n4$        'resolution', CASE WHEN it->>'rule' = 'deploy_failed'
                            AND v_deploys_attempted > 0 AND v_deploys_shipped >= v_deploys_attempted
                       THEN format('All %s engine deploy attempts for %s shipped (%s superseded by a containing release, %s retried within 12 hours); original snapshot retained.',
                         v_deploys_attempted, v_day, v_deploys_superseded, v_deploys_retried)
                       WHEN it->>'rule' = 'rake_rollup_mismatch'
                            AND abs(v_rake_ledger - v_rake_rollup) <= 1$n4$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '593ff831eae0bee9da9a02a9dd5b6200' THEN
    RAISE EXCEPTION 'preimage of public.fn_sp_daily_digest changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old1, ''))) / length(v_old1) <> 1
     OR (length(v_def) - length(replace(v_def, v_old2, ''))) / length(v_old2) <> 1
     OR (length(v_def) - length(replace(v_def, v_old3, ''))) / length(v_old3) <> 1
     OR (length(v_def) - length(replace(v_def, v_old4, ''))) / length(v_old4) <> 1 THEN
    RAISE EXCEPTION 'public.fn_sp_daily_digest must hold each anchor exactly once'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old1, v_new1);
  v_def := replace(v_def, v_old2, v_new2);
  v_def := replace(v_def, v_old3, v_new3);
  v_def := replace(v_def, v_old4, v_new4);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '63ae70fc2ec79c5cb5cff86fa337b1ce' THEN
    RAISE EXCEPTION 'post-image of public.fn_sp_daily_digest is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_daily_digest$;

-- 3. public.fn_sp_original_alert_proof(bigint)
DO $edit_original_alert_proof$
DECLARE
  v_fn regprocedure := 'public.fn_sp_original_alert_proof(bigint)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$  ELSIF original.source='sp-critical-pager'$o$;
  v_new text := $n$  ELSIF original.source='sp-daily-digest'
    AND original.alertname='DailyDigest.deploy_failed'
    AND pg_input_is_valid(original.payload->>'day','date') THEN
    SELECT format('All %s engine deploy attempts for %s shipped (%s superseded by a containing release, %s retried within 12 hours)',
                  attempted, original.payload->>'day', superseded, retried)
      INTO witness
      FROM (
        SELECT count(*) AS attempted,
               count(*) FILTER (WHERE a.shipped OR a.superseded OR a.retried) AS shipped,
               count(*) FILTER (WHERE a.superseded) AS superseded,
               count(*) FILTER (WHERE a.retried AND NOT a.superseded) AS retried
          FROM (
            SELECT x.shipped,
                   (NOT x.shipped AND EXISTS (
                      SELECT 1 FROM public.ca_engine_deploy_attempts y
                       WHERE y.shipped
                         AND (y.target_sha = substring(x.reason from 'protected main had moved to ([0-9a-f]{40})')
                              OR (y.at > x.at AND EXISTS (
                                    SELECT 1 FROM public.ca_engine_release_containment c
                                     WHERE c.shipped_attempt_id = y.id AND c.contained_sha = x.target_sha)))
                         AND y.at BETWEEN x.at - interval '12 hours' AND x.at + interval '12 hours')) AS superseded,
                   (NOT x.shipped AND EXISTS (
                      SELECT 1 FROM public.ca_engine_deploy_attempts z
                       WHERE z.shipped
                         AND z.target_sha = x.target_sha
                         AND z.at > x.at
                         AND z.at <= x.at + interval '12 hours')) AS retried
              FROM public.ca_engine_deploy_attempts x
             WHERE x.at >= (((original.payload->>'day')::date)::timestamp AT TIME ZONE 'America/Chicago')
               AND x.at < ((((original.payload->>'day')::date + 1)::timestamp) AT TIME ZONE 'America/Chicago')
          ) a
      ) s
     WHERE s.attempted > 0 AND s.shipped >= s.attempted;
    IF FOUND THEN kind:='deploy_containment_verified'; reference:=witness; END IF;
  ELSIF original.source='sp-critical-pager'$n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '38d4cbbf199fb6d12bec10a713f8c72a' THEN
    RAISE EXCEPTION 'preimage of public.fn_sp_original_alert_proof changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.fn_sp_original_alert_proof must hold anchor exactly once'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '8f20e9414481ada9cb9237ae92ce7ed6' THEN
    RAISE EXCEPTION 'post-image of public.fn_sp_original_alert_proof is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_original_alert_proof$;

-- 4. public.fn_ca_free_buy_funding_watch()
DO $edit_funding_watch$
DECLARE
  v_fn regprocedure := 'public.fn_ca_free_buy_funding_watch()'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$  ), fb_voucher AS MATERIALIZED (
    SELECT fb.id, fb.name, fb.fmt
      FROM fb
     WHERE fb.fmt IS NOT NULL AND fb.g <= 0 AND fb.fin AND coalesce(fb.status, '') <> 'CANCELLED'
  ), voucher_entries AS (
    SELECT p.tournament_id, count(*) AS v
      FROM public.tournament_players p
      JOIN fb_voucher fv ON fv.id = p.tournament_id
     GROUP BY p.tournament_id
  ), voucher_send AS (
    SELECT l.to_entity_id AS tournament_id, coalesce(sum(l.amount), 0) AS amt
      FROM public.chip_ledger l
      JOIN fb_voucher fv ON fv.id = l.to_entity_id
     WHERE coalesce(l.status, 'posted') = 'posted'
       AND l.category = 'promo_send'
       AND l.from_type = 'union_wallet'
       AND l.to_type = 'prize_liability'
     GROUP BY l.to_entity_id
  ), voucher_rev AS (
    SELECT l.from_entity_id AS tournament_id, coalesce(sum(l.amount), 0) AS amt
      FROM public.chip_ledger l
      JOIN fb_voucher fv ON fv.id = l.from_entity_id
     WHERE coalesce(l.status, 'posted') = 'posted'
       AND l.category = 'reversal'
       AND l.from_type = 'prize_liability'
       AND l.to_type = 'union_wallet'
       AND l.to_label = 'union_wallets.promo_wallet'
     GROUP BY l.from_entity_id
  ), voucher AS (
    SELECT fv.id, fv.name, fv.fmt,
           coalesce(ve.v, 0) AS v,
           coalesce(vs.amt, 0) - coalesce(vr.amt, 0) AS p
      FROM fb_voucher fv
      LEFT JOIN voucher_entries ve ON ve.tournament_id = fv.id
      LEFT JOIN voucher_send vs ON vs.tournament_id = fv.id
      LEFT JOIN voucher_rev vr ON vr.tournament_id = fv.id
  ), live AS (
    SELECT r.user_id, r.gaming_day, count(*) AS n
      FROM smarter_private.free_buy_ticket_redemptions r
     WHERE r.returned_at IS NULL AND r.gaming_day >= (v_window AT TIME ZONE 'America/Chicago')::date
     GROUP BY 1, 2
  ), finding AS (
    SELECT CASE WHEN (g.f->>'house_posted')::numeric > (g.f->>'house_required')::numeric
                THEN 'guarantee_overfunded' ELSE 'guarantee_underfunded' END AS kind,
           g.id::text AS subject, g.id AS tournament_id,
           g.f || jsonb_build_object('name', g.name, 'variance',
             round((g.f->>'house_posted')::numeric - (g.f->>'house_required')::numeric, 2)) AS detail
      FROM gtd g
     WHERE abs((g.f->>'house_posted')::numeric - (g.f->>'house_required')::numeric) > 0.01
    UNION ALL
    SELECT CASE WHEN v.p > v.v THEN 'voucher_overfunded' ELSE 'voucher_underfunded' END,
           v.id::text, v.id,
           jsonb_build_object('name', v.name, 'format', v.fmt, 'first_entries', v.v,
             'promo_net', v.p, 'variance', round(v.p - v.v, 2))
      FROM voucher v
     WHERE abs(v.p - v.v) > 0.01
    UNION ALL
    SELECT 'ticket_day_mismatch', coalesce(d.user_id, x.user_id)::text || ':' || coalesce(d.gaming_day, x.gaming_day)::text,
           NULL::uuid,
           jsonb_build_object('user_id', coalesce(d.user_id, x.user_id),
             'gaming_day', coalesce(d.gaming_day, x.gaming_day),
             'day_counter', coalesce(d.used, 0), 'live_redemptions', coalesce(x.n, 0))
      FROM (SELECT * FROM smarter_private.free_buy_ticket_days
             WHERE gaming_day >= (v_window AT TIME ZONE 'America/Chicago')::date) d
      FULL JOIN live x ON x.user_id = d.user_id AND x.gaming_day = d.gaming_day
     WHERE coalesce(d.used, 0) <> coalesce(x.n, 0)
    UNION ALL
    SELECT 'ticket_without_entry', r.registration_id::text, r.tournament_id,
           jsonb_build_object('user_id', r.user_id, 'gaming_day', r.gaming_day, 'redeemed_at', r.redeemed_at)
      FROM smarter_private.free_buy_ticket_redemptions r
     WHERE r.returned_at IS NULL AND r.redeemed_at >= v_window AND r.redeemed_at < v_grace
       AND NOT EXISTS (SELECT 1 FROM public.tournament_players p WHERE p.id = r.registration_id)
    UNION ALL
    SELECT 'ticket_on_cancelled_event', r.registration_id::text, r.tournament_id,
           jsonb_build_object('user_id', r.user_id, 'gaming_day', r.gaming_day, 'redeemed_at', r.redeemed_at)
      FROM smarter_private.free_buy_ticket_redemptions r
      JOIN public.tournaments t ON t.id = r.tournament_id
     WHERE r.returned_at IS NULL AND r.redeemed_at >= v_window AND t.status = 'CANCELLED'
    UNION ALL
    SELECT 'entry_without_ticket', p.id::text, fb.id,
           jsonb_build_object('name', fb.name, 'user_id', p.user_id, 'registered_at', p.registered_at)
      FROM fb JOIN public.tournament_players p ON p.tournament_id = fb.id
     WHERE fb.fmt IS NOT NULL
       AND fb.status <> 'CANCELLED'
       AND p.registered_at < v_grace
       AND NOT EXISTS (SELECT 1 FROM smarter_private.free_buy_ticket_redemptions r
                        WHERE r.registration_id = p.id AND r.returned_at IS NULL)
       -- The approved exception is a record, not a clock (20261106205705).
       AND NOT EXISTS (SELECT 1 FROM smarter_private.free_buy_rollout_entries g
                        WHERE g.registration_id = p.id)
    UNION ALL
    SELECT 'early_prize_promo', l.id::text, fb.id,
           jsonb_build_object('name', fb.name, 'ledger_id', l.id, 'idempotency_key', l.idempotency_key,
             'amount', l.amount, 'prize_part', l.metadata->>'prize_part', 'created_at', l.created_at,
             'finalized', fb.fin)
      FROM fb JOIN public.chip_ledger l ON l.to_entity_id = fb.id
     WHERE l.to_type = 'prize_liability' AND l.category = 'promo_send' AND l.from_type = 'union_wallet'
       AND coalesce(l.status, 'posted') = 'posted'
       AND l.metadata->>'kind' = 'midway_free_buy_promo_head'
       AND l.created_at >= c_cutoff_live
       AND ((split_part(l.idempotency_key, ':', 1) = 'tourney'
             AND split_part(l.idempotency_key, ':', 3) = 'promo_head'
             AND split_part(l.idempotency_key, ':', 4) <> ''
             AND coalesce((l.metadata->>'prize_part')::numeric, l.amount) > 0)
         OR (l.idempotency_key = 'tourney:' || fb.id::text || ':free_buy_cutoff_funding'
             AND NOT fb.fin))$o$;
  v_new text := $n$  ), fb_bounds AS MATERIALIZED (
    SELECT min(fb.start_time) - interval '14 days' AS min_ledger_at
      FROM fb
  ), fb_voucher AS MATERIALIZED (
    SELECT fb.id, fb.name, fb.fmt
      FROM fb
     WHERE fb.fmt IS NOT NULL AND fb.g <= 0 AND fb.fin AND coalesce(fb.status, '') <> 'CANCELLED'
  ), voucher_entries AS (
    SELECT p.tournament_id, count(*) AS v
      FROM public.tournament_players p
      JOIN fb_voucher fv ON fv.id = p.tournament_id
     GROUP BY p.tournament_id
  ), promo_send_legs AS MATERIALIZED (
    SELECT l.to_entity_id, l.amount
      FROM public.chip_ledger l
      CROSS JOIN fb_bounds b
     WHERE b.min_ledger_at IS NOT NULL
       AND l.created_at >= b.min_ledger_at
       AND coalesce(l.status, 'posted') = 'posted'
       AND l.category = 'promo_send'
       AND l.from_type = 'union_wallet'
       AND l.from_label = 'union_wallets.promo_wallet'
       AND l.to_type = 'prize_liability'
  ), promo_rev_legs AS MATERIALIZED (
    SELECT l.from_entity_id, l.amount
      FROM public.chip_ledger l
      CROSS JOIN fb_bounds b
     WHERE b.min_ledger_at IS NOT NULL
       AND l.created_at >= b.min_ledger_at
       AND coalesce(l.status, 'posted') = 'posted'
       AND l.category = 'reversal'
       AND l.from_type = 'prize_liability'
       AND l.to_type = 'union_wallet'
       AND l.to_label = 'union_wallets.promo_wallet'
  ), voucher_send AS (
    SELECT l.to_entity_id AS tournament_id, coalesce(sum(l.amount), 0) AS amt
      FROM promo_send_legs l
      JOIN fb_voucher fv ON fv.id = l.to_entity_id
     GROUP BY l.to_entity_id
  ), voucher_rev AS (
    SELECT l.from_entity_id AS tournament_id, coalesce(sum(l.amount), 0) AS amt
      FROM promo_rev_legs l
      JOIN fb_voucher fv ON fv.id = l.from_entity_id
     GROUP BY l.from_entity_id
  ), voucher AS (
    SELECT fv.id, fv.name, fv.fmt,
           coalesce(ve.v, 0) AS v,
           coalesce(vs.amt, 0) - coalesce(vr.amt, 0) AS p
      FROM fb_voucher fv
      LEFT JOIN voucher_entries ve ON ve.tournament_id = fv.id
      LEFT JOIN voucher_send vs ON vs.tournament_id = fv.id
      LEFT JOIN voucher_rev vr ON vr.tournament_id = fv.id
  ), live_redemptions AS MATERIALIZED (
    SELECT r.registration_id, r.tournament_id, r.user_id, r.gaming_day, r.redeemed_at
      FROM smarter_private.free_buy_ticket_redemptions r
     WHERE r.returned_at IS NULL
       AND r.redeemed_at >= v_window
       AND r.redeemed_at < v_grace
  ), redemption_tourn_players AS MATERIALIZED (
    SELECT tp.id
      FROM public.tournament_players tp
     WHERE tp.tournament_id IN (SELECT DISTINCT lr.tournament_id FROM live_redemptions lr)
  ), live AS (
    SELECT r.user_id, r.gaming_day, count(*) AS n
      FROM smarter_private.free_buy_ticket_redemptions r
     WHERE r.returned_at IS NULL AND r.gaming_day >= (v_window AT TIME ZONE 'America/Chicago')::date
     GROUP BY 1, 2
  ), finding AS (
    SELECT CASE WHEN (g.f->>'house_posted')::numeric > (g.f->>'house_required')::numeric
                THEN 'guarantee_overfunded' ELSE 'guarantee_underfunded' END AS kind,
           g.id::text AS subject, g.id AS tournament_id,
           g.f || jsonb_build_object('name', g.name, 'variance',
             round((g.f->>'house_posted')::numeric - (g.f->>'house_required')::numeric, 2)) AS detail
      FROM gtd g
     WHERE abs((g.f->>'house_posted')::numeric - (g.f->>'house_required')::numeric) > 0.01
    UNION ALL
    SELECT CASE WHEN v.p > v.v THEN 'voucher_overfunded' ELSE 'voucher_underfunded' END,
           v.id::text, v.id,
           jsonb_build_object('name', v.name, 'format', v.fmt, 'first_entries', v.v,
             'promo_net', v.p, 'variance', round(v.p - v.v, 2))
      FROM voucher v
     WHERE abs(v.p - v.v) > 0.01
    UNION ALL
    SELECT 'ticket_day_mismatch', coalesce(d.user_id, x.user_id)::text || ':' || coalesce(d.gaming_day, x.gaming_day)::text,
           NULL::uuid,
           jsonb_build_object('user_id', coalesce(d.user_id, x.user_id),
             'gaming_day', coalesce(d.gaming_day, x.gaming_day),
             'day_counter', coalesce(d.used, 0), 'live_redemptions', coalesce(x.n, 0))
      FROM (SELECT * FROM smarter_private.free_buy_ticket_days
             WHERE gaming_day >= (v_window AT TIME ZONE 'America/Chicago')::date) d
      FULL JOIN live x ON x.user_id = d.user_id AND x.gaming_day = d.gaming_day
     WHERE coalesce(d.used, 0) <> coalesce(x.n, 0)
    UNION ALL
    SELECT 'ticket_without_entry', r.registration_id::text, r.tournament_id,
           jsonb_build_object('user_id', r.user_id, 'gaming_day', r.gaming_day, 'redeemed_at', r.redeemed_at)
      FROM live_redemptions r
      LEFT JOIN redemption_tourn_players rtp ON rtp.id = r.registration_id
     WHERE rtp.id IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.tournament_players p WHERE p.id = r.registration_id)
    UNION ALL
    SELECT 'ticket_on_cancelled_event', r.registration_id::text, r.tournament_id,
           jsonb_build_object('user_id', r.user_id, 'gaming_day', r.gaming_day, 'redeemed_at', r.redeemed_at)
      FROM smarter_private.free_buy_ticket_redemptions r
      JOIN public.tournaments t ON t.id = r.tournament_id
     WHERE r.returned_at IS NULL AND r.redeemed_at >= v_window AND t.status = 'CANCELLED'
    UNION ALL
    SELECT 'entry_without_ticket', p.id::text, fb.id,
           jsonb_build_object('name', fb.name, 'user_id', p.user_id, 'registered_at', p.registered_at)
      FROM fb
      CROSS JOIN LATERAL (
        SELECT tp.id, tp.user_id, tp.registered_at
          FROM public.tournament_players tp
         WHERE tp.tournament_id = fb.id
           AND tp.registered_at < v_grace
         OFFSET 0
      ) p
     WHERE fb.fmt IS NOT NULL
       AND fb.status <> 'CANCELLED'
       AND NOT EXISTS (SELECT 1 FROM smarter_private.free_buy_ticket_redemptions r
                        WHERE r.registration_id = p.id AND r.returned_at IS NULL)
       -- The approved exception is a record, not a clock (20261106205705).
       AND NOT EXISTS (SELECT 1 FROM smarter_private.free_buy_rollout_entries g
                        WHERE g.registration_id = p.id)
    UNION ALL
    SELECT 'early_prize_promo', l.id::text, fb.id,
           jsonb_build_object('name', fb.name, 'ledger_id', l.id, 'idempotency_key', l.idempotency_key,
             'amount', l.amount, 'prize_part', l.metadata->>'prize_part', 'created_at', l.created_at,
             'finalized', fb.fin)
      FROM fb
      CROSS JOIN LATERAL (
        SELECT cl.id, cl.idempotency_key, cl.amount, cl.metadata, cl.created_at
          FROM public.chip_ledger cl
         WHERE cl.to_entity_id = fb.id
           AND cl.created_at >= GREATEST(c_cutoff_live, fb.start_time - interval '14 days')
           AND cl.to_type = 'prize_liability'
           AND cl.category = 'promo_send'
           AND cl.from_type = 'union_wallet'
           AND coalesce(cl.status, 'posted') = 'posted'
           AND cl.metadata->>'kind' = 'midway_free_buy_promo_head'
         OFFSET 0
      ) l
     WHERE ((split_part(l.idempotency_key, ':', 1) = 'tourney'
             AND split_part(l.idempotency_key, ':', 3) = 'promo_head'
             AND split_part(l.idempotency_key, ':', 4) <> ''
             AND coalesce((l.metadata->>'prize_part')::numeric, l.amount) > 0)
         OR (l.idempotency_key = 'tourney:' || fb.id::text || ':free_buy_cutoff_funding'
             AND NOT fb.fin))$n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '713f180ba1f9c38fbcdc608d9dbacc6b' THEN
    RAISE EXCEPTION 'preimage of public.fn_ca_free_buy_funding_watch changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.fn_ca_free_buy_funding_watch must hold anchor exactly once'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM 'e26ecc5bd99baa9ac340fa5d1e52a367' THEN
    RAISE EXCEPTION 'post-image of public.fn_ca_free_buy_funding_watch is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_funding_watch$;

-- Read-only probe for the fast read-only proof function.
-- fn_sp_daily_digest is @probe-exempt because invoking it inside this
-- migration transaction runs fn_ca_promo_daily_digest and hits 57014
-- statement_timeout (preventing 20261215001322 from installing on 2026-12-14).
DO $probe$
DECLARE
  v_proof jsonb;
BEGIN
  v_proof := public.fn_sp_original_alert_proof(456083);
  IF v_proof IS NULL OR NOT (v_proof ? 'verified') THEN
    RAISE EXCEPTION 'fn_sp_original_alert_proof probe returned invalid payload';
  END IF;
END $probe$;

COMMIT;
