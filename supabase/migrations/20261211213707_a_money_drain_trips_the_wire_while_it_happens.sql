-- 20261211213707_a_money_drain_trips_the_wire_while_it_happens
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-11 21:37:07 UTC.
--
-- A MONEY DRAIN TRIPS THE WIRE WHILE IT IS HAPPENING (security programme,
-- money tripwire lane, 2026-12-11; docs/security/MONEY-TRIPWIRE.md).
--
-- WHAT WAS MISSING. Every money check on this platform is a reconciliation:
-- it compares balances with the journal after the fact (reconcile_ledger_nightly,
-- the day manifests, the union integrity sweep hourly at :33). None of them
-- asks the question an attacker with a working exploit or a leaked key makes
-- urgent: are chips leaving the house, or piling onto one account, right now,
-- faster than this platform has ever moved them? A drain through a money
-- function would balance perfectly in every one of those checks, because the
-- journal records it honestly. Nothing would say so until a person noticed.
--
-- WHAT THIS ADDS. public.fn_ca_money_tripwire(p_at, p_dry_run), pg_cron every
-- five minutes (ca-money-tripwire-5m). Four signals, all read from
-- public.chip_ledger (the journal every chip movement writes), each through a
-- created_at range on idx_chip_ledger_created_at:
--
--   1. account_credit: one holder account's NET inflow over the last 24 hours
--      (every leg in, minus every leg out, play included) is above
--      greatest(floor, multiplier x p99.9) for its kind of account. An owner's
--      club-bank funding of an agent wallet (house bank -> agent_wallet) is not
--      counted here: it is how agents are stocked for the weekly rakeback, and
--      it is counted in platform_outflow instead.
--   2. fan_in: at least 8 distinct senders moved small amounts (each leg at
--      most 1,000) wallet-to-wallet onto one account inside 60 minutes, at
--      least 100 chips in all (chip dumping by many accounts into one).
--   3. platform_outflow: chips leaving the house (club treasuries, union
--      banks and wallets, club wallets, mint, reserves, jackpot and insurance
--      pools, credit facility, leaderboard rounds) into holder wallets in the
--      last 60 minutes are above the warn tier; above the freeze tier the
--      emergency money freeze is ALSO opened (below).
--   4. replay: the same (from, to, category, amount) leg repeated at least 5
--      times inside 10 minutes, at least 500 chips in all, outside play (the
--      felt, prize pools and escrow are excluded): a money function called
--      again and again with near-identical requests that each got their own key.
--
-- THRESHOLDS ARE PRODUCTION'S OWN HISTORY (read-only aggregates through the
-- Supabase MCP execute_sql, the agents' documented read path, 2026-12-11
-- ~21:20 UTC, 30 days back; docs/security/MONEY-TRIPWIRE.md has every query):
--   Each account's highest ROLLING 24-hour net inflow, evaluated at every leg
--   (a calendar-day reading hid the Monday rakeback funding: 358,005.30 into
--   one agent at 14:20 UTC, paid out to players by 16:28):
--   player_wallet: 1,207 accounts, p99 7,684.03, p99.9 16,105.50, max
--     17,196.72 -> threshold greatest(20,000, 1.5 x 16,105.50) = 24,158.25.
--   agent_wallet, owner club-bank funding excluded: 30 accounts, max 10,185.00
--     (624,049.86 with it) -> greatest(20,000, 1.5 x 10,185) = 20,000.
--   promo_wallet: 15 accounts, max 25,440.00 -> floor 50,000.
--   wallet-to-wallet distinct senders (legs of at most 1,000) onto one
--     account in any rolling 60 minutes: max 3 -> 8.
--   house outflow per clock hour: 274 hours with any, p50 4.28, p99
--     376,674.58, p99.9 = max 627,017.92 (owner club-bank sends to agents);
--     rolling 60 minutes evaluated at every leg: max 627,024.05 -> warn at
--     greatest(1,000,000, 1.5 x p99.9), freeze at greatest(2,000,000,
--     3 x p99.9) = 2,000,000.
--   identical non-play legs per 10 minutes: max 93 repeats (plinko prizes,
--     75 chips in all), largest repeated total 2,500 in 3 repeats -> 5
--     repeats AND 500 chips.
-- Backtest: with these values none of the four signals would have fired in
-- the 30 days measured. Every value is one row of
-- smarter_private.ca_money_tripwire_settings, with its evidence beside it, so
-- it is tuned by an UPDATE, never a migration.
--
-- ON A HIT: one row in smarter_private.ca_money_tripwire_incidents per
-- episode (signal + subject; a repeat while it fires only moves last_seen_at),
-- and one Production Alerts event (source money-tripwire, severity warning,
-- addressed to the fleet) through fn_record_operational_alert, which the
-- reliability controller turns into a money_integrity incident for the agent
-- lanes. Severity warning and a source fn_ca_owner_page_kind does not map: it
-- never pages the owner's phone and never joins the owner's money summary
-- (reliability_owner_hears needs critical). A run that no longer sees the
-- episode resolves both.
--
-- THE FREEZE, ONLY FOR THE platform_outflow FREEZE TIER. It calls
-- public.fn_ca_emergency_money_freeze_open (20261211141935, PR #13188) with a
-- machine reason naming the signal, the observed outflow, the threshold and
-- the incident. Guards, all in this function:
--   * auto_freeze_enabled = 1 (installed ON; one UPDATE of one row turns it off);
--   * at most one automatic trip per auto_freeze_cooldown_hours (24) across
--     all incidents, whether or not a person has cleared it since, so a false
--     positive cannot freeze twice or flap; the trip is recorded (unique per
--     incident) before it is used again;
--   * never cleared by this function: a person clears it
--     (fn_ca_emergency_money_freeze_clear), as INCIDENT-RUNBOOK.md says;
--   * an already-open freeze is reused (the freeze function is idempotent),
--     never opened twice;
--   * account_credit, fan_in and replay never freeze.
-- Humans and Horses are the same here (CLAUDE.md 10.5): no is_horse anywhere.
--
-- DEPENDS ON 20261211141935 (PR #13188): the install refuses, naming it, when
-- fn_ca_emergency_money_freeze_open is not installed.
--
-- COST. Measured with EXPLAIN (ANALYZE, BUFFERS) on a 2.3 million leg local
-- fixture holding 150,000 legs a day (production holds about 40,000 a day,
-- 2026-12-11): docs/security/MONEY-TRIPWIRE.md. Each signal is one range scan
-- of idx_chip_ledger_created_at bounded by its own window; nothing locks a hot
-- table (reads only, plus inserts into this file's own tables and the alert
-- inbox). The job runs under statement_timeout 10s and lock_timeout 1s.
--
-- periodic-work: a detector that reports a measured result to the Production Alerts fleet and, for the platform outflow freeze tier only, opens the owner emergency freeze; it moves no money, seats or settings and repairs nothing. A drain is many separate legs with no single event to hang a check on, so the five-minute read of the last hour IS the product: an alarm while it is happening.
--
-- Native proof: tests/sql/money-tripwire-2026-12-11/run.sh. Law:
-- tests/a-money-drain-trips-the-wire-while-it-happens.law.test.ts.
--
-- @live-proof: (SELECT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-money-tripwire-5m' AND schedule = '1-59/5 * * * *' AND active) AND to_regprocedure('public.fn_ca_money_tripwire(timestamp with time zone, boolean)') IS NOT NULL AND (SELECT value FROM smarter_private.ca_money_tripwire_settings WHERE key = 'auto_freeze_enabled') = 1 AND (SELECT count(*) FROM smarter_private.ca_money_tripwire_settings) = 27 AND public.fn_ca_owner_page_kind('money-tripwire', 'MoneyTripwirePlatformOutflow', 'warning') IS NULL AND (smarter_private.reliability_classify('money-tripwire', 'MoneyTripwireAccountCredit', 'warning', false)).incident_class = 'money_integrity' AND (smarter_private.reliability_classify('ledger-fingerprint', 'LedgerFingerprintMismatch', 'warning', false)).incident_class = 'money_integrity' AND NOT has_function_privilege('anon', 'public.fn_ca_money_tripwire(timestamp with time zone, boolean)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_money_tripwire(timestamp with time zone, boolean)', 'EXECUTE') AND (public.fn_ca_money_tripwire(clock_timestamp(), true) ->> 'ok')::boolean)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $needs_freeze$
BEGIN
  IF to_regprocedure('public.fn_ca_emergency_money_freeze_open(text)') IS NULL
     OR to_regprocedure('public.fn_ca_emergency_money_freeze_active()') IS NULL THEN
    RAISE EXCEPTION 'MONEY_TRIPWIRE_NEEDS_EMERGENCY_FREEZE: install 20261211141935_an_owner_can_freeze_every_chip_and_seat_movement_on_demand (PR #13188) first; this migration trips that freeze'
      USING ERRCODE = '55000';
  END IF;
END
$needs_freeze$;

-- ---- Settings: every threshold is one row, with the measurement beside it ----
CREATE TABLE smarter_private.ca_money_tripwire_settings (
  key        text PRIMARY KEY CHECK (key ~ '^[a-z0-9_]+$'),
  value      numeric NOT NULL CHECK (value >= 0),
  evidence   text NOT NULL CHECK (length(btrim(evidence)) >= 10),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON smarter_private.ca_money_tripwire_settings FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE smarter_private.ca_money_tripwire_settings IS
  'Thresholds and switches of fn_ca_money_tripwire (20261211213707). One row each; tune with an UPDATE and say why in evidence. auto_freeze_enabled = 0 stops the automatic emergency freeze without touching detection.';

INSERT INTO smarter_private.ca_money_tripwire_settings (key, value, evidence) VALUES
 ('enabled', 1, '1 runs the tripwire, 0 makes every run a no-op'),
 ('auto_freeze_enabled', 1, 'installed ON (owner order 2026-12-11 via the security programme); 0 keeps the platform_outflow alert but never opens the emergency freeze'),
 ('auto_freeze_cooldown_hours', 24, 'at most one automatic freeze per 24 hours, cleared or not: a false positive cannot freeze twice or flap'),
 ('account_window_hours', 24, 'net inflow per account over the last 24 hours'),
 ('account_player_wallet_p999', 16105.50, 'production 2026-11-11..2026-12-11: per-account max rolling 24h net inflow, player_wallet, p99.9 16,105.50 (p99 7,684.03, max 17,196.72, 1,207 accounts)'),
 ('account_player_wallet_multiplier', 1.5, 'threshold 24,158.25: 40 percent above the 30-day max'),
 ('account_player_wallet_floor', 20000, 'never below 20,000'),
 ('account_agent_wallet_p999', 10185, 'production 30 days: per-account max rolling 24h net inflow, agent_wallet, owner club-bank funding excluded, max 10,185.00 (30 accounts; 624,049.86 with the Monday rakeback funding)'),
 ('account_agent_wallet_multiplier', 1.5, '1.5 x 10,185 = 15,277.50, so the floor decides'),
 ('account_agent_wallet_floor', 20000, 'threshold 20,000, twice the 30-day max'),
 ('account_promo_wallet_p999', 25440, 'production 30 days: per-account max rolling 24h net inflow, promo_wallet, max 25,440.00 (15 accounts)'),
 ('account_promo_wallet_multiplier', 1, 'the floor decides'),
 ('account_promo_wallet_floor', 50000, 'about twice the 30-day max'),
 ('fan_in_window_minutes', 60, 'distinct senders onto one account per rolling hour'),
 ('fan_in_min_senders', 8, 'production 30 days: at most 3 distinct wallet-to-wallet senders (legs up to 1,000) onto one account in any rolling 60 minutes'),
 ('fan_in_small_max', 1000, 'a leg counts as small up to 1,000 chips; larger legs are the account_credit signal'),
 ('fan_in_min_total', 100, 'ignore fan-ins worth less than 100 chips in all'),
 ('outflow_window_minutes', 60, 'house to holder wallets per rolling hour'),
 ('outflow_p999', 627017.92, 'production 30 days: house-to-holder outflow per clock hour p99.9 = max 627,017.92 (owner club-bank sends to agents), p99 376,674.58, p50 4.28, 274 hours; rolling 60 minutes max 627,024.05'),
 ('outflow_warn_multiplier', 1.5, 'warn tier: 1.5 x p99.9'),
 ('outflow_warn_floor', 1000000, 'warn tier floor'),
 ('outflow_freeze_multiplier', 3, 'freeze tier: 3 x p99.9'),
 ('outflow_freeze_floor', 2000000, 'freeze tier floor: 3.2 x the largest hour in 30 days'),
 ('replay_window_minutes', 10, 'identical non-play legs per 10 minutes'),
 ('replay_min_repeats', 5, 'production 30 days: plinko prizes repeat up to 93 times but total at most 75 chips; any other repeat is at most 3'),
 ('replay_min_total', 500, 'production 30 days: the largest repeated total was 2,500 in 3 repeats (promo reversals)'),
 ('max_hits_per_signal', 50, 'a run reports at most 50 subjects per signal, largest first');

-- ---- What the runs found ----------------------------------------------------
-- No foreign keys (CLAUDE.md section 2 rule 7): nothing here references a hot table.
CREATE TABLE smarter_private.ca_money_tripwire_runs (
  id          bigserial PRIMARY KEY,
  ran_at      timestamptz NOT NULL,
  duration_ms numeric NOT NULL,
  hits        integer NOT NULL,
  raised      integer NOT NULL DEFAULT 0,
  resolved    integer NOT NULL DEFAULT 0,
  result      jsonb NOT NULL
);
CREATE INDEX ca_money_tripwire_runs_ran_at ON smarter_private.ca_money_tripwire_runs (ran_at DESC);
REVOKE ALL ON smarter_private.ca_money_tripwire_runs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE smarter_private.ca_money_tripwire_runs_id_seq FROM PUBLIC, anon, authenticated;

CREATE TABLE smarter_private.ca_money_tripwire_incidents (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  signal         text NOT NULL CHECK (signal IN ('account_credit', 'fan_in', 'platform_outflow', 'replay')),
  subject        text NOT NULL,
  episode_key    text NOT NULL,
  tier           text NOT NULL CHECK (tier IN ('alert', 'freeze')),
  opened_at      timestamptz NOT NULL,
  last_seen_at   timestamptz NOT NULL,
  resolved_at    timestamptz,
  observed       numeric NOT NULL,
  peak           numeric NOT NULL,
  threshold      numeric NOT NULL,
  evidence       jsonb NOT NULL,
  alert_event_id bigint,
  freeze_note    text,
  CHECK (resolved_at IS NULL OR resolved_at >= opened_at)
);
CREATE UNIQUE INDEX ca_money_tripwire_incidents_one_open
  ON smarter_private.ca_money_tripwire_incidents (episode_key) WHERE resolved_at IS NULL;
CREATE INDEX ca_money_tripwire_incidents_opened ON smarter_private.ca_money_tripwire_incidents (opened_at DESC);
REVOKE ALL ON smarter_private.ca_money_tripwire_incidents FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE smarter_private.ca_money_tripwire_incidents IS
  'One row per money tripwire episode (signal + subject) from fn_ca_money_tripwire (20261211213707): open while the run keeps seeing it, resolved by the first run that does not.';

-- One row per automatic freeze attempt. The cooldown reads this table, so a
-- trip is counted even if a person clears the freeze a minute later.
CREATE TABLE smarter_private.ca_money_tripwire_freeze_trips (
  id          bigserial PRIMARY KEY,
  incident_id uuid NOT NULL UNIQUE,
  tripped_at  timestamptz NOT NULL,
  opened      boolean NOT NULL,
  reason      text NOT NULL,
  result      jsonb NOT NULL
);
CREATE INDEX ca_money_tripwire_freeze_trips_at ON smarter_private.ca_money_tripwire_freeze_trips (tripped_at DESC);
REVOKE ALL ON smarter_private.ca_money_tripwire_freeze_trips FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE smarter_private.ca_money_tripwire_freeze_trips_id_seq FROM PUBLIC, anon, authenticated;

-- ---- The tripwire -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_money_tripwire(p_at timestamptz DEFAULT NULL, p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
 SET lock_timeout TO '1s'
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
  v_escalated boolean;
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

  -- 3. platform_outflow: house to holder wallets in the window.
  SELECT coalesce(sum(l.amount), 0), count(*) INTO v_out_sum, v_out_n
    FROM public.chip_ledger l
   WHERE l.created_at >= v_at - make_interval(mins => (s ->> 'outflow_window_minutes')::integer)
     AND l.created_at < v_at
     AND l.from_type = ANY (c_house) AND l.to_type = ANY (c_holders);
  v_warn := greatest((s ->> 'outflow_warn_floor')::numeric, (s ->> 'outflow_p999')::numeric * (s ->> 'outflow_warn_multiplier')::numeric);
  v_stop := greatest((s ->> 'outflow_freeze_floor')::numeric, (s ->> 'outflow_p999')::numeric * (s ->> 'outflow_freeze_multiplier')::numeric);
  v_out := '[]'::jsonb;
  IF v_out_sum > v_warn THEN
    v_out := jsonb_build_array(jsonb_build_object(
      'signal', 'platform_outflow',
      'tier', CASE WHEN v_out_sum > v_stop THEN 'freeze' ELSE 'alert' END,
      'subject', 'platform', 'observed', v_out_sum,
      'threshold', CASE WHEN v_out_sum > v_stop THEN v_stop ELSE v_warn END,
      'evidence', jsonb_build_object('legs', v_out_n, 'warn_threshold', v_warn, 'freeze_threshold', v_stop,
        'window_minutes', (s ->> 'outflow_window_minutes')::integer,
        'by_route', (SELECT jsonb_agg(r ORDER BY (r ->> 'total')::numeric DESC) FROM (
           SELECT jsonb_build_object('from_type', l.from_type, 'to_type', l.to_type, 'category', l.category,
                                     'legs', count(*), 'total', sum(l.amount),
                                     'recipients', count(DISTINCT l.to_entity_id)) AS r
             FROM public.chip_ledger l
            WHERE l.created_at >= v_at - make_interval(mins => (s ->> 'outflow_window_minutes')::integer)
              AND l.created_at < v_at
              AND l.from_type = ANY (c_house) AND l.to_type = ANY (c_holders)
            GROUP BY l.from_type, l.to_type, l.category
            ORDER BY sum(l.amount) DESC LIMIT 10) q))));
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

  v_hits := v_account || v_fan || v_out || v_replay;

  IF p_dry_run THEN
    RETURN jsonb_build_object('ok', true, 'dry_run', true, 'at', v_at, 'hits', v_hits,
                              'outflow', v_out_sum, 'outflow_warn', v_warn, 'outflow_freeze', v_stop);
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
    -- One alert per episode, and one more if it escalates to the freeze tier.
    IF v_inc.alert_event_id IS NULL OR v_escalated THEN
      v_alert := CASE h ->> 'signal'
        WHEN 'account_credit'   THEN 'MoneyTripwireAccountCredit'
        WHEN 'fan_in'           THEN 'MoneyTripwireFanIn'
        WHEN 'platform_outflow' THEN 'MoneyTripwirePlatformOutflow'
        ELSE 'MoneyTripwireReplay' END;
      v_summary := CASE h ->> 'signal'
        WHEN 'account_credit' THEN format('One account took in %s chips net in %s hours, above its kind''s threshold of %s (%s).',
          h ->> 'observed', h -> 'evidence' ->> 'window_hours', h ->> 'threshold', h ->> 'subject')
        WHEN 'fan_in' THEN format('%s different accounts sent small amounts (%s chips in all) to one account in %s minutes (%s).',
          h ->> 'observed', h -> 'evidence' ->> 'total', h -> 'evidence' ->> 'window_minutes', h ->> 'subject')
        WHEN 'platform_outflow' THEN format('%s chips left the house for player, agent and promo wallets in %s minutes, above the %s tier threshold of %s.',
          h ->> 'observed', h -> 'evidence' ->> 'window_minutes', h ->> 'tier', h ->> 'threshold')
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
    IF h ->> 'signal' = 'platform_outflow' AND h ->> 'tier' = 'freeze'
       AND NOT EXISTS (SELECT 1 FROM smarter_private.ca_money_tripwire_freeze_trips t WHERE t.incident_id = v_inc.id) THEN
      IF coalesce((s ->> 'auto_freeze_enabled')::numeric, 0) <> 1 THEN
        v_freeze := jsonb_build_object('tripped', false, 'why', 'auto_freeze_enabled is 0');
      ELSIF EXISTS (SELECT 1 FROM smarter_private.ca_money_tripwire_freeze_trips t
                     WHERE t.tripped_at > v_at - make_interval(hours => (s ->> 'auto_freeze_cooldown_hours')::integer)) THEN
        v_freeze := jsonb_build_object('tripped', false, 'why', 'an automatic freeze already tripped inside the cooldown');
      ELSE
        v_reason := format('money-tripwire automatic freeze: %s chips left the house for holder wallets in %s minutes, above the freeze threshold %s (signal platform_outflow, tripwire incident %s, run %s)',
          h ->> 'observed', h -> 'evidence' ->> 'window_minutes', h ->> 'threshold', v_inc.id, v_run);
        BEGIN
          v_fr := public.fn_ca_emergency_money_freeze_open(v_reason);
        EXCEPTION WHEN OTHERS THEN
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
COMMENT ON FUNCTION public.fn_ca_money_tripwire(timestamptz, boolean) IS
  'Money tripwire (20261211213707), pg_cron every five minutes: account_credit, fan_in, platform_outflow and replay read from chip_ledger against thresholds in smarter_private.ca_money_tripwire_settings; a hit writes ca_money_tripwire_incidents and one Production Alerts warning; the platform_outflow freeze tier also opens the emergency money freeze once per cooldown. p_dry_run evaluates and writes nothing.';

-- ---- Production Alerts classes: money_integrity incidents for the agent lanes,
-- warning severity, so never the owner's phone or money summary. ----------------
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class, default_severity, escalate_immediately, is_incident, note)
SELECT 100, 'money-tripwire', 'MoneyTripwire%', '%', 'money_integrity', 'warning', false, true,
       'fn_ca_money_tripwire (20261211213707): a drain signal while it happens (account credit, fan-in, platform outflow, replay); agents investigate, never the owner phone'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes
                    WHERE source_pattern = 'money-tripwire' AND alertname_pattern = 'MoneyTripwire%' AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class, default_severity, escalate_immediately, is_incident, note)
SELECT 100, 'ledger-fingerprint', 'LedgerFingerprintMismatch', '%', 'money_integrity', 'warning', false, true,
       'scripts/ci/ledger-fingerprint.mjs (20261211213707): a past Chicago day of chip_ledger no longer matches its off-site fingerprint'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes
                    WHERE source_pattern = 'ledger-fingerprint' AND alertname_pattern = 'LedgerFingerprintMismatch' AND severity_pattern = '%');

DO $class_proof$
BEGIN
  IF (smarter_private.reliability_classify('money-tripwire', 'MoneyTripwirePlatformOutflow', 'warning', false)).incident_class IS DISTINCT FROM 'money_integrity'
     OR (smarter_private.reliability_classify('ledger-fingerprint', 'LedgerFingerprintMismatch', 'warning', false)).incident_class IS DISTINCT FROM 'money_integrity' THEN
    RAISE EXCEPTION 'the money tripwire alerts do not classify as money_integrity';
  END IF;
  IF public.fn_ca_owner_page_kind('money-tripwire', 'MoneyTripwirePlatformOutflow', 'warning') IS NOT NULL
     OR public.fn_ca_owner_page_kind('money-tripwire', 'MoneyTripwireAccountCredit', 'warning') IS NOT NULL THEN
    RAISE EXCEPTION 'a money tripwire alert must never page the owner';
  END IF;
END
$class_proof$;

-- @probe-for: public.fn_ca_money_tripwire
DO $probe$
DECLARE v jsonb;
BEGIN
  -- An empty window: the whole body runs (four signals, run row, resolution).
  v := public.fn_ca_money_tripwire('2000-01-01 00:00:00+00'::timestamptz, false);
  IF (v ->> 'ok')::boolean IS NOT TRUE OR (v ->> 'hits')::integer <> 0 THEN
    RAISE EXCEPTION 'fn_ca_money_tripwire probe: %', v;
  END IF;
  v := public.fn_ca_money_tripwire(clock_timestamp(), true);
  IF (v ->> 'dry_run')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'fn_ca_money_tripwire dry run: %', v; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Every five minutes at :01, :06, ... (off the :00 crowd). Reads plus inserts
-- into its own tables; statement_timeout 10s.
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'ca-money-tripwire-5m';
SELECT cron.schedule('ca-money-tripwire-5m', '1-59/5 * * * *',
  $cron$SET statement_timeout = '10s'; SELECT (public.fn_ca_money_tripwire())::text;$cron$);

COMMIT;
