-- 20270102063118_one_door_into_and_out_of_a_union.sql
--
-- A CLUB ENTERS AND LEAVES A UNION THROUGH ONE DOOR (2027-01-02).
--
-- WHAT WAS TRUE, walked end to end on a copy of production's schema with real
-- raked hands and the real Monday payout:
--   1. An owner could not ask to leave. union_leave_requests.requester_user_id is
--      NOT NULL and the World Hub never sent it, so every request failed.
--   2. Approving a leave, and removing a club, deleted the membership row by hand.
--      Only fn_union_expel_club asked first whether the club's players were in
--      union games, and whether its union week was closed. A club let out in a
--      raked week that then raked on its own stopped the union's whole Monday
--      payout: its book never became ready, and no club in the union was paid.
--   3. union_applications was UNIQUE (union, club, status). A club that had left
--      was told it was already approved, and a second refusal could not be saved.
--   4. Nobody was told anything, though the owner was promised he would be.
--   5. An applicant could write his own application's status from a browser.
--
-- WHAT IS TRUE NOW.
--   fn_union_admit_club    the approval, in one transaction: membership, club
--                          record and application land together or not at all.
--   fn_union_release_club  every way out: an agreed leave, a removal. It and
--                          fn_union_expel_club run one body, club_leaves_union,
--                          with the checks the expulsion always made.
--   fn_union_decide_leave  answers a leave request through that same body.
--   One OPEN application, and one open leave request, per union and club. Answered
--   ones stay as history. 'withdrawn' is the owner taking his own back.
--   The club's owner and the union's owner and managers are told once of an
--   application, an approval, a refusal, a leave request and a departure. Never a
--   certification account, and never anybody about a certification club.
--
-- AGENT CREDIT is between a club and its agents and goes with the club, so it never
-- holds an agreed leave. A removal still needs Force for it, as an expulsion does.
--
-- MONEY: none moves. LOCKS: the two request tables, both empty in production.
-- No engine code reads or writes anything altered here.
--
-- @notification-audience: system=person
-- @standalone-clubs: the union test only asks whether this club is already a member of the union it is joining, so an approval can be finished. Nobody is given less.
-- @replaces-md5: public.fn_union_expel_club(uuid,uuid,text,boolean)=a10aacc32a59a2f8b7f67e0022ac90fb
-- @replaces-md5: smarter_private.union_membership_notice(text,uuid,uuid,uuid,text)=none
-- @replaces-md5: smarter_private.union_request_notice()=none
-- @replaces-md5: smarter_private.club_leaves_union(uuid,uuid,uuid,text,text,boolean,boolean)=none
-- @replaces-md5: public.fn_union_release_club(uuid,uuid,uuid,text,boolean)=none
-- @replaces-md5: public.fn_union_decide_leave(uuid,boolean,uuid,text)=none
-- @replaces-md5: public.fn_union_admit_club(uuid,uuid,numeric,uuid,uuid,text)=none
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_union_release_club(uuid,uuid,uuid,text,boolean)', 'EXECUTE')
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_union_admit_club(uuid,uuid,numeric,uuid,uuid,text)', 'EXECUTE')
-- @live-proof: NOT has_table_privilege('authenticated', 'public.union_applications', 'INSERT, UPDATE, DELETE')
-- @live-proof: NOT has_table_privilege('authenticated', 'public.union_leave_requests', 'INSERT, UPDATE, DELETE')
-- @live-proof: to_regclass('public.union_applications_one_open') IS NOT NULL AND to_regclass('public.union_leave_requests_one_open') IS NOT NULL
-- @live-proof: md5(pg_get_functiondef('public.fn_union_expel_club(uuid,uuid,text,boolean)'::regprocedure)) = '04d7f0db2a40e36a001b95a9f039a500'
-- @live-proof: position('club_leaves_union' in pg_get_functiondef('public.fn_union_expel_club(uuid,uuid,text,boolean)'::regprocedure)) > 0

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS union_applications_one_open
  ON public.union_applications (union_id, club_id) WHERE status = 'pending';

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_union_expel_club(uuid,uuid,text,boolean)'::regprocedure)) <> 'a10aacc32a59a2f8b7f67e0022ac90fb' THEN
    RAISE EXCEPTION 'fn_union_expel_club is not the definition this was written against';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
       WHERE i.relnamespace = 'public'::regnamespace AND x.indisunique AND x.indisvalid AND x.indisready
         AND i.relname IN ('union_applications_one_open', 'union_leave_requests_one_open')) <> 2 THEN
    RAISE EXCEPTION 'the two one-open-request indexes must be in place first (20270102063111)';
  END IF;
