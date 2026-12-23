-- 20261222171337_a_paying_player_left_unpaid_reaches_the_owners_bell.sql
--
-- A PAYING PLAYER LEFT UNPAID REACHES THE OWNER'S BELL (owner ruling, Dan,
-- 2026-12-22: "I should get a notification alert for anything like this that
-- needs my attention or review").
--
-- WHAT WENT WRONG. On 2026-12-22 15:56 UTC a player paid the 1 USD VIP signup
-- and the 25 promo chips were not paid (status chip_dumping_disqualified).
-- public.financial_alerts recorded it as critical (source
-- vip_signup_promo_chips; inbox row 462607) and nothing reached the owner's
-- notification bell. What he got was the daily Messenger line "MONEY INTEGRITY
-- DAILY SUMMARY ... vip_signup_promo_chips (money integrity) ... Agents hold
-- every handoff and are working them", which does not say a paying player is
-- owed something or that the decision is his.
--
-- WHY. Two routes reach the owner, and this alert fell between them:
--   * The bell route (public.fn_ca_a_real_alert_reaches_the_owner) pages only
--     the alert names hard-listed in public.fn_ca_owner_page_kind. When the
--     paid-signup alerts were added (20261217, 20261218) nobody added them
--     there, and nothing required it.
--   * The Reliability Controller was narrowed on 2026-12-10 (20261210073140)
--     to one Messenger summary per Chicago day. That policy has no notion of
--     "this one needs the owner": a second unpaid player on the same day
--     would have waited for the next morning.
--
-- THE FIX, at the delivery step that already owns owner money messages
-- (smarter_private.reliability_deliver_notifications, run by the existing
-- Reliability Controller tick; no new scheduled job):
--   * smarter_private.owner_attention_routes says, per alert source, whether
--     the owner hears about it, under which plain title, and how long it must
--     stay open first, so an alert that heals itself in seconds (the
--     2026-12-21 deadlock retry closed in five) never reaches him.
--   * smarter_private.reliability_owner_attention_notices writes ONE bell
--     notification (which the existing mirror turns into one phone push) per
--     alert that is still open after its hold. The ledger
--     smarter_private.owner_attention_notices is keyed by the alert, so a
--     second notice for the same alert is impossible, and nothing is ever
--     sent when an alert closes.
--   * No floods: at most three individual notices an hour; anything beyond
--     that is covered by one "more alerts" notice, at most once an hour.
--   * HARDENING. A critical money alert that names a player and has NO route
--     row still reaches the bell under a generic title once it has been open
--     15 minutes, so a new producer cannot be silent by omission. The law
--     test also refuses a new migration that raises such an alert without
--     registering its route.
-- It reads alerts and writes notifications. It never touches a balance, a
-- wallet, a promo award, an eligibility rule or the alert itself.
--
-- Pins the production body it replaces by md5(prosrc). One transaction, no
-- hot table lock: two new private tables, one new function, one replacement.
--
-- Law test: tests/a-paying-player-left-unpaid-reaches-the-owners-bell.law.test.ts
-- @live-proof: (SELECT to_regclass('smarter_private.owner_attention_routes') IS NOT NULL AND to_regclass('smarter_private.owner_attention_notices') IS NOT NULL AND strpos(pg_get_functiondef('smarter_private.reliability_deliver_notifications(integer,bigint)'::regprocedure), 'reliability_owner_attention_notices') > 0 AND EXISTS (SELECT 1 FROM smarter_private.owner_attention_routes r WHERE r.alert_store = 'financial_alerts' AND r.source = 'vip_signup_promo_chips' AND r.owner_hears) AND NOT has_function_privilege('anon', 'smarter_private.reliability_owner_attention_notices(timestamptz)', 'EXECUTE') AND NOT has_function_privilege('anon', 'smarter_private.reliability_deliver_notifications(integer,bigint)', 'EXECUTE') AND has_function_privilege('service_role', 'smarter_private.reliability_deliver_notifications(integer,bigint)', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $guard$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.oid = to_regprocedure('smarter_private.reliability_deliver_notifications(integer,bigint)'))
     IS DISTINCT FROM '06917c9bf038e6899d7763c64a859a54' THEN
    RAISE EXCEPTION 'smarter_private.reliability_deliver_notifications(integer,bigint) changed since this migration was derived; re-derive the owner-attention edit from the live body';
  END IF;
END
$guard$;

-- WHO HEARS WHAT. One row per alert source. owner_hears = false is a
-- deliberate "agents handle this, the owner is not told", with its reason.
-- No foreign keys (CLAUDE.md section 2 rule 7).
CREATE TABLE smarter_private.owner_attention_routes (
  route_key        text PRIMARY KEY CHECK (route_key ~ '^[a-z0-9_]{3,60}$'),
  alert_store      text NOT NULL CHECK (alert_store IN ('financial_alerts', 'operational_alert_events')),
  source           text NOT NULL CHECK (btrim(source) <> ''),
  source_is_prefix boolean NOT NULL DEFAULT false,
  alertname        text,
  owner_hears      boolean NOT NULL,
  title            text CHECK (title IS NULL OR char_length(title) BETWEEN 5 AND 90),
  hold_seconds     integer NOT NULL DEFAULT 120 CHECK (hold_seconds BETWEEN 60 AND 86400),
  reason           text NOT NULL CHECK (char_length(reason) >= 20),
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT owner_attention_route_has_a_title CHECK (NOT owner_hears OR title IS NOT NULL),
  CONSTRAINT owner_attention_route_names_its_alert
    CHECK ((alert_store = 'operational_alert_events') = (alertname IS NOT NULL)),
  CONSTRAINT owner_attention_route_title_is_a_problem
    CHECK (title IS NULL OR title !~* '(resolved|cleared|recovered)')
);
CREATE UNIQUE INDEX owner_attention_routes_one_per_source
  ON smarter_private.owner_attention_routes (alert_store, source, coalesce(alertname, ''));
COMMENT ON TABLE smarter_private.owner_attention_routes IS
  'Owner attention routes (20261222171337): per alert source, whether the owner gets a bell notification, its plain title and how long the alert must stay open first. A critical money alert naming a player with no row here still reaches the owner under a generic title.';
REVOKE ALL ON smarter_private.owner_attention_routes FROM PUBLIC, anon, authenticated;
ALTER TABLE smarter_private.owner_attention_routes ENABLE ROW LEVEL SECURITY;

-- ONE NOTICE PER ALERT. The key is the whole "never sent twice" guarantee.
CREATE TABLE smarter_private.owner_attention_notices (
  alert_store text NOT NULL CHECK (alert_store IN ('financial_alerts', 'operational_alert_events', 'digest')),
  alert_key   text NOT NULL CHECK (btrim(alert_key) <> ''),
  route_key   text,
  outcome     text NOT NULL CHECK (outcome IN ('notified', 'digest', 'fixture_player')),
  title       text NOT NULL,
  body        text NOT NULL,
  recipients  integer NOT NULL DEFAULT 0 CHECK (recipients >= 0),
  notified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (alert_store, alert_key)
);
CREATE INDEX owner_attention_notices_recent_idx
  ON smarter_private.owner_attention_notices (notified_at DESC, outcome);
COMMENT ON TABLE smarter_private.owner_attention_notices IS
  'Owner attention notices (20261222171337): one row per alert the owner was told about, keyed by the alert, so the same alert is never announced twice.';
REVOKE ALL ON smarter_private.owner_attention_notices FROM PUBLIC, anon, authenticated;
ALTER TABLE smarter_private.owner_attention_notices ENABLE ROW LEVEL SECURITY;

INSERT INTO smarter_private.owner_attention_routes
  (route_key, alert_store, source, source_is_prefix, alertname, owner_hears, title, hold_seconds, reason)
VALUES
  ('paid_signup_promo_chips', 'financial_alerts', 'vip_signup_promo_chips', false, NULL, true,
   '25 Promo Chips Not Paid After A Paid Signup', 120,
   'A player paid the 1 USD VIP signup and the 25 promo chips did not land. The owner decides what happens next.'),
  ('paid_signup_promo_diamonds', 'financial_alerts', 'vip_signup_promo_diamonds', false, NULL, true,
   '500 Diamonds Not Granted After A Paid Signup', 120,
   'A player paid the 1 USD VIP signup and the 500 Diamonds did not land. The owner decides what happens next.'),
  ('tournament_prize_not_paid', 'financial_alerts', 'fn_payout_guarantee_check', false, NULL, true,
   'Tournament Prize Not Paid', 600,
   'A finisher is owed a prize their wallet did not receive. Past cases stayed open for a day or longer.'),
  ('drift_incident_mirrors', 'financial_alerts', 'drift_incident:', true, NULL, false, NULL, 120,
   'Drift incident rows are ledger health findings and mirror copies of an alert that is routed under its own source; agents work them.'),
  ('stripe_vip_payment_unconfirmed', 'operational_alert_events', 'worldhub.stripe-webhook', false,
   'StripeVipPaymentUnconfirmed', true, 'VIP Payment Not Confirmed', 1800,
   'A VIP payment was taken and its membership and rewards are still unverified half an hour later.'),
  ('stripe_paid_checkout_unconfirmed', 'operational_alert_events', 'worldhub.stripe-webhook', false,
   'StripePaidCheckoutUnconfirmed', true, 'Paid Checkout Not Confirmed', 1800,
   'A customer paid at checkout and the order is still unverified half an hour later.'),
  ('revenuecat_iap_unconfirmed', 'operational_alert_events', 'worldhub.revenuecat-webhook', false,
   'RevenueCatIapSettlementUnconfirmed', true, 'Mobile Purchase Not Confirmed', 1800,
   'A customer paid in the mobile app and the purchase is still unverified half an hour later.'),
  ('stripe_vip_dispute_review', 'operational_alert_events', 'worldhub.stripe-webhook', false,
   'StripeVipDisputeReview', true, 'Stripe Dispute On A VIP Payment', 300,
   'A customer disputed a VIP payment with their bank; the owner decides how to answer it.'),
  ('stripe_charge_dispute_created', 'operational_alert_events', 'worldhub.stripe-webhook', false,
   'StripeChargeDisputeCreated', true, 'Stripe Chargeback Opened', 300,
   'A customer opened a chargeback with their bank; the owner decides how to answer it.'),
  ('kings_club_ad_offer_payout_stalled', 'operational_alert_events', 'kings-club-ad-offers', false,
   'KingsClubAdOfferAutoPayoutStalled', true, 'Kings Club Ad Offer Payout Stalled', 1800,
   'A player earned a Kings Club ad offer payout and the automatic payout has stalled.'),
  ('bbj_payout_failed', 'financial_alerts', 'processBBJPayout.exhausted', false, NULL, true,
   'Bad Beat Jackpot Payout Failed', 600,
   'A bad beat jackpot was won and its payout failed after every retry. Past cases stayed open for hours.'),
  ('tournament_payout_refused', 'financial_alerts', 'tournament.real_time_payout_refused', false, NULL, true,
   'Tournament Payout Refused', 600,
   'A tournament payout to a player was refused and has not been paid.');

-- THE DELIVERY. Called only by reliability_deliver_notifications, inside the
-- existing Reliability Controller tick.
CREATE OR REPLACE FUNCTION smarter_private.reliability_owner_attention_notices(p_now timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  c_zone CONSTANT text := 'America/Chicago';
  c_lookback CONSTANT interval := interval '14 days';
  c_unrouted_hold CONSTANT interval := interval '15 minutes';
  c_per_hour CONSTANT integer := 3;
  c_digest_every CONSTANT interval := interval '1 hour';
  c_scan CONSTANT integer := 200;
  c_link CONSTANT text := '/hub/club-arena/financial-incidents';
  v_now timestamptz := coalesce(p_now, clock_timestamp());
  v_recipients uuid[];
  v_room integer;
  v_sent integer := 0;
  v_fixture integer := 0;
  v_failed integer := 0;
  v_digest integer := 0;
  v_error text;
  v_waiting jsonb := '[]'::jsonb;
  v_waiting_count integer := 0;
  r record;
  w record;
  v_player uuid;
  v_name text;
  v_status text;
  v_title text;
  v_body text;
  v_rec uuid;
  v_note uuid;
  v_delivered integer;
BEGIN
  SELECT array_agg(DISTINCT x.user_id) INTO v_recipients
    FROM public.ca_incident_recipients x
   WHERE x.scope = 'platform' AND x.active AND x.senior AND x.user_id IS NOT NULL;
  IF v_recipients IS NULL THEN
    SELECT ARRAY[s.owner_user_id] INTO v_recipients
      FROM smarter_private.reliability_settings s
     WHERE s.id AND s.owner_user_id IS NOT NULL;
  END IF;
  IF v_recipients IS NULL THEN
    RETURN jsonb_build_object('sent', 0, 'failed', 0, 'reason', 'no owner recipient is configured');
  END IF;

  SELECT c_per_hour - count(*)::integer INTO v_room
    FROM smarter_private.owner_attention_notices n
   WHERE n.outcome = 'notified' AND n.notified_at > v_now - interval '1 hour';

  FOR r IN
    SELECT c.*
      FROM (
        SELECT 'financial_alerts'::text AS alert_store, f.id::text AS alert_key, f.created_at AS since,
               rt.route_key, rt.title, f.source AS alert_source, f.message AS summary, f.context
          FROM public.financial_alerts f
          LEFT JOIN LATERAL (
            SELECT o.route_key, o.title, o.owner_hears, o.hold_seconds
              FROM smarter_private.owner_attention_routes o
             WHERE o.alert_store = 'financial_alerts'
               AND (o.source = f.source OR (o.source_is_prefix AND starts_with(f.source, o.source)))
             ORDER BY o.source_is_prefix, length(o.source) DESC
             LIMIT 1) rt ON true
         WHERE NOT f.resolved
           AND f.severity = 'critical'
           AND f.created_at > v_now - c_lookback
           AND CASE WHEN rt.route_key IS NULL
                    -- UNROUTED_MONEY_ALERT_NAMING_A_PLAYER: no route row is not silence.
                    THEN coalesce(f.context ? 'user_id', false) AND f.created_at <= v_now - c_unrouted_hold
                    ELSE rt.owner_hears AND f.created_at <= v_now - make_interval(secs => rt.hold_seconds)
               END
        UNION ALL
        SELECT 'operational_alert_events'::text, e.id::text, e.received_at,
               o.route_key, o.title, e.source, coalesce(nullif(btrim(e.payload->>'summary'), ''), e.alertname), e.payload
          FROM smarter_private.owner_attention_routes o
          JOIN public.operational_alert_events e
            ON e.source = o.source AND e.alertname = o.alertname AND e.status = 'firing'
         WHERE o.alert_store = 'operational_alert_events'
           AND o.owner_hears
           AND e.severity = 'critical'
           AND e.received_at > v_now - c_lookback
           AND e.received_at <= v_now - make_interval(secs => o.hold_seconds)
      ) c
     WHERE NOT EXISTS (SELECT 1 FROM smarter_private.owner_attention_notices n
                        WHERE n.alert_store = c.alert_store AND n.alert_key = c.alert_key)
     ORDER BY c.since, c.alert_key
     LIMIT c_scan
  LOOP
    v_player := NULL;
    v_name := NULL;
    IF r.alert_store = 'financial_alerts'
       AND coalesce(r.context->>'user_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_player := (r.context->>'user_id')::uuid;
      SELECT nullif(btrim(p.username), '') INTO v_name FROM public.profiles p WHERE p.id = v_player;
    END IF;
    v_status := lower(coalesce(nullif(btrim(r.context->'result'->>'status'), ''), ''));
    v_title := left('Needs Your Review: ' || coalesce(r.title, 'Money Alert Naming A Player'), 120);
    v_body := left(concat_ws(' ',
      regexp_replace(btrim(coalesce(r.summary, r.alert_source)), '([^.!?])$', '\1.'),
      CASE WHEN v_name IS NOT NULL THEN 'Player: ' || v_name || '.' END,
      CASE WHEN v_status = 'chip_dumping_disqualified' THEN 'Reason: held by the chip-dumping rule.'
           WHEN v_status <> '' THEN 'Reason: ' || replace(v_status, '_', ' ') || '.' END,
      'Open since ' || to_char(r.since AT TIME ZONE c_zone, 'FMMon FMDD FMHH12:MI AM') || ' Central.',
      'It is still open and waiting for your review.'), 500);

    IF v_player IS NOT NULL AND public.fn_ca_is_fixture_account(v_player) THEN
      -- A test account is recorded and never announced.
      INSERT INTO smarter_private.owner_attention_notices
        (alert_store, alert_key, route_key, outcome, title, body, recipients, notified_at)
      VALUES (r.alert_store, r.alert_key, r.route_key, 'fixture_player', v_title, v_body, 0, v_now)
      ON CONFLICT (alert_store, alert_key) DO NOTHING;
      v_fixture := v_fixture + 1;
      CONTINUE;
    END IF;

    IF v_room <= 0 THEN
      v_waiting := v_waiting || jsonb_build_object('alert_store', r.alert_store, 'alert_key', r.alert_key, 'route_key', r.route_key);
      v_waiting_count := v_waiting_count + 1;
      CONTINUE;
    END IF;

    BEGIN
      INSERT INTO smarter_private.owner_attention_notices
        (alert_store, alert_key, route_key, outcome, title, body, recipients, notified_at)
      VALUES (r.alert_store, r.alert_key, r.route_key, 'notified', v_title, v_body, 0, v_now)
      ON CONFLICT (alert_store, alert_key) DO NOTHING;
      IF FOUND THEN
        v_delivered := 0;
        FOREACH v_rec IN ARRAY v_recipients LOOP
          v_note := NULL;
          INSERT INTO public.notifications (user_id, type, title, message, link, data)
          VALUES (v_rec, 'system', v_title, v_body, c_link,
                  jsonb_build_object('source', 'owner-attention', 'route', r.route_key,
                                     'alert_store', r.alert_store, 'alert_key', r.alert_key,
                                     'alert_source', r.alert_source, 'player_id', v_player,
                                     'status', nullif(v_status, '')))
          RETURNING id INTO v_note;
          IF v_note IS NOT NULL THEN
            v_delivered := v_delivered + 1;
          END IF;
        END LOOP;
        IF v_delivered = 0 THEN
          -- The ledger row is undone with this block, so the next tick tries again.
          RAISE EXCEPTION 'the bell stored no notification for % %', r.alert_store, r.alert_key;
        END IF;
        UPDATE smarter_private.owner_attention_notices
           SET recipients = v_delivered
         WHERE alert_store = r.alert_store AND alert_key = r.alert_key;
        v_sent := v_sent + 1;
        v_room := v_room - 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed + 1;
      v_error := left(SQLSTATE || ': ' || SQLERRM, 300);
    END;
  END LOOP;

  -- Beyond the hourly cap: one notice covers everything still waiting.
  IF v_waiting_count > 0
     AND NOT EXISTS (SELECT 1 FROM smarter_private.owner_attention_notices n
                      WHERE n.outcome = 'digest' AND n.alert_store = 'digest'
                        AND n.notified_at > v_now - c_digest_every) THEN
    BEGIN
      v_title := 'Needs Your Review: ' || v_waiting_count::text
                 || CASE WHEN v_waiting_count = 1 THEN ' More Money Alert' ELSE ' More Money Alerts' END;
      v_body := v_waiting_count::text
                || CASE WHEN v_waiting_count = 1 THEN ' more open money alert needs your review.'
                        ELSE ' more open money alerts need your review.' END
                || ' Each one is a player who may be owed something or a payment that is not confirmed.';
      INSERT INTO smarter_private.owner_attention_notices
        (alert_store, alert_key, route_key, outcome, title, body, recipients, notified_at)
      VALUES ('digest', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), NULL, 'digest', v_title, v_body, 0, v_now);
      FOR w IN SELECT x->>'alert_store' AS alert_store, x->>'alert_key' AS alert_key, x->>'route_key' AS route_key
                 FROM jsonb_array_elements(v_waiting) AS x
      LOOP
        INSERT INTO smarter_private.owner_attention_notices
          (alert_store, alert_key, route_key, outcome, title, body, recipients, notified_at)
        VALUES (w.alert_store, w.alert_key, w.route_key, 'digest', v_title, v_body, 0, v_now)
        ON CONFLICT (alert_store, alert_key) DO NOTHING;
      END LOOP;
      v_delivered := 0;
      FOREACH v_rec IN ARRAY v_recipients LOOP
        v_note := NULL;
        INSERT INTO public.notifications (user_id, type, title, message, link, data)
        VALUES (v_rec, 'system', v_title, v_body, c_link,
                jsonb_build_object('source', 'owner-attention', 'route', 'digest', 'covered', v_waiting_count))
        RETURNING id INTO v_note;
        IF v_note IS NOT NULL THEN
          v_delivered := v_delivered + 1;
        END IF;
      END LOOP;
      IF v_delivered = 0 THEN
        RAISE EXCEPTION 'the bell stored no notification for the owner attention digest';
      END IF;
      v_digest := 1;
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed + 1;
      v_error := left(SQLSTATE || ': ' || SQLERRM, 300);
    END;
  END IF;

  RETURN jsonb_build_object('sent', v_sent, 'digest', v_digest, 'waiting', v_waiting_count,
                            'fixture_player', v_fixture, 'failed', v_failed)
         || CASE WHEN v_error IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('reason', v_error) END;
END
$function$;
COMMENT ON FUNCTION smarter_private.reliability_owner_attention_notices(timestamptz) IS
  'Owner attention notices (20261222171337): one bell notification per open critical money alert the owner must review (a player left unpaid, a payment unconfirmed), after its hold, at most three an hour, never twice for one alert and never when an alert closes. Reads alerts, writes notifications, moves no money.';
REVOKE ALL ON FUNCTION smarter_private.reliability_owner_attention_notices(timestamptz) FROM PUBLIC, anon, authenticated;

-- THE OUTBOX: unchanged except that, after the daily money summary, it asks
-- for the owner attention notices. A failure there is reported in the tick
-- result and never undoes or blocks the summary.
CREATE OR REPLACE FUNCTION smarter_private.reliability_deliver_notifications(p_limit integer DEFAULT 10, p_only_id bigint DEFAULT NULL::bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  s smarter_private.reliability_settings;
  v_suppressed integer := 0;
  v_summary jsonb := jsonb_build_object('sent', 0, 'reason', 'single-row call');
  v_attention jsonb := jsonb_build_object('sent', 0, 'reason', 'single-row call');
BEGIN
  IF COALESCE(auth.role(), '') NOT IN ('', 'service_role') THEN
    RAISE EXCEPTION 'smarter_private.reliability_deliver_notifications is service-only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO s FROM smarter_private.reliability_settings WHERE id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('skipped', 'busy');
  END IF;
  -- THE OWNER HEARS ONLY MONEY (20261210073140).
  UPDATE smarter_private.reliability_notifications n
     SET state = 'suppressed_observe',
         last_error = 'owner_hears_only_money: recorded for agents, not messaged (20261210073140)'
   WHERE n.state IN ('queued', 'rate_limited')
     AND (p_only_id IS NULL OR n.id = p_only_id)
     AND NOT (n.kind = 'escalation' AND n.incident_id IS NOT NULL
              AND smarter_private.reliability_owner_hears(n.incident_id));
  GET DIAGNOSTICS v_suppressed = ROW_COUNT;
  -- A money escalation is never held by an hourly cap any more.
  UPDATE smarter_private.reliability_notifications n
     SET state = 'queued', last_error = NULL
   WHERE n.state = 'rate_limited' AND (p_only_id IS NULL OR n.id = p_only_id);
  IF p_only_id IS NULL THEN
    v_summary := smarter_private.reliability_owner_money_summary(NULL);
    -- A PAYING PLAYER LEFT UNPAID REACHES THE OWNER'S BELL (20261222171337).
    BEGIN
      v_attention := smarter_private.reliability_owner_attention_notices(NULL);
    EXCEPTION WHEN OTHERS THEN
      v_attention := jsonb_build_object('sent', 0, 'failed', 1, 'reason', left(SQLSTATE || ': ' || SQLERRM, 300));
    END;
  END IF;
  RETURN jsonb_build_object('sent', coalesce((v_summary->>'sent')::integer, 0),
                            'rate_limited', 0,
                            'failed', coalesce((v_summary->>'failed')::integer, 0)
                                      + coalesce((v_attention->>'failed')::integer, 0),
                            'suppressed', v_suppressed,
                            'owner_hears_only_money', true,
                            'summary', v_summary,
                            'owner_attention', v_attention);
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.reliability_deliver_notifications(integer, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.reliability_deliver_notifications(integer, bigint) TO service_role;

-- PROBES. Each runs inside a subtransaction that is always undone.

-- @probe-for: smarter_private.reliability_owner_attention_notices
-- A made-up unpaid paid-signup alert, older than its hold, is announced once:
-- one ledger row, one bell row per recipient, and a second call adds nothing.
-- An alert younger than its hold is not announced. Where no owner recipient
-- exists (an empty rehearsal copy) the function says so and writes nothing.
DO $probe$
DECLARE
  v_old uuid;
  v_young uuid;
  v_out jsonb;
  v_recipients integer;
  v_ids uuid[];
  v_bell integer;
BEGIN
  INSERT INTO public.financial_alerts (severity, source, message, context, created_at)
  VALUES ('critical', 'vip_signup_promo_chips', 'Probe: a paid signup did not receive its 25 promo chips',
          jsonb_build_object('user_id', '00000000-0000-4000-8000-0000000a77e0',
                             'result', jsonb_build_object('status', 'chip_dumping_disqualified', 'success', false)),
          clock_timestamp() - interval '13 days')
  RETURNING id INTO v_old;
  INSERT INTO public.financial_alerts (severity, source, message, context, created_at)
  VALUES ('critical', 'vip_signup_promo_chips', 'Probe: a paid signup that is still inside its hold',
          jsonb_build_object('user_id', '00000000-0000-4000-8000-0000000a77e1'),
          clock_timestamp())
  RETURNING id INTO v_young;
  SELECT count(DISTINCT x.user_id)::integer, array_agg(DISTINCT x.user_id) INTO v_recipients, v_ids
    FROM public.ca_incident_recipients x
   WHERE x.scope = 'platform' AND x.active AND x.senior AND x.user_id IS NOT NULL;

  v_out := smarter_private.reliability_owner_attention_notices(NULL);
  IF v_out->>'reason' = 'no owner recipient is configured' THEN
    IF EXISTS (SELECT 1 FROM smarter_private.owner_attention_notices) THEN
      RAISE EXCEPTION 'owner-attention probe: a notice was recorded with no owner to tell (%)', v_out;
    END IF;
  ELSE
    IF coalesce((v_out->>'failed')::integer, -1) <> 0 THEN
      RAISE EXCEPTION 'owner-attention probe: the delivery failed (%)', v_out;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM smarter_private.owner_attention_notices n
                    WHERE n.alert_store = 'financial_alerts' AND n.alert_key = v_old::text
                      AND n.outcome = 'notified' AND n.recipients >= 1
                      AND n.body LIKE '%Reason: held by the chip-dumping rule.%') THEN
      RAISE EXCEPTION 'owner-attention probe: the unpaid paid signup was not announced (%)', v_out;
    END IF;
    IF EXISTS (SELECT 1 FROM smarter_private.owner_attention_notices n WHERE n.alert_key = v_young::text) THEN
      RAISE EXCEPTION 'owner-attention probe: an alert inside its hold was announced';
    END IF;
    SELECT count(*)::integer INTO v_bell FROM public.notifications n
     WHERE n.user_id = ANY (v_ids) AND n.created_at > clock_timestamp() - interval '10 minutes'
       AND n.data->>'source' = 'owner-attention' AND n.data->>'alert_key' = v_old::text
       AND n.title = 'Needs Your Review: 25 Promo Chips Not Paid After A Paid Signup';
    IF v_recipients > 0 AND v_bell <> v_recipients THEN
      RAISE EXCEPTION 'owner-attention probe: % bell rows for % recipients', v_bell, v_recipients;
    END IF;
    v_out := smarter_private.reliability_owner_attention_notices(NULL);
    IF (SELECT count(*) FROM public.notifications n
         WHERE n.user_id = ANY (v_ids) AND n.created_at > clock_timestamp() - interval '10 minutes'
           AND n.data->>'source' = 'owner-attention' AND n.data->>'alert_key' = v_old::text) <> v_bell THEN
      RAISE EXCEPTION 'owner-attention probe: the same alert was announced twice (%)', v_out;
    END IF;
    -- A closed alert is never announced, and nothing is sent when it closes.
    UPDATE public.financial_alerts SET resolved = true, resolved_at = clock_timestamp(), resolution = 'probe' WHERE id = v_young;
    v_out := smarter_private.reliability_owner_attention_notices(clock_timestamp() + interval '1 hour');
    IF EXISTS (SELECT 1 FROM smarter_private.owner_attention_notices n WHERE n.alert_key = v_young::text) THEN
      RAISE EXCEPTION 'owner-attention probe: a closed alert was announced (%)', v_out;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.reliability_deliver_notifications
-- The whole-outbox call reports the owner attention step (or is busy behind
-- the running tick); a single-row call never runs it.
DO $probe$
DECLARE
  v_out jsonb;
BEGIN
  v_out := smarter_private.reliability_deliver_notifications(1, -1);
  IF NOT (v_out ? 'skipped') AND v_out->'owner_attention'->>'reason' IS DISTINCT FROM 'single-row call' THEN
    RAISE EXCEPTION 'owner-attention probe: a single-row outbox call ran the owner attention step (%)', v_out;
  END IF;
  v_out := smarter_private.reliability_deliver_notifications(10, NULL);
  IF NOT (v_out ? 'skipped') THEN
    IF NOT (v_out ? 'owner_attention') OR coalesce((v_out->'owner_attention'->>'failed')::integer, 0) <> 0 THEN
      RAISE EXCEPTION 'owner-attention probe: the outbox did not run the owner attention step cleanly (%)', v_out;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
