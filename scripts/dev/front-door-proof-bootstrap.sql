CREATE DATABASE fd;
\c fd
DO $$ BEGIN
  PERFORM 1 FROM pg_roles WHERE rolname='anon'; IF NOT FOUND THEN CREATE ROLE anon; END IF;
  PERFORM 1 FROM pg_roles WHERE rolname='authenticated'; IF NOT FOUND THEN CREATE ROLE authenticated; END IF;
  PERFORM 1 FROM pg_roles WHERE rolname='service_role'; IF NOT FOUND THEN CREATE ROLE service_role; END IF;
  PERFORM 1 FROM pg_roles WHERE rolname='supabase_auth_admin'; IF NOT FOUND THEN CREATE ROLE supabase_auth_admin; END IF;
END $$;
CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto SCHEMA extensions;
CREATE SCHEMA cron; CREATE TABLE cron.job(jobid serial, jobname text unique, schedule text, command text, active boolean default true);
CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO cron.job(jobname,schedule,command) VALUES (n,s,c) ON CONFLICT (jobname) DO UPDATE SET schedule=excluded.schedule, command=excluded.command RETURNING jobid::bigint $$;
CREATE FUNCTION cron.unschedule(n text) RETURNS boolean LANGUAGE sql AS $$ DELETE FROM cron.job WHERE jobname=n RETURNING true $$;
CREATE TABLE public.rl(k text primary key, n int, w timestamptz);
CREATE FUNCTION public.check_rate_limit_strict(p_key text, p_limit int, p_window_seconds int) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v int; BEGIN
 INSERT INTO public.rl AS r VALUES (p_key,1,now()) ON CONFLICT (k) DO UPDATE SET n = CASE WHEN r.w < now()-make_interval(secs=>p_window_seconds) THEN 1 ELSE r.n+1 END, w = CASE WHEN r.w < now()-make_interval(secs=>p_window_seconds) THEN now() ELSE r.w END RETURNING n INTO v;
 RETURN v <= p_limit; END $$;
