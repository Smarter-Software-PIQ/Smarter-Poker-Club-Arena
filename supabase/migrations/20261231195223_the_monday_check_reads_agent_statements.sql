-- The Monday check reads agent statements too, a test account decides no real
-- cash-out, and the bell knows the three invoice payment notices (owner, 2026-12-31).
--
-- WHY. 1. The Monday close check compared payouts and union square-ups with the
-- books and never looked at agent statements, so 53 agents went without one for
-- the week of Dec 21 and nothing said so. It now reads them at 10 AM: every agent
-- has one, its players add up to its rake, and it agrees with the wallets. It
-- starts with the week that closes 2027-01-04, the first one every agent is due.
-- 2. Release tests borrow an admin seat in real clubs for minutes. The two
-- cash-out decisions now refuse such an account unless a test account owns the
-- club. A player taking back their own request is untouched.
-- 3. fn_notification_type_pref_key learns the three notices World Hub
-- 20261231194028 writes, so the Cashier switch governs them.
--
-- LOCKS: one small check-record table. MONEY: none moved. ENGINE: not used by it.
-- Regression: tests/the-monday-check-reads-agent-statements.law.test.ts.
--
-- @replaces-md5: public.fn_notification_type_pref_key(text)=ba36e16808966781ddefc4e1296ce8e8
-- @replaces-md5: smarter_private.weekly_close_record(uuid,timestamptz,text,jsonb,boolean)=c98c2176ced0edfdfc17db60a691a026
-- @replaces-md5: smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid)=3bdaa2d791ee76bf8436ced945cf1de6
-- @replaces-md5: public.fn_cashout_approve_v2(uuid,uuid,numeric,uuid,uuid,text)=6fecd34df575557d81966dc1166a2fc4
-- @replaces-md5: public.fn_cashout_release_v2(uuid,uuid,numeric,uuid,uuid,text)=3122994e23d96770a2f50e4fe6a191a6
-- @live-proof: md5(pg_get_functiondef('public.fn_notification_type_pref_key(text)'::regprocedure)) = '0c9bd92ae3d2ad25833ac7fc59096d0a' AND md5(pg_get_functiondef('smarter_private.weekly_close_record(uuid,timestamptz,text,jsonb,boolean)'::regprocedure)) = '0ea14ac2db380eb8948be98c4325fc5a' AND md5(pg_get_functiondef('smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid)'::regprocedure)) = '466ba6958205b75bc6f489e4cef1b741' AND md5(pg_get_functiondef('public.fn_cashout_approve_v2(uuid,uuid,numeric,uuid,uuid,text)'::regprocedure)) = 'dd343195d00fd99f587177138c207f9f' AND md5(pg_get_functiondef('public.fn_cashout_release_v2(uuid,uuid,numeric,uuid,uuid,text)'::regprocedure)) = '472d9b7b45eecc98325e87e73e0118bf'
-- @live-proof: to_regprocedure('smarter_private.weekly_close_check_agent_statements(uuid,timestamptz)') IS NOT NULL
-- @probe-exempt: public.fn_cashout_approve_v2 decides money for a signed-in cashier; the law test and the native proof exercise the refusal
-- @probe-exempt: public.fn_cashout_release_v2 decides money for a signed-in cashier; the law test and the native proof exercise the refusal

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF to_regprocedure('smarter_private.test_identity_in_real_club(uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'World Hub 20261231194028 must be installed first'; END IF;
  IF to_regprocedure('smarter_private.weekly_close_check_agent_statements(uuid,timestamptz)') IS NOT NULL THEN RAISE EXCEPTION 'weekly_close_check_agent_statements already exists'; END IF;
  IF md5(pg_get_functiondef('public.fn_notification_type_pref_key(text)'::regprocedure)) <> 'ba36e16808966781ddefc4e1296ce8e8' THEN RAISE EXCEPTION 'public.fn_notification_type_pref_key(text) is not the definition this was written against'; END IF;
  IF md5(pg_get_functiondef('smarter_private.weekly_close_record(uuid,timestamptz,text,jsonb,boolean)'::regprocedure)) <> 'c98c2176ced0edfdfc17db60a691a026' THEN RAISE EXCEPTION 'smarter_private.weekly_close_record(uuid,timestamptz,text,jsonb,boolean) is not the definition this was written against'; END IF;
  IF md5(pg_get_functiondef('smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid)'::regprocedure)) <> '3bdaa2d791ee76bf8436ced945cf1de6' THEN RAISE EXCEPTION 'smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid) is not the definition this was written against'; END IF;
  IF md5(pg_get_functiondef('public.fn_cashout_approve_v2(uuid,uuid,numeric,uuid,uuid,text)'::regprocedure)) <> '6fecd34df575557d81966dc1166a2fc4' THEN RAISE EXCEPTION 'public.fn_cashout_approve_v2(uuid,uuid,numeric,uuid,uuid,text) is not the definition this was written against'; END IF;
  IF md5(pg_get_functiondef('public.fn_cashout_release_v2(uuid,uuid,numeric,uuid,uuid,text)'::regprocedure)) <> '3122994e23d96770a2f50e4fe6a191a6' THEN RAISE EXCEPTION 'public.fn_cashout_release_v2(uuid,uuid,numeric,uuid,uuid,text) is not the definition this was written against'; END IF;
END $pre$;

ALTER TABLE smarter_private.weekly_close_checks DROP CONSTRAINT weekly_close_checks_part_check;
ALTER TABLE smarter_private.weekly_close_checks ADD CONSTRAINT weekly_close_checks_part_check
  CHECK (part IN ('payouts','square_ups','square_up_delivery','agent_statements')) NOT VALID;
ALTER TABLE smarter_private.weekly_close_checks VALIDATE CONSTRAINT weekly_close_checks_part_check;

CREATE OR REPLACE FUNCTION smarter_private.weekly_close_check_agent_statements(p_union uuid, p_period_end timestamptz)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 -- Reads only. Every agent but the club's own owner is due one statement a week.
 WITH due AS MATERIALIZED (
  SELECT c.name AS club, coalesce(nullif(btrim(p.display_name),''),p.username,'Agent') AS agent,
   EXISTS(SELECT FROM public.agent_weekly_statement_deliveries d WHERE d.agent_user_id=st.agent_user_id AND d.club_id=st.club_id AND d.period_end=p_period_end) AS sent,
   public.fn_agent_weekly_statement_build(st.agent_user_id,st.club_id,p_period_end) AS b
  FROM smarter_private.weekly_agent_statements st JOIN public.union_clubs uc ON uc.club_id=st.club_id AND uc.union_id=p_union
  JOIN public.clubs c ON c.id=st.club_id LEFT JOIN public.profiles p ON p.id=st.agent_user_id
  WHERE st.period_end=p_period_end AND st.agent_user_id IS DISTINCT FROM c.owner_id
 ), judged AS (
  SELECT club,agent,sent,b IS NULL AS unreadable,
   (b->'totals'->>'total_rake')::numeric IS DISTINCT FROM (SELECT coalesce(sum((l->>'rake')::numeric),0) FROM jsonb_array_elements(b->'lines') l) AS lines_off,
   (b->'reconciliation'->>'wallet_receipts_match')::boolean IS NOT TRUE OR (b->'reconciliation'->>'player_receipts_match')::boolean IS NOT TRUE AS receipts_off
  FROM due
 ), found AS (
  SELECT 'agent_statements_not_written' AS chk,1 AS n,'[]'::jsonb AS detail,'The weekly agent statements have not been written for this week.' AS says
   WHERE NOT EXISTS(SELECT FROM smarter_private.weekly_agent_statement_runs r WHERE r.period_end=p_period_end)
  UNION ALL
  SELECT x.chk,count(*)::int,jsonb_agg(jsonb_build_object('club',j.club,'agent',j.agent) ORDER BY j.club,j.agent),
   format('%s agent(s) %s: %s%s.',count(*),x.says,
    array_to_string((array_agg(j.agent||' ('||j.club||')' ORDER BY j.club,j.agent))[1:5],', '),CASE WHEN count(*)>5 THEN ' and '||(count(*)-5)||' more' ELSE '' END)
  FROM judged j JOIN (VALUES('agent_statement_not_delivered','did not get this week''s statement'),
    ('agent_statement_unreadable','have a statement that cannot be read'),
    ('agent_statement_lines_differ','have a statement whose players do not add up to its total rake'),
    ('agent_statement_receipts_differ','have a statement that does not match what the wallets were paid')) x(chk,says)
   ON CASE x.chk WHEN 'agent_statement_not_delivered' THEN NOT j.sent WHEN 'agent_statement_unreadable' THEN j.unreadable
    WHEN 'agent_statement_lines_differ' THEN NOT j.unreadable AND j.lines_off ELSE NOT j.unreadable AND j.receipts_off END
  GROUP BY x.chk,x.says
 )
 SELECT jsonb_build_object('ready',true,'all_match',NOT EXISTS(SELECT FROM found),
  'counts',(SELECT jsonb_build_object('agents',count(*),'delivered',count(*) FILTER(WHERE sent)) FROM judged),
  'findings',coalesce((SELECT jsonb_agg(jsonb_build_object('check',chk,'scope','union','count',n,'detail',detail,'summary',says) ORDER BY chk) FROM found),'[]'::jsonb))
$function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_check_agent_statements(uuid,timestamptz) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION smarter_private.weekly_close_record(p_union uuid, p_period_end timestamptz, p_part text, p_result jsonb, p_send boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  prev smarter_private.weekly_close_checks%ROWTYPE; v_match boolean := COALESCE((p_result->>'all_match')::boolean,false);
  v_sig text; v_key text; v_owner uuid; v_union_name text; v_label text; v_body text; v_post jsonb; v_told boolean := false;
  v_when text := to_char(now() AT TIME ZONE 'America/Chicago','Dy Mon FMDD FMHH12:MI AM')||' Chicago Time';
BEGIN
  SELECT u.owner_id, u.name INTO v_owner, v_union_name FROM public.unions u WHERE u.id=p_union;
  v_label := CASE p_part WHEN 'payouts' THEN 'Rakeback Payouts' WHEN 'square_ups' THEN 'Union Square-Ups' WHEN 'agent_statements' THEN 'Agent Statements' ELSE 'Square-Up Delivery' END;
  SELECT string_agg((x->>'check')||':'||(x->>'scope'),',' ORDER BY (x->>'check')||':'||(x->>'scope')) INTO v_sig
    FROM jsonb_array_elements(COALESCE(p_result->'findings','[]'::jsonb)) x;
  v_key := 'close-check:'||to_char(p_period_end AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI"Z"')||':'||p_union::text||':'||p_part;
  SELECT * INTO prev FROM smarter_private.weekly_close_checks w WHERE w.period_end=p_period_end AND w.union_id=p_union AND w.part=p_part;
  IF NOT p_send THEN
    RETURN jsonb_build_object('part',p_part,'all_match',v_match,'previous_all_match',prev.all_match,'findings',p_result->'findings','counts',p_result->'counts');
  END IF;

  INSERT INTO smarter_private.weekly_close_checks AS w(period_end,union_id,part,all_match,counts,findings,findings_signature)
  VALUES(p_period_end,p_union,p_part,v_match,COALESCE(p_result->'counts','{}'::jsonb),COALESCE(p_result->'findings','[]'::jsonb),v_sig)
  ON CONFLICT (period_end,union_id,part) DO UPDATE
    SET checked_at=clock_timestamp(), all_match=EXCLUDED.all_match, counts=EXCLUDED.counts, findings=EXCLUDED.findings,
        findings_signature=EXCLUDED.findings_signature;

  IF NOT v_match THEN
    BEGIN
      PERFORM public.fn_record_operational_alert('weekly-payout', v_key, 'MondayCloseCheckMismatch', 'firing', 'critical',
        jsonb_build_object('target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca','union_id',p_union,'period_end',p_period_end,'part',p_part,'findings',p_result->'findings','counts',p_result->'counts',
          'summary',format('Monday close check: %s for %s, week of %s, do not add up (%s finding(s)).',v_label,v_union_name,
            smarter_private.weekly_close_week_label(p_period_end),jsonb_array_length(COALESCE(p_result->'findings','[]'::jsonb)))));
      UPDATE public.operational_alert_events ev SET status='firing', severity='critical'
       WHERE ev.source='weekly-payout' AND ev.event_key=v_key AND (ev.status<>'firing' OR ev.severity IS DISTINCT FROM 'critical');
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    IF prev.period_end IS NULL OR prev.all_match OR prev.messaged_at IS NULL OR prev.findings_signature IS DISTINCT FROM v_sig THEN
      v_body := 'Monday Close Check: '||v_label||' Do Not Add Up'
        ||E'\n'||v_union_name||', Week Of '||smarter_private.weekly_close_week_label(p_period_end)
        ||COALESCE((SELECT string_agg(E'\n- '||(x->>'summary'), '' ORDER BY ord) FROM jsonb_array_elements(p_result->'findings') WITH ORDINALITY AS t(x,ord) WHERE ord<=10),'')
        ||CASE WHEN jsonb_array_length(p_result->'findings')>10 THEN E'\n- And '||(jsonb_array_length(p_result->'findings')-10)||' More' ELSE '' END
        ||E'\n\nChecked '||v_when||'. This check runs again every 30 minutes and posts here when it matches.';
      v_post := smarter_private.weekly_close_post(v_owner, v_body, 'weekly_close_check', 'Monday Close Check: '||v_label||' Do Not Add Up',
        COALESCE(p_result->'findings'->0->>'summary','A Monday close check found a mismatch.'),
        jsonb_build_object('union_id',p_union,'period_end',p_period_end,'part',p_part,'verdict','mismatch'));
      v_told := COALESCE((v_post->>'sent')::boolean,false);
      UPDATE smarter_private.weekly_close_checks SET flagged_at=COALESCE(flagged_at,now()), messaged_at=CASE WHEN v_told THEN now() ELSE messaged_at END, resolved_at=NULL
       WHERE period_end=p_period_end AND union_id=p_union AND part=p_part;
    END IF;
  ELSIF prev.period_end IS NOT NULL AND prev.all_match IS FALSE THEN
    UPDATE public.operational_alert_events ev
       SET status='resolved', payload=ev.payload||jsonb_build_object('resolved_at',now(),'resolution','the next Monday close check matched the books')
     WHERE ev.source='weekly-payout' AND ev.event_key=v_key AND ev.status='firing';
    IF prev.messaged_at IS NOT NULL THEN
      v_post := smarter_private.weekly_close_post(v_owner,
        'Monday Close Check: '||v_label||' Now Match The Books'||E'\n'||v_union_name||', Week Of '||smarter_private.weekly_close_week_label(p_period_end)
          ||E'\n\nChecked '||v_when||'.',
        'weekly_close_check', 'Monday Close Check: '||v_label||' Now Match', 'Everything the earlier check flagged now adds up.',
        jsonb_build_object('union_id',p_union,'period_end',p_period_end,'part',p_part,'verdict','matched'));
      v_told := COALESCE((v_post->>'sent')::boolean,false);
    END IF;
    UPDATE smarter_private.weekly_close_checks SET resolved_at=now() WHERE period_end=p_period_end AND union_id=p_union AND part=p_part;
  END IF;
  RETURN jsonb_build_object('part',p_part,'all_match',v_match,'previous_all_match',prev.all_match,'told_owner',v_told,
    'findings',jsonb_array_length(COALESCE(p_result->'findings','[]'::jsonb)));
END $function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_record(uuid,timestamptz,text,jsonb,boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION smarter_private.weekly_close_tick(p_now timestamptz DEFAULT now(), p_force boolean DEFAULT false, p_send boolean DEFAULT true, p_only_recipient uuid DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
-- MONDAY CLOSE CHECK AND WEEKLY SETTLEMENT SUMMARY (owner, 2026-12-03).
-- From the 4 AM Chicago Monday run until Saturday: once players are paid,
-- every payout is checked against the books; once square-ups are issued, the
-- square-up is checked; at 10 AM Monday every member club owner must have the
-- square-up in Messenger. Anything that does not add up is posted to the union
-- owner in Messenger and raised as a critical Production Alert (the next daily
-- digest picks up a new critical alert type); a failing part is re-checked
-- every run and the owner is told when it matches. On Monday, once rakeback is
-- paid and square-ups are issued (or by 10 AM), the union owner and every
-- member club owner get one settlement summary card. Moves no money, settles,
-- issues and repairs nothing.
DECLARE
  e timestamptz := public.fn_union_week_start(p_now); v_due timestamptz; v_ready3 boolean; v_ready4 boolean;
  u record; r jsonb; v_out jsonb := '[]'::jsonb; v_parts jsonb; v_del jsonb; v_sum jsonb; v_body text; v_post jsonb; rc uuid;
BEGIN
  v_due := public.fn_union_accounting_run_at(e);
  IF NOT p_force AND (p_now < v_due OR p_now >= v_due + interval '6 days') THEN
    RETURN NULL;
  END IF;
  IF p_send AND NOT pg_try_advisory_xact_lock(hashtextextended('weekly-close-check', 0)) THEN
    RETURN jsonb_build_object('skipped','already_running');
  END IF;

  FOR u IN SELECT un.id, un.owner_id, un.name FROM public.unions un
            WHERE EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.union_id=un.id) ORDER BY un.id
  LOOP
    v_parts := '[]'::jsonb; v_sum := '[]'::jsonb;
    v_ready3 := EXISTS (SELECT 1 FROM public.union_settlement_rounds s WHERE s.union_id=u.id AND s.period_end=e AND s.round_no=3);
    v_ready4 := EXISTS (SELECT 1 FROM public.union_settlement_rounds s WHERE s.union_id=u.id AND s.period_end=e AND s.round_no=4);

    IF v_ready3 THEN
      r := smarter_private.weekly_close_check_payouts(u.id, e);
      IF (r->>'ready')::boolean THEN v_parts := v_parts || smarter_private.weekly_close_record(u.id, e, 'payouts', r, p_send); END IF;
    END IF;
    IF v_ready4 THEN
      r := smarter_private.weekly_close_check_square_ups(u.id, e);
      IF (r->>'ready')::boolean THEN v_parts := v_parts || smarter_private.weekly_close_record(u.id, e, 'square_ups', r, p_send); END IF;
    END IF;
    -- Monday morning: every member club owner has this week's square-up.
    IF p_now >= v_due + interval '6 hours' THEN
      v_del := smarter_private.weekly_square_up_delivery_check(u.id, e);
      r := jsonb_build_object('ready',true,'all_match',(v_del->>'all_delivered')::boolean,
        'counts',jsonb_build_object('clubs',v_del->'clubs','delivered',v_del->'delivered'),
        'findings',CASE WHEN (v_del->>'all_delivered')::boolean THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object(
          'check','square_up_not_delivered_by_monday_morning','scope','union','count',jsonb_array_length(v_del->'missing'),'detail',v_del->'missing',
          'summary',format('By 10 AM Monday %s of %s club owner(s) did not have this week''s square-up in Messenger%s: %s.',
            jsonb_array_length(v_del->'missing'), v_del->>'clubs', CASE WHEN v_ready4 THEN '' ELSE ' (square-ups not issued yet)' END,
            (SELECT string_agg(m->>'club_name',', ') FROM jsonb_array_elements(v_del->'missing') m)))) END);
      v_parts := v_parts || smarter_private.weekly_close_record(u.id, e, 'square_up_delivery', r, p_send);
    END IF;

    -- Every agent has this week's statement, and its numbers agree with the books
    -- (2026-12-31). The first week every agent is due one closes 2027-01-04.
    IF p_now >= v_due + interval '6 hours' AND e >= timestamptz '2027-01-04 08:00:00+00' THEN
      r := smarter_private.weekly_close_check_agent_statements(u.id, e);
      v_parts := v_parts || smarter_private.weekly_close_record(u.id, e, 'agent_statements', r, p_send);
    END IF;

    -- The weekly settlement summary, once per recipient, on Monday.
    IF v_ready3 AND (v_ready4 OR p_now >= v_due + interval '6 hours') AND (p_force OR p_now < v_due + interval '1 day') THEN
      FOR rc IN SELECT DISTINCT x FROM (SELECT u.owner_id AS x UNION SELECT cl.owner_id FROM public.union_clubs uc JOIN public.clubs cl ON cl.id=uc.club_id
                                         WHERE uc.union_id=u.id) z WHERE x IS NOT NULL AND (p_only_recipient IS NULL OR x=p_only_recipient)
      LOOP
        CONTINUE WHEN EXISTS (SELECT 1 FROM smarter_private.weekly_settlement_summaries s WHERE s.period_end=e AND s.union_id=u.id AND s.recipient_id=rc);
        v_body := smarter_private.weekly_settlement_summary_body(rc, u.id, e);
        CONTINUE WHEN v_body IS NULL;
        IF NOT p_send THEN
          v_sum := v_sum || jsonb_build_object('recipient',rc,'body',v_body);
          CONTINUE;
        END IF;
        INSERT INTO smarter_private.weekly_settlement_summaries(period_end,union_id,recipient_id,body) VALUES(e,u.id,rc,v_body)
        ON CONFLICT DO NOTHING;
        CONTINUE WHEN NOT FOUND;
        v_post := smarter_private.weekly_close_post(rc, v_body, 'weekly_settlement_summary',
          'Weekly Settlement Summary', 'Week Of '||smarter_private.weekly_close_week_label(e)||': who owes whom and what is marked paid.',
          jsonb_build_object('union_id',u.id,'period_end',e));
        UPDATE smarter_private.weekly_settlement_summaries
           SET conversation_id=(v_post->>'conversation_id')::uuid, message_id=(v_post->>'message_id')::uuid, notification_id=(v_post->>'notification_id')::uuid
         WHERE period_end=e AND union_id=u.id AND recipient_id=rc;
        v_sum := v_sum || jsonb_build_object('recipient',rc,'sent',v_post->'sent');
      END LOOP;
    END IF;
    v_out := v_out || jsonb_build_object('union_id',u.id,'players_paid',v_ready3,'square_ups_issued',v_ready4,'parts',v_parts,'summaries',v_sum);
  END LOOP;
  RETURN jsonb_build_object('ran',true,'period_end',e,'due',v_due,'observed_at',p_now,'unions',v_out);
END $function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_cashout_approve_v2(p_cashout_id uuid, p_club_id uuid, p_amount numeric, p_expected_actor_id uuid, p_op_id uuid, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 -- Release testing borrows a seat in real clubs. It never decides a real player's cash-out.
 IF smarter_private.test_identity_in_real_club(auth.uid(),p_club_id) THEN
  RAISE EXCEPTION 'cashier_test_identity_cannot_decide' USING ERRCODE='42501';
 END IF;
 RETURN public.fn_cashier_cashout_transition('approval',p_club_id,p_cashout_id,p_amount,p_expected_actor_id,p_op_id,p_note);
END $function$;
REVOKE ALL ON FUNCTION public.fn_cashout_approve_v2(uuid,uuid,numeric,uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cashout_approve_v2(uuid,uuid,numeric,uuid,uuid,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_cashout_release_v2(p_cashout_id uuid, p_club_id uuid, p_amount numeric, p_expected_actor_id uuid, p_op_id uuid, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 -- Release testing borrows a seat in real clubs. It never decides a real player's cash-out.
 IF smarter_private.test_identity_in_real_club(auth.uid(),p_club_id)
  AND NOT EXISTS(SELECT FROM public.cashout_requests c WHERE c.id=p_cashout_id AND c.player_id=auth.uid()) THEN
  RAISE EXCEPTION 'cashier_test_identity_cannot_decide' USING ERRCODE='42501';
 END IF;
 RETURN public.fn_cashier_cashout_transition('release',p_club_id,p_cashout_id,p_amount,p_expected_actor_id,p_op_id,p_note);
END $function$;
REVOKE ALL ON FUNCTION public.fn_cashout_release_v2(uuid,uuid,numeric,uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cashout_release_v2(uuid,uuid,numeric,uuid,uuid,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_notification_type_pref_key(p_type text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT m.pref_key
  FROM (VALUES
      ('new_message', 'new_message'),
      ('incoming_call', 'incoming_call'),
      ('missed_call', 'missed_call'),
      ('friend_request', 'friend_request'),
      ('friend_accept', 'friend_accept'),
      ('new_follow', 'new_follow'),
      ('like', 'like'),
      ('comment', 'comment'),
      ('mention', 'mention'),
      ('live', 'live'),
      ('live_invite', 'live_invite'),
      ('live_gift', 'live_gift'),
      ('video_library_upload', 'video_library_upload'),
      ('home_game_new', 'home_game_new'),
      ('home_game_rsvp', 'home_game_rsvp'),
      ('home_game_reminder', 'home_game_reminder'),
      ('home_game_cancelled', 'home_game_cancelled'),
      ('home_group_announcement', 'home_group_announcement'),
      ('home_group_friend_joined', 'home_group_friend_joined'),
      ('home_group_request', 'home_group_request'),
      ('home_game_review', 'home_game_review'),
      ('home_host_tips', 'home_host_tips'),
      ('home_game_review_prompt', 'home_game_review'),
      ('home_local_demand', 'home_host_tips'),
      ('home_host_invite', 'home_host_tips'),
      ('club_announcement', 'club_announcement'),
      ('table_invite', 'table_invite'),
      ('seat_open', 'seat_open'),
      ('tournament_starting', 'tournament_starting'),
      ('nightly_invites', 'nightly_invites'),
      ('trivia_challenges', 'trivia_challenges'),
      ('late_reg_closing', 'late_reg_closing'),
      ('venue_alert', 'venue_alert'),
      ('personal_assistant_audit_complete', 'personal_assistant_audit_complete'),
      ('personal_assistant_review_due', 'personal_assistant_review_due'),
      ('personal_assistant_weekly_digest', 'personal_assistant_weekly_digest'),
      ('diamond_received', 'diamond_received'),
      ('bonus', 'bonus'),
      ('achievement', 'achievement'),
      ('daily_challenge', 'daily_challenge'),
      ('academy_reminder', 'academy_reminder'),
      ('vip', 'vip'),
      ('venue_claim', 'venue_claim'),
      ('system', 'system'),
      ('cashier', 'cashier'),
      ('home_game_late', 'home_game_rsvp'),
      ('home_game_live', 'live'),
      ('home_game_new_followed', 'home_game_new'),
      ('home_game_seat', 'home_game_rsvp'),
      ('home_game_table', 'home_group_announcement'),
      ('home_game_waitlist_promoted', 'home_game_rsvp'),
      ('trivia_challenge_accepted', 'trivia_challenges'),
      ('trivia_challenge_received', 'trivia_challenges'),
      ('message', 'new_message'),
      ('dm', 'new_message'),
      ('messenger_message', 'new_message'),
      ('call_incoming', 'incoming_call'),
      ('call_missed', 'missed_call'),
      ('friend_accepted', 'friend_accept'),
      ('follow', 'new_follow'),
      ('follow_request', 'new_follow'),
      ('page_like', 'like'),
      ('post_like', 'like'),
      ('home_post_like', 'like'),
      ('page_comment', 'comment'),
      ('post_comment', 'comment'),
      ('reply', 'comment'),
      ('home_post_comment', 'comment'),
      ('page_mention', 'mention'),
      ('tag', 'mention'),
      ('reel_like', 'like'),
      ('reel_comment', 'comment'),
      ('live_started', 'live'),
      ('going_live', 'live'),
      ('home_game_rsvp_confirmed', 'home_game_rsvp'),
      ('home_game_new_follower', 'home_group_friend_joined'),
      ('home_game_host_broadcast', 'home_group_announcement'),
      ('home_group_announcement_followed', 'home_group_announcement'),
      ('home_group_approved', 'home_group_request'),
      ('home_group_pending_request', 'home_group_request'),
      ('home_group_banned', 'home_group_request'),
      ('home_group_hidden', 'home_group_request'),
      ('home_group_stale_warning', 'home_group_request'),
      ('home_badges_earned', 'achievement'),
      ('venue_claim_approved', 'venue_claim'),
      ('vip_lapse', 'vip'),
      ('vip_stipend', 'vip'),
      ('page_completion_nudge', 'system'),
      ('welcome_back_chips', 'bonus'),
      ('promo_play_through', 'bonus'),
      ('welcome_back_club_nudge', 'bonus'),
      ('welcome_back_play_nudge', 'bonus'),
      ('ticket_received', 'bonus'),
      ('ticket_cancelled', 'bonus'),
      ('late_reg', 'late_reg_closing'),
      ('game_threshold', 'venue_alert'),
      ('geofence_alert', 'venue_alert'),
      ('pnm_follow_update', 'venue_alert'),
      ('page_update', 'venue_alert'),
      ('waitlist_seat_open', 'seat_open'),
      ('waitlist_offer_expired', 'seat_open'),
      ('waitlist_ready', 'seat_open'),
      ('seat_available', 'seat_open'),
      ('cashout_request', 'cashier'),
      ('cashout_request_escrow', 'cashier'),
      ('cashout_overdue', 'cashier'),
      ('cashout_prebreach_warning', 'cashier'),
      ('cashout_approved', 'cashier'),
      ('cashout_cancelled', 'cashier'),
      ('cashout_denied', 'cashier'),
      ('cashout_expired_refund', 'cashier'),
      ('credit_request', 'cashier'),
      ('credit_approved', 'cashier'),
      ('credit_denied', 'cashier'),
      ('credit_cancelled', 'cashier'),
      ('settlement_dispute_filed', 'cashier'),
      ('dispute_resolved', 'cashier'),
      ('accounting_invoice', 'cashier'),
      ('weekly_rakeback_credit', 'cashier'),
      ('agent_weekly_statement', 'cashier'),
      ('invoice_reminder', 'cashier'),
      ('invoice_payment_reported', 'cashier'),
      ('invoice_payment_corrected', 'cashier'),
      ('invoice_payment_not_received', 'cashier'),
      ('diamond_spin_settlement', 'cashier'),
      ('diamond_spin_owner_credit', 'cashier'),
      ('chip_request', 'cashier'),
      ('notice_board_mention', 'club_announcement'),
      ('notice_board_reply', 'club_announcement'),
      ('club_invite_joined', 'club_announcement'),
      ('club_join_request', 'club_announcement'),
      ('club_member_left', 'club_announcement'),
      ('club_role_changed', 'club_announcement'),
      ('member_joined', 'club_announcement'),
      ('club_security', 'system'),
      ('tournament_blinding_off', 'tournament_starting'),
      ('tournament_resumed', 'tournament_starting'),
      ('tournament_cash', 'tournament_starting'),
      ('tournament_reminder_15m', 'tournament_starting'),
      ('tournament_reminder_2m', 'tournament_starting'),
      ('trivia_nightly_reminder', 'tournament_starting'),
      ('trivia_round_open', 'tournament_starting'),
      ('trivia_nightly_invite', 'nightly_invites'),
      ('bankroll_challenge_ended', 'daily_challenge'),
      ('rakeback_received', 'cashier'),
      ('settlement', 'cashier'),
      ('financial_attestation', 'cashier'),
      ('accounting_invoice_detail', 'cashier'),
      ('financial_digest', 'cashier'),
      ('club_monthly_pnl', 'cashier'),
      ('financial_incident', 'cashier'),
      ('weekly_payout_report', 'cashier'),
      ('union_statements_issued', 'cashier'),
      ('weekly_horse_promo_report', 'cashier'),
      ('weekly_settlement_summary', 'cashier'),
      ('club_invite_signup', 'club_announcement'),
      ('club_invite_verified', 'club_announcement'),
      ('weekly_wire_published', 'system'),
      ('monthly_magazine_published', 'system'),
      -- Types main named on 2026-12-18 (#13733, #13752); the client map lists them,
      -- so the bell switch governs them here too.
      ('engine_break_failed', 'system'),
      ('engine_break_recovered', 'system'),
      ('estate_digest', 'system'),
      ('financial_incident_resolved', 'cashier'),
      ('guarantee_bank_short', 'cashier'),
      ('guarantee_bank_recovered', 'cashier'),
      ('accounting_correction', 'cashier'),
      ('cashier_cashout', 'cashier'),
      ('cashout_requested', 'cashier'),
      ('credit_limit_change', 'cashier'),
      ('commission_claimed', 'cashier'),
      ('union_invoice', 'cashier'),
      ('union_invoice_disputed', 'cashier'),
      ('relaunch_chips_landed', 'bonus'),
      ('announcement_chips_landed', 'bonus'),
      ('vip_renewal_chips', 'vip'),
      ('bankroll_challenge_completed', 'daily_challenge'),
      ('club_ownership_transferred', 'club_announcement'),
      ('player_announcement', 'club_announcement'),
      ('home_game_digest', 'home_group_announcement'),
      ('venue_claim_rejected', 'venue_claim'),
      ('your_turn', 'seat_open'),
      ('your_turn_reminder', 'seat_open'),
      ('time_bank_active', 'seat_open'),
      ('hand_won', 'achievement'),
      ('hand_of_the_day', 'achievement'),
      ('ban_appeal_approved', 'system'),
      ('ban_appeal_denied', 'system'),
      ('moderation_action', 'system'),
      ('moderation_auto_hide', 'system'),
      ('daily_login', 'bonus'),
      ('streak_reward', 'achievement'),
      ('trivia_entry', 'tournament_starting'),
      ('home_group_ownership_transferred', 'home_group_announcement'),
      ('home_invite_redeemed', 'home_group_friend_joined'),
      ('referral_agent_goal_reached', 'club_announcement'),
      ('agent_upgrade_request', 'club_announcement'),
      ('agent_upgrade_approved', 'club_announcement'),
      ('agent_upgrade_declined', 'club_announcement')
  ) AS m(notification_type, pref_key)
  WHERE m.notification_type = btrim(p_type)
$function$;

-- @probe-for: public.fn_notification_type_pref_key
DO $probe$
BEGIN
  PERFORM public.fn_notification_type_pref_key('invoice_payment_reported');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.weekly_close_check_agent_statements
DO $probe$
BEGIN
  PERFORM smarter_private.weekly_close_check_agent_statements('00000000-0000-0000-0000-000000000000'::uuid, now());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.weekly_close_record
DO $probe$
BEGIN
  PERFORM smarter_private.weekly_close_record('00000000-0000-0000-0000-000000000000'::uuid, now(), 'agent_statements', '{}'::jsonb, false);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.weekly_close_tick
DO $probe$
BEGIN
  PERFORM smarter_private.weekly_close_tick(timestamptz '2020-01-01 00:00:00+00', false, false, NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
