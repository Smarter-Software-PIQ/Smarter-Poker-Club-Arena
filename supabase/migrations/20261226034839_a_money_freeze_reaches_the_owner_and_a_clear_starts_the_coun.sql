-- 20261226034839_a_money_freeze_reaches_the_owner_and_a_clear_starts_the_coun.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- @live-proof: (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.ca_emergency_money_freeze'::regclass AND tgname = 'zy_the_owner_is_told_of_a_money_freeze' AND tgenabled <> 'D') = 1 AND position('outflow_day' in pg_get_functiondef('public.fn_ca_money_tripwire(timestamptz, boolean)'::regprocedure)) > 0 AND position('v_trip.evidence' in pg_get_functiondef('public.fn_ca_emergency_money_freeze_evidence()'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_ca_money_tripwire(timestamptz, boolean)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'smarter_private.fn_ca_money_owner_notice(text, text, text, text, text)', 'EXECUTE')
-- @replaces-md5: public.fn_ca_money_tripwire(timestamptz, boolean)=918149496a250c2ed7c7078a14bd9357
-- @replaces-md5: public.fn_ca_emergency_money_freeze_evidence()=bcb9cfa6052425a64dc21c4269a6a685
--
-- WHAT THIS CHANGES, AND WHY:
--   Read back from the freeze of 2026-12-23, four things were still wrong.
--
--   1. Nobody was told it was a freeze. fn_ca_owner_page_kind answers NULL for
--      every row a freeze writes, so the owner's bell said "Tables Have Stopped
--      Dealing" and linked to a tournament. The freeze row itself now tells the
--      owner account, every senior platform recipient and the owner's
--      Messenger: once when it opens, once when it ends, by name, with a link
--      to the Money Freeze screen. Each delivery stands alone. None waits more
--      than a tenth of a second for a lock and none can undo the freeze. One
--      that fails is told by the next tripwire run.
--   2. After a freeze the alarm could not freeze again for 24 hours, and its
--      incident stayed open, so new outflow raised nothing. The cooldown
--      existed so one false alarm could not repeat on the same chips. Now those
--      chips are not counted again: once a person clears the freeze, outflow is
--      read from the moment the alarm tripped, and the clear closes the
--      incident. Chips that left later, during the freeze included, are new
--      and can freeze; the same chips cannot.
--   3. The evidence followed the sliding hour, so an owner who looked an hour
--      later saw an almost empty list. The trip keeps what the alarm saw.
--   4. A drain under 1,000,000 chips an hour never raised anything, all day. A
--      24 hour line now raises a fleet alert. It never freezes and pages no phone. The largest 24 hours in
--      the 35 days to 2026-12-25, without Horse top-ups, was 474,417 chips (the
--      rakeback Monday of 2026-11-23); the largest single hour on record is
--      627,018. The line is 1,500,000.
--
--   The hourly lines, the exemption for top-ups paid to Horses, who may clear a
--   freeze and what a freeze refuses are unchanged.
--
-- WHY NOT THE WINDOW: one new private table; one nullable column and one CHECK
-- on two private tables only the five-minute tripwire run writes; one trigger
-- on public.ca_emergency_money_freeze, which holds a row per freeze. No hot
-- table is locked.
--
-- periodic-work: none added. The existing five-minute tripwire run repeats a
-- freeze notice only while its delivery record is missing.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';
-- The five-minute alarm run takes this lock first and then its tables. Taking it
-- here in the same order means the two wait for each other and never deadlock.
SELECT pg_advisory_xact_lock(hashtext('ca-money-tripwire'));

CREATE TABLE smarter_private.ca_money_owner_notices (
  notice_key text NOT NULL,
  channel    text NOT NULL,
  told_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (notice_key, channel)
);
ALTER TABLE smarter_private.ca_money_owner_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.ca_money_owner_notices FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE smarter_private.ca_money_owner_notices TO service_role;
COMMENT ON TABLE smarter_private.ca_money_owner_notices IS
  'Which money notice reached which owner channel. One row per notice and channel, so each is told once.';

ALTER TABLE smarter_private.ca_money_tripwire_freeze_trips ADD COLUMN evidence jsonb;
COMMENT ON COLUMN smarter_private.ca_money_tripwire_freeze_trips.evidence IS
  'What the alarm saw when it froze. Never updated. NULL on trips from before it was kept.';
ALTER TABLE smarter_private.ca_money_tripwire_incidents
  DROP CONSTRAINT ca_money_tripwire_incidents_signal_check,
  ADD CONSTRAINT ca_money_tripwire_incidents_signal_check CHECK (signal = ANY (ARRAY[
    'account_credit', 'fan_in', 'platform_outflow', 'replay', 'horse_funding_velocity', 'outflow_day'])) NOT VALID;
ALTER TABLE smarter_private.ca_money_tripwire_incidents
  VALIDATE CONSTRAINT ca_money_tripwire_incidents_signal_check;

INSERT INTO smarter_private.ca_money_tripwire_settings (key, value, evidence) VALUES
  ('outflow_day_warn_floor', 1500000,
   'production 35 days to 2026-12-25, without Horse top-ups: largest rolling 24 hours 474,417 (rakeback Monday 2026-11-23); largest hour on record 627,018. 1,500,000 is 3.2 times the first')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, evidence = EXCLUDED.evidence, updated_at = clock_timestamp();
-- Nothing reads it any more: chips a person has cleared are not counted again.
DELETE FROM smarter_private.ca_money_tripwire_settings WHERE key = 'auto_freeze_cooldown_hours';

-- One notice to every owner channel that has not had it. Returns how many are
-- still missing. It never raises: each channel is its own subtransaction and a
-- lock is waited for 100 ms at most. WHEN OTHERS does not catch query_canceled,
-- so it is named: a statement timeout costs the notice, never the freeze. The
-- timer does not fire twice in one statement, so after a cancel, or eight
-- seconds in, nothing more is tried here and the next run tells the rest.
CREATE FUNCTION smarter_private.fn_ca_money_owner_notice(
  p_key text, p_type text, p_title text, p_body text, p_link text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET lock_timeout TO '100ms'
AS $function$
DECLARE
  v_to      uuid[];
  v_id      uuid;
  v_missing integer := 0;
BEGIN
  IF clock_timestamp() - statement_timestamp() > interval '8 seconds' THEN RETURN 1; END IF;
  BEGIN
    SELECT array_agg(id ORDER BY id) INTO v_to FROM (
      SELECT p.id FROM public.profiles p WHERE p.role = 'god'
      UNION
      SELECT r.user_id FROM public.ca_incident_recipients r
       WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL) q;
  EXCEPTION WHEN query_canceled THEN RETURN 1;
  WHEN OTHERS THEN
    v_missing := 1;
    RAISE WARNING 'money notice %: the owner accounts could not be read: %', p_key, SQLERRM;
  END;
  FOREACH v_id IN ARRAY coalesce(v_to, '{}'::uuid[]) LOOP
    BEGIN
      INSERT INTO smarter_private.ca_money_owner_notices (notice_key, channel) VALUES (p_key, 'bell:' || v_id)
      ON CONFLICT DO NOTHING;
      IF FOUND THEN
        PERFORM public.fn_raise_notification(v_id, p_type, p_title, p_body, p_link,
          jsonb_build_object('source', 'money-notice', 'notice_key', p_key, 'action_url', p_link));
      END IF;
    EXCEPTION WHEN query_canceled THEN RETURN v_missing + 1;
    WHEN OTHERS THEN
      v_missing := v_missing + 1;
      RAISE WARNING 'money notice % did not reach a bell: %', p_key, SQLERRM;
    END;
  END LOOP;
  BEGIN
    INSERT INTO smarter_private.ca_money_owner_notices (notice_key, channel) VALUES (p_key, 'messenger')
    ON CONFLICT DO NOTHING;
    IF FOUND THEN
      PERFORM public.fn_send_message_once(
        smarter_private.reliability_owner_conversation(),
        (SELECT rs.system_sender_id FROM smarter_private.reliability_settings rs WHERE rs.id),
        md5('money-notice:' || p_key)::uuid,
        left(upper(p_title) || E'\n' || p_body || E'\nOpen: https://smarter.poker' || p_link, 2000),
        'text', jsonb_build_object('kind', 'owner_critical_alert', 'alert_kind', p_type, 'action_url', p_link));
    END IF;
  EXCEPTION WHEN query_canceled THEN RETURN v_missing + 1;
  WHEN OTHERS THEN
    v_missing := v_missing + 1;
    RAISE WARNING 'money notice % did not reach Messenger: %', p_key, SQLERRM;
  END;
  RETURN v_missing;
END
$function$;

-- What a freeze says: that it opened, or that it ended. A freeze that has ended
-- is never announced as open.
CREATE FUNCTION smarter_private.fn_ca_money_freeze_notices(p_freeze public.ca_emergency_money_freeze)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_link constant text := '/hub/club-arena/money-freeze';
  v_out  text := substring(p_freeze.reason FROM '^money-tripwire automatic freeze: ([0-9]+)');
  v_seen text;
  v_missing integer := 0;
BEGIN
  IF p_freeze.cleared_at IS NOT NULL THEN
    RETURN smarter_private.fn_ca_money_owner_notice('freeze:' || p_freeze.id || ':ended', 'money_freeze',
      'Money Freeze Ended',
      format('Chips Can Move Again. The Freeze Lasted %s Minutes. Recorded Reason: %s',
        greatest(round(extract(epoch FROM p_freeze.cleared_at - p_freeze.opened_at) / 60), 1),
        left(p_freeze.clear_reason, 200)), c_link);
  END IF;
  -- The alarm can trip while a freeze is already open. That opens nothing, so
  -- it is said by itself: the person about to unfreeze has to know.
  SELECT substring(t.reason FROM '^money-tripwire automatic freeze: ([0-9]+)') INTO v_seen
    FROM smarter_private.ca_money_tripwire_freeze_trips t
   WHERE t.result ->> 'freeze_id' = p_freeze.id::text AND NOT t.opened
   ORDER BY t.tripped_at LIMIT 1;
  IF FOUND THEN
    v_missing := smarter_private.fn_ca_money_owner_notice('freeze:' || p_freeze.id || ':alarm', 'money_freeze',
      'The Money Alarm Tripped During A Freeze',
      format('Chip Moves Were Already Stopped When The Alarm Saw %s Chips Leave The House In An Hour. Read What It Saw Before Unfreezing.',
        to_char(v_seen::numeric, 'FM999,999,999,999')), c_link);
  END IF;
  RETURN v_missing + smarter_private.fn_ca_money_owner_notice('freeze:' || p_freeze.id || ':opened', 'money_freeze',
    'Money Freeze: Chip Moves Are Stopped',
    CASE WHEN v_out IS NOT NULL
         THEN format('The Money Alarm Stopped Chip Moves At %s Chicago Time After %s Chips Left The House In An Hour.',
                to_char(p_freeze.opened_at AT TIME ZONE 'America/Chicago', 'FMHH12:MI AM'), to_char(v_out::numeric, 'FM999,999,999,999'))
         ELSE format('Chip Moves Were Stopped By Hand At %s Chicago Time. Reason: %s',
                to_char(p_freeze.opened_at AT TIME ZONE 'America/Chicago', 'FMHH12:MI AM'), left(p_freeze.reason, 200)) END
    || ' Hands In Progress Continue. Sign In With The Owner Account To See Why And Unfreeze.', c_link);
EXCEPTION WHEN query_canceled OR OTHERS THEN
  RAISE WARNING 'the notice of money freeze % could not be written: %', p_freeze.id, SQLERRM;
  RETURN 1;
END
$function$;

CREATE FUNCTION smarter_private.fn_trg_the_owner_is_told_of_a_money_freeze()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  PERFORM smarter_private.fn_ca_money_freeze_notices(NEW);
  RETURN NULL;
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_money_owner_notice(text, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_money_freeze_notices(public.ca_emergency_money_freeze) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.fn_trg_the_owner_is_told_of_a_money_freeze() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER zy_the_owner_is_told_of_a_money_freeze
  AFTER INSERT OR UPDATE OF cleared_at ON public.ca_emergency_money_freeze
  FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_trg_the_owner_is_told_of_a_money_freeze();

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
  v_out_who bigint;
  v_all_who bigint;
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
  v_reset   timestamptz;
  v_from    timestamptz;
  v_day     jsonb;
  v_day_sum numeric;
  v_day_n   bigint;
  v_day_by  jsonb;
  v_day_warn numeric;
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

  -- A freeze the alarm tripped in and a person cleared: that person was shown
  -- the chips the alarm had counted. Outflow is counted from that trip on, so
  -- the same chips never freeze twice and the next chips always can, those that
  -- left while the freeze was open included: nobody was shown them.
  SELECT max(t.tripped_at) INTO v_reset
    FROM smarter_private.ca_money_tripwire_freeze_trips t
    JOIN public.ca_emergency_money_freeze f ON f.id = (t.result ->> 'freeze_id')::uuid
   WHERE f.cleared_at <= v_at;
  v_from := greatest(v_at - make_interval(mins => v_out_win), v_reset);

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
  --    (horse_funding), paid from a club bank to the player wallet of a
  --    Horse, is counted
  --    for the alert and never for the freeze.
  SELECT coalesce(sum(l.amount) FILTER (WHERE NOT x.fund), 0), count(*) FILTER (WHERE NOT x.fund),
         coalesce(sum(l.amount), 0), count(*),
         count(DISTINCT l.to_entity_id) FILTER (WHERE NOT x.fund), count(DISTINCT l.to_entity_id)
    INTO v_out_sum, v_out_n, v_all_sum, v_all_n, v_out_who, v_all_who
    FROM public.chip_ledger l
    CROSS JOIN LATERAL (SELECT l.from_type = 'club_treasury' AND l.to_type = 'player_wallet'
                               AND EXISTS (SELECT 1 FROM smarter_private.ca_money_tripwire_excluded_categories ex
                                            WHERE ex.category = coalesce(l.category, ''))
                               AND EXISTS (SELECT 1 FROM public.profiles hp
                                            WHERE hp.id = l.to_entity_id AND hp.is_horse) AS fund) x
   WHERE l.created_at >= v_from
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
                                            WHERE ex.category = coalesce(l.category, ''))
                               AND EXISTS (SELECT 1 FROM public.profiles hp
                                            WHERE hp.id = l.to_entity_id AND hp.is_horse) AS fund) x
         WHERE l.created_at >= v_from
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
                 'recipients', count(DISTINCT l.to_entity_id), 'to_horses', w.horse
               ) AS r
          FROM public.chip_ledger l
         CROSS JOIN LATERAL (SELECT l.from_type = 'club_treasury' AND l.to_type = 'player_wallet'
                               AND EXISTS (SELECT 1 FROM smarter_private.ca_money_tripwire_excluded_categories ex
                                            WHERE ex.category = coalesce(l.category, ''))
                               AND EXISTS (SELECT 1 FROM public.profiles hp
                                            WHERE hp.id = l.to_entity_id AND hp.is_horse) AS fund) x
          CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM public.profiles hp
                                              WHERE hp.id = l.to_entity_id AND hp.is_horse) AS horse) w
         WHERE l.created_at >= v_from
           AND l.created_at < v_at
           AND l.from_type = ANY (c_house) AND l.to_type = ANY (c_holders)
           AND (v_out_sum <= v_stop OR NOT x.fund)
         GROUP BY l.from_type, l.to_type, l.category, w.horse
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
        'recipients', CASE WHEN v_out_sum > v_stop THEN v_out_who ELSE v_all_who END,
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

  -- 6. outflow_day: the same chips over 24 hours. A drain that stays under the
  --    hourly lines is still a drain. Alert only: it goes to the agents and never
  --    freezes. A top-up paid to a Horse is left out.
  SELECT coalesce(sum(g.total), 0), coalesce(sum(g.legs), 0)::bigint,
         jsonb_agg(jsonb_build_object('from_type', g.from_type, 'to_type', g.to_type, 'category', g.category,
                                      'legs', g.legs, 'total', g.total) ORDER BY g.total DESC) FILTER (WHERE g.rn <= 5)
    INTO v_day_sum, v_day_n, v_day_by
    FROM (SELECT l.from_type, l.to_type, l.category, count(*) AS legs, sum(l.amount) AS total,
                 row_number() OVER (ORDER BY sum(l.amount) DESC) AS rn
            FROM public.chip_ledger l
           WHERE l.created_at >= greatest(v_at - interval '24 hours', v_reset)
             AND l.created_at < v_at
             AND l.from_type = ANY (c_house) AND l.to_type = ANY (c_holders)
             AND NOT (l.from_type = 'club_treasury' AND l.to_type = 'player_wallet'
                      AND EXISTS (SELECT 1 FROM smarter_private.ca_money_tripwire_excluded_categories ex
                                   WHERE ex.category = coalesce(l.category, ''))
                      AND EXISTS (SELECT 1 FROM public.profiles hp WHERE hp.id = l.to_entity_id AND hp.is_horse))
           GROUP BY l.from_type, l.to_type, l.category) g;
  v_day_warn := (s ->> 'outflow_day_warn_floor')::numeric;
  v_day := '[]'::jsonb;
  IF v_day_sum > v_day_warn THEN
    v_day := jsonb_build_array(jsonb_build_object(
      'signal', 'outflow_day', 'tier', 'alert', 'subject', 'platform', 'observed', v_day_sum, 'threshold', v_day_warn,
      'evidence', jsonb_build_object('legs', v_day_n, 'window_hours', 24, 'counted_from', greatest(v_at - interval '24 hours', v_reset),
        'top_category', coalesce(v_day_by -> 0 ->> 'category', 'unknown'),
        'top_category_total', coalesce((v_day_by -> 0 ->> 'total')::numeric, 0), 'by_route', v_day_by)));
  END IF;

  v_hits := v_account || v_fan || v_out || v_replay || v_hf || v_day;

  IF p_dry_run THEN
    RETURN jsonb_build_object(
      'ok', true, 'dry_run', true, 'at', v_at, 'hits', v_hits,
      'outflow', v_out_sum, 'outflow_with_horse_funding', v_all_sum, 'outflow_warn', v_warn, 'outflow_freeze', v_stop,
      'horse_funding_velocity', v_hf_sum, 'horse_funding_velocity_warn', v_hf_warn,
      'outflow_day', v_day_sum, 'outflow_day_warn', v_day_warn
    );
  END IF;

  INSERT INTO smarter_private.ca_money_tripwire_runs (ran_at, duration_ms, hits, result)
  VALUES (v_at, 0, jsonb_array_length(v_hits), v_hits)
  RETURNING id INTO v_run;

  -- The clear ended the episode that caused the freeze. Its incident and alert
  -- close here, the only place incidents are written, before this run opens or
  -- extends one: what comes next is a new episode with its own alert and freeze.
  WITH cleared AS (
    UPDATE smarter_private.ca_money_tripwire_incidents i
       SET resolved_at = greatest(f.cleared_at, i.last_seen_at)
      FROM smarter_private.ca_money_tripwire_freeze_trips t
      JOIN public.ca_emergency_money_freeze f ON f.id = (t.result ->> 'freeze_id')::uuid
     WHERE t.incident_id = i.id AND i.resolved_at IS NULL AND f.cleared_at <= v_at
    RETURNING i.alert_event_id)
  UPDATE public.operational_alert_events e
     SET status = 'resolved', last_received_at = v_at,
         payload = e.payload || jsonb_build_object('resolved_at', v_at, 'resolution', 'the freeze it caused was cleared')
    FROM cleared c
   WHERE e.id = c.alert_event_id AND e.source = c_source AND e.status = 'firing';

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
        WHEN 'outflow_day'            THEN 'MoneyTripwireOutflowDay'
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
        WHEN 'outflow_day' THEN format('%s chips left the house for player, agent and promo wallets in 24 hours, above the 24 hour line of %s (top category %s: %s chips). Horse top-ups are not counted.',
          h ->> 'observed', h ->> 'threshold', v_top_cat, v_top_amt)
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
    -- never cleared here. No cooldown: chips a person has cleared are not
    -- counted again (v_reset), so only new chips can reach the line.
    -- horse_funding_velocity is strictly alert-only and never enters this branch.
    IF h ->> 'signal' = 'platform_outflow' AND h ->> 'tier' = 'freeze'
       AND NOT EXISTS (SELECT 1 FROM smarter_private.ca_money_tripwire_freeze_trips t WHERE t.incident_id = v_inc.id) THEN
      IF coalesce((s ->> 'auto_freeze_enabled')::numeric, 0) <> 1 THEN
        v_freeze := jsonb_build_object('tripped', false, 'why', 'auto_freeze_enabled is 0');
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
        INSERT INTO smarter_private.ca_money_tripwire_freeze_trips (incident_id, tripped_at, opened, reason, result, evidence)
        VALUES (v_inc.id, v_at,
                coalesce((v_fr ->> 'ok')::boolean, false) AND NOT coalesce((v_fr ->> 'already_open')::boolean, false),
                v_reason, v_fr,
                -- As it was at the trip. The incident keeps following the
                -- sliding hour, and an hour later that hour is empty.
                (h -> 'evidence') || jsonb_build_object('observed', h -> 'observed', 'threshold', h -> 'threshold'));
        v_freeze := jsonb_build_object('tripped', coalesce((v_fr ->> 'ok')::boolean, false), 'result', v_fr);
      END IF;
      UPDATE smarter_private.ca_money_tripwire_incidents SET freeze_note = v_freeze::text WHERE id = v_inc.id;
    END IF;
  END LOOP;

  -- A freeze whose notice did not get through is told again, for a day after it
  -- ended and for as long as it is open.
  PERFORM smarter_private.fn_ca_money_freeze_notices(f)
     FROM public.ca_emergency_money_freeze f
    WHERE f.cleared_at IS NULL OR f.cleared_at > v_t0 - interval '24 hours';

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

