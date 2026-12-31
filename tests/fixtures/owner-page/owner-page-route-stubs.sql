CREATE ROLE postgres SUPERUSER LOGIN; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
ALTER TABLE public.ca_owner_page_state ADD CONSTRAINT ca_owner_page_state_kind_check
  CHECK (kind IN ('dealing', 'restarts', 'money', 'releases', 'daily_window', 'migrations',
                  'cutover_readiness', 'hand_delay', 'domain_renewal', 'certificate_expiry',
                  'hetzner_blocked', 'engine_unreachable', 'stage_held'));
INSERT INTO public.ca_owner_page_state (kind) VALUES ('dealing'), ('money'), ('hand_delay'), ('stage_held'), ('restarts');
CREATE TABLE public.ca_incident_recipients (user_id uuid, scope text, active boolean, senior boolean);
CREATE TABLE smarter_private.reliability_settings (id boolean PRIMARY KEY, conversation_id uuid, system_sender_id uuid);
INSERT INTO smarter_private.reliability_settings VALUES (true, gen_random_uuid(), gen_random_uuid());
CREATE FUNCTION smarter_private.reliability_owner_conversation() RETURNS uuid LANGUAGE sql AS $$ SELECT conversation_id FROM smarter_private.reliability_settings WHERE id $$;
CREATE TABLE public.operational_alert_events (id bigserial PRIMARY KEY, source text, alertname text, severity text, payload jsonb);
CREATE TRIGGER zz_a_real_alert_reaches_the_owner AFTER INSERT ON public.operational_alert_events
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner();
CREATE FUNCTION public.fn_record_operational_alert(p_source text, p_event_key text, p_alertname text, p_status text, p_severity text, p_payload jsonb)
  RETURNS bigint LANGUAGE sql AS $$ INSERT INTO public.operational_alert_events (source, alertname, severity, payload) VALUES ($1, $3, $5, $6) RETURNING id $$;
CREATE TABLE public.notifications (user_id uuid, created_at timestamptz DEFAULT now(), title text, message text, link text);
CREATE FUNCTION public.fn_raise_notification(uuid, text, text, text, text, jsonb) RETURNS void LANGUAGE sql AS $$ INSERT INTO public.notifications (user_id, title, message, link) VALUES ($1, $3, $4, $5) $$;
CREATE TABLE public.social_messages (n bigserial, request_id uuid, content text);
CREATE FUNCTION public.fn_send_message_once(uuid, uuid, uuid, text, text, jsonb) RETURNS jsonb LANGUAGE sql AS $$ INSERT INTO public.social_messages (request_id, content) VALUES ($3, $4) RETURNING '{}'::jsonb $$;
CREATE FUNCTION public.fn_ca_stall_watch_confirms_people_stuck() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text, owner_id uuid, union_id uuid);
CREATE TABLE public.unions (id uuid PRIMARY KEY, owner_id uuid);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, status text, departed_at timestamptz);
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, name text, club_id uuid, union_id uuid, status text, current_players integer, created_at timestamptz DEFAULT now());
CREATE TABLE public.tables (id uuid PRIMARY KEY, name text, club_id uuid, tournament_id uuid, status text);
CREATE TABLE smarter_private.ca_table_stall_watch (table_id uuid PRIMARY KEY, intended_reason text, ms_since_progress bigint, tournament_id uuid, people_waiting boolean);
CREATE FUNCTION smarter_private.ca_plain_duration(p_span interval) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN extract(epoch FROM p_span) >= 60 THEN floor(extract(epoch FROM p_span) / 60)::int || 'm ' || (floor(extract(epoch FROM p_span))::int % 60) || 's'
              ELSE floor(extract(epoch FROM p_span))::int || 's' END $$;
-- The generic branch of the installed subject reader: the name, never eight characters of a uuid.
CREATE FUNCTION smarter_private.ca_owner_alert_subject(p_alertname text, p_table_id uuid, p_tournament_id uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('name', t.name, 'detail', format('Tournament: %s (%s).', t.name, COALESCE(c.name, 'unknown club')))
    FROM public.tournaments t LEFT JOIN public.clubs c ON c.id = t.club_id WHERE t.id = p_tournament_id $$;
