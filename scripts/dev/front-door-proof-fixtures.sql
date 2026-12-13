\set ON_ERROR_STOP 1
CREATE TABLE public.action_audit_logs(id uuid primary key default gen_random_uuid(), action_type text, user_id uuid, target_user_id uuid, club_id uuid, amount numeric, ip_address text, details jsonb, created_at timestamptz default now());
CREATE INDEX idx_audit_logs_ip_time ON public.action_audit_logs (created_at) INCLUDE (user_id, ip_address) WHERE ip_address IS NOT NULL;
CREATE TABLE public.anti_cheat_device_sightings(user_id uuid, device_id text, ip text, user_agent text, first_seen timestamptz, last_seen timestamptz, hits int);
CREATE TABLE public.user_sessions(id uuid primary key default gen_random_uuid(), user_id uuid, device_name text, ip_address inet, user_agent text, last_active timestamptz, created_at timestamptz);
CREATE TABLE public.pwa_prompt_log(id uuid primary key default gen_random_uuid(), ip_address text, action text, responded_at timestamptz);
CREATE TABLE public.admin_audit_log(id uuid primary key default gen_random_uuid(), admin_user_id uuid, action text, ip_address text, user_agent text, created_at timestamptz);
CREATE TABLE public.audit_trail(id uuid primary key default gen_random_uuid(), action text, amount numeric, ip_address inet, user_agent text, created_at timestamptz);
CREATE TABLE public.ca_audit_erasure_log(id bigserial primary key, at timestamptz default now(), erased_by text, source_table text, operation text, db_role text default current_user, old_row jsonb);
CREATE FUNCTION public.fn_ca_audit_append_only() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $f$
DECLARE v_erasure text := NULLIF(current_setting('app.audit_erasure', true), '');
BEGIN
  IF TG_OP = 'TRUNCATE' THEN RAISE EXCEPTION 'no truncate'; END IF;
  IF pg_trigger_depth() > 1 THEN IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; RETURN NEW; END IF;
  IF v_erasure IS NOT NULL THEN
    INSERT INTO public.ca_audit_erasure_log (erased_by, source_table, operation, old_row) VALUES (v_erasure, TG_TABLE_NAME, TG_OP, to_jsonb(OLD));
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; RETURN NEW;
  END IF;
  RAISE EXCEPTION '% on % is forbidden: append-only', TG_OP, TG_TABLE_NAME USING ERRCODE = 'P0403';
END $f$;
CREATE TRIGGER zz_ca_audit_append_only BEFORE UPDATE OR DELETE ON public.admin_audit_log FOR EACH ROW EXECUTE FUNCTION public.fn_ca_audit_append_only();
CREATE TRIGGER zz_ca_audit_append_only BEFORE UPDATE OR DELETE ON public.audit_trail FOR EACH ROW EXECUTE FUNCTION public.fn_ca_audit_append_only();
CREATE TABLE public.client_crash_log(id bigserial primary key, created_at timestamptz, url text, user_agent text);
CREATE TABLE public.client_shell_telemetry(id bigserial primary key, created_at timestamptz);
CREATE TABLE public.signup_errors_archive(id bigserial primary key, occurred_at timestamptz, email text);
CREATE TABLE public.data_audit_log(id uuid primary key default gen_random_uuid(), table_name text, action text, created_at timestamptz);
CREATE INDEX idx_data_audit_log_created_at ON public.data_audit_log (created_at DESC);
-- data
INSERT INTO action_audit_logs(action_type, amount, ip_address, created_at) SELECT CASE WHEN g%10=0 THEN 'chip_transfer' ELSE 'engine_ws_connect' END, CASE WHEN g%10=0 THEN 100 END, '10.0.0.'||(g%255), now() - make_interval(days => g%60) FROM generate_series(1,12000) g;
INSERT INTO anti_cheat_device_sightings VALUES (null,'d1','1.1.1.1','UA old', now()-interval '50 days', now()-interval '40 days',3),(null,'d2','2.2.2.2','UA new', now()-interval '5 days', now()-interval '1 day',1),(null,'d3','3.3.3.3','UA ancient', now()-interval '500 days', now()-interval '450 days',1);
INSERT INTO user_sessions(ip_address,user_agent,last_active) VALUES ('1.1.1.1','UA',now()-interval '40 days'),('2.2.2.2','UA',now()),('3.3.3.3','UA',now()-interval '401 days');
INSERT INTO pwa_prompt_log(ip_address,responded_at) VALUES ('1.1.1.1',now()-interval '31 days'),('2.2.2.2',now());
INSERT INTO admin_audit_log(action, ip_address,user_agent,created_at) VALUES ('ban','9.9.9.9','UA admin',now()-interval '45 days'),('ban','8.8.8.8','UA admin',now());
INSERT INTO audit_trail(action, amount, ip_address,user_agent,created_at) VALUES ('payout', 50, '7.7.7.7','UA t',now()-interval '45 days');
INSERT INTO client_crash_log(created_at,url,user_agent) VALUES (now()-interval '91 days','https://x/?t=1','UA'),(now()-interval '10 days','https://x/','UA');
INSERT INTO client_shell_telemetry(created_at) SELECT now()-make_interval(days=>g) FROM generate_series(1,120) g;
INSERT INTO signup_errors_archive(occurred_at,email) VALUES (now()-interval '100 days','a@b.c'),(now(),'d@e.f');
INSERT INTO data_audit_log(table_name, action, created_at) SELECT (ARRAY['venue_daily_tournaments','rake_attributions','poker_events'])[1+g%3], 'UPDATE', now()-make_interval(days=>g) FROM generate_series(1,300) g;
