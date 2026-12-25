-- Fixture for the native proof of 20261211030036 and 20261211030041 (run.sh).
-- Runs as the cluster superuser (supabase_admin), as on Supabase; postgres
-- owns the functions. Bodies are synthetic; signatures are the real ones, so
-- the migrations find three of their ten doors and all three erasers here.
CREATE ROLE postgres LOGIN;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
GRANT anon, authenticated, service_role TO postgres;
GRANT CREATE, USAGE ON SCHEMA public TO postgres;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT TEMPORARY ON DATABASE postgres TO postgres;

CREATE SCHEMA auth AUTHORIZATION supabase_admin;
GRANT USAGE ON SCHEMA auth TO postgres, anon, authenticated, service_role;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
CREATE TABLE auth.mfa_factors (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, status text);
GRANT SELECT ON auth.mfa_factors, auth.users TO postgres;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text $$;
GRANT EXECUTE ON FUNCTION auth.uid(), auth.role() TO PUBLIC;

SET ROLE postgres;

CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE
SET search_path TO 'pg_catalog', 'public', 'auth' AS $$
  SELECT COALESCE(auth.role(), 'service_role') = 'service_role';
$$;
GRANT EXECUTE ON FUNCTION public.fn_caller_is_engine() TO authenticated, service_role;

CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text, is_admin boolean);
CREATE TABLE public.clubs (id uuid PRIMARY KEY, owner_id uuid, name text, bbj_enabled boolean, default_rake_percent numeric);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, role text, status text);
CREATE TABLE public.door_writes (door text NOT NULL, actor uuid, at timestamptz DEFAULT now());
GRANT INSERT, SELECT ON public.door_writes TO authenticated, service_role;
GRANT SELECT, UPDATE ON public.clubs TO authenticated, service_role;

-- Audit tables (two of the ten), one with a SET NULL foreign key.
CREATE TABLE public.audit_trail (id bigserial PRIMARY KEY, actor_id uuid, action text, club_id uuid REFERENCES public.clubs(id) ON DELETE SET NULL, before_state jsonb, after_state jsonb, target_type text, target_id uuid, actor_role text, created_at timestamptz DEFAULT now());
CREATE TABLE public.role_changes (id bigserial PRIMARY KEY, club_id uuid, note text, created_at timestamptz DEFAULT now());
CREATE TABLE public.live_ban_audit (id bigserial PRIMARY KEY, note text);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.audit_trail, public.role_changes, public.live_ban_audit TO authenticated, service_role;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO authenticated, service_role;

CREATE FUNCTION public.fn_audit_actor_role(p_club uuid, p_actor uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'owner' $$;

-- Production's watched-list shape.
CREATE FUNCTION public.fn_audit_club_settings_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $function$
DECLARE
  v_actor   uuid := auth.uid();
  v_before  jsonb := '{}'::jsonb;
  v_after   jsonb := '{}'::jsonb;
  v_key     text;
  v_watched text[] := ARRAY[
    'name','default_rake_percent',
    'bbj_rake_enabled','spins_enabled','spins_preseed_amount'];
BEGIN
  IF v_actor IS NULL THEN RETURN NEW; END IF;
  FOREACH v_key IN ARRAY v_watched LOOP
    IF (to_jsonb(OLD) -> v_key) IS DISTINCT FROM (to_jsonb(NEW) -> v_key) THEN
      v_after := v_after || jsonb_build_object(v_key, to_jsonb(NEW) -> v_key);
    END IF;
  END LOOP;
  IF v_after = '{}'::jsonb THEN RETURN NEW; END IF;
  INSERT INTO public.audit_trail (actor_id, action, club_id, after_state) VALUES (v_actor, 'update_club_settings', NEW.id, v_after);
  RETURN NEW;
END;
$function$;
CREATE TRIGGER audit_club_settings AFTER UPDATE ON public.clubs FOR EACH ROW EXECUTE FUNCTION public.fn_audit_club_settings_change();

-- Three doors, real signatures.
CREATE FUNCTION public.fn_admin_remove_player_chips(p_club_id uuid, p_player_id uuid, p_amount numeric, p_reason text, p_op_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE
  v_intent jsonb := jsonb_build_object(
    'actor', auth.uid(), 'club', p_club_id);
BEGIN
  INSERT INTO public.door_writes (door, actor) VALUES ('remove_chips', auth.uid());
  RETURN jsonb_build_object('success', true, 'intent', v_intent);
END;
$function$;
CREATE FUNCTION public.fn_club_set_member_role(p_club_id uuid, p_user_id uuid, p_role text, p_actor_user_id uuid, p_commission_rate numeric, p_player_rakeback_rate numeric, p_is_prepaid boolean, p_credit_limit numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE
  v_actor uuid;
BEGIN
  v_actor := auth.uid();
  INSERT INTO public.door_writes (door, actor) VALUES ('set_role', v_actor);
  RETURN jsonb_build_object('success', true);
END;
$function$;
CREATE FUNCTION public.transfer_club_ownership(p_club_id uuid, p_new_owner_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
BEGIN
  INSERT INTO public.door_writes (door, actor) VALUES ('transfer', auth.uid());
  RETURN jsonb_build_object('success', true);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_admin_remove_player_chips(uuid,uuid,numeric,text,uuid), public.fn_club_set_member_role(uuid,uuid,text,uuid,numeric,numeric,boolean,numeric), public.transfer_club_ownership(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_admin_remove_player_chips(uuid,uuid,numeric,text,uuid), public.fn_club_set_member_role(uuid,uuid,text,uuid,numeric,numeric,boolean,numeric), public.transfer_club_ownership(uuid,uuid) TO authenticated, service_role;

-- The three erasers.
CREATE FUNCTION public.fn_delete_user_gdpr(p_user_id uuid, p_requested_by uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql AS $function$
DECLARE
  v_n int;
BEGIN
  DELETE FROM public.audit_trail WHERE actor_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('deleted', v_n);
END;
$function$;
CREATE FUNCTION public.cleanup_reserved_certification_account(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $function$
BEGIN
  DELETE FROM public.audit_trail WHERE actor_id = p_user_id;
  RETURN '{}'::jsonb;
END;
$function$;
CREATE FUNCTION public.fn_sweep_test_account(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $function$
DECLARE
  v_x int;
BEGIN
  DELETE FROM public.audit_trail WHERE actor_id = p_user_id;
  RETURN '{}'::jsonb;
END;
$function$;
