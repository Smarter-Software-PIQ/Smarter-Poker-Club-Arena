-- 20270101041530_a_club_notification_stays_inside_its_club.sql
--
-- A CLUB NOTIFICATION STAYS INSIDE ITS CLUB (2026-12-31)
--
-- Owner: nobody should ever get a request to play a game in a club they are not
-- a member of. 20261231235634 closed the door that sent one. This closes the
-- place every notification passes through, so that no other writer can.
--
-- Every function that writes a notification or a push was listed (98 of them, and
-- one in the engine), the club and game ones were checked for how they choose
-- their people, and 45 days of notifications were compared with who is in the club
-- they name. Apart from that invite the writers choose from the club. But each
-- chooses for itself, and the next one would have too.
--
-- fn_notification_delivery_guard runs before every notification, and its push is
-- made from the row it lets in. It now asks one question of a notice that brings
-- somebody to a club or a game: is he in that club, or in a club of its union?
-- Notices about a player's own money, role or account, and invitations to join,
-- are named in one list and are not judged. The Diamond Arena is open to all. A
-- kind nobody has named is kept inside its club.
--
-- A notification that names no club or game costs no query; the rest are about
-- 200 a day. No row changes.
--
-- Regression: tests/unit/aClubNotificationStaysInsideItsClub.pg.test.ts and
-- tests/a-new-notification-says-who-it-is-for.law.test.ts.
--
-- @replaces-md5: public.fn_notification_delivery_guard()=3da72dfe1cabb84edff3b71a0d3f4a1c
-- @live-proof: position('club_notice_may_reach' in pg_get_functiondef('public.fn_notification_delivery_guard()'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_notification_delivery_guard()'::regprocedure)) <> '3da72dfe1cabb84edff3b71a0d3f4a1c' THEN
    RAISE EXCEPTION 'fn_notification_delivery_guard is not the reviewed definition';
  END IF;
END $pre$;

-- Who a notification is for. 'person' is about the recipient's own money, role,
-- account or duty, and follows him wherever he plays. Everything else is 'club':
-- it brings somebody to a club or a game, so he has to be in it. A new kind is
-- 'club' until it is named here, and the law test asks for that in writing.
CREATE OR REPLACE FUNCTION smarter_private.notification_audience(p_type text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE WHEN p_type IN (
      'accounting_invoice', 'accounting_invoice_detail', 'agent_weekly_statement',
       'bankroll_challenge_ended', 'bonus', 'cashout_approved', 'cashout_cancelled',
       'cashout_denied', 'cashout_expired_refund', 'cashout_overdue',
       'cashout_prebreach_warning', 'cashout_request', 'cashout_request_escrow',
       'chip_request', 'club_invite', 'club_invite_joined', 'club_invite_signup',
       'club_invite_verified', 'club_join_request', 'club_member_left', 'club_monthly_pnl',
       'club_role_changed', 'club_security', 'credit_approved', 'credit_cancelled',
       'credit_denied', 'credit_request', 'diamond_spin_owner_credit',
       'diamond_spin_settlement', 'dispute_resolved', 'financial_digest',
       'financial_incident', 'guarantee_bank_short', 'invoice_overdue_reminder',
       'invoice_payment_corrected', 'invoice_payment_not_received',
       'invoice_payment_reported', 'invoice_reminder', 'kings_club_ad_offer_unlocked',
       'kings_club_reload_ready', 'member_joined', 'new_message', 'pnm_follow_update',
       'promo_follow_up', 'promo_heater_alert', 'promo_play_through', 'promo_weekly_report',
       'rakeback_received', 'referral_agent_goal_reached', 'referral_email_unverified',
       'referral_phone_unverified', 'referral_rakeback_paid', 'referral_signup_chips_owed',
       'referral_verified_unlocked', 'referral_verify_to_be_paid', 'relaunch_chips_landed',
       'settlement', 'settlement_dispute_filed', 'system', 'ticket_cancelled',
       'ticket_received', 'tournament_cash', 'trivia_nightly_reminder', 'trivia_round_open',
       'union_invoice', 'union_statements_issued', 'weekly_rakeback_credit',
       'welcome_back_chips'
    ) THEN 'person' ELSE 'club' END
$function$;

-- Whether this notification may reach this player. One that names no club, event
-- or table of ours is not judged, so it costs a few text reads.
CREATE OR REPLACE FUNCTION smarter_private.club_notice_may_reach(p_type text, p_data jsonb, p_metadata jsonb, p_user uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  c_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_club text := COALESCE(p_data->>'club_id', p_data->>'clubId', p_metadata->>'club_id', p_metadata->>'clubId');
  v_event text := COALESCE(p_data->>'tournament_id', p_data->>'tournamentId', p_metadata->>'tournament_id', p_metadata->>'tournamentId');
  v_table text := COALESCE(p_data->>'table_id', p_data->>'tableId', p_metadata->>'table_id', p_metadata->>'tableId');
  v_scope uuid;
  v_house public.clubs%ROWTYPE;
BEGIN
  IF COALESCE(v_club, v_event, v_table) IS NULL
     OR smarter_private.notification_audience(p_type) = 'person' THEN
    RETURN true;
  END IF;
  -- The game says whose it is; a club id beside it is only how the page opens.
  IF v_event ~ c_uuid THEN
    SELECT COALESCE(t.union_id, t.club_id) INTO v_scope FROM public.tournaments t WHERE t.id = v_event::uuid;
  END IF;
  IF v_scope IS NULL AND v_table ~ c_uuid THEN
    SELECT COALESCE(t.union_id, t.club_id) INTO v_scope FROM public.tables t WHERE t.id = v_table::uuid;
  END IF;
  IF v_scope IS NULL AND v_club ~ c_uuid THEN
    v_scope := v_club::uuid;
  END IF;
  SELECT c.* INTO v_house FROM public.clubs c WHERE c.id = v_scope;
  IF v_house.id IS NULL OR v_house.asset = 'diamonds' OR v_house.owner_id = p_user THEN
    RETURN true;
  END IF;
  v_scope := COALESCE(v_house.union_id, v_house.id);
  RETURN EXISTS (
      SELECT 1 FROM public.club_members m
       WHERE m.user_id = p_user
         AND m.club_id = ANY (public.fn_club_scope_ids(v_scope))
         AND COALESCE(m.status, 'active') IN ('active', 'approved')
         AND COALESCE(m.membership_lifecycle_status::text, 'active') = 'active')
    OR public.fn_union_overseer_of_record(v_scope, p_user)
    -- Somebody already in the game is told about it, whatever his membership became.
    OR (v_event ~ c_uuid AND EXISTS (
      SELECT 1 FROM public.tournament_players p
       WHERE p.tournament_id = v_event::uuid AND p.user_id = p_user
         AND p.status IN ('registered', 'playing')))
    OR (v_table ~ c_uuid AND EXISTS (
      SELECT 1 FROM public.table_seats s
       WHERE s.table_id = v_table::uuid AND s.user_id = p_user AND s.left_at IS NULL));
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.notification_audience(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.club_notice_may_reach(text, jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_notification_delivery_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE actor_ uuid:=NEW.actor_id; candidate text;
BEGIN
 IF TG_OP='INSERT' THEN
  IF actor_ IS NULL THEN
    candidate:=coalesce(NEW.data->>'referee_id',NEW.data->>'actor_id',NEW.data->>'newUserId',
      NEW.data->>'sender_id',NEW.data->>'friend_id',NEW.data->>'liker_id',NEW.data->>'commenter_id');
    IF candidate ~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' THEN actor_:=candidate::uuid; END IF;
  END IF;
  -- Notice Board: only the people a post is about, and club admins.
  IF NEW.type IN ('notice_board_mention','notice_board_reply') AND NOT public.fn_notice_alert_allowed(
    CASE WHEN NEW.data->>'notice_id' ~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
     THEN (NEW.data->>'notice_id')::uuid END, NEW.user_id, NEW.actor_id) THEN RETURN NULL; END IF;
  -- A club's or a game's notice goes to the people in it (20270101041530).
  IF NOT smarter_private.club_notice_may_reach(NEW.type, NEW.data, NEW.metadata, NEW.user_id) THEN
    RAISE WARNING 'a % notice was kept inside its club: its recipient is not in it', NEW.type;
    RETURN NULL;
  END IF;
  IF actor_ IS NOT NULL AND actor_ IS DISTINCT FROM NEW.user_id
     AND public.fn_ca_is_fixture_account(actor_) AND NOT public.fn_ca_is_fixture_account(NEW.user_id)
  THEN RETURN NULL; END IF;
  IF NEW.type IN ('member_joined','club_invite_joined')
    AND NOT (NEW.type='club_invite_joined' AND COALESCE(NEW.data->>'source','')='club_host_auto_welcome'
             AND NEW.actor_id IS NULL)
    AND NOT EXISTS(
      SELECT FROM public.club_join_deliveries d
      WHERE d.notification_id=NEW.id AND d.recipient_user_id=NEW.user_id
        AND d.member_user_id=NEW.actor_id AND d.club_id::text=NEW.data->>'club_id'
        AND d.admission_id::text=NEW.data->>'admission_id' AND d.state='pending'
        AND NEW.data->>'join_delivery'='true' AND NEW.data->>'membership_status'='active'
    ) THEN RETURN NULL; END IF;
 END IF;
 IF public.fn_is_platform_operational_alert(NEW.type,NEW.title,NEW.data)
  AND NOT public.fn_is_platform_alert_recipient(NEW.user_id) THEN RETURN NULL; END IF;
 IF NEW.type='tournament_blinding_off' THEN
  -- Inline producers already own their push. Unmarked DB producers need the
  -- durable outbox here because returning NULL prevents the AFTER bridge.
  IF NEW.data->>'_push' IS NULL AND NEW.user_id IS NOT NULL
   AND NULLIF(btrim(NEW.title),'') IS NOT NULL
   AND COALESCE(NEW.created_at,now())>=now()-interval '30 minutes' THEN
   INSERT INTO public.push_outbox(recipient_user_id,title,body,url,event,tag,status,related_entity_id)
    VALUES(NEW.user_id,left(NEW.title,120),left(COALESCE(NEW.message,NEW.title),500),
     COALESCE(NULLIF(btrim(NEW.link),''),NULLIF(btrim(NEW.action_url),''),'/hub'),NEW.type,
     'tournament_blinding_off:'||COALESCE(NEW.data->>'tableId',NEW.data->>'table_id',NEW.id::text),
     'pending',NEW.id);
  END IF;
  RETURN NULL;
 END IF;
 RETURN NEW;
END $function$;

REVOKE EXECUTE ON FUNCTION public.fn_notification_delivery_guard() FROM PUBLIC, anon, authenticated;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_notification_delivery_guard()'::regprocedure)) <> 'ab30fbe073a6b8f9a9cad6d1d57a5d38' THEN
    RAISE EXCEPTION 'installed: %', md5(pg_get_functiondef('public.fn_notification_delivery_guard()'::regprocedure));
  END IF;
END $post$;

-- Reads only, except one notice to nobody, which is refused before it is written.
-- @probe-for: public.fn_notification_delivery_guard
-- @probe-for: smarter_private.club_notice_may_reach
-- @probe-for: smarter_private.notification_audience
DO $probe$
DECLARE v_club uuid; v_nobody uuid := gen_random_uuid(); v_id uuid;
BEGIN
  -- A club that does not exist is not ours to judge; neither is a notice of none.
  IF NOT smarter_private.club_notice_may_reach('table_invite', jsonb_build_object('club_id', gen_random_uuid()), NULL, v_nobody)
     OR NOT smarter_private.club_notice_may_reach('like', '{}'::jsonb, NULL, v_nobody) THEN
    RAISE EXCEPTION 'a notice that names no club of ours was judged';
  END IF;
  IF smarter_private.notification_audience('table_invite') <> 'club'
     OR smarter_private.notification_audience('a kind nobody named') <> 'club'
     OR smarter_private.notification_audience('club_invite') <> 'person' THEN
    RAISE EXCEPTION 'an audience is wrong';
  END IF;
  SELECT c.id INTO v_club FROM public.clubs c
   WHERE c.asset = 'chips' AND c.union_id IS NULL AND c.owner_id IS NOT NULL LIMIT 1;
  IF v_club IS NOT NULL THEN
    IF smarter_private.club_notice_may_reach('table_invite', jsonb_build_object('club_id', v_club), NULL, v_nobody)
       OR NOT smarter_private.club_notice_may_reach('club_invite', jsonb_build_object('club_id', v_club), NULL, v_nobody) THEN
      RAISE EXCEPTION 'a club notice is judged wrongly';
    END IF;
    INSERT INTO public.notifications (user_id, type, title, message, data)
    VALUES (v_nobody, 'table_invite', 'Probe', 'Probe', jsonb_build_object('club_id', v_club))
    RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN RAISE EXCEPTION 'a notice left its club'; END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
