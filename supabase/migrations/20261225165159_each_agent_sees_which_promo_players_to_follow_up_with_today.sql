-- Agents had no list of which of their promo players to talk to. The owner had
-- counts and an expiring list for the whole club, and automatic messages went
-- out, but nobody could see who was worth a personal word today.
--
-- fn_ca_promo_follow_up_list answers for ONE agent's direct players: promo that
-- expires within 7 days, a next unlock that is close, out of chips, very low,
-- and promo chips given in the last 2 days that were never played. An agent
-- reads their own, a super agent above them may read it, and so may the club's
-- owner, co-owners and admins. Nothing is ever sent to a player from here.
--
-- Who is never listed: Horses, test accounts, marketing or everything turned
-- off, self-excluded, cooling off, any deposit or loss limit, a player who
-- blocked or muted the agent, and one the agent already messaged today.
--
-- Cost: the wallet's own summary takes about 29 ms a player (5.4 s for the
-- owner's 186), so it is asked only about players whose stored fee state says
-- they may be close, at most 25, once each. Measured on production 2026-12-25
-- for the owner's 335 players: 0.39 s.
--
-- The notice rides the promo job already running every 15 minutes: one a day to
-- each owner or agent with somebody on the list, 10 AM to 10 PM Chicago, on a
-- claimed row. No new cron. It moves no chips and writes no money table.
-- LOCKS: ca_promo_rule_notices alone, for its list of allowed kinds.
--
-- @replaces-md5: public.fn_ca_promo_expire_principal(integer)=3a5b7e681da3f22030b9692a68ed79da
-- @live-proof: to_regprocedure('public.fn_ca_promo_follow_up_list(uuid,uuid)') IS NOT NULL AND position('fn_ca_promo_send_follow_up_notices' in (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.fn_ca_promo_expire_principal(integer)'))) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.ca_promo_rule_notices DROP CONSTRAINT IF EXISTS ca_promo_rule_notices_kind_check;
ALTER TABLE public.ca_promo_rule_notices ADD CONSTRAINT ca_promo_rule_notices_kind_check
  CHECK (kind IN ('idle_7d', 'idle_48h', 'can_cash_out', 'payout_due', 'weekly_report', 'follow_up')) NOT VALID;
ALTER TABLE public.ca_promo_rule_notices VALIDATE CONSTRAINT ca_promo_rule_notices_kind_check;

-- The list itself. It checks nobody's right to read it: only the two functions
-- below may call it.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_follow_up_rows(p_club_id uuid, p_agent_id uuid, p_senders uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_today timestamptz := date_trunc('day', v_now AT TIME ZONE 'America/Chicago') AT TIME ZONE 'America/Chicago';
  v_rows jsonb;
  v_total integer;
  v_sent jsonb;
BEGIN
  WITH member AS MATERIALIZED (
    SELECT m.user_id, COALESCE(m.chip_balance, 0) AS wallet
      FROM public.club_members m
      JOIN public.clubs c ON c.id = m.club_id
      JOIN public.profiles p ON p.id = m.user_id AND p.is_horse IS NOT TRUE AND p.status IS DISTINCT FROM 'deleted'
     WHERE m.club_id = p_club_id
       -- A player with no agent belongs to the owner.
       AND COALESCE(m.agent_id, c.owner_id) = p_agent_id
       AND m.role = 'player' AND COALESCE(m.is_active, true)
       AND COALESCE(m.status, 'active') IN ('active', 'approved')
       AND COALESCE(m.membership_lifecycle_status::text, 'active') = 'active'
       AND m.user_id <> p_agent_id AND m.user_id <> ALL (p_senders)
  ), promo AS MATERIALIZED (
    SELECT b.user_id, b.wallet,
           COALESCE(sum(g.remaining) FILTER (WHERE g.closed_at IS NULL), 0) AS held,
           min(g.granted_at) FILTER (WHERE g.granted_at > v_now - interval '2 days') AS new_at,
           sum(g.amount) FILTER (WHERE g.granted_at > v_now - interval '2 days') AS new_chips,
           min(g.expires_at) FILTER (WHERE g.closed_at IS NULL AND g.remaining > 0
             AND g.expires_at > v_now AND g.expires_at <= v_now + interval '7 days') AS ends_at,
           sum(g.remaining) FILTER (WHERE g.closed_at IS NULL AND g.remaining > 0
             AND g.expires_at > v_now AND g.expires_at <= v_now + interval '7 days') AS ends_chips
      FROM member b
      JOIN public.ca_promo_play_through_grants g ON g.club_id = p_club_id AND g.user_id = b.user_id
     GROUP BY b.user_id, b.wallet
  ), played AS MATERIALIZED (
    SELECT p.*, spent.to_type AS last_spent_on,
           GREATEST(bought.at, seat.at, event.at) AS played_at,
           EXISTS (SELECT 1 FROM public.tournament_players t JOIN public.tournaments e ON e.id = t.tournament_id
                    WHERE t.user_id = p.user_id AND t.status IN ('registered', 'playing')
                      AND upper(e.status::text) NOT IN ('COMPLETED', 'CANCELLED')) AS in_event
      FROM promo p
      LEFT JOIN LATERAL (SELECT l.to_type FROM public.chip_ledger l
         WHERE l.club_id = p_club_id AND l.from_entity_id = p.user_id AND l.from_type = 'player_wallet'
           AND COALESCE(l.status, 'posted') = 'posted'
         ORDER BY l.created_at DESC LIMIT 1) spent ON true
      LEFT JOIN LATERAL (SELECT l.created_at AS at FROM public.chip_ledger l
         WHERE l.club_id = p_club_id AND l.from_entity_id = p.user_id AND l.from_type = 'player_wallet'
           AND l.to_type IN ('table_stack', 'prize_liability') AND COALESCE(l.status, 'posted') = 'posted'
         ORDER BY l.created_at DESC LIMIT 1) bought ON true
      LEFT JOIN LATERAL (SELECT max(t.left_at) AS at FROM public.table_seats t
         WHERE t.user_id = p.user_id AND t.club_id = p_club_id) seat ON true
      LEFT JOIN LATERAL (SELECT max(t.eliminated_at) AS at FROM public.tournament_players t
         WHERE t.user_id = p.user_id AND t.club_id = p_club_id) event ON true
     -- Somebody at a table now needs no message.
     WHERE NOT EXISTS (SELECT 1 FROM public.table_seats t WHERE t.user_id = p.user_id AND t.left_at IS NULL)
  ), guess AS MATERIALIZED (
    -- Who may be close, from the stored fee state. It only chooses whom to ask
    -- about; every figure shown comes from the wallet's own summary.
    SELECT p.user_id
      FROM played p
      LEFT JOIN public.ca_promo_fee_state_cache s ON s.club_id = p_club_id AND s.user_id = p.user_id
      LEFT JOIN LATERAL (
        SELECT x.target * x.quarter / 4 - x.paid AS fees, g.remaining / (5 - x.quarter) AS chips
          FROM (SELECT o.*, LEAST(4, floor(o.paid * 4 / NULLIF(o.target, 0)) + 1) AS quarter
                  FROM (SELECT (e.v ->> 'grant_id')::uuid AS grant_id, (e.v ->> 'principal_target')::numeric AS target,
                               (e.v ->> 'fee_start')::numeric AS paid
                          FROM jsonb_array_elements(s.state) WITH ORDINALITY AS e(v, n)
                         WHERE e.v ->> 'phase_kind' = 'gift' AND e.v ->> 'principal_state' = 'locked'
                         ORDER BY e.n LIMIT 1) o) x
          JOIN public.ca_promo_play_through_grants g ON g.id = x.grant_id) k ON true
     WHERE p.held >= 1 AND (s.user_id IS NULL OR (k.fees <= 12 AND k.chips >= 0.9))
     ORDER BY k.fees NULLS LAST, p.user_id LIMIT 25
  ), near AS MATERIALIZED (
    SELECT q.user_id, (f.s ->> 'next_unlock_fees')::numeric AS fees, (f.s ->> 'next_unlock_chips')::numeric AS chips
      FROM guess q
      -- OFFSET 0: worked out once a player, not once for every figure read.
      CROSS JOIN LATERAL (SELECT public.fn_ca_promo_play_through_summary(p_club_id, q.user_id) AS s OFFSET 0) f
     WHERE (f.s ->> 'fee_progress')::numeric > 0
       AND (f.s ->> 'next_unlock_fees')::numeric > 0 AND (f.s ->> 'next_unlock_fees')::numeric <= 10
       AND (f.s ->> 'next_unlock_chips')::numeric >= 1
  ), reason AS MATERIALIZED (
    SELECT p.user_id, p.wallet, p.played_at, p.new_chips, p.ends_at, p.ends_chips, n.fees, n.chips,
           CASE
             WHEN p.ends_chips >= 1 THEN 'expiring'
             WHEN n.user_id IS NOT NULL THEN 'close'
             WHEN p.wallet < 5 AND p.last_spent_on IN ('table_stack', 'prize_liability')
                  AND p.played_at > v_now - interval '30 days' AND NOT p.in_event
                  AND NOT EXISTS (SELECT 1 FROM public.cashout_requests q WHERE q.player_id = p.user_id AND q.status = 'pending')
               THEN CASE WHEN p.wallet < 0.01 THEN 'out' ELSE 'low' END
             WHEN p.new_chips >= 1 AND p.held >= 1 AND NOT p.in_event
                  AND (p.played_at IS NULL OR p.played_at < p.new_at) THEN 'unplayed'
           END AS kind
      FROM played p LEFT JOIN near n ON n.user_id = p.user_id
  ), fit AS MATERIALIZED (
    SELECT r.*, row_number() OVER (ORDER BY
             array_position(ARRAY['expiring', 'close', 'out', 'low', 'unplayed'], r.kind),
             CASE r.kind WHEN 'expiring' THEN extract(epoch FROM r.ends_at)
                         WHEN 'close' THEN r.fees
                         WHEN 'unplayed' THEN -r.new_chips
                         ELSE -extract(epoch FROM r.played_at) END,
             r.user_id) AS place
      FROM reason r
     WHERE r.kind IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.responsible_gaming_limits x WHERE x.user_id = r.user_id
             AND (x.self_excluded_until > v_now OR x.cooling_off_until > v_now
               OR num_nonnulls(x.daily_deposit_limit, x.weekly_deposit_limit, x.monthly_deposit_limit, x.daily_loss_limit) > 0))
       AND NOT EXISTS (SELECT 1 FROM public.notification_preferences x WHERE x.user_id = r.user_id
             AND (x.mute_all IS TRUE OR x.marketing_enabled IS FALSE))
       AND NOT EXISTS (SELECT 1 FROM public.email_preferences x WHERE x.user_id = r.user_id AND x.unsubscribed_at IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM public.user_blocks x WHERE x.blocker_id = r.user_id AND x.blocked_id = ANY (p_senders))
       AND NOT EXISTS (SELECT 1 FROM public.blocked_users x WHERE x.blocker_id = r.user_id AND x.blocked_id = ANY (p_senders))
       AND NOT EXISTS (
         SELECT 1 FROM public.social_conversation_participants them
           JOIN public.social_conversation_participants me
             ON me.conversation_id = them.conversation_id AND me.user_id = ANY (p_senders)
           JOIN public.social_conversations room ON room.id = them.conversation_id AND room.is_group IS NOT TRUE
          WHERE them.user_id = r.user_id
            AND (them.is_muted IS TRUE OR EXISTS (
              SELECT 1 FROM public.social_messages s
               WHERE s.conversation_id = them.conversation_id AND s.sender_id = me.user_id
                 AND s.created_at >= v_today AND s.is_deleted IS NOT TRUE)))
       AND NOT public.fn_ca_is_cert_account(r.user_id) AND NOT public.fn_ca_is_fixture_account(r.user_id)
  )
  SELECT (SELECT count(*) FROM fit),
         COALESCE(jsonb_agg(jsonb_build_object(
           'user_id', f.user_id, 'kind', f.kind,
           -- Some players chose their phone number or email as their name.
           'name', CASE WHEN n.name ~ '@' OR length(regexp_replace(n.name, '[^0-9]', '', 'g')) >= 10 THEN 'Player' ELSE n.name END,
           'chips', CASE f.kind WHEN 'expiring' THEN trunc(f.ends_chips, 2) WHEN 'close' THEN f.chips
                                WHEN 'unplayed' THEN trunc(f.new_chips, 2) ELSE trunc(f.wallet, 2) END,
           'fees', CASE WHEN f.kind = 'close' THEN f.fees END,
           'expires_at', CASE WHEN f.kind = 'expiring' THEN f.ends_at END,
           'last_played_at', f.played_at) ORDER BY f.place), '[]'::jsonb)
    INTO v_total, v_rows
    FROM fit f CROSS JOIN LATERAL (SELECT public.fn_notify_display_name(f.user_id) AS name OFFSET 0) n
   WHERE f.place <= 20;

  -- Another product's table: read only where it is installed.
  IF v_total > 0 AND to_regclass('public.low_chip_notices') IS NOT NULL THEN
    EXECUTE 'SELECT jsonb_object_agg(n.user_id, n.at) FROM (SELECT user_id, max(created_at) AS at
               FROM public.low_chip_notices WHERE user_id = ANY ($1) GROUP BY user_id) n'
      INTO v_sent
      USING ARRAY(SELECT (x ->> 'user_id')::uuid FROM jsonb_array_elements(v_rows) x);
    SELECT jsonb_agg(x || jsonb_build_object('last_auto_message_at', v_sent -> (x ->> 'user_id')) ORDER BY n)
      INTO v_rows FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS t(x, n);
  END IF;
  RETURN jsonb_build_object('total', v_total, 'players', v_rows);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_follow_up_list(p_club_id uuid, p_agent_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_staff boolean;
  v_role text;
  v_agent uuid := p_agent_id;
BEGIN
  v_staff := v_uid IS NOT NULL AND p_club_id IS NOT NULL AND public.fn_ca_is_club_staff(p_club_id, v_uid);
  v_role := public.fn_club_notice_role(p_club_id, v_uid);
  IF v_staff IS NOT TRUE AND COALESCE(v_role, '') NOT IN ('super_agent', 'agent', 'sub_agent') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;
  IF v_agent IS NULL THEN
    -- Your own players. Staff who have none see the owner's.
    v_agent := v_uid;
    IF v_staff AND NOT EXISTS (SELECT 1 FROM public.club_members m
                                WHERE m.club_id = p_club_id AND m.agent_id = v_uid AND m.role = 'player') THEN
      SELECT c.owner_id INTO v_agent FROM public.clubs c WHERE c.id = p_club_id;
    END IF;
  END IF;
  IF v_staff IS NOT TRUE AND v_agent <> v_uid AND NOT (v_role = 'super_agent' AND EXISTS (
    WITH RECURSIVE above AS (
      SELECT m.agent_id, 1 AS depth FROM public.club_members m
       WHERE m.club_id = p_club_id AND m.user_id = v_agent AND m.role IN ('super_agent', 'agent', 'sub_agent')
      UNION ALL
      SELECT m.agent_id, a.depth + 1 FROM above a
        JOIN public.club_members m ON m.club_id = p_club_id AND m.user_id = a.agent_id
       WHERE a.depth < 20
    ) SELECT 1 FROM above WHERE agent_id = v_uid)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;
  RETURN jsonb_build_object('ok', true, 'contract', 'promo_follow_up_list.v1', 'club_id', p_club_id, 'agent_id', v_agent)
    || public.fn_ca_promo_follow_up_rows(p_club_id, v_agent, ARRAY[v_agent, v_uid]);
END;
$function$;

-- Once a day to each owner or agent with somebody on the list.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_follow_up_notices(p_limit integer DEFAULT 200, p_now timestamp with time zone DEFAULT clock_timestamp())
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_local timestamp := p_now AT TIME ZONE 'America/Chicago';
  v_sent integer := 0;
  v_count integer;
  v_id uuid;
  v_link text;
  r record;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF EXTRACT(hour FROM v_local) NOT BETWEEN 10 AND 21 THEN
    RETURN 0;
  END IF;
  FOR r IN
    WITH pair AS MATERIALIZED (
      SELECT DISTINCT m.club_id, COALESCE(m.agent_id, c.owner_id) AS agent_id, c.owner_id,
             COALESCE(NULLIF(btrim(c.name), ''), 'Your Club') AS club_name
        FROM public.ca_promo_play_through_grants g
        JOIN public.club_members m ON m.club_id = g.club_id AND m.user_id = g.user_id AND m.role = 'player'
        JOIN public.clubs c ON c.id = g.club_id
        JOIN public.profiles p ON p.id = g.user_id AND p.is_horse IS NOT TRUE
    )
    SELECT x.* FROM pair x
      JOIN public.profiles a ON a.id = x.agent_id AND a.is_horse IS NOT TRUE
     WHERE public.fn_club_notice_role(x.club_id, x.agent_id) IN ('owner', 'co_owner', 'super_agent', 'agent', 'sub_agent')
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_rule_notices n
                        WHERE n.kind = 'follow_up' AND n.subject = x.club_id || ':' || x.agent_id || ':' || v_local::date)
     ORDER BY x.club_id, x.agent_id
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 200), 1), 500)
  LOOP
    v_count := (public.fn_ca_promo_follow_up_rows(r.club_id, r.agent_id, ARRAY[r.agent_id]) ->> 'total')::integer;
    CONTINUE WHEN v_count = 0;
    v_id := gen_random_uuid();
    INSERT INTO public.ca_promo_rule_notices (kind, subject, user_id, notification_id)
    VALUES ('follow_up', r.club_id || ':' || r.agent_id || ':' || v_local::date, r.agent_id, v_id) ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;
    v_link := CASE WHEN r.agent_id = r.owner_id THEN '/hub/club-arena/clubs/' || r.club_id || '/agents'
                   ELSE '/hub/club-arena/agent-dashboard?club=' || r.club_id END;
    INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
    VALUES (v_id, r.agent_id, 'promo_follow_up',
      v_count || CASE WHEN v_count = 1 THEN ' Player' ELSE ' Players' END || ' To Follow Up With Today',
      'Your Promo Players In ' || r.club_name || ' Who Could Use A Message From You. Nothing Is Sent Until You Send It.',
      v_link, v_link, jsonb_build_object('club_id', r.club_id, 'count', v_count));
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_expire_principal(p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221 / PROMO_P2_20261221
  r               record;
  n               integer := 0;
  amount_returned numeric := 0;
  reminders_sent  integer := 0;
  dust_closed     integer := 0;
  horse_purged    integer := 0;
  leak_audit      jsonb := '{}'::jsonb;
  heater_alerts   integer := 0;
  profit_expiry   jsonb := '{}'::jsonb;
  rule_notices    jsonb := '{}'::jsonb;
  scope_club      uuid;
  grants          uuid[];
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'invalid_promo_expiry_batch';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from <= clock_timestamp()) THEN
    RETURN jsonb_build_object('enabled', false, 'wallets', 0, 'returned', 0, 'reminders', 0, 'dust_closed', 0, 'horse_purged', 0);
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('promo-principal-product-expiry', 0)) THEN
    RETURN jsonb_build_object('enabled', true, 'already_running', true);
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('enabled', true, 'frozen', true);
  END IF;

  reminders_sent := public.fn_ca_promo_send_expiry_reminders(p_limit);
  dust_closed := public.fn_ca_promo_close_busted_dust_grants(p_limit);

  -- Bounded horse notification retention & hourly zero-leak watchdog ride the
  -- existing 15-minute promo-principal-product-expiry cron without adding new
  -- pg_cron slots (preserving docs/attestation/cron-roster.tsv).
  BEGIN
    horse_purged := public.fn_ca_purge_horse_notifications(1500);
  EXCEPTION WHEN OTHERS THEN
    horse_purged := -1;
    PERFORM public.fn_ca_promo_step_failed('notice_cleanup', SQLSTATE, SQLERRM);
  END;

  IF NOT EXISTS (
    SELECT 1 FROM public.ca_promo_leak_audit_runs lar
     WHERE lar.checked_at >= clock_timestamp() - interval '55 minutes'
  ) THEN
    BEGIN
      leak_audit := public.fn_ca_promo_run_scheduled_leak_audit(2);
    EXCEPTION WHEN OTHERS THEN
      leak_audit := jsonb_build_object('error', left(SQLERRM, 200));
      PERFORM public.fn_ca_promo_step_failed('leak_audit', SQLSTATE, SQLERRM);
    END;
  END IF;

  -- NEW: tell the owner about a Promo-Only run at 10x (#8).
  BEGIN
    heater_alerts := public.fn_ca_promo_only_heater_scan(25);
  EXCEPTION WHEN OTHERS THEN
    heater_alerts := -1;
    PERFORM public.fn_ca_promo_step_failed('heater_scan', SQLSTATE, SQLERRM);
  END;

  -- Expiry warnings, "you can cash out" and the owners' payout reminders.
  BEGIN
    rule_notices := public.fn_ca_promo_send_rule_notices(50);
  EXCEPTION WHEN OTHERS THEN
    rule_notices := jsonb_build_object('error', left(SQLERRM, 200));
    PERFORM public.fn_ca_promo_step_failed('rule_notices', SQLSTATE, SQLERRM);
  END;

  -- Owners and agents: who to follow up with today, from 10 AM.
  BEGIN
    rule_notices := rule_notices || jsonb_build_object('follow_up', public.fn_ca_promo_send_follow_up_notices());
  EXCEPTION WHEN OTHERS THEN
    rule_notices := rule_notices || jsonb_build_object('follow_up', -1);
    PERFORM public.fn_ca_promo_step_failed('follow_up_notices', SQLSTATE, SQLERRM);
  END;

  -- NEW: return one idle Promo-Only player's locked winnings (#9). It takes one
  -- club's money locks, so this tick then stops; principal expiry of another
  -- club waits for the next one and the lock order stays the same.
  BEGIN
    profit_expiry := public.fn_ca_promo_expire_inactive_profits(1);
  EXCEPTION WHEN OTHERS THEN
    profit_expiry := jsonb_build_object('error', left(SQLERRM, 200));
    PERFORM public.fn_ca_promo_step_failed('profit_expiry', SQLSTATE, SQLERRM);
  END;
  IF profit_expiry ? 'club_id' THEN
    RETURN jsonb_build_object('enabled', true, 'wallets', 0, 'returned', 0, 'reminders', reminders_sent,
      'dust_closed', dust_closed, 'horse_purged', horse_purged, 'leak_audit', leak_audit,
      'heater_alerts', heater_alerts, 'rule_notices', rule_notices, 'profit_expiry', profit_expiry);
  END IF;

  SELECT g.club_id INTO scope_club
    FROM public.ca_promo_play_through_grants g
   WHERE g.closed_at IS NULL
     AND (g.expires_at <= clock_timestamp()
       -- CRUMBS_20261224: a promo all but lost never keeps its whole fee bill.
       OR (g.remaining <= 1 AND g.granted_at <= clock_timestamp() - interval '1 hour'
            AND g.amount - g.remaining - COALESCE((SELECT sum(u.chips) FROM public.ca_promo_unlock_receipts u WHERE u.grant_id = g.id), 0) >= g.amount * 0.75
            AND NOT EXISTS (SELECT 1 FROM public.ca_promo_principal_custody x WHERE x.grant_id = g.id AND x.amount > 0 AND x.kind NOT IN ('player_wallet', 'agent_wallet'))))
     AND EXISTS (
       SELECT 1 FROM public.ca_promo_principal_custody c
        WHERE c.grant_id = g.id AND c.amount > 0 AND c.kind IN ('player_wallet', 'agent_wallet')
     )
   ORDER BY g.expires_at, g.id
   LIMIT 1;

  IF scope_club IS NULL THEN
    RETURN jsonb_build_object(
      'enabled', true,
      'wallets', 0,
      'returned', 0,
      'reminders', reminders_sent,
      'dust_closed', dust_closed,
      'horse_purged', horse_purged,
      'leak_audit', leak_audit,
      'heater_alerts', heater_alerts, 'rule_notices', rule_notices,
      'profit_expiry', profit_expiry
    );
  END IF;

  -- One club per bounded transaction keeps the existing financial lock order.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('agent-agreement:' || scope_club::text, 0))
     OR NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || scope_club::text, 0)) THEN
    RAISE EXCEPTION 'promo_cashier_lane_busy' USING ERRCODE = '55P03';
  END IF;

  SELECT array_agg(id) INTO grants
    FROM (
      SELECT g.id
        FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = scope_club
         AND g.closed_at IS NULL
         AND (g.expires_at <= clock_timestamp()
           OR (g.remaining <= 1 AND g.granted_at <= clock_timestamp() - interval '1 hour'
            AND g.amount - g.remaining - COALESCE((SELECT sum(u.chips) FROM public.ca_promo_unlock_receipts u WHERE u.grant_id = g.id), 0) >= g.amount * 0.75
            AND NOT EXISTS (SELECT 1 FROM public.ca_promo_principal_custody x WHERE x.grant_id = g.id AND x.amount > 0 AND x.kind NOT IN ('player_wallet', 'agent_wallet'))))
         AND EXISTS (
           SELECT 1 FROM public.ca_promo_principal_custody c
            WHERE c.grant_id = g.id AND c.amount > 0 AND c.kind IN ('player_wallet', 'agent_wallet')
         )
       ORDER BY g.expires_at, g.id
       LIMIT p_limit
    ) selected;

  PERFORM public.fn_ca_promo_lock_grant_funds(COALESCE(grants, ARRAY[]::uuid[]));

  FOR r IN
    SELECT g.id, g.club_id, g.user_id, g.remaining, c.kind, g.expires_at <= clock_timestamp() AS expired
      FROM public.ca_promo_play_through_grants g
      JOIN public.ca_promo_principal_custody c ON c.grant_id = g.id
     WHERE g.id = ANY(grants)
       AND g.closed_at IS NULL
       AND c.amount > 0
       AND c.kind IN ('player_wallet', 'agent_wallet')
     ORDER BY g.user_id, g.granted_at, g.id, c.kind
  LOOP
    PERFORM public.fn_ca_promo_play_through_settle(r.club_id, r.user_id);
    amount_returned := amount_returned + public.fn_ca_promo_return_principal(
      r.id, r.kind, CASE WHEN r.expired THEN 'expired' ELSE 'returned' END, NULL,
      CASE WHEN r.expired THEN 'expiry:' ELSE 'crumb:' END || r.kind || ':' || r.remaining::text
    );
    n := n + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'enabled', true,
    'wallets', n,
    'returned', amount_returned,
    'reminders', reminders_sent,
    'dust_closed', dust_closed,
    'horse_purged', horse_purged,
    'leak_audit', leak_audit,
    'heater_alerts', heater_alerts, 'rule_notices', rule_notices,
    'profit_expiry', profit_expiry
  );
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_follow_up_rows(uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_follow_up_rows(uuid, uuid, uuid[]) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_follow_up_list(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_follow_up_list(uuid, uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_send_follow_up_notices(integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_send_follow_up_notices(integer, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_expire_principal(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_expire_principal(integer) TO service_role;

-- @probe-for: public.fn_ca_promo_follow_up_rows
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_follow_up_rows('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000', ARRAY['00000000-0000-0000-0000-000000000000'::uuid]);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_follow_up_list
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_follow_up_list('00000000-0000-0000-0000-000000000000');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_send_follow_up_notices
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_send_follow_up_notices(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-exempt: public.fn_ca_promo_expire_principal is the 15 minute money job; its new call is probed above and tests/agents-see-who-to-follow-up-with.law.test.ts runs the whole job with that step failing

COMMIT;
