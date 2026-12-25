-- Retire the second auto-send Messenger welcome (10-minute club_owner follow-up).
--
-- Owner instruction (2026-12-19): remove the second auto-send message ("If you
-- have any issues or if you need anything or have any suggestions, feel free to
-- message me here...") so only the first immediate downline welcome message is
-- ever sent inside Messenger.
--
-- Root cause:
--   fn_deliver_club_messenger_welcome() queued a delayed row in
--   public.club_messenger_owner_followups (10 minutes later) from
--   public.club_messenger_owner_welcome_templates, which
--   fn_dispatch_club_owner_welcomes() then sent as a second social_messages row
--   with welcome_kind = 'club_owner'.
--
-- Permanent source fix:
--   1. Disable all enabled club_messenger_owner_welcome_templates rows and
--      cancel any pending club_messenger_owner_followups rows.
--   2. Update fn_deliver_club_messenger_welcome() so it only sends the first
--      immediate 'downline' welcome message and never queues owner follow-ups.
--   3. Update fn_dispatch_club_owner_welcomes() so it cancels any pending
--      follow-ups without ever calling fn_send_club_welcome_text(), returning
--      {"sent":0,"blocked":0,"cancelled":N} for backward-compatible cron callers.
--   4. Update fn_save_club_owner_welcome_message() so no caller can save or
--      re-enable a second club owner welcome template.
--
-- Lock footprint: CREATE OR REPLACE FUNCTION + tiny template/queue updates.
-- Zero table or index DDL. Historical sent messages and receipts are preserved.
--
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.club_messenger_owner_welcome_templates WHERE enabled IS TRUE)
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.club_messenger_owner_followups WHERE status = 'pending')
-- @live-proof: (SELECT prosrc NOT LIKE '%club_messenger_owner_followups%' AND prosrc LIKE '%fn_send_club_welcome_text%' FROM pg_proc WHERE oid = 'public.fn_deliver_club_messenger_welcome()'::regprocedure)
-- @live-proof: (SELECT prosrc NOT LIKE '%fn_send_club_welcome_text%' FROM pg_proc WHERE oid = 'public.fn_dispatch_club_owner_welcomes(integer)'::regprocedure)
-- @live-proof: (SELECT prosrc LIKE '%The Second Club Owner Welcome Message Has Been Retired%' FROM pg_proc WHERE oid = 'public.fn_save_club_owner_welcome_message(uuid,text,boolean,bigint,uuid)'::regprocedure)

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $precheck$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_deliver_club_messenger_welcome()'::regprocedure)
       IS DISTINCT FROM 'b4273679ab2191fb850e1d7edb77c472'
  OR (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_dispatch_club_owner_welcomes(integer)'::regprocedure)
       IS DISTINCT FROM '3f4683ee5106b6caaf08f492886e4b57'
  OR (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_save_club_owner_welcome_message(uuid,text,boolean,bigint,uuid)'::regprocedure)
       IS DISTINCT FROM 'da52eff7e5fb06427cfeeeb58d7f914f'
  THEN
    RAISE EXCEPTION 'retire_second_club_owner_welcome_followup: preimage drifted';
  END IF;
END $precheck$;

UPDATE public.club_messenger_owner_welcome_templates
   SET enabled = false,
       updated_at = now()
 WHERE enabled IS TRUE;

UPDATE public.club_messenger_owner_followups
   SET status = 'cancelled',
       completed_at = clock_timestamp()
 WHERE status = 'pending';

CREATE OR REPLACE FUNCTION public.fn_deliver_club_messenger_welcome()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
 v_member record;
 v_admission record;
 v_sender uuid;
 v_owner uuid;
 v_template record;
 v_result jsonb;
BEGIN
 SELECT * INTO v_member FROM public.club_members WHERE club_id = NEW.club_id AND user_id = NEW.user_id;
 IF NOT FOUND OR v_member.is_active IS NOT TRUE OR v_member.status NOT IN ('active', 'approved') OR v_member.membership_lifecycle_status <> 'active' THEN
  RETURN NEW;
 END IF;
 IF public.fn_ca_is_cert_account(NEW.user_id) THEN RETURN NEW; END IF;
 SELECT * INTO v_admission FROM public.club_messenger_admissions WHERE club_id = NEW.club_id AND user_id = NEW.user_id AND active AND transaction_id = txid_current() FOR UPDATE;
 IF NOT FOUND THEN RETURN NEW; END IF;

 IF EXISTS(SELECT 1 FROM public.club_messenger_welcome_deliveries WHERE generation = v_admission.generation) THEN
  RETURN NEW;
 END IF;
 SELECT owner_id INTO v_owner FROM public.clubs WHERE id = NEW.club_id;
 v_sender := v_member.agent_id;
 IF v_sender IS NULL OR v_sender = NEW.user_id OR public.fn_club_messenger_staff_role(NEW.club_id, v_sender) IS NULL
  OR (v_sender IS DISTINCT FROM v_owner AND NOT EXISTS(
   SELECT 1 FROM public.agents WHERE club_id = NEW.club_id AND user_id = v_sender AND status = 'active'
  )) THEN
  RETURN NEW;
 END IF;
 SELECT * INTO v_template FROM public.club_messenger_welcome_templates WHERE club_id = NEW.club_id AND user_id = v_sender AND enabled FOR SHARE;
 IF NOT FOUND THEN RETURN NEW; END IF;
 v_result := public.fn_send_club_welcome_text(NEW.club_id, NEW.user_id, v_sender, v_template.content, v_template.revision, 'downline');
 IF v_result ->> 'status' = 'cancelled' THEN RETURN NEW; END IF;
 INSERT INTO public.club_messenger_welcome_deliveries(generation, club_id, recipient_id, sender_id, template_revision, conversation_id, message_id, status)
 VALUES(v_admission.generation, NEW.club_id, NEW.user_id, v_sender, v_template.revision, (v_result ->> 'conversation_id')::uuid, (v_result ->> 'message_id')::uuid, v_result ->> 'status');
 RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_dispatch_club_owner_welcomes(p_limit integer DEFAULT 200)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
 r record;
 v_cancelled integer := 0;
BEGIN
 FOR r IN
  SELECT generation
    FROM public.club_messenger_owner_followups
   WHERE status = 'pending'
     AND due_at <= clock_timestamp()
   ORDER BY due_at, generation
   LIMIT greatest(1, least(coalesce(p_limit, 200), 1000))
   FOR UPDATE SKIP LOCKED
 LOOP
  UPDATE public.club_messenger_owner_followups
     SET status = 'cancelled',
         completed_at = clock_timestamp()
   WHERE generation = r.generation;
  v_cancelled := v_cancelled + 1;
 END LOOP;
 RETURN jsonb_build_object('sent', 0, 'blocked', 0, 'cancelled', v_cancelled);
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_save_club_owner_welcome_message(
 p_club_id uuid,
 p_content text,
 p_enabled boolean,
 p_expected_revision bigint,
 p_request_id uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
 RAISE EXCEPTION 'The Second Club Owner Welcome Message Has Been Retired' USING ERRCODE = '42501';
END
$function$;

REVOKE ALL ON FUNCTION public.fn_deliver_club_messenger_welcome() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_deliver_club_messenger_welcome() TO service_role;
REVOKE ALL ON FUNCTION public.fn_dispatch_club_owner_welcomes(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_dispatch_club_owner_welcomes(integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_save_club_owner_welcome_message(uuid, text, boolean, bigint, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_save_club_owner_welcome_message(uuid, text, boolean, bigint, uuid) TO authenticated, service_role;

-- @probe-for: public.fn_dispatch_club_owner_welcomes
DO $probe$
DECLARE
 probe_generation uuid := gen_random_uuid();
 result jsonb;
BEGIN
 IF EXISTS(SELECT 1 FROM public.club_messenger_owner_followups WHERE status = 'pending' AND due_at = '-infinity') THEN
  RAISE EXCEPTION 'Owner welcome probe timestamp already in use';
 END IF;
 INSERT INTO public.club_messenger_owner_followups(generation, club_id, recipient_id, sender_id, content, template_revision, due_at)
 VALUES(probe_generation, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'Retired probe', 1, '-infinity');
 result := public.fn_dispatch_club_owner_welcomes(1);
 IF result IS DISTINCT FROM '{"sent":0,"blocked":0,"cancelled":1}'::jsonb
  OR NOT EXISTS(
   SELECT 1 FROM public.club_messenger_owner_followups
    WHERE generation = probe_generation AND status = 'cancelled' AND message_id IS NULL
  ) THEN
  RAISE EXCEPTION 'Retired dispatcher did not cancel isolated pending row: %', result;
 END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_save_club_owner_welcome_message
DO $probe$
DECLARE
 v_refused boolean := false;
BEGIN
 BEGIN
  PERFORM public.fn_save_club_owner_welcome_message(gen_random_uuid(), 'Retired probe', true, 0, gen_random_uuid());
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM = 'The Second Club Owner Welcome Message Has Been Retired' THEN
   v_refused := true;
  ELSE
   RAISE;
  END IF;
 END;
 IF NOT v_refused THEN
  RAISE EXCEPTION 'fn_save_club_owner_welcome_message did not refuse save';
 END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postcheck$
BEGIN
 IF EXISTS(SELECT 1 FROM public.club_messenger_owner_welcome_templates WHERE enabled IS TRUE)
  OR EXISTS(SELECT 1 FROM public.club_messenger_owner_followups WHERE status = 'pending')
  OR NOT EXISTS(
   SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.club_members'::regclass
      AND tgname = 'deliver_club_messenger_welcome'
      AND tginitdeferred
      AND tgenabled = 'O'
  ) THEN
  RAISE EXCEPTION 'retire_second_club_owner_welcome_followup: postcheck failed';
 END IF;
END $postcheck$;

COMMIT;