CREATE OR REPLACE FUNCTION public.fn_ca_emergency_money_freeze_evidence()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_row      public.ca_emergency_money_freeze%ROWTYPE;
  v_inc      smarter_private.ca_money_tripwire_incidents%ROWTYPE;
  v_trip     smarter_private.ca_money_tripwire_freeze_trips%ROWTYPE;
  v_seen     jsonb;
  v_routes   jsonb;
  v_cats     jsonb;
  v_total    numeric;
  v_known    numeric;
  v_names    jsonb;
  v_evidence jsonb;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF public.fn_ca_emergency_money_freeze_caller() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'not_owner');
  END IF;
  SELECT * INTO v_row FROM public.ca_emergency_money_freeze f
   ORDER BY (f.cleared_at IS NULL) DESC, f.opened_at DESC LIMIT 1;
  IF FOUND THEN
    SELECT t.* INTO v_trip FROM smarter_private.ca_money_tripwire_freeze_trips t
     WHERE t.result ->> 'freeze_id' = v_row.id::text
     -- The trip that opened it, or what the alarm saw in one opened by hand.
     ORDER BY t.opened DESC, t.tripped_at DESC LIMIT 1;
    SELECT i.* INTO v_inc FROM smarter_private.ca_money_tripwire_incidents i WHERE i.id = v_trip.incident_id;
    IF v_inc.id IS NOT NULL THEN
      -- What the alarm saw when it froze, not what is left of that hour now.
      -- A trip from before this migration kept none, so its incident answers.
      v_seen := coalesce(v_trip.evidence, v_inc.evidence || jsonb_build_object('observed', v_inc.peak, 'threshold', v_inc.threshold));
      v_routes := coalesce(v_seen -> 'by_route', '[]'::jsonb);
      SELECT coalesce(sum((r ->> 'total')::numeric), 0),
             coalesce(sum((r ->> 'total')::numeric) FILTER (WHERE x.category IS NOT NULL), 0),
             coalesce(jsonb_agg(DISTINCT x.category) FILTER (WHERE x.category IS NOT NULL), '[]'::jsonb)
        INTO v_total, v_known, v_names
        FROM jsonb_array_elements(v_routes) r
        LEFT JOIN smarter_private.ca_money_tripwire_excluded_categories x
          ON x.category = r ->> 'category' AND r ->> 'from_type' = 'club_treasury' AND r ->> 'to_type' = 'player_wallet'
             -- Evidence written before 20261225162755 does not say who was paid.
             AND coalesce((r ->> 'to_horses')::boolean, true);
      -- An incident from before 20261224035139 carries its routes and no top categories.
      SELECT coalesce(jsonb_agg(c ORDER BY (c ->> 'total')::numeric DESC), '[]'::jsonb) INTO v_cats
        FROM (SELECT jsonb_build_object('category', coalesce(r ->> 'category', 'unknown'), 'total', sum((r ->> 'total')::numeric)) AS c
                FROM jsonb_array_elements(v_routes) r GROUP BY r ->> 'category' ORDER BY sum((r ->> 'total')::numeric) DESC LIMIT 5) q;
      v_evidence := jsonb_build_object(
        'incident_id', v_inc.id, 'signal', v_inc.signal, 'last_seen_at', v_inc.last_seen_at, 'resolved_at', v_inc.resolved_at,
        'tripped_at', v_trip.tripped_at, 'amount', v_seen -> 'observed', 'threshold', v_seen -> 'threshold',
        'window_minutes', v_seen -> 'window_minutes', 'movements', v_seen -> 'legs',
        'top_categories', v_cats, 'routes', v_routes,
        -- One account paid on two routes is one recipient. Evidence written
        -- before 20261226034839 kept only the count of each route.
        'recipients', coalesce((v_seen ->> 'recipients')::bigint,
          (SELECT coalesce(sum((r ->> 'recipients')::bigint), 0) FROM jsonb_array_elements(v_routes) r)),
        'known_routine', jsonb_build_object(
          'matches', v_total > 0 AND v_known >= 0.95 * v_total,
          'share_percent', CASE WHEN v_total > 0 THEN round(100 * v_known / v_total, 1) ELSE 0 END,
          'categories', v_names));
    END IF;
  END IF;
  RETURN jsonb_build_object('ok', true,
    'open', v_row.id IS NOT NULL AND v_row.cleared_at IS NULL,
    'freeze', CASE WHEN v_row.id IS NULL THEN NULL ELSE jsonb_build_object(
      'id', v_row.id, 'opened_at', v_row.opened_at, 'reason', v_row.reason,
      'automatic', coalesce(v_trip.opened, false), 'cleared_at', v_row.cleared_at, 'clear_reason', v_row.clear_reason) END,
    'evidence', v_evidence,
    'history', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'opened_at', f.opened_at, 'cleared_at', f.cleared_at,
                         'reason', f.reason, 'clear_reason', f.clear_reason) ORDER BY f.opened_at DESC), '[]'::jsonb)
                  FROM (SELECT * FROM public.ca_emergency_money_freeze ORDER BY opened_at DESC LIMIT 10) f));
