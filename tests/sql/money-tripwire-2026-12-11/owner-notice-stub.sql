-- What the owner notices touch (20261226034839). The table shapes are production's
-- columns the functions read or write; fn_raise_notification and
-- fn_is_platform_operational_alert are production's own bodies, read 2026-12-25.
-- Stubs: the Messenger helpers record what they are given.
CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, type text, title text,
  message text, link text, action_url text, data jsonb, created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE public.ca_incident_recipients (user_id uuid, scope text, active boolean, senior boolean);
CREATE FUNCTION public.fn_raise_notification(p_user_id uuid, p_type text, p_title text, p_message text, p_link text DEFAULT NULL, p_data jsonb DEFAULT '{}'::jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF p_user_id IS NULL OR p_title IS NULL OR btrim(p_title) = '' THEN RETURN; END IF;
  INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
  VALUES (p_user_id, p_type, p_title, p_message, p_link, p_link, COALESCE(p_data, '{}'::jsonb));
END $$;
CREATE FUNCTION public.fn_is_platform_operational_alert(p_type text, p_title text, p_data jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
 SELECT COALESCE(p_type='platform_admin_alert' OR p_data->>'audience'='platform_admin' OR p_type IN ('financial_incident','financial_incident_resolved','financial_attestation',
 'engine_break_failed','engine_break_recovered','guarantee_bank_short','guarantee_bank_recovered','estate_digest')
 OR ((p_type='system' OR p_type IS NULL) AND (p_title IN ('Push Health Alert','Notifications May Not Be Reaching This Device',
 'Push Notifications Are Off','Money Check Failed','Engine Restart Storm','Tables Have Stopped Dealing',
 'Production Alerts Has Stopped Reading','Tournament Schedule Active') OR p_title ~ '^Horse Fleet (Alert|Recovered): '
 OR (p_data->>'component'='club-arena-engine' AND jsonb_typeof(p_data->'alertname')='string'
 AND NULLIF(p_data->>'alertname','') IS NOT NULL))),false) $$;
CREATE TABLE smarter_private.reliability_settings (id boolean PRIMARY KEY DEFAULT true, system_sender_id uuid, conversation_id uuid);
INSERT INTO smarter_private.reliability_settings (system_sender_id, conversation_id) VALUES (md5('sender')::uuid, md5('conversation')::uuid);
CREATE FUNCTION smarter_private.reliability_owner_conversation() RETURNS uuid LANGUAGE sql AS $$ SELECT conversation_id FROM smarter_private.reliability_settings $$;
CREATE TABLE public.messenger_sent (request_id uuid PRIMARY KEY, sender_id uuid, conversation_id uuid, content text);
CREATE FUNCTION public.fn_send_message_once(p_conversation_id uuid, p_sender_id uuid, p_request_id uuid, p_content text, p_message_type text DEFAULT 'text', p_metadata jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
  IF length(p_content) > 2000 THEN RAISE EXCEPTION 'Invalid Message Request'; END IF;
  INSERT INTO public.messenger_sent VALUES (p_request_id, p_sender_id, p_conversation_id, p_content); RETURN '{"success": true}'; END $$;
