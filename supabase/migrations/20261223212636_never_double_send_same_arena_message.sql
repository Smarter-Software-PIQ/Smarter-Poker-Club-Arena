-- 20261223212636_never_double_send_same_arena_message.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- NEVER DOUBLE-SEND THE SAME ARENA ONBOARDING MESSAGE IN A CONVERSATION.
--
-- OWNER ORDER (Dan, 2026-12-23 15:22 America/Chicago):
--   "never double send the same message, only send it once. (see attached image)"
--
-- ROOT CAUSE:
--   smarter_private.on_auth_sign_in() sends kings_phone_offer on login #2 and
--   enqueues arena_phone_reminder on login #3. Both kinds render identical text
--   in smarter_private.arena_copy(), and smarter_private.deliver_arena_message()
--   only checked prior messages for kings_phone_offer (not arena_phone_reminder
--   or by rendered message content), causing identical back-to-back DMs.
--
-- FIX:
--   Hard-codes a duplicate-body guard inside smarter_private.deliver_arena_message()
--   right after rendering body: if a non-deleted social_messages row from the
--   same sender in the same conversation already has the exact same trimmed
--   content, skip delivery (refusal := 'already_sent_same_message',
--   outcome := 'skipped') with zero DM insert and zero push_outbox enqueue.
--
-- LOCKS: none on any table. MONEY: none moved.
-- ROLLBACK: restore prior smarter_private.deliver_arena_message body.
--
-- @replaces-md5: smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)=3a2155d79a08ca2d9d585e5a2e18f37b
-- @live-proof: position('NEVER_DOUBLE_SEND_SAME_MESSAGE_20261223' in pg_get_functiondef('smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)'::regprocedure)) > 0 AND position('already_sent_same_message' in pg_get_functiondef('smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)', '3a2155d79a08ca2d9d585e5a2e18f37b')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'never-double-send-20261223: pre-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $pin$;

DO $edit_deliver$
DECLARE
  v_def text;
  v_acl aclitem[];
  v_old text;
  v_new text;
BEGIN
  v_def := pg_get_functiondef('smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)'::regprocedure);
  SELECT p.proacl INTO v_acl
    FROM pg_proc p
   WHERE p.oid = 'smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)'::regprocedure;

  v_old := $old$    body:=smarter_private.arena_copy(job.kind,lang,job.variant,actor.screen_name,phone,spin,club);
    INSERT INTO public.social_messages(conversation_id,sender_id,content,message_type,media_metadata)
     VALUES(thread,sender,body,'text',jsonb_strip_nulls(jsonb_build_object('kind',job.kind,'variant',job.variant,
      'locale',lang,'club_id',club,'free_spin',spin,'login_number',CASE WHEN offer THEN 2 WHEN phone THEN 3 END)))
      RETURNING id INTO STRICT msg;
    IF reminder AND actor.push_ok THEN
      INSERT INTO public.push_outbox(recipient_user_id,title,body,url,tag,event,status,related_entity_id)
        VALUES(player,(ARRAY['Message from ','Mensaje de ','Mensagem de ','Message de '])
          [array_position(ARRAY['en','es','pt','fr'],lang)]||sender_name,body,
          '/hub/messenger?c='||thread,'msg-'||thread,'new_message','pending',msg)
        RETURNING id,status INTO push_id,push_state;
    END IF;
    IF welcome THEN
      PERFORM smarter_private.enqueue_arena_message(player,'arena_spin_reminder',
        job.created_at+interval '24 hours');
      PERFORM smarter_private.enqueue_arena_message(player,'arena_welcome_back',job.created_at+CASE WHEN job.variant='A' THEN interval '7 days' ELSE interval '169 hours' END);
    ELSIF phone AND spin THEN
      UPDATE public.arena_onboarding_deliveries SET status='skipped',reason='combined',decided_at=now()
        WHERE user_id=player AND kind='arena_spin_reminder' AND status='pending';
    END IF;$old$;

  v_new := $new$    body:=smarter_private.arena_copy(job.kind,lang,job.variant,actor.screen_name,phone,spin,club);
    -- NEVER_DOUBLE_SEND_SAME_MESSAGE_20261223: never send the exact same message
    -- body twice in the same conversation from the same sender.
    IF EXISTS(
      SELECT 1 FROM public.social_messages m
       WHERE m.conversation_id=thread AND m.sender_id=sender
         AND NOT coalesce(m.is_deleted,false)
         AND btrim(coalesce(m.content,''))=btrim(coalesce(body,''))
    ) THEN
      refusal:='already_sent_same_message';
      outcome:='skipped';
    ELSE
      INSERT INTO public.social_messages(conversation_id,sender_id,content,message_type,media_metadata)
       VALUES(thread,sender,body,'text',jsonb_strip_nulls(jsonb_build_object('kind',job.kind,'variant',job.variant,
        'locale',lang,'club_id',club,'free_spin',spin,'login_number',CASE WHEN offer THEN 2 WHEN phone THEN 3 END)))
        RETURNING id INTO STRICT msg;
      IF reminder AND actor.push_ok THEN
        INSERT INTO public.push_outbox(recipient_user_id,title,body,url,tag,event,status,related_entity_id)
          VALUES(player,(ARRAY['Message from ','Mensaje de ','Mensagem de ','Message de '])
            [array_position(ARRAY['en','es','pt','fr'],lang)]||sender_name,body,
            '/hub/messenger?c='||thread,'msg-'||thread,'new_message','pending',msg)
          RETURNING id,status INTO push_id,push_state;
      END IF;
      IF welcome THEN
        PERFORM smarter_private.enqueue_arena_message(player,'arena_spin_reminder',
          job.created_at+interval '24 hours');
        PERFORM smarter_private.enqueue_arena_message(player,'arena_welcome_back',job.created_at+CASE WHEN job.variant='A' THEN interval '7 days' ELSE interval '169 hours' END);
      ELSIF phone AND spin THEN
        UPDATE public.arena_onboarding_deliveries SET status='skipped',reason='combined',decided_at=now()
          WHERE user_id=player AND kind='arena_spin_reminder' AND status='pending';
      END IF;
    END IF;$new$;

  IF strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'never-double-send-20261223: anchor not found in deliver_arena_message';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = 'smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)'::regprocedure
       AND p.proacl IS NOT DISTINCT FROM v_acl
  ) THEN
    RAISE EXCEPTION 'never-double-send-20261223: ACL drifted on deliver_arena_message';
  END IF;