END;
$function$;

-- The screen ends the freeze its reader was shown. Between the reading and the
-- key another owner may clear it and the alarm may open a new one; the plain
-- clear would end that one unread. Everything else is the plain clear's.
CREATE FUNCTION public.fn_ca_emergency_money_freeze_clear_one(p_freeze_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF public.fn_ca_emergency_money_freeze_caller() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'not_owner');
  END IF;
  -- The lock an open and a clear take, so the answer holds until this commits.
  PERFORM pg_catalog.pg_advisory_xact_lock(hashtext('ca_emergency_money_freeze'));
  IF EXISTS (SELECT 1 FROM public.ca_emergency_money_freeze f
              WHERE f.cleared_at IS NULL AND f.id IS DISTINCT FROM p_freeze_id) THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'another_freeze');
  END IF;
  RETURN public.fn_ca_emergency_money_freeze_clear(p_reason);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_emergency_money_freeze_clear_one(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_emergency_money_freeze_clear_one(uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.fn_ca_money_tripwire(timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_money_tripwire(timestamptz, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_emergency_money_freeze_evidence() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_emergency_money_freeze_evidence() TO authenticated, service_role;

-- Every channel is marked as told first, so this runs both functions to their
-- end and tells nobody. The marks are undone with the block.
-- @probe-for: smarter_private.fn_ca_money_owner_notice
-- @probe-for: smarter_private.fn_ca_money_freeze_notices
DO $probe$
DECLARE
  v_freeze public.ca_emergency_money_freeze;
  v_id     uuid := '00000000-0000-4000-8000-00000000f7ee';
  v_ended  boolean;
BEGIN
  INSERT INTO smarter_private.ca_money_owner_notices (notice_key, channel)
  SELECT k.key, c.channel
    FROM (VALUES ('probe'), ('freeze:' || v_id || ':opened'), ('freeze:' || v_id || ':ended')) k(key)
   CROSS JOIN (
    SELECT 'messenger' AS channel
    UNION SELECT 'bell:' || p.id FROM public.profiles p WHERE p.role = 'god'
    UNION SELECT 'bell:' || r.user_id FROM public.ca_incident_recipients r
     WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL) c;
  IF smarter_private.fn_ca_money_owner_notice('probe', 'money_freeze', 'Probe', 'Probe', '/hub/club-arena/money-freeze') <> 0 THEN
    RAISE EXCEPTION 'money owner notice probe: a told channel was tried again';
  END IF;
  FOREACH v_ended IN ARRAY ARRAY[false, true] LOOP
    v_freeze := jsonb_populate_record(NULL::public.ca_emergency_money_freeze, jsonb_build_object(
      'id', v_id, 'opened_at', now() - interval '5 minutes',
      'reason', 'money-tripwire automatic freeze: 2500000 chips',
      'cleared_at', CASE WHEN v_ended THEN now() END, 'clear_reason', CASE WHEN v_ended THEN 'probe' END));
    IF smarter_private.fn_ca_money_freeze_notices(v_freeze) <> 0 THEN
      RAISE EXCEPTION 'money freeze notices probe: the notice could not be written';
    END IF;
  END LOOP;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The probe opens no freeze and tells nobody. The rule reads a day in 1970
-- here, to prove it runs; the gate below reads this minute.
-- @probe-for: public.fn_ca_money_tripwire
-- @probe-for: public.fn_ca_emergency_money_freeze_evidence
-- @probe-for: public.fn_ca_emergency_money_freeze_clear_one
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_ca_money_tripwire('1970-01-02 00:00:00+00', true);
  IF (v_res ->> 'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'money tripwire probe: %', v_res;
  END IF;
  v_res := public.fn_ca_emergency_money_freeze_evidence();
  IF (v_res ->> 'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'freeze evidence probe: %', v_res;
  END IF;
  -- No freeze has this id: an open one stays open, and with none there is nothing to end.
  v_res := public.fn_ca_emergency_money_freeze_clear_one('00000000-0000-4000-8000-00000000f7ee', 'the install probe ends nothing');
  IF coalesce(v_res ->> 'refused_reason', '') NOT IN ('another_freeze', 'not_open') THEN
    RAISE EXCEPTION 'freeze clear probe: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The new rule over the moments the alarm really tripped: it must freeze
-- nothing that was ordinary. Its refusal rolls this file back.
DO $gate$
BEGIN
  PERFORM public.fn_ca_money_tripwire_replay_gate(0);
END $gate$;

COMMIT;
