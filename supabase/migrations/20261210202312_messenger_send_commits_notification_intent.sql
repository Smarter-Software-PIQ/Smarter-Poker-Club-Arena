-- A message send commits its notification intent before reporting success.
--
-- The six-argument send RPC commits social_messages and its sender/request
-- receipt. World Hub then used best-effort notifyNewMessage only when replayed
-- was false. A crash or queue failure in that second phase left a committed
-- message permanently silent, because retry deliberately skipped the fan-out.
-- The observed December 10 phone messages were delivered to Notification
-- Center; this repairs the separately reproduced commit gap, not iOS sound.
--
-- This required seven-argument overload calls the unchanged owning send RPC
-- inside this same PostgreSQL transaction. The server supplies its existing
-- safe attachment preview; the database derives sender identity and recipients.
-- Message, bell rows, pending push rows and their durable IDs commit together.
-- Provider delivery remains outside the transaction in the existing push path.
--
-- Install this database contract first through protected Apply Merged Migration.
-- Read back its exact body/ACL/column proof before publishing the dependent Hub.
-- The older six-argument API remains compatible. NULL delivery IDs identify
-- legacy receipts and never cause historical notifications to be replayed.
-- No new worker, schedule, financial writer or migration-time backfill.
--
-- @live-proof: SELECT to_regprocedure('public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb,text)') IS NOT NULL AND to_regprocedure('public.fn_claim_message_push(uuid,uuid)') IS NOT NULL AND NOT has_function_privilege('authenticated','public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb,text)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_claim_message_push(uuid,uuid)','EXECUTE') AND has_function_privilege('service_role','public.fn_claim_message_push(uuid,uuid)','EXECUTE') AS ok;

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef(
       'public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb)'::regprocedure))
       IS DISTINCT FROM 'bc983bbf725dd3407aa6bc8bc7f32bfd' THEN
    RAISE EXCEPTION 'messenger_send_source_changed' USING ERRCODE='55000';
  END IF;
  IF to_regprocedure('public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb,text)') IS NOT NULL
     OR to_regprocedure('public.fn_claim_message_push(uuid,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'messenger_notification_contract_already_exists' USING ERRCODE='55000';
  END IF;
  IF has_function_privilege('anon','public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb)','EXECUTE')
     OR has_function_privilege('authenticated','public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb)','EXECUTE') THEN
    RAISE EXCEPTION 'messenger_legacy_send_access_changed' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class
      WHERE oid='public.messenger_send_requests'::regclass AND relrowsecurity)
     OR has_table_privilege('anon','public.messenger_send_requests','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated','public.messenger_send_requests','SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'messenger_send_receipt_access_changed' USING ERRCODE='42501';
  END IF;
END;
$preimage$;

-- Nullable and no rewrite/default: the 863-row production receipt table was
-- 303 KB at inspection. No foreign key or lock is added to live player tables.
ALTER TABLE public.messenger_send_requests ADD COLUMN notification_ids uuid[];
ALTER TABLE public.messenger_send_requests
  ADD CONSTRAINT messenger_send_notification_ids_one_dimension
  CHECK (notification_ids IS NULL OR (
    COALESCE(array_ndims(notification_ids),1)=1
    AND array_position(notification_ids,NULL::uuid) IS NULL)) NOT VALID;
ALTER TABLE public.messenger_send_requests
  VALIDATE CONSTRAINT messenger_send_notification_ids_one_dimension;
COMMENT ON COLUMN public.messenger_send_requests.notification_ids IS
  'NULL: legacy send without notification proof. Empty: intentional no-notify send. Otherwise stable notification/outbox IDs committed with this message; retained across delivery-history pruning.';

CREATE OR REPLACE FUNCTION public.fn_send_message_once(
  p_conversation_id uuid, p_sender_id uuid, p_request_id uuid,
  p_content text, p_message_type text, p_metadata jsonb,
  p_notification_preview text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog','public','extensions'
AS $function$
DECLARE
  v_result jsonb;
  v_receipt public.messenger_send_requests%ROWTYPE;
  v_message_id uuid;
  v_recipient uuid;
  v_notification_id uuid;
  v_ids uuid[] := ARRAY[]::uuid[];
  v_name text;
  v_avatar text;
  v_title text;
  v_url text;
  v_call_receipt boolean := COALESCE(
    left(p_content,length('[CALL_RECEIPT]'))='[CALL_RECEIPT]',false);
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'Message Notification Send Is Server Only' USING ERRCODE='42501';
  END IF;
  IF NOT v_call_receipt AND (
       p_notification_preview IS NULL OR length(p_notification_preview)=0
       OR length(p_notification_preview)>500) THEN
    RAISE EXCEPTION 'Invalid Message Notification Preview' USING ERRCODE='22023';
  END IF;

  -- No second commit: the original function's sender participation lock and
  -- sender/request receipt lock remain held through this entire call.
  v_result := public.fn_send_message_once(
    p_conversation_id,p_sender_id,p_request_id,p_content,p_message_type,p_metadata);
  v_message_id := (v_result->>'message_id')::uuid;
  IF v_result->>'success' IS DISTINCT FROM 'true' OR v_message_id IS NULL THEN
    RAISE EXCEPTION 'Message Persistence Was Not Confirmed' USING ERRCODE='23514';
  END IF;
  SELECT * INTO STRICT v_receipt FROM public.messenger_send_requests
   WHERE sender_id=p_sender_id AND request_id=p_request_id FOR UPDATE;
  IF v_receipt.message_id IS DISTINCT FROM v_message_id
     OR v_receipt.conversation_id IS DISTINCT FROM p_conversation_id THEN
    -- INSERT/UPDATE triggers can silently return NULL; a successful SQL call
    -- is not proof that the message and request receipt actually persisted.
    RAISE EXCEPTION 'Message Receipt Does Not Match Persisted Message' USING ERRCODE='23514';
  END IF;

  IF v_result->>'replayed'='true' THEN
    -- The durable IDs survive ordinary notification/outbox retention. Never
    -- recreate an old event merely because those delivery rows were pruned.
    -- NULL is a pre-rollout receipt, not permission to backfill old messages.
    RETURN v_result || jsonb_build_object(
      'notifications_committed',v_receipt.notification_ids IS NOT NULL,
      'push_outbox_ids',to_jsonb(COALESCE(v_receipt.notification_ids,ARRAY[]::uuid[])));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.social_messages m WHERE m.id=v_message_id
      AND m.sender_id=p_sender_id AND m.conversation_id=p_conversation_id
      AND m.request_id=p_request_id AND m.content=p_content
      AND COALESCE(m.message_type,'text')=COALESCE(NULLIF(p_message_type,''),'text')
  ) THEN
    RAISE EXCEPTION 'Message Payload Was Not Persisted' USING ERRCODE='23514';
  END IF;

  IF NOT v_call_receipt THEN
    SELECT COALESCE(NULLIF(p.username,''),'Someone'),p.avatar_url
      INTO v_name,v_avatar FROM public.profiles p WHERE p.id=p_sender_id;
    v_title := left('Message from '||COALESCE(v_name,'Someone'),120);
    v_url := '/hub/messenger?c='||p_conversation_id::text;

    FOR v_recipient IN
      SELECT p.user_id FROM public.social_conversation_participants p
       WHERE p.conversation_id=p_conversation_id AND p.user_id<>p_sender_id
       ORDER BY p.user_id FOR SHARE
    LOOP
      -- The real visibility predicate excludes deleted or private document
      -- messages. No client-supplied recipient list or display identity is used.
      IF NOT public.fn_messenger_message_visible_to(v_message_id,v_recipient) THEN
        CONTINUE;
      END IF;
      v_notification_id := md5('messenger-message-notification:'||
        v_message_id::text||':'||v_recipient::text)::uuid;

      INSERT INTO public.notifications
        (id,user_id,type,title,message,action_url,link,data,actor_id,read,is_read)
      VALUES
        (v_notification_id,v_recipient,'new_message',v_title,p_notification_preview,v_url,v_url,
         jsonb_build_object('conversationId',p_conversation_id,'senderId',p_sender_id,
                            'message_id',v_message_id,'_push','message_receipt'),
         p_sender_id,false,false);
      IF NOT EXISTS (
        SELECT 1 FROM public.notifications n WHERE n.id=v_notification_id
         AND n.user_id=v_recipient AND n.type='new_message' AND n.actor_id=p_sender_id
         AND n.data->>'message_id'=v_message_id::text
         AND n.data->>'conversationId'=p_conversation_id::text
         AND n.data->>'_push'='message_receipt'
         AND n.title=v_title AND n.message=p_notification_preview
      ) THEN
        RAISE EXCEPTION 'Message Notification Was Not Persisted' USING ERRCODE='23514';
      END IF;

      -- The marker suppresses the best-effort generic mirror. This original
      -- event creates one authoritative queue row, without the generic cap.
      -- The existing inline/dispatcher gate still owns consent and preferences.
      INSERT INTO public.push_outbox
        (id,recipient_user_id,title,body,url,event,tag,icon_url,status,related_entity_id)
      VALUES
        (v_notification_id,v_recipient,v_title,p_notification_preview,v_url,
         'new_message','msg-'||p_conversation_id::text,v_avatar,'pending',v_notification_id);
      IF NOT EXISTS (
        SELECT 1 FROM public.push_outbox o WHERE o.id=v_notification_id
         AND o.related_entity_id=v_notification_id AND o.recipient_user_id=v_recipient
         AND o.event='new_message' AND o.status='pending'
         AND o.title=v_title AND o.body=p_notification_preview AND o.url=v_url
         AND o.tag='msg-'||p_conversation_id::text
         AND o.icon_url IS NOT DISTINCT FROM v_avatar
      ) THEN
        RAISE EXCEPTION 'Message Push Intent Was Not Persisted' USING ERRCODE='23514';
      END IF;
      v_ids := array_append(v_ids,v_notification_id);
    END LOOP;
  END IF;

  UPDATE public.messenger_send_requests SET notification_ids=v_ids
   WHERE sender_id=p_sender_id AND request_id=p_request_id AND message_id=v_message_id;
  IF NOT EXISTS (
    SELECT 1 FROM public.messenger_send_requests r
     WHERE r.sender_id=p_sender_id AND r.request_id=p_request_id
       AND r.message_id=v_message_id AND r.notification_ids IS NOT DISTINCT FROM v_ids
  ) THEN
    RAISE EXCEPTION 'Message Delivery Receipt Was Not Persisted' USING ERRCODE='23514';
  END IF;

  -- No exception swallowing: an intent-store failure rolls back this new
  -- message before success. Provider failure after commit cannot undo it.
  RETURN v_result || jsonb_build_object(
    'notifications_committed',true,'push_outbox_ids',to_jsonb(v_ids));
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb,text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.fn_claim_message_push(p_sender_id uuid,p_request_id uuid)
RETURNS SETOF public.push_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog','public'
AS $function$
DECLARE
  v_receipt public.messenger_send_requests%ROWTYPE;
  v_claimed_at timestamptz := clock_timestamp();
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'Message Push Claim Is Server Only' USING ERRCODE='42501';
  END IF;
  IF p_sender_id IS NULL OR p_request_id IS NULL THEN RETURN; END IF;
  SELECT * INTO v_receipt FROM public.messenger_send_requests
   WHERE sender_id=p_sender_id AND request_id=p_request_id;
  IF NOT FOUND OR v_receipt.message_id IS NULL OR v_receipt.notification_ids IS NULL
     OR cardinality(v_receipt.notification_ids)=0 THEN RETURN; END IF;

  -- Claim only this sender/request's recorded event, never arbitrary user IDs
  -- or a global batch. The ordinary dispatcher competes on these same rows.
  -- Its five-attempt, due-time and one-hour delivery bounds are preserved.
  RETURN QUERY
  UPDATE public.push_outbox o
     SET status='processing',attempts=o.attempts+1,claimed_at=v_claimed_at
   WHERE o.id IN (
     SELECT q.id FROM public.push_outbox q
     JOIN public.notifications n ON n.id=q.related_entity_id
     WHERE q.id=ANY(v_receipt.notification_ids) AND q.id=n.id
       AND q.event='new_message' AND q.recipient_user_id=n.user_id
       AND n.type='new_message' AND n.actor_id=p_sender_id
       AND n.data->>'message_id'=v_receipt.message_id::text
       AND n.data->>'conversationId'=v_receipt.conversation_id::text
       AND n.data->>'_push'='message_receipt'
       AND q.status='pending' AND q.attempts<5
       AND (q.next_attempt_at IS NULL OR q.next_attempt_at<=v_claimed_at)
       AND q.created_at>=v_claimed_at-interval '1 hour'
     ORDER BY q.id FOR UPDATE OF q SKIP LOCKED
   )
  RETURNING o.*;
  -- The caller must fence every delivery finalization by id, processing state
  -- AND the exact returned claimed_at. A stale claimant owns no later lease.
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_claim_message_push(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.fn_claim_message_push(uuid,uuid) TO service_role;

-- @probe-for: public.fn_send_message_once
DO $probe_send$
BEGIN
  BEGIN
    PERFORM public.fn_send_message_once(NULL::uuid,NULL::uuid,NULL::uuid,
      NULL::text,NULL::text,NULL::jsonb,NULL::text);
    RAISE EXCEPTION 'message_send_probe_did_not_refuse';
  EXCEPTION WHEN SQLSTATE '22023' OR SQLSTATE '42501' THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'probe-unwind' THEN RAISE; END IF;
END;
$probe_send$;

-- @probe-for: public.fn_claim_message_push
DO $probe_claim$
BEGIN
  PERFORM public.fn_claim_message_push(NULL::uuid,NULL::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'probe-unwind' THEN RAISE; END IF;
END;
$probe_claim$;

DO $contract_proof$
DECLARE v_signature text; v_oid regprocedure;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb,text)',
    'public.fn_claim_message_push(uuid,uuid)'
  ] LOOP
    v_oid:=to_regprocedure(v_signature);
    IF v_oid IS NULL OR has_function_privilege('anon',v_oid,'EXECUTE')
       OR has_function_privilege('authenticated',v_oid,'EXECUTE')
       OR NOT has_function_privilege('service_role',v_oid,'EXECUTE') THEN
      RAISE EXCEPTION 'messenger_notification_contract_grants_invalid';
    END IF;
  END LOOP;
  IF md5(pg_get_functiondef(
       'public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb)'::regprocedure))
       IS DISTINCT FROM 'bc983bbf725dd3407aa6bc8bc7f32bfd' THEN
    RAISE EXCEPTION 'messenger_legacy_send_body_changed';
  END IF;
  IF (SELECT pronargdefaults FROM pg_proc
       WHERE oid='public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb,text)'::regprocedure)<>0 THEN
    RAISE EXCEPTION 'messenger_overload_must_require_seven_arguments';
  END IF;
END;
$contract_proof$;

COMMIT;