END $edit_deliver$;

-- @probe-for: smarter_private.deliver_arena_message
DO $verify$
DECLARE
  v_job public.arena_onboarding_deliveries;
  v_res text;
BEGIN
  BEGIN
    v_job.user_id := gen_random_uuid();
    v_job.kind := 'arena_phone_reminder';
    v_job.variant := 'B';
    v_job.created_at := now();
    v_job.due_at := now();
    v_job.status := 'pending';
    v_job.attempts := 0;

    v_res := smarter_private.deliver_arena_message(v_job);
    IF v_res IS DISTINCT FROM 'skipped' THEN
      RAISE EXCEPTION 'verify: deliver_arena_message expected skipped for unknown player, got %', v_res;
    END IF;

    IF position('NEVER_DOUBLE_SEND_SAME_MESSAGE_20261223' in pg_get_functiondef('smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)'::regprocedure)) = 0 THEN
      RAISE EXCEPTION 'verify: deliver_arena_message missing duplicate-body guard';
    END IF;

    IF has_function_privilege('authenticated', 'smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)', 'EXECUTE')
       OR has_function_privilege('anon', 'smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)', 'EXECUTE') THEN
      RAISE EXCEPTION 'verify: deliver_arena_message must not be executable by anon or authenticated';
    END IF;

    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'probe-unwind' THEN
      RAISE;
    END IF;
  END;
END $verify$;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)', 'c69f383b1f829faeb39e0ac622755017')
  ) AS installed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'never-double-send-20261223: post-image mismatch on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $postimage$;

COMMIT;
