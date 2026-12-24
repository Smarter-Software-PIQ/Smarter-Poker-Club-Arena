-- @live-proof: to_regclass('smarter_private.ca_money_tripwire_excluded_categories') IS NOT NULL AND EXISTS (SELECT 1 FROM smarter_private.ca_money_tripwire_excluded_categories WHERE category = 'horse_funding') AND EXISTS (SELECT 1 FROM smarter_private.ca_money_tripwire_settings WHERE key = 'horse_funding_velocity_warn_chips') AND position('horse_funding_velocity' in pg_get_functiondef('public.fn_ca_money_tripwire(timestamptz, boolean)'::regprocedure)) > 0 AND position('outflow_with_horse_funding' in pg_get_functiondef('public.fn_ca_money_tripwire(timestamptz, boolean)'::regprocedure)) > 0 AND position('top_categories' in pg_get_functiondef('public.fn_ca_money_tripwire(timestamptz, boolean)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_ca_money_tripwire(timestamptz, boolean)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_money_tripwire(timestamptz, boolean)', 'EXECUTE') AND NOT has_table_privilege('anon', 'smarter_private.ca_money_tripwire_excluded_categories', 'SELECT') AND NOT has_table_privilege('authenticated', 'smarter_private.ca_money_tripwire_excluded_categories', 'SELECT') AND has_table_privilege('service_role', 'smarter_private.ca_money_tripwire_excluded_categories', 'SELECT') AND (public.fn_ca_money_tripwire(clock_timestamp(), true) ->> 'ok')::boolean
-- @replaces-md5: public.fn_ca_money_tripwire(timestamptz, boolean)=487c9d18628cb4640469e2ada3cba926
--
-- 20261224035139_money_tripwire_category_registry_horse_velocity_and_top5.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- WHAT THIS CHANGES, AND WHY:
--   1. Replaces the hard-coded `horse_funding` exclusion in `platform_outflow`
--      with a data-driven registry table
--      `smarter_private.ca_money_tripwire_excluded_categories` seeded with
--      `horse_funding`, so future exclusions are managed via audited DML with
--      a recorded reason rather than function rewrites.
--   2. Persists `top_categories` (JSONB array of top 5 `{category, total}`
--      objects ordered by `total DESC`) plus `top_category` and
--      `top_category_total` inside `platform_outflow` evidence JSONB while
--      preserving the `top category %s: %s chips` text in both `v_summary`
--      and `v_reason`.
--   3. Adds a dedicated alert-only signal `horse_funding_velocity` summing
--      `club_treasury`/`union_wallet` -> `player_wallet` legs where
--      `category = 'horse_funding'` in the 60-minute window against
--      `horse_funding_velocity_warn_chips` (default 5,000,000), emitting
--      `MoneyTripwireHorseFundingVelocity` at tier `'alert'` and never
--      opening `fn_ca_emergency_money_freeze_open`.
--   3b. Keeps what 20261223231017 installed first: a registered category still
--      counts toward the ALERT tier of platform_outflow, and is left out of the
--      FREEZE tier only on its own route, club_treasury -> player_wallet. The
--      2026-12-23 batch was 2,355,159.70, under the 5,000,000 velocity floor,
--      so without this it would raise nothing.
--   4. Widens `smarter_private.ca_money_tripwire_incidents_signal_check` to
--      accept `'horse_funding_velocity'`.
--
-- REVISED IN PLACE 2026-12-24, before it ever installed. This file and
-- 20261223231017 merged five seconds apart, each written over the same live
-- body; the preimage guard refused this one and nothing of it was committed.
-- It is now written over the body 20261223231017 left, and carries both.
--
-- WHY NOT THE WINDOW: creates one small private registry table, alters one
-- tiny private tripwire incidents table's CHECK constraint (NOT VALID +
-- VALIDATE), and replaces one service-only function with no locks on hot
-- tables. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE IF NOT EXISTS smarter_private.ca_money_tripwire_excluded_categories (
  category text PRIMARY KEY,
  reason   text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON TABLE smarter_private.ca_money_tripwire_excluded_categories FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE smarter_private.ca_money_tripwire_excluded_categories TO service_role;

COMMENT ON TABLE smarter_private.ca_money_tripwire_excluded_categories IS
  'Categories excluded from platform_outflow in fn_ca_money_tripwire (20261224035139). Seeded with horse_funding; tune via audited DML with a recorded reason.';

INSERT INTO smarter_private.ca_money_tripwire_excluded_categories (category, reason)
VALUES (
  'horse_funding',
  'Internal automated horse fleet treasury top-ups monitored via alert-only horse_funding_velocity signal'
)
ON CONFLICT (category) DO NOTHING;

INSERT INTO smarter_private.ca_money_tripwire_settings (key, value, evidence)
VALUES (
  'horse_funding_velocity_warn_chips',
  5000000,
  'alert-only 60m threshold for internal horse_funding legs (club_treasury/union_wallet -> player_wallet); never opens emergency freeze'
)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE smarter_private.ca_money_tripwire_incidents
  DROP CONSTRAINT IF EXISTS ca_money_tripwire_incidents_signal_check;
ALTER TABLE smarter_private.ca_money_tripwire_incidents
  ADD CONSTRAINT ca_money_tripwire_incidents_signal_check
    CHECK (signal IN ('account_credit', 'fan_in', 'platform_outflow', 'replay', 'horse_funding_velocity')) NOT VALID;
ALTER TABLE smarter_private.ca_money_tripwire_incidents
  VALIDATE CONSTRAINT ca_money_tripwire_incidents_signal_check;

CREATE OR REPLACE FUNCTION public.fn_ca_money_tripwire(
  p_at timestamptz DEFAULT NULL,
  p_dry_run boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET lock_timeout = '1s'
AS $function$
DECLARE
  c_source  constant text := 'money-tripwire';
  c_holders constant text[] := ARRAY['player_wallet', 'agent_wallet', 'promo_wallet'];
  c_house   constant text[] := ARRAY['club_treasury', 'union_bank', 'union_wallet', 'club_wallet', 'system_mint',
                                     'issuance_reserve', 'bbj_pool', 'insurance_bank', 'spin_reserve',
                                     'credit_facility', 'leaderboard_round'];
  c_play    constant text[] := ARRAY['table_stack', 'prize_liability', 'escrow'];
  -- An owner stocking an agent from a house bank (weekly rakeback funding) is
  -- counted by platform_outflow, not as the agent's own inflow.
  c_funding constant text[] := ARRAY['club_treasury', 'union_bank', 'union_wallet', 'club_wallet'];
  v_at      timestamptz := coalesce(p_at, clock_timestamp());
  v_t0      timestamptz := clock_timestamp();
  s         jsonb;
  v_cap     integer;
  v_account jsonb;
  v_fan     jsonb;
  v_out     jsonb;
  v_replay  jsonb;
  v_hf      jsonb;
  v_hits    jsonb;
  h         jsonb;
  v_key     text;
  v_inc     smarter_private.ca_money_tripwire_incidents%ROWTYPE;
  v_alert   text;
  v_event   bigint;
  v_summary text;
  v_run     bigint;
  v_raised  integer := 0;
  v_resolved integer := 0;
  v_freeze  jsonb := NULL;
  v_reason  text;
  v_fr      jsonb;
  v_out_sum numeric;
  v_out_n   bigint;
  v_warn    numeric;
  v_stop    numeric;
  v_hf_sum  numeric;
  v_hf_n    bigint;
  v_hf_warn numeric;
  v_out_win integer;
  v_all_sum numeric;
  v_all_n   bigint;
  v_top_categories jsonb;
  v_by_route jsonb;
  v_escalated boolean;
  v_top_cat text;
  v_top_amt text;
BEGIN
  IF COALESCE(auth.role(), '') NOT IN ('', 'service_role') THEN
    RAISE EXCEPTION 'fn_ca_money_tripwire is service-only' USING ERRCODE = '42501';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext('ca-money-tripwire')) THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'overlap', 'at', v_at);
  END IF;
  SELECT jsonb_object_agg(key, value) INTO s FROM smarter_private.ca_money_tripwire_settings;
  IF coalesce((s ->> 'enabled')::numeric, 0) <> 1 THEN
    RETURN jsonb_build_object('ok', true, 'enabled', false, 'at', v_at);
  END IF;
  v_cap := (s ->> 'max_hits_per_signal')::integer;
  v_out_win := coalesce((s ->> 'outflow_window_minutes')::integer, 60);

  -- 1. account_credit: net inflow per holder account over the window, every leg.
  WITH legs AS (
    SELECT v.kind, v.id, v.a
      FROM public.chip_ledger l
      CROSS JOIN LATERAL (VALUES (l.to_type, l.to_entity_id, l.amount, l.from_type),
                                 (l.from_type, l.from_entity_id, -l.amount, NULL)) AS v(kind, id, a, src)
     WHERE l.created_at >= v_at - make_interval(hours => (s ->> 'account_window_hours')::integer)
       AND l.created_at < v_at
       AND v.kind = ANY (c_holders)
       AND v.id IS NOT NULL
       AND NOT (v.kind = 'agent_wallet' AND v.src = ANY (c_funding))
  ), net AS (
    SELECT kind, id, sum(a) AS net, count(*) AS legs FROM legs GROUP BY kind, id
  ), thr AS (
    SELECT k AS kind,
           greatest((s ->> ('account_' || k || '_floor'))::numeric,
                    (s ->> ('account_' || k || '_p999'))::numeric * (s ->> ('account_' || k || '_multiplier'))::numeric) AS t
      FROM unnest(c_holders) AS k
  ), hit AS (
    SELECT n.kind, n.id, n.net, n.legs, t.t FROM net n JOIN thr t ON t.kind = n.kind
     WHERE n.net > t.t ORDER BY n.net DESC LIMIT v_cap
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'signal', 'account_credit', 'tier', 'alert', 'subject', kind || ':' || id,
           'observed', net, 'threshold', t,
           'evidence', jsonb_build_object('kind', kind, 'account_id', id, 'legs', legs,
                                          'window_hours', (s ->> 'account_window_hours')::integer))), '[]'::jsonb)
    INTO v_account FROM hit;

  -- 2. fan_in: many distinct senders, small legs, one recipient, one window.
  WITH g AS (
    SELECT l.to_type AS kind, l.to_entity_id AS id, count(DISTINCT l.from_entity_id) AS senders,
           count(*) AS legs, sum(l.amount) AS total
      FROM public.chip_ledger l
     WHERE l.created_at >= v_at - make_interval(mins => (s ->> 'fan_in_window_minutes')::integer)
       AND l.created_at < v_at
       AND l.from_type = ANY (c_holders) AND l.to_type = ANY (c_holders)
       AND l.from_entity_id IS NOT NULL AND l.to_entity_id IS NOT NULL
       AND l.from_entity_id <> l.to_entity_id
       AND l.amount > 0 AND l.amount <= (s ->> 'fan_in_small_max')::numeric
     GROUP BY l.to_type, l.to_entity_id
    HAVING count(DISTINCT l.from_entity_id) >= (s ->> 'fan_in_min_senders')::numeric
       AND sum(l.amount) >= (s ->> 'fan_in_min_total')::numeric
     ORDER BY count(DISTINCT l.from_entity_id) DESC LIMIT v_cap
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'signal', 'fan_in', 'tier', 'alert', 'subject', kind || ':' || id,
           'observed', senders, 'threshold', (s ->> 'fan_in_min_senders')::numeric,
           'evidence', jsonb_build_object('kind', kind, 'account_id', id, 'senders', senders, 'legs', legs,
                                          'total', total, 'window_minutes', (s ->> 'fan_in_window_minutes')::integer))), '[]'::jsonb)
    INTO v_fan FROM g;

  -- 3. platform_outflow: house to holder wallets in the window. A category
  --    registered in smarter_private.ca_money_tripwire_excluded_categories
  --    (horse_funding), paid from a club bank to a player wallet, is counted
  --    for the alert and never for the freeze.
  SELECT coalesce(sum(l.amount) FILTER (WHERE NOT x.fund), 0), count(*) FILTER (WHERE NOT x.fund),
         coalesce(sum(l.amount), 0), count(*)
    INTO v_out_sum, v_out_n, v_all_sum, v_all_n
    FROM public.chip_ledger l
    CROSS JOIN LATERAL (SELECT l.from_type = 'club_treasury' AND l.to_type = 'player_wallet'
                               AND EXISTS (SELECT 1 FROM smarter_private.ca_money_tripwire_excluded_categories ex
                                            WHERE ex.category = coalesce(l.category, '')) AS fund) x
   WHERE l.created_at >= v_at - make_interval(mins => v_out_win)
     AND l.created_at < v_at
     AND l.from_type = ANY (c_house) AND l.to_type = ANY (c_holders);
  v_warn := greatest((s ->> 'outflow_warn_floor')::numeric, (s ->> 'outflow_p999')::numeric * (s ->> 'outflow_warn_multiplier')::numeric);
  v_stop := greatest((s ->> 'outflow_freeze_floor')::numeric, (s ->> 'outflow_p999')::numeric * (s ->> 'outflow_freeze_multiplier')::numeric);
  v_out := '[]'::jsonb;
  IF v_all_sum > v_warn THEN
    SELECT coalesce(jsonb_agg(tc ORDER BY (tc ->> 'total')::numeric DESC), '[]'::jsonb)
      INTO v_top_categories
      FROM (
        SELECT jsonb_build_object(
                 'category', coalesce(l.category, 'unknown'),
                 'total', sum(l.amount)
               ) AS tc
          FROM public.chip_ledger l
         CROSS JOIN LATERAL (SELECT l.from_type = 'club_treasury' AND l.to_type = 'player_wallet'
                               AND EXISTS (SELECT 1 FROM smarter_private.ca_money_tripwire_excluded_categories ex
                                            WHERE ex.category = coalesce(l.category, '')) AS fund) x
         WHERE l.created_at >= v_at - make_interval(mins => v_out_win)
           AND l.created_at < v_at
           AND l.from_type = ANY (c_house) AND l.to_type = ANY (c_holders)
           AND (v_out_sum <= v_stop OR NOT x.fund)
         GROUP BY coalesce(l.category, 'unknown')
         ORDER BY sum(l.amount) DESC
         LIMIT 5
      ) tq;

    SELECT jsonb_agg(r ORDER BY (r ->> 'total')::numeric DESC)
      INTO v_by_route
      FROM (
        SELECT jsonb_build_object(
                 'from_type', l.from_type, 'to_type', l.to_type, 'category', l.category,
                 'legs', count(*), 'total', sum(l.amount),
                 'recipients', count(DISTINCT l.to_entity_id)
               ) AS r
          FROM public.chip_ledger l
         CROSS JOIN LATERAL (SELECT l.from_type = 'club_treasury' AND l.to_type = 'player_wallet'
                               AND EXISTS (SELECT 1 FROM smarter_private.ca_money_tripwire_excluded_categories ex
                                            WHERE ex.category = coalesce(l.category, '')) AS fund) x
         WHERE l.created_at >= v_at - make_interval(mins => v_out_win)
           AND l.created_at < v_at
           AND l.from_type = ANY (c_house) AND l.to_type = ANY (c_holders)
           AND (v_out_sum <= v_stop OR NOT x.fund)
         GROUP BY l.from_type, l.to_type, l.category
         ORDER BY sum(l.amount) DESC
         LIMIT 10
      ) q;

    v_out := jsonb_build_array(jsonb_build_object(
      'signal', 'platform_outflow',
      'tier', CASE WHEN v_out_sum > v_stop THEN 'freeze' ELSE 'alert' END,
      'subject', 'platform',
      'observed', CASE WHEN v_out_sum > v_stop THEN v_out_sum ELSE v_all_sum END,
      'threshold', CASE WHEN v_out_sum > v_stop THEN v_stop ELSE v_warn END,
      'evidence', jsonb_build_object(
        'legs', CASE WHEN v_out_sum > v_stop THEN v_out_n ELSE v_all_n END,
        'horse_funding_total', v_all_sum - v_out_sum,
        'warn_threshold', v_warn,
        'freeze_threshold', v_stop,
        'window_minutes', v_out_win,
        'top_category', coalesce(v_top_categories -> 0 ->> 'category', 'unknown'),
        'top_category_total', coalesce((v_top_categories -> 0 ->> 'total')::numeric, 0),
        'top_categories', v_top_categories,
        'by_route', v_by_route)));
  END IF;

  -- 4. replay: the same non-play leg again and again inside a short window.
  WITH g AS (
    SELECT l.from_type, l.from_entity_id, l.to_type, l.to_entity_id, l.category, l.amount,
           count(*) AS repeats, sum(l.amount) AS total, min(l.created_at) AS first_at, max(l.created_at) AS last_at
      FROM public.chip_ledger l
     WHERE l.created_at >= v_at - make_interval(mins => (s ->> 'replay_window_minutes')::integer)
       AND l.created_at < v_at
       AND NOT (l.from_type = ANY (c_play)) AND NOT (l.to_type = ANY (c_play))
       AND (l.from_type = ANY (c_holders) OR l.to_type = ANY (c_holders))
     GROUP BY l.from_type, l.from_entity_id, l.to_type, l.to_entity_id, l.category, l.amount
    HAVING count(*) >= (s ->> 'replay_min_repeats')::numeric
       AND sum(l.amount) >= (s ->> 'replay_min_total')::numeric
     ORDER BY sum(l.amount) DESC LIMIT v_cap
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'signal', 'replay', 'tier', 'alert',
           'subject', category || ':' || from_type || ':' || coalesce(from_entity_id::text, '-') || '>'
                      || to_type || ':' || coalesce(to_entity_id::text, '-') || ':' || amount::text,
           'observed', repeats, 'threshold', (s ->> 'replay_min_repeats')::numeric,
           'evidence', jsonb_build_object('category', category, 'from_type', from_type, 'from_id', from_entity_id,
             'to_type', to_type, 'to_id', to_entity_id, 'amount', amount, 'repeats', repeats, 'total', total,
             'first_at', first_at, 'last_at', last_at,
             'window_minutes', (s ->> 'replay_window_minutes')::integer))), '[]'::jsonb)
    INTO v_replay FROM g;

  -- 5. horse_funding_velocity: alert-only monitoring of internal horse_funding
  --    treasury top-ups (`club_treasury`/`union_wallet` -> `player_wallet`) in
  --    the 60-minute window. Never opens fn_ca_emergency_money_freeze_open.
  SELECT coalesce(sum(l.amount), 0), count(*) INTO v_hf_sum, v_hf_n
    FROM public.chip_ledger l
   WHERE l.created_at >= v_at - make_interval(mins => v_out_win)
     AND l.created_at < v_at
     AND l.from_type IN ('club_treasury', 'union_wallet')
     AND l.to_type = 'player_wallet'
     AND l.category = 'horse_funding';
  v_hf_warn := coalesce((s ->> 'horse_funding_velocity_warn_chips')::numeric, 5000000);
  v_hf := '[]'::jsonb;
  IF v_hf_sum >= v_hf_warn THEN
    v_hf := jsonb_build_array(jsonb_build_object(
      'signal', 'horse_funding_velocity',
      'tier', 'alert',
      'subject', 'platform',
      'observed', v_hf_sum,
      'threshold', v_hf_warn,
      'evidence', jsonb_build_object(
        'legs', v_hf_n,
        'warn_threshold', v_hf_warn,
        'window_minutes', v_out_win,
        'category', 'horse_funding'
      )));
  END IF;

  v_hits := v_account || v_fan || v_out || v_replay || v_hf;

  IF p_dry_run THEN
    RETURN jsonb_build_object(
      'ok', true, 'dry_run', true, 'at', v_at, 'hits', v_hits,
      'outflow', v_out_sum, 'outflow_with_horse_funding', v_all_sum, 'outflow_warn', v_warn, 'outflow_freeze', v_stop,
      'horse_funding_velocity', v_hf_sum, 'horse_funding_velocity_warn', v_hf_warn
    );
  END IF;

  INSERT INTO smarter_private.ca_money_tripwire_runs (ran_at, duration_ms, hits, result)
  VALUES (v_at, 0, jsonb_array_length(v_hits), v_hits)
  RETURNING id INTO v_run;

  FOR h IN SELECT * FROM jsonb_array_elements(v_hits) LOOP
    v_key := (h ->> 'signal') || ':' || (h ->> 'subject');
    SELECT * INTO v_inc FROM smarter_private.ca_money_tripwire_incidents
     WHERE episode_key = v_key AND resolved_at IS NULL FOR UPDATE;
    v_escalated := false;
    IF FOUND THEN
      v_escalated := h ->> 'tier' = 'freeze' AND v_inc.tier = 'alert';
      UPDATE smarter_private.ca_money_tripwire_incidents
         SET last_seen_at = v_at, observed = (h ->> 'observed')::numeric,
             peak = greatest(peak, (h ->> 'observed')::numeric),
             tier = CASE WHEN h ->> 'tier' = 'freeze' THEN 'freeze' ELSE tier END,
             threshold = CASE WHEN h ->> 'tier' = 'freeze' THEN (h ->> 'threshold')::numeric ELSE threshold END,
             evidence = h -> 'evidence'
       WHERE id = v_inc.id
       RETURNING * INTO v_inc;
      -- A warn episode that grows into the freeze tier is a new alert: the
      -- warning it replaces is resolved with a note saying so.
      IF v_escalated THEN
        UPDATE public.operational_alert_events e
           SET status = 'resolved', last_received_at = v_at,
               payload = e.payload || jsonb_build_object('resolved_at', v_at, 'resolution', 'escalated to the freeze tier')
         WHERE e.id = v_inc.alert_event_id AND e.source = c_source AND e.status = 'firing';
      END IF;
    ELSE
      INSERT INTO smarter_private.ca_money_tripwire_incidents
        (signal, subject, episode_key, tier, opened_at, last_seen_at, observed, peak, threshold, evidence)
      VALUES (h ->> 'signal', h ->> 'subject', v_key, h ->> 'tier', v_at, v_at, (h ->> 'observed')::numeric,
              (h ->> 'observed')::numeric, (h ->> 'threshold')::numeric, h -> 'evidence')
      RETURNING * INTO v_inc;
    END IF;
    v_top_cat := coalesce(
      h -> 'evidence' ->> 'top_category',
      h -> 'evidence' -> 'top_categories' -> 0 ->> 'category',
      h -> 'evidence' -> 'by_route' -> 0 ->> 'category',
      'unknown'
    );
    v_top_amt := coalesce(
      h -> 'evidence' ->> 'top_category_total',
      h -> 'evidence' -> 'top_categories' -> 0 ->> 'total',
      h -> 'evidence' -> 'by_route' -> 0 ->> 'total',
      '0'
    );

    -- One alert per episode, and one more if it escalates to the freeze tier.
    IF v_inc.alert_event_id IS NULL OR v_escalated THEN
      v_alert := CASE h ->> 'signal'
        WHEN 'account_credit'         THEN 'MoneyTripwireAccountCredit'
        WHEN 'fan_in'                 THEN 'MoneyTripwireFanIn'
        WHEN 'platform_outflow'       THEN 'MoneyTripwirePlatformOutflow'
        WHEN 'horse_funding_velocity' THEN 'MoneyTripwireHorseFundingVelocity'
        ELSE 'MoneyTripwireReplay' END;
      v_summary := CASE h ->> 'signal'
        WHEN 'account_credit' THEN format('One account took in %s chips net in %s hours, above its kind''s threshold of %s (%s).',
          h ->> 'observed', h -> 'evidence' ->> 'window_hours', h ->> 'threshold', h ->> 'subject')
        WHEN 'fan_in' THEN format('%s different accounts sent small amounts (%s chips in all) to one account in %s minutes (%s).',
          h ->> 'observed', h -> 'evidence' ->> 'total', h -> 'evidence' ->> 'window_minutes', h ->> 'subject')
        WHEN 'platform_outflow' THEN format('%s chips left the house for player, agent and promo wallets in %s minutes, above the %s tier threshold of %s (top category %s: %s chips).',
          h ->> 'observed', h -> 'evidence' ->> 'window_minutes', h ->> 'tier', h ->> 'threshold', v_top_cat, v_top_amt)
        WHEN 'horse_funding_velocity' THEN format('%s chips moved via horse_funding (club_treasury/union_wallet -> player_wallet) in %s minutes, at or above the alert-only threshold of %s.',
          h ->> 'observed', h -> 'evidence' ->> 'window_minutes', h ->> 'threshold')
        ELSE format('The same leg was written %s times in %s minutes (%s chips in all): %s.',
          h ->> 'observed', h -> 'evidence' ->> 'window_minutes', h -> 'evidence' ->> 'total', h ->> 'subject') END;
      v_event := public.fn_record_operational_alert(c_source,
        'tripwire:' || v_key || ':' || (h ->> 'tier') || ':' || to_char(v_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISS'),
        v_alert, 'firing', 'warning', jsonb_build_object(
          'summary', left(v_summary, 1000),
          'signal', h ->> 'signal', 'tier', h ->> 'tier', 'subject', h ->> 'subject',
          'observed', h -> 'observed', 'threshold', h -> 'threshold', 'evidence', h -> 'evidence',
          'incident_id', v_inc.id, 'run_id', v_run, 'at', v_at,
          'runbook', 'docs/security/MONEY-TRIPWIRE.md',
          'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
      UPDATE smarter_private.ca_money_tripwire_incidents SET alert_event_id = v_event WHERE id = v_inc.id
       RETURNING * INTO v_inc;
      v_raised := v_raised + 1;
    END IF;

    -- The freeze: platform_outflow at its freeze tier only, once per incident,
    -- at most once per cooldown across every incident, never cleared here.
    -- horse_funding_velocity is strictly alert-only and never enters this branch.
    IF h ->> 'signal' = 'platform_outflow' AND h ->> 'tier' = 'freeze'
       AND NOT EXISTS (SELECT 1 FROM smarter_private.ca_money_tripwire_freeze_trips t WHERE t.incident_id = v_inc.id) THEN
      IF coalesce((s ->> 'auto_freeze_enabled')::numeric, 0) <> 1 THEN
        v_freeze := jsonb_build_object('tripped', false, 'why', 'auto_freeze_enabled is 0');
      ELSIF EXISTS (SELECT 1 FROM smarter_private.ca_money_tripwire_freeze_trips t
                     WHERE t.tripped_at > v_at - make_interval(hours => (s ->> 'auto_freeze_cooldown_hours')::integer)) THEN
        v_freeze := jsonb_build_object('tripped', false, 'why', 'an automatic freeze already tripped inside the cooldown');
      ELSE
        v_reason := format('money-tripwire automatic freeze: %s chips left the house for holder wallets in %s minutes, above the freeze threshold %s (top category %s: %s chips, signal platform_outflow, tripwire incident %s, run %s)',
          h ->> 'observed', h -> 'evidence' ->> 'window_minutes', h ->> 'threshold', v_top_cat, v_top_amt, v_inc.id, v_run);
        BEGIN
          v_fr := public.fn_ca_emergency_money_freeze_open(v_reason);
        EXCEPTION WHEN OTHERS THEN
          IF SQLSTATE IN ('40P01', '40001', '55P03', '57014') THEN
            RAISE;
          END IF;
          v_fr := jsonb_build_object('ok', false, 'error', SQLERRM, 'sqlstate', SQLSTATE);
        END;
        INSERT INTO smarter_private.ca_money_tripwire_freeze_trips (incident_id, tripped_at, opened, reason, result)
        VALUES (v_inc.id, v_at,
                coalesce((v_fr ->> 'ok')::boolean, false) AND NOT coalesce((v_fr ->> 'already_open')::boolean, false),
                v_reason, v_fr);
        v_freeze := jsonb_build_object('tripped', coalesce((v_fr ->> 'ok')::boolean, false), 'result', v_fr);
      END IF;
      UPDATE smarter_private.ca_money_tripwire_incidents SET freeze_note = v_freeze::text WHERE id = v_inc.id;
    END IF;
  END LOOP;

  -- A run that no longer sees an episode resolves it and its alert.
  WITH closed AS (
    UPDATE smarter_private.ca_money_tripwire_incidents i
       SET resolved_at = greatest(v_at, i.last_seen_at)
     WHERE i.resolved_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_hits) x
                        WHERE (x ->> 'signal') || ':' || (x ->> 'subject') = i.episode_key)
    RETURNING i.alert_event_id)
  , alerts AS (
    UPDATE public.operational_alert_events e
       SET status = 'resolved', last_received_at = v_at,
           payload = e.payload || jsonb_build_object('resolved_at', v_at,
             'resolution', 'the next money tripwire run no longer saw it')
      FROM closed c
     WHERE e.id = c.alert_event_id AND e.source = c_source AND e.status = 'firing'
    RETURNING 1)
  SELECT (SELECT count(*) FROM closed) INTO v_resolved;

  UPDATE smarter_private.ca_money_tripwire_runs
     SET raised = v_raised, resolved = v_resolved,
         duration_ms = round((extract(epoch FROM clock_timestamp() - v_t0) * 1000)::numeric, 1)
   WHERE id = v_run;
  RETURN jsonb_build_object('ok', true, 'at', v_at, 'run_id', v_run, 'hits', jsonb_array_length(v_hits),
                            'raised', v_raised, 'resolved', v_resolved, 'freeze', v_freeze);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_money_tripwire(timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_money_tripwire(timestamptz, boolean) TO service_role;

-- @probe-for: public.fn_ca_money_tripwire
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_ca_money_tripwire('2026-12-24 03:00:00+00'::timestamptz, true);
  IF coalesce((v_res ->> 'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'money-tripwire dry-run probe failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
