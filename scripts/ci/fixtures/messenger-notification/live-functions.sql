-- Exact production function definitions captured read-only on 2026-12-10.
-- These are source fixtures; no production message, endpoint or token data.

CREATE OR REPLACE FUNCTION public.fn_send_message_once(p_conversation_id uuid, p_sender_id uuid, p_request_id uuid, p_content text, p_message_type text DEFAULT 'text'::text, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_receipt public.messenger_send_requests%ROWTYPE;
  v_hash text;
  v_message_id uuid;
  v_type text := COALESCE(NULLIF(p_message_type,''),'text');
  v_metadata jsonb := COALESCE(p_metadata,'{}'::jsonb);
BEGIN
  IF p_sender_id IS NULL OR p_conversation_id IS NULL OR p_request_id IS NULL
     OR p_content IS NULL OR length(p_content)=0 OR length(p_content)>2000
     OR v_type NOT IN ('text','shared_post','gif','image','system')
     OR jsonb_typeof(v_metadata)<>'object' OR octet_length(v_metadata::text)>32768 THEN
    RAISE EXCEPTION 'Invalid Message Request' USING ERRCODE='22023';
  END IF;
  -- Keep sender participation through commit. Concurrent removal waits for
  -- this send, or wins first and the send fails without a message/receipt.
  PERFORM 1 FROM public.social_conversation_participants
    WHERE conversation_id=p_conversation_id AND user_id=p_sender_id FOR SHARE;
  IF NOT FOUND OR NOT public.fn_messenger_send_allowed(p_conversation_id,p_sender_id) THEN
    RAISE EXCEPTION 'Cannot Send To This Conversation' USING ERRCODE='42501';
  END IF;
  v_hash := encode(sha256(convert_to(jsonb_build_object(
    'conversation_id',p_conversation_id,'content',p_content,
    'message_type',v_type,'media_metadata',v_metadata)::text,'UTF8')),'hex');
  INSERT INTO public.messenger_send_requests(sender_id,request_id,conversation_id,payload_hash)
    VALUES(p_sender_id,p_request_id,p_conversation_id,v_hash)
    ON CONFLICT(sender_id,request_id) DO NOTHING;
  SELECT * INTO STRICT v_receipt FROM public.messenger_send_requests
    WHERE sender_id=p_sender_id AND request_id=p_request_id FOR UPDATE;
  IF v_receipt.payload_hash<>v_hash OR v_receipt.conversation_id<>p_conversation_id THEN
    RAISE EXCEPTION 'Message Request Conflicts With Previous Send' USING ERRCODE='23505';
  END IF;
  IF v_receipt.message_id IS NOT NULL THEN
    RETURN jsonb_build_object('success',true,'message_id',v_receipt.message_id,
      'conversation_id',p_conversation_id,'replayed',true);
  END IF;
  -- Same persisted content and preview behavior as the installed legacy send,
  -- with request_id on the original INSERT for Realtime-before-HTTP matching.
  INSERT INTO public.social_messages(conversation_id,sender_id,content,message_type,media_metadata,request_id)
    VALUES(p_conversation_id,p_sender_id,p_content,v_type,
      CASE WHEN v_metadata='{}'::jsonb THEN NULL ELSE v_metadata END,p_request_id)
    RETURNING id INTO v_message_id;
  UPDATE public.social_conversations SET last_message_at=now(),
    last_message_preview=CASE WHEN v_type='shared_post'
      THEN COALESCE(v_metadata->>'preview_title','Shared Post') ELSE left(p_content,100) END,
    updated_at=now() WHERE id=p_conversation_id;
  UPDATE public.messenger_send_requests SET message_id=v_message_id
    WHERE sender_id=p_sender_id AND request_id=p_request_id;
  RETURN jsonb_build_object('success',true,'message_id',v_message_id,
    'conversation_id',p_conversation_id,'replayed',false);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_messenger_message_visible_to(p_message_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
 IF p_user_id IS NULL OR (NOT public.fn_caller_is_engine() AND auth.uid() IS DISTINCT FROM p_user_id)
 THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM public.social_messages m
   JOIN public.social_conversation_participants p ON p.conversation_id=m.conversation_id AND p.user_id=p_user_id
   LEFT JOIN public.accounting_invoice_deliveries d ON d.message_id=m.id
   WHERE m.id=p_message_id AND NOT COALESCE(m.is_deleted,false)
     AND COALESCE(d.delivery_mode,'immediate')<>'weekly_detail'
     AND (d.invoice_id IS NULL OR public.fn_messenger_invoice_visible_to(d.invoice_id,p_user_id)));
END $function$;

CREATE OR REPLACE FUNCTION public.fn_messenger_send_allowed(p_conversation_id uuid, p_sender_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT p_sender_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.social_conversation_participants p
      WHERE p.conversation_id=p_conversation_id AND p.user_id=p_sender_id)
    AND NOT EXISTS (
      SELECT 1 FROM public.social_conversation_participants p
      JOIN public.messenger_blocked b ON
        (b.blocker_id=p_sender_id AND b.blocked_id=p.user_id)
        OR (b.blocked_id=p_sender_id AND b.blocker_id=p.user_id)
      WHERE p.conversation_id=p_conversation_id AND p.user_id<>p_sender_id
    );
$function$;

CREATE OR REPLACE FUNCTION public.fn_caller_is_engine()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
  -- The engine and every server-side job authenticate as service_role. A NULL
  -- means there is no PostgREST request context at all - psql, pg_cron, a
  -- migration - which is equally trusted. A browser can never produce NULL:
  -- reaching `authenticated` requires a verified JWT and PostgREST always sets
  -- request.jwt.claims from it.
  --
  -- NOT current_user. Inside a SECURITY DEFINER body current_user is the
  -- function OWNER for the browser and the engine alike, which is what made an
  -- earlier guard on club_members a silent no-op.
  SELECT COALESCE(auth.role(), 'service_role') = 'service_role';
$function$;

CREATE OR REPLACE FUNCTION public.fn_messenger_invoice_visible_to(p_invoice_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
 IF p_user_id IS NULL OR (NOT public.fn_caller_is_engine() AND auth.uid() IS DISTINCT FROM p_user_id)
 THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM public.settlement_invoices i WHERE i.id=p_invoice_id
   AND (i.invoice_type<>'credit_limit_change' OR EXISTS(
    SELECT 1 FROM public.accounting_credit_change_documents_v1 cd
    JOIN public.accounting_invoice_deliveries d ON d.invoice_id=cd.invoice_id
     AND d.recipient_id=p_user_id AND d.delivery_mode='immediate'
    WHERE cd.invoice_id=i.id AND p_user_id=ANY(cd.audience_user_ids)
     AND public.fn_accounting_credit_change_contract_v1(i.id) IS NOT NULL))
   AND NOT public.fn_accounting_correction_is_unverified(i.id)
   AND (i.invoice_type<>'accounting_correction' OR EXISTS(SELECT 1 FROM public.accounting_correction_documents cd JOIN public.accounting_invoice_deliveries d ON d.invoice_id=cd.invoice_id AND d.recipient_id=p_user_id AND d.delivery_mode='immediate' WHERE cd.invoice_id=i.id AND p_user_id=ANY(cd.audience_user_ids)))
   AND (i.invoice_type<>'cashier_cashout' OR EXISTS(SELECT 1 FROM public.accounting_cashier_events ce
     WHERE ce.invoice_id=i.id AND p_user_id=ANY(ce.audience_user_ids)))
   -- Addressed to a person: the sender, the ledger link and the category are
   -- not what makes it private, so they are not asked about any more.
   AND (i.to_entity_type NOT IN('agent','player')
     OR EXISTS(SELECT 1 FROM public.accounting_invoice_deliveries d
       WHERE d.invoice_id=i.id AND d.recipient_id=p_user_id AND d.delivery_mode='immediate')));
END $function$;

CREATE OR REPLACE FUNCTION public.claim_push_outbox_batch(p_limit integer DEFAULT 100, p_max_attempts integer DEFAULT 5)
 RETURNS SETOF push_outbox
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN QUERY
  UPDATE public.push_outbox
     SET status = 'processing',
         attempts = attempts + 1,
         claimed_at = now()
   WHERE id IN (
     SELECT id FROM public.push_outbox
      WHERE status = 'pending'
        AND attempts < p_max_attempts
        AND (next_attempt_at IS NULL OR next_attempt_at <= now())
      ORDER BY created_at, id
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED
   )
  RETURNING *;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb) TO service_role;
