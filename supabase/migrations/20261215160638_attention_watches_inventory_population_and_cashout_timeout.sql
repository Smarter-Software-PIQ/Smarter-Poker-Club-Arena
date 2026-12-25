-- 20261215160638_attention_watches_inventory_population_and_cashout_timeout
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-15 16:06:38 UTC.
--
-- Permanent root-cause database fixes and hardening for five live Dec 14-15, 2026
-- production alerts and cron timeout incidents:
--
-- 1. ca-free-buy-funding-watch-15m 60s statement timeout (drift 96e82cd0 / b37e550b):
--    EXPLAIN on the live 14-day window proved `early_prize_promo` (cost 4,742,334;
--    97% of total query cost) ran a CROSS JOIN LATERAL over ~2,267 Free Buy
--    tournaments hitting idx_chip_ledger_to_entity_created across millions of
--    unrelated buyin/rebuy/rake/prize rows. `promo_send_legs` already scans
--    idx_chip_ledger_union_promo_runway_legs once in ~2.88s, and 22,217/22,217
--    (100%) Free Buy promo_send rows carry from_label='union_wallets.promo_wallet'.
--    Reusing promo_send_legs in early_prize_promo drops the entire 14-day watch
--    from >60s (timeout) to ~12.8s with zero new indexes on 37 GB chip_ledger.
--
-- 2. union_accounting_scheduler 4-min timeout in fn_union_pnl_inventory_population
--    (alert eee65e4d, Dec 14 04:34 Chicago):
--    fn_union_pnl_inventory_seal_advance already computes the immutable weekly
--    population JSONB and seals its md5 in union_pnl_inventory_checkpoints.result_md5,
--    then discards the JSONB, forcing job 272 (statement_timeout='240s') to rescan
--    all 7.51M rows through three full JSONB materializations on every close visit.
--    This migration adds smarter_private.union_pnl_inventory_sealed_populations
--    (no FK per CLAUDE.md s2 r7; verified at read time against checkpoints.result_md5),
--    persists v_projection during seal_advance and on verified first read-through,
--    eliminates the 3x full-checkpoint tuplestore copies on cold sealed reads, and
--    moves the single pinned md5 in smarter_private.original_inventory_proof_sources_match().
--
-- 3. EngineCrashAlarmSilent false page (Dec 14 10:09:55Z):
--    ca-engine-crash-watch-15s was already in flight (started 10:09:54.989Z, finished
--    10:09:55.518Z) holding its exclusive transaction advisory lock when selfcheck
--    fired 327ms before completion. fn_ca_engine_crash_watch_selfcheck now probes the
--    shared advisory lock non-blockingly and defers firing between 90s and 150s while
--    a live tick is actively completing (still firing immediately at >90s when idle,
--    >150s even if stuck, or immediately when the job is missing/inactive, and never
--    clearing an already-firing alert until a fresh read completes).
--
-- 4. ca-hand-fact-projection-receipts-retention 20s timeout storm (23+ timeouts/48h):
--    Adds a covering index CONCURRENTLY on (projected_at ASC) INCLUDE (hand_id) for
--    index-only page scans and lowers the cron page size from 3000 to 750 via
--    cron.alter_job (still >216k rows/day = >2x daily volume) on 4-59/5.
--
-- 5. Cashout server statement_timeout mismatch (ServerTableEngine.authoritative_hand_semantic_refusal
--    at 02:40Z and 14:17Z):
--    Aligns fn_cashout_seat_occupancy, fn_cashout_unfunded_seat_occupancy, and
--    atomic_seat_cashout_locked from SET statement_timeout = '30s' to '10s' (strictly
--    below Node's 15,000ms DEFAULT_CLIENT_TIMEOUT_MS) so Postgres cancels and rolls
--    back before the HTTP client ever aborts with an unconfirmed timeout.
--
-- 6. Heavy cron :19-:22 collision stagger (hand-gap watch / DB saturation spike):
--    Separates tournament_rake_settlement_check_hourly (:19 -> :11),
--    ca-diamond-trial-balance-hourly (:20 -> :32), and ca-stats-witness-audit-15m
--    (:21,:51 -> :18,:48) via cron.alter_job, clear of :00/:10/:20/:30 quick-reconcile
--    and :53-:05 maintenance windows.
--
-- @probe-exempt: public.fn_ca_free_buy_funding_watch 14-day multi-table cron watcher (~12.8s live benchmark); verified read-only plus exact pre/post MD5 pins.
-- @probe-exempt: public.fn_union_pnl_inventory_seal_advance mutates checkpoint seal state and runs multi-second seal steps; exact anchored 3-line patch verified on PostgreSQL 17 with pre/post MD5 pins.
-- @probe-exempt: public.fn_union_pnl_inventory_population scans 7.51M-row sealed checkpoint on cold miss; exact JSONB equivalence, cache hit/miss, tamper fallback, and read-only safety verified on PostgreSQL 17 with pre/post MD5 pins.
-- @probe-exempt: public.fn_ca_engine_crash_watch_selfcheck zero-arg live operational-alert watcher; verified with concurrent advisory lock PG17 suite and exact pre/post MD5 pins.
-- @live-proof: smarter_private.original_inventory_proof_sources_match() IS TRUE
-- @live-proof: smarter_private.original_inventory_basis_generation() IS NOT NULL
-- @live-proof: EXISTS (SELECT 1 FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid WHERE c.relname = 'idx_ca_hand_fact_projection_receipts_projected_at_asc_cover' AND i.indisvalid)
-- @live-proof: (SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_cashout_seat_occupancy(uuid,uuid,integer,uuid,text)'::regprocedure) @> ARRAY['statement_timeout=10s']
-- @live-proof: (SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_cashout_unfunded_seat_occupancy(uuid,uuid,integer,uuid,text)'::regprocedure) @> ARRAY['statement_timeout=10s']
-- @live-proof: (SELECT proconfig FROM pg_proc WHERE oid = 'public.atomic_seat_cashout_locked(uuid,uuid,integer,text)'::regprocedure) @> ARRAY['statement_timeout=10s']

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_hand_fact_projection_receipts_projected_at_asc_cover
  ON public.ca_hand_fact_projection_receipts (projected_at ASC)
  INCLUDE (hand_id);

BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';

-- Verify concurrent index completed cleanly and is valid.
DO $verify_idx$
DECLARE
  v_valid boolean;
BEGIN
  SELECT i.indisvalid
    INTO v_valid
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_index i ON i.indexrelid = c.oid
   WHERE n.nspname = 'public'
     AND c.relname = 'idx_ca_hand_fact_projection_receipts_projected_at_asc_cover';
  IF v_valid IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'concurrent index idx_ca_hand_fact_projection_receipts_projected_at_asc_cover missing or invalid (indisvalid=%)', v_valid;
  END IF;
END $verify_idx$;

-- =============================================================================
-- 1. Pre-image MD5 guards on every function modified by this migration
-- =============================================================================
DO $preimage$
DECLARE
  v_sig text;
  v_expected text;
  v_actual text;
BEGIN
  FOR v_sig, v_expected IN
    VALUES
      ('public.fn_ca_free_buy_funding_watch()', '27a87732863732e89eebecfa248f0f4e'),
      ('public.fn_union_pnl_inventory_population(timestamptz,timestamptz)', '449f6f13feefe0d7e26e767a3465bc67'),
      ('public.fn_union_pnl_inventory_seal_advance(timestamptz,boolean)', '195cc931188b853cfcfa88cc612a31fb'),
      ('smarter_private.original_inventory_proof_sources_match()', '277fadc3e5ba6890ddc2f00d90e4b9ee'),
      ('public.fn_ca_engine_crash_watch_selfcheck()', 'c6fdbc0423eb07c1d5f83effebc2fa65'),
      ('public.fn_cashout_seat_occupancy(uuid,uuid,integer,uuid,text)', '62dccbe25b6c5ec893014d475d6272e1'),
      ('public.fn_cashout_unfunded_seat_occupancy(uuid,uuid,integer,uuid,text)', 'c4b02e895d60635bb9e83b706d2990e0'),
      ('public.atomic_seat_cashout_locked(uuid,uuid,integer,text)', 'e52a76e764d64e30726f793cac62cc92')
  LOOP
    SELECT md5(pg_get_functiondef(v_sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM v_expected THEN
      RAISE EXCEPTION 'preimage_mismatch for %: expected %, actual %', v_sig, v_expected, v_actual;
    END IF;
  END LOOP;
END $preimage$;

-- =============================================================================
-- 2. fn_ca_free_buy_funding_watch(): reuse materialized promo_send_legs in
--    early_prize_promo (eliminates 4.74M-cost CROSS JOIN LATERAL on chip_ledger)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.fn_ca_free_buy_funding_watch()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private', 'pg_temp'
 SET lock_timeout TO '2s'
 SET statement_timeout TO '60s'
AS $function$
DECLARE
  -- The gross guarantee rule shipped at 20261105222502; the first Free Buy
  -- ticket was redeemed (20261105223835 installed) at 23:18:46 UTC.
  c_gross_since constant timestamptz := '2026-11-05 22:25:02+00';
  c_tickets_live constant timestamptz := '2026-11-05 23:18:46+00';
  -- #9726: a first entry's prize promo is posted at registration close;
  -- the last sign-up head carrying a prize part is 21:05:26 UTC (20261107041909).
  c_cutoff_live constant timestamptz := '2026-11-06 21:06:19+00';
  c_midway constant uuid := 'fade0000-0000-0000-0000-000000000001';
  c_source constant text := 'fn_ca_free_buy_funding_watch';
  v_now timestamptz := clock_timestamp();
  v_window timestamptz := clock_timestamp() - interval '14 days';
  v_grace timestamptz := clock_timestamp() - interval '2 minutes';
  v_found jsonb;
  v_open integer := 0; v_new integer := 0; v_closed integer := 0;
  v_alert uuid;
  f record;  -- not r: the finding query aliases the redemptions r
BEGIN
  WITH gtd_t AS MATERIALIZED (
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
        SELECT l.to_type, l.category, l.amount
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
  ), fb AS MATERIALIZED (
    SELECT t.id, t.name, t.status, t.start_time, coalesce(t.guaranteed_prize, 0) AS g,
           coalesce(t.prize_pool_finalized, false) AS fin,
           public.fn_ca_midway_free_buy_format(t.id) AS fmt
      FROM public.tournaments t
     WHERE coalesce(t.free_buy, false)
       AND (t.union_id = c_midway OR t.club_id = c_midway)
       AND t.start_time >= GREATEST(c_tickets_live, v_window)
  ), fb_bounds AS MATERIALIZED (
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
    SELECT l.id, l.to_entity_id, l.amount, l.idempotency_key, l.metadata, l.created_at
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
    SELECT 'early_prize_promo', cl.id::text, fb.id,
           jsonb_build_object('name', fb.name, 'ledger_id', cl.id, 'idempotency_key', cl.idempotency_key,
             'amount', cl.amount, 'prize_part', cl.metadata->>'prize_part', 'created_at', cl.created_at,
             'finalized', fb.fin)
      FROM fb
      JOIN promo_send_legs cl
        ON cl.to_entity_id = fb.id
       AND cl.created_at >= GREATEST(c_cutoff_live, fb.start_time - interval '14 days')
       AND cl.metadata->>'kind' = 'midway_free_buy_promo_head'
     WHERE ((split_part(cl.idempotency_key, ':', 1) = 'tourney'
             AND split_part(cl.idempotency_key, ':', 3) = 'promo_head'
             AND split_part(cl.idempotency_key, ':', 4) <> ''
             AND coalesce((cl.metadata->>'prize_part')::numeric, cl.amount) > 0)
         OR (cl.idempotency_key = 'tourney:' || fb.id::text || ':free_buy_cutoff_funding'
             AND NOT fb.fin))
    UNION ALL
    SELECT 'free_buy_without_format', fb.id::text, fb.id,
           jsonb_build_object('name', fb.name, 'status', fb.status, 'start_time', fb.start_time)
      FROM fb
     WHERE fb.fmt IS NULL AND coalesce(fb.status, '') <> 'CANCELLED'
  )
  SELECT coalesce(jsonb_agg(to_jsonb(finding)), '[]'::jsonb) INTO v_found FROM finding;

  FOR f IN SELECT * FROM jsonb_to_recordset(v_found)
             AS x(kind text, subject text, tournament_id uuid, detail jsonb) LOOP
    v_open := v_open + 1;
    IF EXISTS (SELECT 1 FROM public.ca_free_buy_watch_findings w
                WHERE w.kind = f.kind AND w.subject = f.subject AND w.cleared_at IS NULL) THEN
      UPDATE public.ca_free_buy_watch_findings w
         SET detail = f.detail, last_seen_at = v_now
       WHERE w.kind = f.kind AND w.subject = f.subject;
      CONTINUE;
    END IF;
    v_new := v_new + 1;
    v_alert := public.fn_raise_server_financial_alert(
      CASE WHEN f.kind LIKE 'guarantee_%' OR f.kind LIKE 'voucher_%' OR f.kind = 'early_prize_promo'
           THEN 'critical' ELSE 'warning' END,
      c_source,
      CASE f.kind
        WHEN 'guarantee_overfunded' THEN format('%s received %s house/promo chips above H = max(0, G - C) = %s.',
          coalesce(f.detail->>'name', f.subject), f.detail->>'variance', f.detail->>'house_required')
        WHEN 'guarantee_underfunded' THEN format('%s received %s house/promo chips less than H = max(0, G - C) = %s.',
          coalesce(f.detail->>'name', f.subject), abs((f.detail->>'variance')::numeric), f.detail->>'house_required')
        WHEN 'voucher_overfunded' THEN format('%s (Free Buy, no guarantee) holds %s promo chips for %s first entries; H = V.',
          coalesce(f.detail->>'name', f.subject), f.detail->>'promo_net', f.detail->>'first_entries')
        WHEN 'voucher_underfunded' THEN format('%s (Free Buy, no guarantee) holds %s promo chips for %s first entries; H = V.',
          coalesce(f.detail->>'name', f.subject), f.detail->>'promo_net', f.detail->>'first_entries')
        WHEN 'ticket_day_mismatch' THEN format('Free Buy ticket day %s for player %s counts %s used but holds %s live redemptions.',
          f.detail->>'gaming_day', f.detail->>'user_id', f.detail->>'day_counter', f.detail->>'live_redemptions')
        WHEN 'ticket_without_entry' THEN format('A Free Buy ticket (registration %s) is spent with no registration behind it.', f.subject)
        WHEN 'ticket_on_cancelled_event' THEN format('A Free Buy ticket (registration %s) is still spent on a cancelled event.', f.subject)
        WHEN 'entry_without_ticket' THEN format('A %s registration (%s) holds no Free Buy ticket.', coalesce(f.detail->>'name', 'Free Buy'), f.subject)
        WHEN 'early_prize_promo' THEN format('%s holds a prize promo of %s chips posted while registration was open (ledger %s); prize promo is posted once, at registration close.',
          coalesce(f.detail->>'name', f.subject), coalesce(f.detail->>'prize_part', f.detail->>'amount'), f.subject)
        ELSE format('Midway Free Buy %s has no Free Buy format, so no ticket or voucher applies to it.', coalesce(f.detail->>'name', f.subject))
      END,
      jsonb_build_object('kind', f.kind, 'subject', f.subject, 'tournament_id', f.tournament_id, 'detail', f.detail),
      f.kind || ':' || f.subject,
      coalesce(f.tournament_id::text, f.subject));
    INSERT INTO public.ca_free_buy_watch_findings AS w
      (kind, subject, tournament_id, detail, first_seen_at, last_seen_at, alert_id)
    VALUES (f.kind, f.subject, f.tournament_id, f.detail, v_now, v_now, v_alert)
    ON CONFLICT (kind, subject) DO UPDATE
       SET detail = EXCLUDED.detail, first_seen_at = v_now, last_seen_at = v_now,
           cleared_at = NULL, alert_id = EXCLUDED.alert_id;
  END LOOP;

  -- Close what is no longer true, inside the window the scan still reads.
  FOR f IN
    SELECT w.kind, w.subject FROM public.ca_free_buy_watch_findings w
     WHERE w.cleared_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(v_found) AS x(kind text, subject text)
                        WHERE x.kind = w.kind AND x.subject = w.subject)
       AND (w.tournament_id IS NULL
            OR EXISTS (SELECT 1 FROM public.tournaments t
                        WHERE t.id = w.tournament_id AND t.start_time >= v_window))
       AND (w.kind <> 'ticket_day_mismatch'
            OR (w.detail->>'gaming_day')::date >= (v_window AT TIME ZONE 'America/Chicago')::date)
  LOOP
    UPDATE public.ca_free_buy_watch_findings w SET cleared_at = v_now
     WHERE w.kind = f.kind AND w.subject = f.subject;
    UPDATE public.financial_alerts a
       SET resolved = true, resolved_at = v_now,
           resolution = 'No longer true at the next Free Buy funding watch pass.'
     WHERE a.source = c_source AND a.resolved IS NOT TRUE
       AND a.context->>'dedupe_key' = f.kind || ':' || f.subject;
    v_closed := v_closed + 1;
  END LOOP;

  RETURN jsonb_build_object('open', v_open, 'new', v_new, 'closed', v_closed);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_free_buy_funding_watch() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_free_buy_funding_watch() TO service_role;

-- =============================================================================
-- 3. Verified sealed inventory population store + fn_union_pnl_inventory_population
--    + fn_union_pnl_inventory_seal_advance + moved pin in
--    smarter_private.original_inventory_proof_sources_match()
-- =============================================================================
CREATE TABLE IF NOT EXISTS smarter_private.union_pnl_inventory_sealed_populations (
  boundary timestamptz PRIMARY KEY,
  projection jsonb NOT NULL,
  projection_md5 text NOT NULL CHECK (projection_md5 = md5(projection::text)),
  saved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE smarter_private.union_pnl_inventory_sealed_populations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.union_pnl_inventory_sealed_populations FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_union_pnl_inventory_population(p_base timestamp with time zone, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
 population jsonb;
 gaps jsonb;
 v_cached jsonb;
 v_result jsonb;
 v_open_tids text[];
 v_active_rows jsonb;
 v_prev_idx text;
 v_prev_wm text;
BEGIN
 IF p_at IS NULL OR NOT isfinite(p_at) OR (p_base IS NOT NULL AND (NOT isfinite(p_base) OR p_base>p_at)) THEN
  RAISE EXCEPTION 'invalid_inventory_state_window' USING ERRCODE='22023'; END IF;
 IF p_base=p_at THEN
  SELECT sp.projection INTO v_cached
   FROM smarter_private.union_pnl_inventory_sealed_populations sp
   JOIN public.union_pnl_inventory_checkpoints c ON c.boundary=sp.boundary
   WHERE sp.boundary=p_base
     AND sp.projection_md5=c.result_md5
     AND md5(sp.projection::text)=c.result_md5;
  IF FOUND THEN
   RETURN v_cached;
  END IF;
  SELECT COALESCE(array_agg(r.row_id::text),ARRAY[]::text[]) INTO v_open_tids
   FROM public.union_pnl_inventory_published_rows r
   WHERE r.boundary=p_base AND r.source_name='tournaments' AND r.after_row IS NOT NULL
     AND r.after_row->>'status' NOT IN ('COMPLETED','CANCELLED');
  v_prev_idx:=current_setting('enable_indexscan');
  v_prev_wm:=current_setting('work_mem');
  BEGIN
   PERFORM set_config('enable_indexscan','off',true);
   PERFORM set_config('work_mem','64MB',true);
   SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'source_name',r.source_name,'row_id',r.row_id,'event_id',r.latest_event_id,
      'after_row',r.after_row,'first_operation',r.first_operation)),'[]'::jsonb)
    INTO v_active_rows
    FROM public.union_pnl_inventory_published_rows r
    WHERE r.boundary=p_base AND r.after_row IS NOT NULL
      AND (r.source_name='union_clubs'
       OR (r.source_name='tables' AND r.after_row->'tournament_id'='null'::jsonb)
       OR (r.source_name='table_seats' AND r.after_row->'left_at'='null'::jsonb)
       OR (r.source_name='tournaments' AND r.after_row->>'status' NOT IN ('COMPLETED','CANCELLED'))
       OR (r.source_name='tournament_players' AND r.after_row->>'tournament_id'=ANY(v_open_tids)));
   PERFORM set_config('enable_indexscan',v_prev_idx,true);
   PERFORM set_config('work_mem',v_prev_wm,true);
  EXCEPTION WHEN OTHERS THEN
   PERFORM set_config('enable_indexscan',v_prev_idx,true);
   PERFORM set_config('work_mem',v_prev_wm,true);
   RAISE;
  END;
  WITH active AS MATERIALIZED (
   SELECT x.source_name,x.row_id,x.event_id,x.after_row,x.first_operation
   FROM jsonb_to_recordset(v_active_rows)
    AS x(source_name text,row_id uuid,event_id bigint,after_row jsonb,first_operation text)
  ), grouped AS (
   SELECT source_name,jsonb_agg(jsonb_build_object('source_event_id',event_id,'row',after_row) ORDER BY row_id) rows FROM active GROUP BY source_name
  ) SELECT COALESCE((SELECT jsonb_object_agg(source_name,rows) FROM grouped),'{}'),
   COALESCE((SELECT jsonb_agg(jsonb_build_object('source_name',source_name,'row_id',row_id,'reason','active_row_original_population_missing') ORDER BY source_name,row_id)
    FROM active WHERE first_operation NOT IN ('baseline','INSERT')
     -- A seat vacated before capture began and re-opened afterwards: its first
     -- captured event is the UPDATE that opened this occupancy (see 20260928153000).
     AND NOT (source_name='table_seats' AND first_operation='UPDATE' AND EXISTS(
      SELECT 1 FROM (SELECT e.before_row FROM public.union_pnl_inventory_events e
        WHERE e.source_name='table_seats' AND e.row_id=active.row_id ORDER BY e.event_id LIMIT 1) f
      WHERE f.before_row->>'left_at' IS NOT NULL
       AND (f.before_row->>'left_at')::timestamptz<=(SELECT c.captured_at FROM public.union_pnl_inventory_capture c WHERE c.singleton)))),'[]')
   ||COALESCE((SELECT jsonb_agg(jsonb_build_object('source_name',i.source_name,'row_id',i.row_id,'source_event_id',i.event_id,'reason','original_inventory_chain_disagrees') ORDER BY i.source_name,i.row_id,i.event_id)
    FROM public.union_pnl_inventory_published_issues i WHERE i.boundary=p_base),'[]') INTO population,gaps;
  v_result:=jsonb_build_object('population',population,'issues',gaps);
  IF EXISTS(SELECT 1 FROM public.union_pnl_inventory_checkpoints c WHERE c.boundary=p_base AND c.result_md5=md5(v_result::text)) THEN
   BEGIN
    INSERT INTO smarter_private.union_pnl_inventory_sealed_populations(boundary,projection,projection_md5)
    VALUES(p_base,v_result,md5(v_result::text))
    ON CONFLICT (boundary) DO NOTHING;
   EXCEPTION WHEN read_only_sql_transaction OR insufficient_privilege THEN NULL;
   END;
  END IF;
  RETURN v_result;
 END IF;
 WITH s AS MATERIALIZED (
  SELECT * FROM public.fn_union_pnl_inventory_state(p_base,p_at)
 ), current_rows AS MATERIALIZED (
  SELECT s.o_source_name source_name,s.o_row_id row_id,s.o_event_id event_id,s.o_after_row after_row,s.o_first_operation first_operation
  FROM s WHERE s.o_kind='row' AND s.o_after_row IS NOT NULL
 ), open_t AS MATERIALIZED (
  SELECT t.row_id::text tid FROM current_rows t
  WHERE t.source_name='tournaments' AND t.after_row->>'status' NOT IN ('COMPLETED','CANCELLED')
 ), active AS MATERIALIZED (
  SELECT * FROM current_rows r WHERE source_name='union_clubs'
   OR (source_name='tables' AND after_row->'tournament_id'='null'::jsonb)
   OR (source_name='table_seats' AND after_row->'left_at'='null'::jsonb)
   OR (source_name='tournaments' AND after_row->>'status' NOT IN ('COMPLETED','CANCELLED'))
   OR (source_name='tournament_players' AND after_row->>'tournament_id'=ANY(ARRAY(SELECT ot.tid FROM open_t ot)))
 ), grouped AS (
  SELECT source_name,jsonb_agg(jsonb_build_object('source_event_id',event_id,'row',after_row) ORDER BY row_id) rows FROM active GROUP BY source_name
 ) SELECT COALESCE((SELECT jsonb_object_agg(source_name,rows) FROM grouped),'{}'),
  COALESCE((SELECT jsonb_agg(jsonb_build_object('source_name',source_name,'row_id',row_id,'reason','active_row_original_population_missing') ORDER BY source_name,row_id)
   FROM active WHERE first_operation NOT IN ('baseline','INSERT')
    -- A seat vacated before capture began and re-opened afterwards: its first
    -- captured event is the UPDATE that opened this occupancy (see 20260928153000).
    AND NOT (source_name='table_seats' AND first_operation='UPDATE' AND EXISTS(
     SELECT 1 FROM (SELECT e.before_row FROM public.union_pnl_inventory_events e
       WHERE e.source_name='table_seats' AND e.row_id=active.row_id ORDER BY e.event_id LIMIT 1) f
     WHERE f.before_row->>'left_at' IS NOT NULL
      AND (f.before_row->>'left_at')::timestamptz<=(SELECT c.captured_at FROM public.union_pnl_inventory_capture c WHERE c.singleton)))),'[]')
  ||COALESCE((SELECT jsonb_agg(jsonb_build_object('source_name',s.o_source_name,'row_id',s.o_row_id,'source_event_id',s.o_event_id,'reason','original_inventory_chain_disagrees') ORDER BY s.o_source_name,s.o_row_id,s.o_event_id)
   FROM s WHERE s.o_kind='issue'),'[]') INTO population,gaps;
 RETURN jsonb_build_object('population',population,'issues',gaps);
END $function$;

REVOKE ALL ON FUNCTION public.fn_union_pnl_inventory_population(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- Anchored 3-line addition to fn_union_pnl_inventory_seal_advance so every newly
-- sealed weekly boundary persists v_projection alongside checkpoints.result_md5.
DO $patch_seal_advance$
DECLARE
  v_oid oid := 'public.fn_union_pnl_inventory_seal_advance(timestamptz,boolean)'::regprocedure;
  v_def text;
  v_acl text;
  v_old text := $o$ INSERT INTO public.union_pnl_inventory_checkpoints(boundary,base_boundary,max_event_id,row_count,issue_count,rows_md5,issues_md5,result_md5,legacy_verified,seal_ms)
 VALUES(p_at,v_base,v_max,v_rows,v_issues,v_rows_md5,v_issues_md5,md5(v_projection::text),false,v_ms);$o$;
  v_new text := $n$ INSERT INTO public.union_pnl_inventory_checkpoints(boundary,base_boundary,max_event_id,row_count,issue_count,rows_md5,issues_md5,result_md5,legacy_verified,seal_ms)
 VALUES(p_at,v_base,v_max,v_rows,v_issues,v_rows_md5,v_issues_md5,md5(v_projection::text),false,v_ms);
 INSERT INTO smarter_private.union_pnl_inventory_sealed_populations(boundary,projection,projection_md5)
 VALUES(p_at,v_projection,md5(v_projection::text))
 ON CONFLICT (boundary) DO NOTHING;$n$;
  v_patched text;
BEGIN
  SELECT pg_get_functiondef(p.oid), p.proacl::text INTO v_def, v_acl FROM pg_proc p WHERE p.oid = v_oid;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'seal_advance_anchor_not_unique';
  END IF;
  v_patched := replace(v_def, v_old, v_new);
  EXECUTE v_patched;
  IF (SELECT p.proacl::text FROM pg_proc p WHERE p.oid = v_oid) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'seal_advance_acl_changed';
  END IF;
END $patch_seal_advance$;

-- Move the single pinned md5 for fn_union_pnl_inventory_population inside
-- smarter_private.original_inventory_proof_sources_match().
DO $patch_proof_pins$
DECLARE
  v_oid oid := 'smarter_private.original_inventory_proof_sources_match()'::regprocedure;
  v_def text;
  v_acl text;
  v_pop_new text;
  v_old_entry text := $$('public.fn_union_pnl_inventory_population(timestamptz,timestamptz)','449f6f13feefe0d7e26e767a3465bc67')$$;
  v_new_entry text;
  v_patched text;
BEGIN
  SELECT md5(pg_get_functiondef('public.fn_union_pnl_inventory_population(timestamptz,timestamptz)'::regprocedure))
    INTO v_pop_new;
  v_new_entry := format($f$('public.fn_union_pnl_inventory_population(timestamptz,timestamptz)','%s')$f$, v_pop_new);
  SELECT pg_get_functiondef(p.oid), p.proacl::text INTO v_def, v_acl FROM pg_proc p WHERE p.oid = v_oid;
  IF (length(v_def) - length(replace(v_def, v_old_entry, ''))) / length(v_old_entry) <> 1 THEN
    RAISE EXCEPTION 'proof_pin_anchor_not_unique';
  END IF;
  v_patched := replace(v_def, v_old_entry, v_new_entry);
  EXECUTE v_patched;
  IF (SELECT p.proacl::text FROM pg_proc p WHERE p.oid = v_oid) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'proof_pin_acl_changed';
  END IF;
  IF smarter_private.original_inventory_proof_sources_match() IS NOT TRUE THEN
    RAISE EXCEPTION 'original_inventory_proof_sources_match_failed_after_pin_move';
  END IF;
END $patch_proof_pins$;

-- =============================================================================
-- 4. fn_ca_engine_crash_watch_selfcheck(): check in-flight tick lock before
--    firing EngineCrashAlarmSilent between 90s and 150s
-- =============================================================================
CREATE OR REPLACE FUNCTION public.fn_ca_engine_crash_watch_selfcheck()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  st smarter_private.ca_engine_crash_watch_state;
  v_problem text;
  v_key text;
  v_tick_in_flight boolean := false;
  v_defer boolean := false;
BEGIN
  SELECT * INTO STRICT st FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key = 'live' FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-engine-crash-watch-15s' AND active) THEN
    v_problem := 'the 15-second job ca-engine-crash-watch-15s is missing or switched off';
  ELSIF st.last_run_at IS NULL OR st.last_run_at < clock_timestamp() - interval '90 seconds' THEN
    -- Probe whether ca-engine-crash-watch-15s is actively in flight (holding
    -- its exclusive transaction advisory lock). Defer firing between 90s and
    -- 150s while a live tick is completing so an in-flight probe does not
    -- false-fire EngineCrashAlarmSilent (2026-12-14 10:09:55Z incident).
    v_tick_in_flight := NOT pg_catalog.pg_try_advisory_lock_shared(hashtextextended('ca-engine-crash-watch-tick', 0));
    IF NOT v_tick_in_flight THEN
      PERFORM pg_catalog.pg_advisory_unlock_shared(hashtextextended('ca-engine-crash-watch-tick', 0));
    END IF;
    IF v_tick_in_flight AND st.last_run_at IS NOT NULL AND st.last_run_at >= clock_timestamp() - interval '150 seconds' THEN
      v_defer := true;
    ELSE
      v_problem := 'the 15-second engine crash watch has not completed a read since '
                   || smarter_private.ca_engine_crash_chicago(st.last_run_at);
    END IF;
  END IF;

  IF v_problem IS NOT NULL AND st.silent_event_key IS NULL THEN
    v_key := 'silent:' || floor(extract(epoch FROM clock_timestamp()))::bigint::text;
    PERFORM public.fn_record_operational_alert('engine-crash-alarm', v_key, 'EngineCrashAlarmSilent', 'firing', 'critical',
      jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
                         'summary', 'The engine crash alarm stopped watching: ' || v_problem,
                         'detected_at', clock_timestamp(),
                         'labels', jsonb_build_object('alertname', 'EngineCrashAlarmSilent', 'severity', 'critical',
                                                      'component', 'engine', 'scope_id', 'engine-crash-alarm')));
    UPDATE smarter_private.ca_engine_crash_watch_state SET silent_event_key = v_key WHERE watch_key = 'live';
  ELSIF v_problem IS NULL AND NOT v_defer AND st.silent_event_key IS NOT NULL THEN
    PERFORM public.fn_record_operational_alert('engine-crash-alarm', st.silent_event_key || ':resolved', 'EngineCrashAlarmSilent', 'resolved', 'critical',
      jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
                         'resolved_at', clock_timestamp(), 'resolves', st.silent_event_key,
                         'labels', jsonb_build_object('alertname', 'EngineCrashAlarmSilent', 'severity', 'critical',
                                                      'component', 'engine', 'scope_id', 'engine-crash-alarm')));
    UPDATE smarter_private.ca_engine_crash_watch_state SET silent_event_key = NULL WHERE watch_key = 'live';
  END IF;
  RETURN jsonb_build_object('ok', v_problem IS NULL, 'problem', v_problem, 'last_run_at', st.last_run_at, 'deferred_tick_in_flight', v_defer);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_selfcheck() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_engine_crash_watch_selfcheck() TO service_role;

-- =============================================================================
-- 5. Align cashout server statement_timeout ('30s' -> '10s') strictly below
--    Node's 15,000ms DEFAULT_CLIENT_TIMEOUT_MS
-- =============================================================================
ALTER FUNCTION public.fn_cashout_seat_occupancy(uuid, uuid, integer, uuid, text)
  SET statement_timeout = '10s';
ALTER FUNCTION public.fn_cashout_unfunded_seat_occupancy(uuid, uuid, integer, uuid, text)
  SET statement_timeout = '10s';
ALTER FUNCTION public.atomic_seat_cashout_locked(uuid, uuid, integer, text)
  SET statement_timeout = '10s';

-- =============================================================================
-- 6. Tune receipt retention batch (3000 -> 750) and stagger colliding :19-:22
--    heavy analytical crons via cron.alter_job (never raw DML on cron.job)
-- =============================================================================
DO $stagger_crons$
DECLARE
  v_job_id bigint;
BEGIN
  -- Keep ca-free-buy-funding-watch-15m pinned at 13,43 * * * * (Wave 2 law).
  SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'ca-free-buy-funding-watch-15m';
  IF v_job_id IS NOT NULL THEN
    PERFORM cron.alter_job(v_job_id, schedule := '13,43 * * * *');
  END IF;

  -- Lower receipt pruner batch from 3000 to 750 rows/tick and move off :02/:07.
  SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'ca-hand-fact-projection-receipts-retention';
  IF v_job_id IS NOT NULL THEN
    PERFORM cron.alter_job(
      v_job_id,
      schedule := '4-59/5 * * * *',
      command := $cron$SET statement_timeout = '30s'; SET lock_timeout = '1s'; SELECT public.fn_ca_prune_hand_fact_projection_receipts(750);$cron$
    );
  END IF;

  -- Separate the :19/:20/:21 heavy analytical cron collision storm.
  SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'tournament_rake_settlement_check_hourly';
  IF v_job_id IS NOT NULL THEN
    PERFORM cron.alter_job(v_job_id, schedule := '11 * * * *');
  END IF;

  SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'ca-diamond-trial-balance-hourly';
  IF v_job_id IS NOT NULL THEN
    PERFORM cron.alter_job(v_job_id, schedule := '32 * * * *');
  END IF;

  SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'ca-stats-witness-audit-15m';
  IF v_job_id IS NOT NULL THEN
    PERFORM cron.alter_job(v_job_id, schedule := '18,48 * * * *');
  END IF;
END $stagger_crons$;

-- =============================================================================
-- 7. Post-image MD5 + ACL verification & install-time probes (unwound)
-- =============================================================================
DO $postimage$
DECLARE
  v_sig text;
  v_expected text;
  v_actual text;
BEGIN
  FOR v_sig, v_expected IN
    VALUES
      ('public.fn_ca_free_buy_funding_watch()', '404b31a20c48955cdecf2332074b7ac8'),
      ('public.fn_union_pnl_inventory_population(timestamptz,timestamptz)', '8f1a9d4cf89a3d9e83b29ccf9678e206'),
      ('public.fn_union_pnl_inventory_seal_advance(timestamptz,boolean)', 'a16f52e11f2bd78c25db8d8c010ee99e'),
      ('smarter_private.original_inventory_proof_sources_match()', '4c071fd9f434ab6ca1da7830dc997644'),
      ('public.fn_ca_engine_crash_watch_selfcheck()', 'dc27bc2e5e64f1b543b08d3444977b16'),
      ('public.fn_cashout_seat_occupancy(uuid,uuid,integer,uuid,text)', '1bca7e9465c62d4d862bf9dedbdfd2a6'),
      ('public.fn_cashout_unfunded_seat_occupancy(uuid,uuid,integer,uuid,text)', '39dce7d52befa3836d1450112f505d59'),
      ('public.atomic_seat_cashout_locked(uuid,uuid,integer,text)', '3abf471fe7f292c92e5920d2f64dba07')
  LOOP
    SELECT md5(pg_get_functiondef(v_sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM v_expected THEN
      RAISE EXCEPTION 'postimage_mismatch for %: expected %, actual %', v_sig, v_expected, v_actual;
    END IF;
  END LOOP;
END $postimage$;

-- @probe-for: smarter_private.original_inventory_proof_sources_match
DO $probe$
DECLARE
  v_ok boolean;
BEGIN
  v_ok := smarter_private.original_inventory_proof_sources_match();
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'original_inventory_proof_sources_match probe returned %', v_ok;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
