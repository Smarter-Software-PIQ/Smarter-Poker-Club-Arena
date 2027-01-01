-- 20270101040854_a_club_owner_can_be_alerted_when_a_member_needs_attention.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Player Management tags a member card "Stuck" or "At Cashier, Empty Wallet"
-- (src/lib/rosterAttention.ts). The tags exist only while the owner has the
-- page open. Dan, 2026-12-31, asked for alerts "on moments that matter" that
-- reach him when he is not on the page. This is that delivery, and it is OFF
-- for every club until its owner turns it on.
--
-- THE TWO ALERTS, each read from rows, each the page's own rule:
--
--   stuck          A member of the club holds a live cash seat stamped with the
--                  club, with an open cash session, and
--                  (stack - session baseline) / big blind <= -threshold.
--                  The threshold is the owner's, in big blinds, 100 unless he
--                  changes it (the page's Stuck tag is 100). One alert per
--                  member per cash session.
--   cashier_empty  A member of the club is online, their last page report
--                  (under five minutes old) is Cashier or Wallet, their club
--                  wallet is 0.00 and they hold no live seat in the club. One
--                  alert per visit: a new one only after the condition has not
--                  been seen for thirty minutes. Never sent by a club that
--                  turned "Show Where Members Are" off.
--
-- A big-winner alert is not built: the owner was not shown one on the page.
-- It is the same row read with the sign turned, if he asks for it.
--
-- WHO IS TOLD, AND ABOUT WHOM. Only the club's owner of record, the one viewer
-- public.ca_club_roster_live shows the whole club to. Never about the owner's
-- own account. Never about a closed account, a reserved certification identity
-- or an unlisted player: the live roster's audience rule, not a looser one.
-- A horse is alerted about exactly as a person is (CLAUDE.md 10.5): there is no
-- horse filter. A horse has no browser, so its page is the one the live roster
-- already supplies for it (the same list and the same ten-minute bucket).
--
-- HOW IT IS DELIVERED. One row through public.fn_raise_notification with the
-- type member_attention: the bell, and the phone through the existing bridge
-- (trg_mirror_notification_to_push_outbox). 20270101040852 gives the type its
-- own bell switch, so an owner who turned Member Attention Alerts off receives
-- nothing (the row is stored already read and never queued for the phone).
-- No second delivery system.
--
-- WHAT RUNS ON A CLOCK. ca-club-attention-alerts calls
-- public.fn_ca_club_attention_alerts_tick() on nineteen minutes of each hour
-- (never more than eight minutes apart, usually two). Not every minute: the
-- scheduled-work roster already runs 25 jobs on half the minutes of the hour
-- and its ceiling is 25 (tests/todo12-ops-perf-cron-storage-20261229), so this
-- job takes only minutes whose peak was 23 or lower. With no club switched on
-- (the state this file installs) a run is one EXISTS on a partial index of an
-- empty table. For a club that is on it reads that club's live seats
-- (idx_table_seats_club_active), the open session of the cash seats among
-- them, and the club's members whose wallet is zero
-- (club_members_cashier_tree_idx). It never calls ca_club_roster_live and
-- never reads a whole club's profiles. Measured on production 2026-12-31
-- (read only): the busiest club holds 352 live seats, 76 of them cash; 537
-- active members platform-wide hold a zero wallet. That is about 5,000 buffer
-- reads a run for the busiest club, against 95,000 to 350,000 for one
-- whole-roster read. At most ten alerts a club a run; the rest wait for the
-- next.
--
-- TURNING IT ON DOES NOT REPLAY THE PAST. The setter marks every condition
-- that is already true as seen, with no alert, so the first alert is about
-- something that happened after the switch.
--
-- Nothing the poker engine reads or writes is altered: clubs, club_members,
-- profiles, tables, table_seats, cash_player_session, lightning_pool_session
-- and ca_presence_location are read only; public.notifications receives rows
-- through its existing door. No trigger, no foreign key, no lock on a live
-- table. One transaction.
--
-- @replaces-md5: public.fn_ca_club_attention_alerts(uuid)=none
-- @replaces-md5: public.fn_ca_set_club_attention_alerts(uuid,boolean,numeric)=none
-- @replaces-md5: public.fn_ca_club_attention_evaluate(uuid,boolean)=none
-- @replaces-md5: public.fn_ca_club_attention_alerts_tick()=none
-- @live-proof: (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('fn_ca_club_attention_alerts', 'fn_ca_set_club_attention_alerts', 'fn_ca_club_attention_evaluate', 'fn_ca_club_attention_alerts_tick')) = 4
-- @live-proof: EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-club-attention-alerts' AND active)
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_ca_club_attention_alerts_tick()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_club_attention_evaluate(uuid,boolean)', 'EXECUTE')
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.ca_club_attention_alert_settings WHERE enabled)

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.ca_club_attention_alert_settings (
  club_id uuid PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  -- Big blinds down in one cash session. The page's Stuck tag is 100.
  stuck_threshold numeric NOT NULL DEFAULT 100
    CONSTRAINT ca_club_attention_alert_settings_threshold_range
    CHECK (stuck_threshold >= 20 AND stuck_threshold <= 2000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

-- The tick's fast path: is any club on at all.
CREATE INDEX IF NOT EXISTS ca_club_attention_alert_settings_enabled_idx
  ON public.ca_club_attention_alert_settings (club_id) WHERE enabled;

ALTER TABLE public.ca_club_attention_alert_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_club_attention_alert_settings FROM PUBLIC, anon, authenticated, service_role;

-- One row per club, member and kind: the last episode that was alerted (or
-- marked seen when the switch was turned on). It cannot grow past members
-- times two, so nothing prunes it.
CREATE TABLE IF NOT EXISTS public.ca_club_attention_alerts_sent (
  club_id uuid NOT NULL,
  member_id uuid NOT NULL,
  kind text NOT NULL
    CONSTRAINT ca_club_attention_alerts_sent_kind CHECK (kind IN ('stuck', 'cashier_empty')),
  episode_key text NOT NULL,
  -- NULL when the episode was marked seen without an alert.
  alerted_at timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, member_id, kind)
);

ALTER TABLE public.ca_club_attention_alerts_sent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_club_attention_alerts_sent FROM PUBLIC, anon, authenticated, service_role;

-- The owner's reader: what the Club Settings control shows.
CREATE OR REPLACE FUNCTION public.fn_ca_club_attention_alerts(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_row public.ca_club_attention_alert_settings%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_request');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = v_actor
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_owner');
  END IF;
  SELECT * INTO v_row FROM public.ca_club_attention_alert_settings s WHERE s.club_id = p_club_id;
  RETURN jsonb_build_object(
    'ok', true,
    'enabled', coalesce(v_row.enabled, false),
    'stuck_threshold', coalesce(v_row.stuck_threshold, 100));
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_club_attention_alerts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_club_attention_alerts(uuid) TO authenticated;

-- One club, read narrowly. p_notify false marks what is true now as seen and
-- sends nothing. Returns how many alerts it sent. Private: the tick and the
-- setter are its only callers.
CREATE OR REPLACE FUNCTION public.fn_ca_club_attention_evaluate(p_club_id uuid, p_notify boolean)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_cap CONSTANT integer := 10;
  v_notify boolean := coalesce(p_notify, false);
  v_enabled boolean;
  v_threshold numeric;
  v_owner uuid;
  v_club_name text;
  v_link text;
  v_sent integer := 0;
  v_rows integer;
  v_fresh boolean;
  r record;
BEGIN
  SELECT s.enabled, s.stuck_threshold INTO v_enabled, v_threshold
    FROM public.ca_club_attention_alert_settings s WHERE s.club_id = p_club_id;
  IF NOT coalesce(v_enabled, false) THEN RETURN 0; END IF;
  SELECT c.owner_id, c.name INTO v_owner, v_club_name
    FROM public.clubs c WHERE c.id = p_club_id AND c.retired_at IS NULL;
  IF v_owner IS NULL THEN RETURN 0; END IF;
  v_link := '/hub/club-arena/clubs/' || p_club_id::text || '/members';

  -- STUCK. The page's rule (rosterAttention.seatIsStuck) with the owner's
  -- threshold: a live cash seat stamped with this club, its open session found
  -- the way ca_club_roster_live finds it, down at least the threshold.
  FOR r IN
    SELECT ts.user_id AS member_id,
           ts.table_id,
           coalesce(nullif(btrim(t.name), ''), 'Live Table') AS table_name,
           sess.id AS session_id,
           round(sess.baseline - ts.stack, 2) AS down
      FROM public.table_seats ts
      JOIN public.tables t ON t.id = ts.table_id
      JOIN public.club_members m
        ON m.club_id = p_club_id
       AND m.user_id = ts.user_id
       AND coalesce(m.status, 'approved') IN ('active', 'approved')
      JOIN LATERAL (
             SELECT s.id, s.baseline
               FROM public.cash_player_session s
              WHERE s.player_id = ts.user_id
                AND s.closed_at IS NULL
                AND (s.table_id = ts.table_id
                     OR (s.scope_type = 'table' AND s.scope_id = ts.table_id)
                     OR s.id = (SELECT ps.cash_player_session_id
                                  FROM public.lightning_pool_session ps
                                 WHERE ps.anchor_seat_id = ts.id
                                   AND ps.exited_at IS NULL
                                   AND ps.player_id = ts.user_id))
              ORDER BY (s.id = (SELECT ps.cash_player_session_id
                                  FROM public.lightning_pool_session ps
                                 WHERE ps.anchor_seat_id = ts.id
                                   AND ps.exited_at IS NULL
                                   AND ps.player_id = ts.user_id)) DESC NULLS LAST,
                       s.opened_at DESC
              LIMIT 1
           ) sess ON true
     WHERE ts.left_at IS NULL
       AND ts.user_id IS NOT NULL
       AND ts.club_id = p_club_id
       AND ts.user_id <> v_owner
       AND t.tournament_id IS NULL
       AND t.status IN ('waiting', 'running')
       AND coalesce(t.is_deleted, false) = false
       AND t.big_blind > 0
       AND ts.stack IS NOT NULL
       AND sess.baseline IS NOT NULL
       AND (ts.stack - sess.baseline) / t.big_blind <= -v_threshold
       AND NOT EXISTS (
             SELECT 1 FROM public.ca_club_attention_alerts_sent a
              WHERE a.club_id = p_club_id AND a.member_id = ts.user_id
                AND a.kind = 'stuck' AND a.episode_key = sess.id::text)
     ORDER BY (sess.baseline - ts.stack) / t.big_blind DESC, ts.user_id
  LOOP
    IF v_notify THEN
      EXIT WHEN v_sent >= c_cap;
      -- The live roster's audience rule, asked only about a member who would
      -- otherwise be named.
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.profiles pr
                             WHERE pr.id = r.member_id AND pr.status = 'deleted')
                 OR public.ca_is_reserved_certification_identity(r.member_id)
                 OR NOT public.fn_ca_listed_player(r.member_id);
    END IF;
    INSERT INTO public.ca_club_attention_alerts_sent AS a
      (club_id, member_id, kind, episode_key, alerted_at, last_seen_at)
    VALUES
      (p_club_id, r.member_id, 'stuck', r.session_id::text,
       CASE WHEN v_notify THEN now() END, now())
    ON CONFLICT (club_id, member_id, kind) DO UPDATE
       SET episode_key = excluded.episode_key,
           alerted_at = excluded.alerted_at,
           last_seen_at = excluded.last_seen_at
     WHERE a.episode_key IS DISTINCT FROM excluded.episode_key;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_notify AND v_rows = 1 THEN
      PERFORM public.fn_raise_notification(
        v_owner,
        'member_attention',
        'Member Stuck',
        public.fn_notify_display_name(r.member_id) || ' Is Down '
          || to_char(r.down, 'FM999,999,999,990.00') || ' At ' || r.table_name,
        v_link,
        -- The row names the club and no table: the shared delivery rule
        -- (20270101041530) then judges it by the club, whose owner of record is
        -- this recipient by construction. A table id would make it judge by the
        -- table's union instead.
        jsonb_build_object('kind', 'stuck', 'club_id', p_club_id, 'club_name', v_club_name,
                           'member_id', r.member_id, 'table_name', r.table_name, 'down', r.down));
      v_sent := v_sent + 1;
    END IF;
  END LOOP;

  -- AT THE CASHIER WITH AN EMPTY WALLET. The page's rule
  -- (rosterAttention.atCashierWithEmptyWallet, and no live seat). A club that
  -- turned member locations off is never told where a member is.
  IF public.fn_ca_club_show_locations(p_club_id) THEN
    FOR r IN
      SELECT m.user_id AS member_id
        FROM public.club_members m
        JOIN public.profiles pr ON pr.id = m.user_id
        LEFT JOIN public.ca_presence_location l ON l.user_id = m.user_id
       WHERE m.club_id = p_club_id
         AND coalesce(m.status, 'approved') IN ('active', 'approved')
         AND m.chip_balance IS NOT NULL
         AND round(m.chip_balance * 100) = 0
         AND m.user_id <> v_owner
         AND pr.status IS DISTINCT FROM 'deleted'
         AND coalesce(pr.is_online, false)
         AND pr.last_seen > now() - interval '5 minutes'
         -- A horse has no browser: its page is the one ca_club_roster_live
         -- supplies for it (same list, same ten-minute bucket), so the alert
         -- and the card agree. This is the horse's input device, not a filter.
         AND CASE WHEN coalesce(pr.is_horse, false)
                  THEN (ARRAY['Lobby', 'Tournament Lobby', 'Cashier', 'Leaderboard',
                              'Promotions', 'Rewards', 'Stats', 'Hand History'])[
                         1 + abs(hashtext(pr.id::text || floor(extract(epoch FROM now()) / 600)::text)::bigint) % 8]
                       IN ('Cashier', 'Wallet')
                  ELSE coalesce(l.reported_at > now() - interval '5 minutes'
                                AND l.page IN ('Cashier', 'Wallet'), false)
             END
         AND NOT EXISTS (
               SELECT 1 FROM public.table_seats ts
                WHERE ts.user_id = m.user_id AND ts.left_at IS NULL AND ts.club_id = p_club_id)
       ORDER BY m.user_id
    LOOP
      IF v_notify THEN
        EXIT WHEN v_sent >= c_cap;
        CONTINUE WHEN public.ca_is_reserved_certification_identity(r.member_id)
                   OR NOT public.fn_ca_listed_player(r.member_id);
      END IF;
      v_fresh := NULL;
      INSERT INTO public.ca_club_attention_alerts_sent AS a
        (club_id, member_id, kind, episode_key, alerted_at, last_seen_at)
      VALUES
        (p_club_id, r.member_id, 'cashier_empty', 'visit',
         CASE WHEN v_notify THEN now() END, now())
      ON CONFLICT (club_id, member_id, kind) DO UPDATE
         SET last_seen_at = excluded.last_seen_at,
             alerted_at = CASE WHEN v_notify AND a.last_seen_at < now() - interval '30 minutes'
                               THEN now() ELSE a.alerted_at END
       -- A visit still under way is touched every four minutes, not every tick.
       WHERE a.last_seen_at < now() - interval '4 minutes'
      RETURNING (a.alerted_at = now()) INTO v_fresh;
      IF v_notify AND coalesce(v_fresh, false) THEN
        PERFORM public.fn_raise_notification(
          v_owner,
          'member_attention',
          'Member At Cashier',
          public.fn_notify_display_name(r.member_id) || ' Is At The Cashier With An Empty Wallet',
          v_link,
          jsonb_build_object('kind', 'cashier_empty', 'club_id', p_club_id,
                             'club_name', v_club_name, 'member_id', r.member_id));
        v_sent := v_sent + 1;
      END IF;
    END LOOP;
  END IF;

  RETURN v_sent;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_club_attention_evaluate(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- The owner's switch and threshold. Only the club's owner of record.
CREATE OR REPLACE FUNCTION public.fn_ca_set_club_attention_alerts(
  p_club_id uuid,
  p_enabled boolean,
  p_threshold numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_threshold numeric;
BEGIN
  IF v_actor IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_club_id IS NULL OR p_enabled IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_request');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = v_actor
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_owner');
  END IF;
  v_threshold := coalesce(
    p_threshold,
    (SELECT s.stuck_threshold FROM public.ca_club_attention_alert_settings s WHERE s.club_id = p_club_id),
    100);
  IF v_threshold < 20 OR v_threshold > 2000 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_threshold');
  END IF;
  INSERT INTO public.ca_club_attention_alert_settings AS s
    (club_id, enabled, stuck_threshold, updated_at, updated_by)
  VALUES (p_club_id, p_enabled, v_threshold, now(), v_actor)
  ON CONFLICT (club_id) DO UPDATE
     SET enabled = excluded.enabled,
         stuck_threshold = excluded.stuck_threshold,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by;
  -- What is already true is marked seen, unsent: the first alert is about
  -- something that happens after this save.
  IF p_enabled THEN
    PERFORM public.fn_ca_club_attention_evaluate(p_club_id, false);
  END IF;
  RETURN jsonb_build_object('ok', true, 'enabled', p_enabled, 'stuck_threshold', v_threshold);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_set_club_attention_alerts(uuid, boolean, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_set_club_attention_alerts(uuid, boolean, numeric) TO authenticated;

-- The scheduled work. With no club switched on it is one EXISTS and returns.
CREATE OR REPLACE FUNCTION public.fn_ca_club_attention_alerts_tick()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_clubs integer := 0;
  v_sent integer := 0;
  c record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ca_club_attention_alert_settings s WHERE s.enabled) THEN
    RETURN jsonb_build_object('clubs', 0, 'sent', 0);
  END IF;
  FOR c IN
    SELECT s.club_id FROM public.ca_club_attention_alert_settings s WHERE s.enabled ORDER BY s.club_id
  LOOP
    v_clubs := v_clubs + 1;
    v_sent := v_sent + public.fn_ca_club_attention_evaluate(c.club_id, true);
  END LOOP;
  RETURN jsonb_build_object('clubs', v_clubs, 'sent', v_sent);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_club_attention_alerts_tick() FROM PUBLIC, anon, authenticated, service_role;

-- periodic-work: the clock is the product: the owner asked to be told within minutes that a member is stuck or at the cashier with nothing (owner order 2026-12-31). It reads state and sends a notice; it repairs, pays and backfills nothing, and it does nothing at all until an owner switches it on.
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'ca-club-attention-alerts',
      '1,2,3,5,10,13,21,29,31,33,35,43,45,50,51,53,55,57,59 * * * *',
      $job$SET statement_timeout = '20s'; SET lock_timeout = '1s'; SELECT public.fn_ca_club_attention_alerts_tick();$job$
    );
  END IF;
END
$cron$;

-- Off by default sends nothing; only the owner of record may read or change
-- the switch; turning it on replays nothing. One small club, rolled back.
-- @probe-for: public.fn_ca_set_club_attention_alerts
-- @probe-for: public.fn_ca_club_attention_alerts
-- @probe-for: public.fn_ca_club_attention_evaluate
-- @probe-for: public.fn_ca_club_attention_alerts_tick
DO $probe$
DECLARE
  v_club uuid;
  v_owner uuid;
  v_before bigint;
  v_answer jsonb;
BEGIN
  IF (public.fn_ca_club_attention_alerts_tick() ->> 'clubs')::integer <> 0 THEN
    RAISE EXCEPTION 'a club was on before any owner turned it on';
  END IF;
  IF public.fn_ca_club_attention_evaluate(gen_random_uuid(), true) <> 0 THEN
    RAISE EXCEPTION 'a club with no setting sent an alert';
  END IF;
  IF (public.fn_ca_set_club_attention_alerts(gen_random_uuid(), true, 100) ->> 'reason') <> 'not_signed_in' THEN
    RAISE EXCEPTION 'a signed-out caller was not refused';
  END IF;
  -- The club with the fewest members: the body runs in full and the install
  -- never reads a large club to prove it (CLAUDE.md section 2).
  SELECT c.id, c.owner_id INTO v_club, v_owner
    FROM public.clubs c
   WHERE c.owner_id IS NOT NULL AND c.retired_at IS NULL
   ORDER BY c.member_count NULLS FIRST, c.id
   LIMIT 1;
  IF v_owner IS NOT NULL THEN
    SELECT count(*) INTO v_before FROM public.notifications n
     WHERE n.user_id = v_owner AND n.type = 'member_attention';
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    v_answer := public.fn_ca_club_attention_alerts(v_club);
    IF (v_answer ->> 'enabled')::boolean IS NOT FALSE OR (v_answer ->> 'stuck_threshold')::numeric <> 100 THEN
      RAISE EXCEPTION 'the default is not off at 100: %', v_answer;
    END IF;
    IF (public.fn_ca_set_club_attention_alerts(gen_random_uuid(), true, 100) ->> 'reason') <> 'not_owner'
       OR (public.fn_ca_club_attention_alerts(gen_random_uuid()) ->> 'reason') <> 'not_owner' THEN
      RAISE EXCEPTION 'a club that is not the caller''s was not refused';
    END IF;
    IF (public.fn_ca_set_club_attention_alerts(v_club, true, 5) ->> 'reason') <> 'bad_threshold' THEN
      RAISE EXCEPTION 'a threshold under 20 big blinds was accepted';
    END IF;
    IF (public.fn_ca_set_club_attention_alerts(v_club, true, 200) ->> 'ok')::boolean IS NOT TRUE THEN
      RAISE EXCEPTION 'the owner was refused';
    END IF;
    -- A statement of its own: a STABLE reader sees the row the last one wrote.
    v_answer := public.fn_ca_club_attention_alerts(v_club);
    IF (v_answer ->> 'enabled')::boolean IS NOT TRUE OR (v_answer ->> 'stuck_threshold')::numeric <> 200 THEN
      RAISE EXCEPTION 'the owner''s save was not read back: %', v_answer;
    END IF;
    -- Everything true at the save was marked seen, so the next tick is silent.
    IF (public.fn_ca_club_attention_alerts_tick() ->> 'clubs')::integer <> 1 THEN
      RAISE EXCEPTION 'the tick did not evaluate the one club that is on';
    END IF;
    IF (SELECT count(*) FROM public.notifications n
         WHERE n.user_id = v_owner AND n.type = 'member_attention') <> v_before THEN
      RAISE EXCEPTION 'turning alerts on replayed what was already true';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
