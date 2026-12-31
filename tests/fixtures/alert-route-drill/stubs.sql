-- What the owner alert route and its weekly drill read and write, cut to the columns they use.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA smarter_private; CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, jobname text UNIQUE, schedule text, command text, active boolean DEFAULT true);
CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO cron.job (jobname, schedule, command) VALUES ($1, $2, $3)
  ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule, command = EXCLUDED.command RETURNING jobid $$;
CREATE TABLE public.ca_owner_page_state (kind text PRIMARY KEY, last_firing_at timestamptz, last_paged_at timestamptz, held_since_page integer DEFAULT 0, pages_sent bigint DEFAULT 0, window_started_at timestamptz, pages_in_window integer DEFAULT 0, last_subject_key text);
INSERT INTO public.ca_owner_page_state (kind) VALUES ('dealing'), ('money'), ('hand_delay'), ('stage_held'), ('restarts'), ('tournament_frozen'), ('settlement_blocked');
CREATE TABLE public.ca_incident_recipients (user_id uuid, scope text, active boolean, senior boolean);
CREATE TABLE smarter_private.reliability_settings (id boolean PRIMARY KEY, conversation_id uuid, system_sender_id uuid);
INSERT INTO smarter_private.reliability_settings VALUES (true, gen_random_uuid(), gen_random_uuid());
CREATE FUNCTION smarter_private.reliability_owner_conversation() RETURNS uuid LANGUAGE sql AS $$ SELECT conversation_id FROM smarter_private.reliability_settings WHERE id $$;
CREATE TABLE public.operational_alert_events (id bigserial PRIMARY KEY, source text, event_key text, alertname text, status text, severity text, payload jsonb,
  received_at timestamptz DEFAULT clock_timestamp(), last_received_at timestamptz DEFAULT clock_timestamp(), UNIQUE (source, event_key));
CREATE FUNCTION public.fn_record_operational_alert(p_source text, p_event_key text, p_alertname text, p_status text, p_severity text, p_payload jsonb)
  RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload) VALUES ($1, $2, $3, $4, $5, $6)
  ON CONFLICT (source, event_key) DO UPDATE SET status = EXCLUDED.status, last_received_at = clock_timestamp() RETURNING id $$;
CREATE TABLE public.notifications (user_id uuid, created_at timestamptz DEFAULT clock_timestamp(), title text, message text, link text, data jsonb);
CREATE FUNCTION public.fn_raise_notification(uuid, text, text, text, text, jsonb) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.notifications (user_id, title, message, link, data) VALUES ($1, $3, $4, $5, $6) $$;
CREATE TABLE public.social_messages (id bigserial PRIMARY KEY, conversation_id uuid NOT NULL, sender_id uuid NOT NULL, request_id uuid, content text);
CREATE FUNCTION public.fn_send_message_once(uuid, uuid, uuid, text, text, jsonb) RETURNS jsonb LANGUAGE sql AS $$
  INSERT INTO public.social_messages (conversation_id, sender_id, request_id, content) VALUES ($1, $2, $3, $4) RETURNING '{}'::jsonb $$;
CREATE FUNCTION public.fn_ca_stall_watch_confirms_people_stuck() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text, owner_id uuid, union_id uuid);
CREATE TABLE public.unions (id uuid PRIMARY KEY, owner_id uuid);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, status text, departed_at timestamptz);
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, name text, club_id uuid, union_id uuid, status text, current_players integer, created_at timestamptz DEFAULT now());
CREATE TABLE public.tables (id uuid PRIMARY KEY, name text, club_id uuid, tournament_id uuid, status text);
CREATE TABLE smarter_private.ca_table_stall_watch (table_id uuid PRIMARY KEY, intended_reason text, ms_since_progress bigint, tournament_id uuid, people_waiting boolean);
CREATE FUNCTION smarter_private.ca_plain_duration(p_span interval) RETURNS text LANGUAGE sql AS $$ SELECT floor(extract(epoch FROM p_span))::int || 's' $$;
CREATE FUNCTION smarter_private.ca_owner_alert_subject(p_alertname text, p_table_id uuid, p_tournament_id uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('name', t.name, 'detail', format('Tournament: %s (%s).', t.name, COALESCE(c.name, 'unknown club')))
    FROM public.tournaments t LEFT JOIN public.clubs c ON c.id = t.club_id WHERE t.id = p_tournament_id $$;
CREATE TABLE smarter_private.reliability_alert_classes (id serial PRIMARY KEY, priority integer, source_pattern text, alertname_pattern text, severity_pattern text DEFAULT '%', incident_class text, default_severity text, escalate_immediately boolean, is_incident boolean, note text);
