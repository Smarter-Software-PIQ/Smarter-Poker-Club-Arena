-- Explicit requests only. No historical SMS draft is consent to send a DM.
-- @replaces-md5: public.fn_club_promo_deposit_request(uuid,uuid)=00e6f78caf92acf8d68d363931735df7
-- @live-proof: position('INSERT INTO public.social_messages' IN pg_get_functiondef('public.fn_club_promo_deposit_request(uuid,uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('anon','public.fn_club_promo_deposit_request(uuid,uuid)','execute')
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
ALTER TABLE smarter_private.promo_deposit_requests ADD COLUMN dm_message_id uuid, ADD COLUMN dm_sent_at timestamptz, ADD COLUMN dm_recipient uuid;

CREATE OR REPLACE FUNCTION public.fn_club_promo_deposit_request(p_club_id uuid, p_campaign_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET lock_timeout TO '3s'
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  c smarter_private.promo_campaigns%ROWTYPE;
  v jsonb;
  v_host jsonb;
  v_id uuid;
  v_recipient uuid;
  v_conversation uuid;
  v_message uuid;
  v_sent timestamptz;
  v_previous uuid;
  v_told boolean := false;
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE = '28000';
  END IF;
  SELECT * INTO c FROM smarter_private.promo_campaigns p WHERE p.id = p_campaign_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('recorded', false, 'state', 'hidden'); END IF;
  -- One press at a time per player, so two cannot both be the first today.
  PERFORM pg_advisory_xact_lock(hashtextextended('promo-deposit-request:' || v_actor::text, 0));
  v := smarter_private.promo_campaign_verdict(c, v_actor, p_club_id);
  IF v ->> 'state' <> 'deposit' THEN RETURN jsonb_build_object('recorded', false, 'state', v ->> 'state'); END IF;
  v_host := smarter_private.promo_deposit_host(c.id, c.max_bonus, v_actor, p_club_id, 'player');

  INSERT INTO smarter_private.promo_deposit_requests AS q (campaign_id, club_id, user_id, period, scope, host_id)
  VALUES (c.id, p_club_id, v_actor, smarter_private.promo_campaign_period(c.cadence, now()), v_host ->> 'scope', (v_host ->> 'host_id')::uuid)
  ON CONFLICT ON CONSTRAINT promo_deposit_request_once DO UPDATE SET
    -- A double press is one ask; asking again brings a dismissed request back.
    times = LEAST(q.times + CASE WHEN q.last_asked_at <= now() - interval '1 minute' THEN 1 ELSE 0 END, 1000),
    last_asked_at = now(), dismissed_at = NULL, dismissed_by = NULL
  RETURNING q.id, q.dm_message_id, q.dm_sent_at, q.dm_recipient INTO v_id, v_message, v_sent, v_previous;

  -- Only a deliberate first deposit request sends a DM. Resolve the same
  -- private host as Owner Tools, never a client-supplied destination.
  IF c.kind = 'deposit_match' THEN
    IF v_host ->> 'scope' = 'club' THEN
      SELECT b.owner_id INTO v_recipient FROM public.clubs b WHERE b.id = p_club_id;
    ELSE
      v_recipient := (v_host ->> 'host_id')::uuid;
    END IF;
    IF v_recipient IS NULL OR v_recipient = v_actor OR EXISTS (
      SELECT 1 FROM public.messenger_blocked b WHERE
        (b.blocker_id=v_actor AND b.blocked_id=v_recipient) OR
        (b.blocker_id=v_recipient AND b.blocked_id=v_actor)
    ) THEN RAISE EXCEPTION 'Messaging unavailable' USING ERRCODE='42501'; END IF;
    PERFORM public.fn_ca_assert_player_action(v_actor,'social','first_deposit_request');
    PERFORM public.fn_ca_assert_player_action(v_recipient,'social','first_deposit_request');

    -- This receipt shares the request transaction and its player lock.
    -- The old bell timestamp says nothing about Messenger delivery.
    IF v_message IS NULL OR v_previous IS DISTINCT FROM v_recipient OR v_sent <= now() - interval '1 minute' THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('club-welcome-pair:'||least(v_actor::text,v_recipient::text)||':'||greatest(v_actor::text,v_recipient::text),0));
      SELECT t.id INTO v_conversation FROM public.social_conversations t
       WHERE NOT t.is_group AND NOT t.is_request AND t.context_entity_id IS NULL
         AND (SELECT count(*) FROM public.social_conversation_participants p WHERE p.conversation_id=t.id)=2
         AND (SELECT count(DISTINCT p.user_id) FROM public.social_conversation_participants p
              WHERE p.conversation_id=t.id AND p.context_entity_id IS NULL AND p.user_id IN (v_actor,v_recipient))=2
       ORDER BY t.last_message_at DESC NULLS LAST,t.id LIMIT 1;
      IF v_conversation IS NULL THEN
        INSERT INTO public.social_conversations(is_group,is_request) VALUES(false,false) RETURNING id INTO v_conversation;
        INSERT INTO public.social_conversation_participants(conversation_id,user_id)
          VALUES(v_conversation,v_actor),(v_conversation,v_recipient);
      END IF;
      INSERT INTO public.social_messages(conversation_id,sender_id,content,message_type,media_metadata)
      VALUES(v_conversation,v_actor,
        'I would like to request the '||trim_scale(c.match_percent)::text||'% First Deposit Bonus for '||
        (SELECT b.name FROM public.clubs b WHERE b.id=p_club_id)||'. My player number is '||
        COALESCE((SELECT p.player_number::text FROM public.profiles p WHERE p.id=v_actor),'unavailable')||'.',
        'text',jsonb_build_object('source','promo_deposit_request','request_id',v_id,'club_id',p_club_id))
      RETURNING id INTO v_message;
      IF v_message IS NULL THEN RAISE EXCEPTION 'No Messenger receipt'; END IF;
      UPDATE smarter_private.promo_deposit_requests SET dm_message_id=v_message,dm_sent_at=now(),dm_recipient=v_recipient WHERE id=v_id;
    END IF;
  END IF;
  PERFORM smarter_private.promo_reached(c.id, v_actor, p_club_id, 'started');

  -- The notice never decides whether the request is kept.
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM smarter_private.promo_deposit_requests q WHERE q.user_id = v_actor AND q.club_id = p_club_id
         AND q.scope = v_host ->> 'scope' AND q.host_id = (v_host ->> 'host_id')::uuid AND q.notified_at > now() - interval '24 hours') THEN
      UPDATE smarter_private.promo_deposit_requests q SET notified_at = now() WHERE q.id = v_id;
      INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
      SELECT o.user_id, 'bonus',
             COALESCE(public.fn_player_display_name(v_actor), 'A Player')
               || CASE c.kind WHEN 'deposit_match' THEN ' Wants To Make A First Deposit' ELSE ' Wants To Make A Deposit' END,
             CASE WHEN c.kind='deposit_match' THEN 'They Messaged You About The ' ELSE 'They Opened A Text To You About The ' END || trim_scale(c.match_percent)::text || '% ' || c.title || '. Open Promotions To See Who Is Waiting.',
             jsonb_build_object('source', 'promo_deposit_request', 'campaign_id', c.id, 'club_id', p_club_id, 'request_id', v_id),
             '/hub/club-arena/clubs/' || p_club_id::text || '/promotions'
        FROM (SELECT w.user_id FROM smarter_private.promo_club_owners(p_club_id) w WHERE v_host ->> 'scope' = 'club'
              UNION SELECT (v_host ->> 'host_id')::uuid WHERE v_host ->> 'scope' = 'agent') o;
      v_told := true;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
    v_told := false;
    RAISE WARNING 'deposit request notice for % failed: %', v_id, SQLERRM;
  END;
  RETURN jsonb_build_object('recorded', true, 'notified', v_told, 'messaged', v_message IS NOT NULL);
END
$fn$;

REVOKE ALL ON FUNCTION public.fn_club_promo_deposit_request(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_promo_deposit_request(uuid, uuid) TO authenticated;

-- @probe-for: public.fn_club_promo_deposit_request
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_club_promo_deposit_request(gen_random_uuid(), gen_random_uuid());
    RAISE EXCEPTION 'Signed Out Call Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
