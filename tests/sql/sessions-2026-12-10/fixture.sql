-- Fixture for the native proof of 20261211015845 (run.sh). Runs as the
-- cluster superuser (supabase_admin), as on Supabase; postgres owns the
-- functions. Bodies are synthetic; signatures are the real door signatures,
-- so the migration finds six of its 82 doors here and skips the other 76.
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
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid, not_after timestamptz);
GRANT SELECT ON auth.sessions TO postgres;

-- Supabase's own definitions.
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text $$;
GRANT EXECUTE ON FUNCTION auth.uid(), auth.role() TO PUBLIC;

SET ROLE postgres;

-- Production's text, read 2026-12-10.
CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE
SET search_path TO 'pg_catalog', 'public', 'auth' AS $$
  SELECT COALESCE(auth.role(), 'service_role') = 'service_role';
$$;
CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth' AS $function$
DECLARE
  v_claims jsonb;
  v_sid    uuid;
BEGIN
  IF public.fn_caller_is_engine() THEN
    RETURN true;
  END IF;
  BEGIN
    v_claims := current_setting('request.jwt.claims', true)::jsonb;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;
  IF v_claims IS NULL THEN
    RETURN false;
  END IF;
  BEGIN
    v_sid := (v_claims ->> 'session_id')::uuid;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;
  IF v_sid IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (SELECT 1 FROM auth.sessions s WHERE s.id = v_sid AND (s.not_after IS NULL OR s.not_after > now()));
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_caller_session_is_live() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_caller_session_is_live() TO authenticated, service_role;

CREATE TABLE public.door_writes (door text NOT NULL, actor uuid, at timestamptz DEFAULT now(), op uuid UNIQUE);
GRANT INSERT, SELECT ON public.door_writes TO authenticated, service_role;

-- 1. DECLARE section with initializers that call functions.
CREATE FUNCTION public.fn_cashier_player_wallet_send(p_club_id uuid, p_to_user_id uuid, p_amount numeric, p_destination text, p_reason text, p_op_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE
  v_meta jsonb := jsonb_build_object(
    'actor', auth.uid());
  v_reason text := coalesce(nullif(btrim(p_reason), ''), 'send');
BEGIN
  INSERT INTO public.door_writes (door, actor) VALUES ('wallet_send', auth.uid());
  RETURN jsonb_build_object('success', true, 'meta', v_meta, 'reason', v_reason);
END;
$function$;

-- 2. No DECLARE, lowercase begin, void.
CREATE FUNCTION public.fn_crash_cashout(p_round uuid, p_mult integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
begin
  insert into public.door_writes (door, actor) values ('crash_cashout', auth.uid());
end;
$function$;

-- 3. Top-level EXCEPTION handler that swallows unique_violation only.
CREATE FUNCTION public.fn_union_deposit_from_wallet(p_union_id uuid, p_amount numeric, p_notes text, p_op_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  INSERT INTO public.door_writes (door, actor, op) VALUES ('union_deposit', v_uid, p_op_id);
  RETURN jsonb_build_object('success', true);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true);
END;
$function$;

-- 4. SECURITY INVOKER door, array of results.
CREATE FUNCTION public.atomic_chip_transfer(p_from uuid, p_to uuid, p_amount numeric, p_kind text, p_note text, p_club uuid, p_op uuid)
RETURNS TABLE(ok boolean) LANGUAGE plpgsql AS $function$
BEGIN
  INSERT INTO public.door_writes (door, actor) VALUES ('chip_transfer', auth.uid());
  RETURN QUERY SELECT true;
END;
$function$;

-- 5. Array argument; a role writer.
CREATE FUNCTION public.fn_reassign_club_members(p_club_id uuid, p_member_user_ids uuid[], p_agent_user_id uuid, p_op_id uuid, p_expected_agent_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE
  v_n integer;
BEGIN
  INSERT INTO public.door_writes (door, actor) VALUES ('reassign', auth.uid());
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('success', true, 'n', v_n);
END;
$function$;

-- 6. Already asks (another lane got there first): left alone.
CREATE FUNCTION public.fn_club_set_member_role(p_club_id uuid, p_user_id uuid, p_role text, p_actor_user_id uuid, p_commission_rate numeric, p_player_rakeback_rate numeric, p_is_prepaid boolean, p_credit_limit numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'role_session_required' USING ERRCODE = '28000';
  END IF;
  INSERT INTO public.door_writes (door, actor) VALUES ('set_role', auth.uid());
  RETURN jsonb_build_object('success', true);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_cashier_player_wallet_send(uuid,uuid,numeric,text,text,uuid), public.fn_crash_cashout(uuid,integer),
  public.fn_union_deposit_from_wallet(uuid,numeric,text,uuid), public.atomic_chip_transfer(uuid,uuid,numeric,text,text,uuid,uuid),
  public.fn_reassign_club_members(uuid,uuid[],uuid,uuid,uuid), public.fn_club_set_member_role(uuid,uuid,text,uuid,numeric,numeric,boolean,numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_cashier_player_wallet_send(uuid,uuid,numeric,text,text,uuid), public.fn_crash_cashout(uuid,integer),
  public.fn_union_deposit_from_wallet(uuid,numeric,text,uuid), public.atomic_chip_transfer(uuid,uuid,numeric,text,text,uuid,uuid),
  public.fn_reassign_club_members(uuid,uuid[],uuid,uuid,uuid), public.fn_club_set_member_role(uuid,uuid,text,uuid,numeric,numeric,boolean,numeric)
  TO authenticated, service_role;

RESET ROLE;