END $pre$;

-- ONE OPEN REQUEST; ANSWERED ONES ARE HISTORY.
ALTER TABLE public.union_applications DROP CONSTRAINT union_applications_union_id_club_id_status_key;
ALTER TABLE public.union_applications DROP CONSTRAINT union_applications_status_check;
ALTER TABLE public.union_applications ADD CONSTRAINT union_applications_status_check
  CHECK (status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'withdrawn'::text])) NOT VALID;
ALTER TABLE public.union_applications VALIDATE CONSTRAINT union_applications_status_check;

-- A BROWSER ANSWERS NOTHING. Both tables are written by the server alone; an owner still reads his own.
DROP POLICY "club_owner_can_apply" ON public.union_applications;
DROP POLICY "union_applications_applicant_update" ON public.union_applications;
DROP POLICY "requester_insert_leave_request" ON public.union_leave_requests;
DROP POLICY "union_leave_requests_owner_update" ON public.union_leave_requests;
REVOKE INSERT, UPDATE, DELETE ON public.union_applications FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.union_leave_requests FROM anon, authenticated;

-- WHO IS TOLD. p_event_id names the one thing that happened, so telling twice writes once.
CREATE FUNCTION smarter_private.union_membership_notice(
  p_event text, p_event_id uuid, p_union uuid, p_club uuid, p_note text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_union text;
  v_club text;
  v_owner uuid;
  v_note text := COALESCE(' Reason: ' || NULLIF(btrim(p_note), ''), '');
  v_page text := '/hub/club-arena/unions/' || p_union::text;
  v_desk text := '/hub/club-arena/unions/' || p_union::text || '/operations?tab=applications';
  v_home text := '/hub/club-arena/clubs/' || p_club::text;
  -- An owner who runs no union is sent away from the union's page; his requests are in Club Settings.
  v_mine text := '/hub/club-arena/clubs/' || p_club::text || '/settings#settings-union';
BEGIN
  SELECT u.name INTO v_union FROM public.unions u WHERE u.id = p_union;
  SELECT c.name, c.owner_id INTO v_club, v_owner FROM public.clubs c WHERE c.id = p_club;
  IF v_union IS NULL OR v_club IS NULL OR public.fn_ca_is_fixture_account(v_owner) THEN
    RETURN;
  END IF;

  INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
  SELECT md5('union-membership:' || p_event || ':' || p_event_id::text || ':' || w.user_id::text)::uuid,
         w.user_id, 'system', t.title, t.body, t.link, t.link,
         jsonb_build_object('kind', 'union_membership', 'event', p_event, 'union_id', p_union,
                            'about_club', p_club, 'action_url', t.link)
    FROM (
      SELECT DISTINCT ON (x.user_id) x.user_id, x.side
        FROM (SELECT v_owner AS user_id, 'club' AS side
              UNION ALL
              SELECT p.user_id, 'union' FROM public.fn_accounting_invoice_party_users('union', p_union) p) x
       WHERE x.user_id IS NOT NULL AND NOT public.fn_ca_is_fixture_account(x.user_id)
       ORDER BY x.user_id, x.side
    ) w
    CROSS JOIN LATERAL (
      SELECT * FROM (VALUES
        ('applied', 'club', 'Your Application To ' || v_union || ' Was Sent',
         'You Are Told Here When The Union Answers.', v_mine),
        ('applied', 'union', v_club || ' Asked To Join ' || v_union,
         'Open Applications To Approve Or Decline It.', v_desk),
        ('joined', 'club', v_club || ' Joined ' || v_union,
         'Your Players Can Now Sit In The Union''s Games. Your Club''s Own Games And Schedules Are Off.', v_home),
        ('joined', 'union', v_club || ' Joined ' || v_union,
         'Its Players Can Now Sit In The Union''s Games.', v_page),
        ('refused', 'club', v_union || ' Declined ' || v_club,
         'Your Club Is Unchanged, And You May Apply Again.' || v_note, v_mine),
        ('refused', 'union', v_club || ' Was Declined',
         'Its Application To ' || v_union || ' Was Declined.' || v_note, v_desk),
        ('leave_asked', 'club', 'Your Request To Leave ' || v_union || ' Was Sent',
         'You Are Told Here When The Union Answers.', v_mine),
        ('leave_asked', 'union', v_club || ' Asked To Leave ' || v_union,
         'Open Applications To Answer It.', v_desk),
        ('leave_refused', 'club', v_union || ' Declined Your Request To Leave',
         v_club || ' Is Still In The Union.' || v_note, v_mine),
        ('leave_refused', 'union', v_club || ' Stays In ' || v_union,
         'Its Request To Leave Was Declined.' || v_note, v_desk),
        ('left', 'club', v_club || ' Left ' || v_union,
         'Your Bank, Members And Agents Stayed With Your Club. Turn On Your Own Games When You Are Ready.' || v_note, v_home),
        ('left', 'union', v_club || ' Left ' || v_union,
         'Its Players Can No Longer Sit In The Union''s Games.' || v_note, v_page)
      ) AS m(event, side, title, body, link)
      WHERE m.event = p_event AND m.side = w.side
    ) t
  ON CONFLICT (id) DO NOTHING;
EXCEPTION WHEN OTHERS THEN
  -- A notice never undoes the move it describes.
  RAISE WARNING 'union membership notice % not written: %', p_event, SQLERRM;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.union_membership_notice(text,uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION smarter_private.union_request_notice()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_new jsonb := to_jsonb(NEW);
  v_event text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NULL;
  END IF;
  -- 'joined' and 'left' are told by the doors themselves, when the membership really moves.
  v_event := CASE TG_TABLE_NAME || ':' || NEW.status
    WHEN 'union_applications:pending' THEN 'applied'
    WHEN 'union_applications:rejected' THEN 'refused'
    WHEN 'union_leave_requests:pending' THEN 'leave_asked'
    WHEN 'union_leave_requests:denied' THEN 'leave_refused'
  END;
  IF v_event IS NOT NULL THEN
    PERFORM smarter_private.union_membership_notice(v_event, NEW.id, NEW.union_id, NEW.club_id,
      CASE WHEN v_event = 'refused' THEN v_new->>'review_note'
           WHEN v_event = 'leave_refused' THEN NULLIF(current_setting('app.union_review_note', true), '') END);
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.union_request_notice() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER union_request_notice AFTER INSERT OR UPDATE OF status ON public.union_applications
  FOR EACH ROW EXECUTE FUNCTION smarter_private.union_request_notice();
CREATE TRIGGER union_request_notice AFTER INSERT OR UPDATE OF status ON public.union_leave_requests
  FOR EACH ROW EXECUTE FUNCTION smarter_private.union_request_notice();

-- THE ONE WAY OUT. The caller has decided who may ask; this decides whether the club may go now.
-- p_agreed: the club's own owner asked, so agent credit goes with the club without Force.
CREATE FUNCTION smarter_private.club_leaves_union(
  p_union uuid, p_club uuid, p_actor uuid, p_actor_role text, p_reason text, p_force boolean, p_agreed boolean)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  b jsonb;
  v_member uuid;
  v_steps text[] := '{}';
  v_forced boolean := COALESCE(p_force, false) AND NOT COALESCE(p_agreed, false);
BEGIN
  SELECT uc.id INTO v_member FROM public.union_clubs uc
   WHERE uc.union_id = p_union AND uc.club_id = p_club FOR UPDATE;
  IF v_member IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'club_not_in_union',
                              'message', 'This Club Is Not In The Union.');
  END IF;

  b := public.fn_union_club_exit_blockers(p_union, p_club);

  -- What to do, in the words every screen shows.
  IF (b->>'players_seated_in_union_games')::bigint > 0 THEN
    v_steps := v_steps || format('%s Of Its Players Are Seated In Union Games. They Leave Their Tables First.',
                                 b->>'players_seated_in_union_games');
  END IF;
  IF (b->>'live_tournament_entries')::bigint > 0 THEN
    v_steps := v_steps || format('%s Of Its Entries Are In Union Tournaments That Have Not Finished.',
                                 b->>'live_tournament_entries');
  END IF;
  IF (b->>'last_week_not_closed')::boolean THEN
    v_steps := v_steps || 'The Union''s Last Week Is Not Closed Yet. It Closes On Monday Morning.'::text;
  END IF;
  IF (b->>'rake_recorded_this_week')::boolean THEN
    v_steps := v_steps || 'Its Players Have Paid Rake In The Union This Week. It Can Leave Once The Week Is Closed On Monday Morning, Before They Play Again.'::text;
  END IF;

  -- FORCE SETTLES NOTHING, SO IT CANNOT OVERRIDE WHAT WOULD BE LEFT UNSETTLED. A player still in a
  -- union game has chips there and every later hand of his is refused; an open week recorded under
  -- two books stops the whole union's Monday payout.
  IF NOT (b->>'can_force')::boolean THEN
    RETURN jsonb_build_object('success', false,
      'error', CASE WHEN COALESCE(p_force, false) OR COALESCE(p_agreed, false) THEN 'club_week_open' ELSE 'club_not_quiet' END,
      'blockers', b, 'steps', to_jsonb(v_steps),
      'message', 'This Club Cannot Leave The Union Yet. ' || array_to_string(v_steps, ' '),
      'hint', 'the club leaves once its players are out of union games and its last union week is closed');
  END IF;
  IF NOT (b->>'clear_to_exit')::boolean AND NOT v_forced AND NOT COALESCE(p_agreed, false) THEN
    v_steps := v_steps || format('Its Agents Still Owe %s Chips Of Credit To The Club. That Stays With The Club.',
                                 to_char((b->>'agent_credit_outstanding')::numeric, 'FM999,999,999,990.00'));
    RETURN jsonb_build_object('success', false, 'error', 'club_not_quiet', 'blockers', b,
      'steps', to_jsonb(v_steps), 'message', array_to_string(v_steps, ' '),
      'hint', 'settle and empty the club, or call with p_force => true');
  END IF;

  -- Names the one membership this door is ending, for the guard that refuses any other way.
  PERFORM set_config('app.club_leaves_union', v_member::text, true);
  DELETE FROM public.union_clubs WHERE id = v_member;
  PERFORM set_config('app.club_leaves_union', '', true);
  -- The mirror trigger has cleared it already; a club whose mirror had drifted is cleared here.
  UPDATE public.clubs SET union_id = NULL, club_commission_rate = DEFAULT, updated_at = now()
   WHERE id = p_club AND (union_id = p_union OR union_id IS NULL);

  -- The club stops hosting union games. A finished game keeps the union it was
  -- played in: that is its history, and a tournament with entrants refuses the change.
  UPDATE public.tables SET union_id = NULL, updated_at = now()
   WHERE club_id = p_club AND union_id = p_union
     AND lower(COALESCE(status, '')) NOT IN ('closed', 'deleted', 'completed', 'cancelled', 'finished');
  UPDATE public.tournaments SET union_id = NULL, updated_at = now()
   WHERE club_id = p_club AND union_id = p_union
     AND upper(COALESCE(status, '')) NOT IN ('COMPLETED', 'COMPLETING', 'CANCELLED', 'CANCELED', 'FAILED');

  -- It is out, however it went: an open request to leave has its answer.
  UPDATE public.union_leave_requests SET status = 'approved', reviewed_by = p_actor, reviewed_at = now()
   WHERE union_id = p_union AND club_id = p_club AND status = 'pending';

  INSERT INTO public.audit_trail (actor_id, actor_role, action, target_type, target_id, reason)
  VALUES (p_actor, COALESCE(p_actor_role, 'union_admin'),
          CASE WHEN p_agreed THEN 'club_leaves_union' ELSE 'expel_club_from_union' END, 'club', p_club,
          COALESCE(p_reason, 'no reason given')
            || CASE WHEN v_forced THEN ' [FORCED over blockers: ' || b::text || ']' ELSE '' END);
  INSERT INTO public.financial_alerts (severity, source, message, context)
  VALUES (CASE WHEN v_forced THEN 'critical' ELSE 'warning' END, 'fn_union_expel_club',
          CASE WHEN p_agreed THEN 'Club left its union' ELSE 'Club removed from union' END
            || CASE WHEN v_forced THEN ' (FORCED)' ELSE '' END,
          jsonb_build_object('union_id', p_union, 'club_id', p_club, 'reason', p_reason, 'blockers', b));

  PERFORM smarter_private.union_membership_notice('left', v_member, p_union, p_club,
    CASE WHEN p_agreed THEN NULL ELSE p_reason END);

  RETURN jsonb_build_object('success', true, 'club_id', p_club, 'forced', v_forced, 'blockers_at_exit', b);
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.club_leaves_union(uuid,uuid,uuid,text,text,boolean,boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_union_expel_club(p_union_id uuid, p_club_id uuid, p_reason text DEFAULT NULL::text, p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF NOT public.fn_is_union_overseer(p_union_id, auth.uid()) AND NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'not_authorised';
  END IF;
  RETURN smarter_private.club_leaves_union(p_union_id, p_club_id, auth.uid(), 'union_admin', p_reason, p_force, false);
END $function$;
REVOKE ALL ON FUNCTION public.fn_union_expel_club(uuid,uuid,text,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_union_expel_club(uuid,uuid,text,boolean) TO authenticated, service_role;

-- THE SERVER'S DOORS. The World Hub has already decided who the actor is and that he may.
CREATE FUNCTION public.fn_union_release_club(
  p_union_id uuid, p_club_id uuid, p_actor_id uuid, p_reason text DEFAULT NULL, p_force boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'not_authorised' USING ERRCODE = '42501';
  END IF;
  RETURN smarter_private.club_leaves_union(p_union_id, p_club_id, p_actor_id, 'union_admin', p_reason, p_force, false);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_union_release_club(uuid,uuid,uuid,text,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_release_club(uuid,uuid,uuid,text,boolean) TO service_role;

CREATE FUNCTION public.fn_union_decide_leave(
  p_request_id uuid, p_approve boolean, p_actor_id uuid, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  r public.union_leave_requests%ROWTYPE;
  v_out jsonb;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'not_authorised' USING ERRCODE = '42501';
  END IF;
  IF p_approve IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'answer_required', 'message', 'Approve Or Decline The Request.');
  END IF;
  SELECT * INTO r FROM public.union_leave_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'request_not_found', 'message', 'That Request Was Not Found.');
  END IF;
  IF r.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'already_answered', 'status', r.status,
                              'message', 'That Request Was Already Answered.');
  END IF;
  IF p_approve THEN
    -- Refused here, the request stays open and its owner is not told he has left.
    v_out := smarter_private.club_leaves_union(r.union_id, r.club_id, p_actor_id, 'union_admin',
                                               COALESCE(r.reason, 'the club asked to leave'), false, true);
    IF v_out->>'error' = 'club_not_in_union' THEN
      UPDATE public.union_leave_requests SET status = 'withdrawn', reviewed_by = p_actor_id, reviewed_at = now() WHERE id = r.id;
    END IF;
    RETURN v_out || jsonb_build_object('club_name', r.club_name);
  END IF;
  PERFORM set_config('app.union_review_note', COALESCE(p_note, ''), true);
  UPDATE public.union_leave_requests SET status = 'denied', reviewed_by = p_actor_id, reviewed_at = now() WHERE id = r.id;
  PERFORM set_config('app.union_review_note', '', true);
  RETURN jsonb_build_object('success', true, 'club_id', r.club_id, 'club_name', r.club_name, 'status', 'denied');
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_union_decide_leave(uuid,boolean,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_decide_leave(uuid,boolean,uuid,text) TO service_role;

INSERT INTO public.ca_money_rpc_registry (proname, status, notes) VALUES
  ('fn_union_admit_club', 'approved', 'Moves no chips itself: it writes the membership, the club record''s union and rate, and the application. The membership''s own triggers, unchanged, refuse a club that still holds chips and pay its empty Spins and jackpot pools into its own bank (fn_close_club_wallets_on_union_join). Service role only.')
ON CONFLICT (proname) DO NOTHING;

-- THE ONE WAY IN. The membership's own guards close the club's games and refuse one that still holds
-- chips or has raked this week; whatever refuses, nothing at all has changed.
-- p_application_id: the open application this answers. Without one the caller vouches that the club's
-- own owner is asking.
CREATE FUNCTION public.fn_union_admit_club(
  p_union_id uuid, p_club_id uuid, p_rate numeric, p_actor_id uuid,
  p_application_id uuid DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_rate numeric := COALESCE(p_rate, 0.90);
  v_name text;
  v_other uuid;
  v_member uuid;
  v_is_new boolean;
  v_tables integer := 0;
  b jsonb;
  v_app public.union_applications%ROWTYPE;
  v_msg text;
  v_hint text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'not_authorised' USING ERRCODE = '42501';
  END IF;
  IF v_rate::text IN ('NaN', 'Infinity', '-Infinity') OR v_rate <= 0 OR v_rate > 1 THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_rate', 'message', 'The Club''s Rate Must Be Above 0 And At Most 100 Percent.');
  END IF;
  IF p_application_id IS NOT NULL THEN
    SELECT * INTO v_app FROM public.union_applications WHERE id = p_application_id FOR UPDATE;
    IF NOT FOUND OR v_app.union_id IS DISTINCT FROM p_union_id OR v_app.club_id IS DISTINCT FROM p_club_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'application_not_found', 'message', 'That Application Was Not Found.');
    END IF;
    IF v_app.status <> 'pending' THEN
      RETURN jsonb_build_object('success', false, 'error', 'already_answered', 'status', v_app.status,
                                'message', 'That Application Was Already Answered.');
    END IF;
  END IF;

  SELECT c.name INTO v_name FROM public.clubs c WHERE c.id = p_club_id;
  IF v_name IS NULL OR NOT EXISTS (SELECT 1 FROM public.unions u WHERE u.id = p_union_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'club_not_found', 'message', 'That Club Was Not Found.');
  END IF;
  SELECT uc.union_id INTO v_other FROM public.union_clubs uc
   WHERE uc.club_id = p_club_id AND uc.union_id <> p_union_id LIMIT 1;
  IF v_other IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'in_another_union', 'message', v_name || ' Is Already In Another Union.');
  END IF;

  v_is_new := NOT EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.union_id = p_union_id AND uc.club_id = p_club_id);
  IF v_is_new THEN
    b := public.fn_club_union_join_blockers(p_club_id);
    IF (b->>'rake_this_week')::boolean THEN
      RETURN jsonb_build_object('success', false, 'error', 'rake_this_week',
        'message', v_name || ' Has Taken Rake Of Its Own This Week And Cannot Join A Union Until The Week Turns. The Accounting Week Turns Monday At 12:00 AM Pacific. Nothing Was Changed.');
    END IF;
    IF NOT (b->>'is_empty')::boolean THEN
      RETURN jsonb_build_object('success', false, 'error', 'still_holds_chips', 'steps', b->'steps',
        'message', v_name || ' Still Holds Chips And Cannot Join A Union Yet. '
          || COALESCE((SELECT string_agg(format('%s. %s', s.n, s.step), ' ' ORDER BY s.n)
                         FROM jsonb_array_elements_text(b->'steps') WITH ORDINALITY s(step, n)), ''));
    END IF;
    SELECT count(*) INTO v_tables FROM public.tables t
     WHERE t.club_id = p_club_id AND t.tournament_id IS NULL AND NOT COALESCE(t.is_deleted, false)
       AND lower(COALESCE(t.status, '')) NOT IN ('closed', 'deleted');
  END IF;

  BEGIN
    -- An approval being finished: a membership already accepted only takes its rate.
    UPDATE public.union_clubs SET club_commission_rate = v_rate
     WHERE union_id = p_union_id AND club_id = p_club_id RETURNING id INTO v_member;
    IF v_member IS NULL THEN
      INSERT INTO public.union_clubs (union_id, club_id, club_commission_rate)
      VALUES (p_union_id, p_club_id, v_rate) RETURNING id INTO v_member;
    END IF;
    UPDATE public.clubs SET union_id = p_union_id, club_commission_rate = v_rate, auto_settlement_enabled = true
     WHERE id = p_club_id;
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_hint = PG_EXCEPTION_HINT;
    RETURN jsonb_build_object('success', false, 'error', 'refused',
      'message', btrim(v_msg || ' ' || COALESCE(v_hint, '')) || ' Nothing Was Changed.');
  END;

  UPDATE public.union_applications
     SET status = 'approved', reviewed_by = p_actor_id, reviewed_at = now(), review_note = NULLIF(btrim(p_note), '')
   WHERE union_id = p_union_id AND club_id = p_club_id AND status = 'pending';
  -- It has a union now, so what it asked of any other is over.
  UPDATE public.union_applications
     SET status = 'withdrawn', reviewed_at = now(), review_note = 'The Club Joined Another Union'
   WHERE club_id = p_club_id AND union_id <> p_union_id AND status = 'pending';

  IF v_is_new THEN
    PERFORM smarter_private.union_membership_notice('joined', v_member, p_union_id, p_club_id, NULL);
  END IF;
  RETURN jsonb_build_object('success', true, 'club_id', p_club_id, 'club_name', v_name, 'rate', v_rate,
                            'already_member', NOT v_is_new, 'tables_closed', v_tables);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_union_admit_club(uuid,uuid,numeric,uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_admit_club(uuid,uuid,numeric,uuid,uuid,text) TO service_role;

-- @probe-for: smarter_private.union_membership_notice
-- @probe-for: smarter_private.club_leaves_union
-- @probe-for: public.fn_union_expel_club
-- @probe-for: public.fn_union_release_club
-- @probe-for: public.fn_union_decide_leave
-- @probe-for: public.fn_union_admit_club
DO $probe$
DECLARE
  v_none uuid := gen_random_uuid();
BEGIN
  PERFORM smarter_private.union_membership_notice('applied', v_none, v_none, v_none, NULL);
  IF smarter_private.club_leaves_union(v_none, v_none, NULL, NULL, NULL, false, true)->>'error' IS DISTINCT FROM 'club_not_in_union'
     OR public.fn_union_expel_club(v_none, v_none)->>'error' IS DISTINCT FROM 'club_not_in_union'
     OR public.fn_union_release_club(v_none, v_none, NULL)->>'error' IS DISTINCT FROM 'club_not_in_union'
     OR public.fn_union_decide_leave(v_none, true, NULL)->>'error' IS DISTINCT FROM 'request_not_found'
     OR public.fn_union_admit_club(v_none, v_none, 0.9, NULL)->>'error' IS DISTINCT FROM 'club_not_found' THEN
    RAISE EXCEPTION 'a union door did not refuse a club that does not exist';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
