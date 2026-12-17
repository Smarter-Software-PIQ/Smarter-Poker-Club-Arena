-- Phase 5 Forensic Hardening Migration:
-- 1. commander_adjust_card_minutes: exclude p_actor from request_hash so
--    cross-manager / owner-vs-PIN retries of the same idempotency key safely
--    replay (replayed=true) instead of failing with 23505 / 409, while staying
--    backward-compatible with legacy receipts created before this migration.
-- 2. log_audit_event: accept optional defaulted p_target_name & p_status,
--    persist target_name and validated status ('success'|'failure'|'warning'),
--    coerce invalid actor_type ('device' -> 'api' + metadata.actor_access),
--    and restrict EXECUTE to service_role.

SET LOCAL lock_timeout = '2s';

CREATE OR REPLACE FUNCTION public.commander_adjust_card_minutes(
  p_venue bigint,
  p_member uuid,
  p_delta integer,
  p_updates jsonb,
  p_actor text,
  p_actor_name text,
  p_kind text,
  p_reason text,
  p_operation uuid,
  p_reverses uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  m public.commander_members%rowtype;
  receipt public.commander_card_time_receipts%rowtype;
  request_hash text := md5(jsonb_build_array(p_venue,p_member,p_delta,p_updates,p_kind,p_reason,p_reverses)::text);
  legacy_request_hash text := md5(jsonb_build_array(p_venue,p_member,p_delta,p_updates,p_actor,p_kind,p_reason,p_reverses)::text);
  sets text;
  next_minutes integer;
begin
  if p_kind not in ('adjustment','manual','reversal') or p_kind is null
     or (p_kind = 'reversal') <> (p_reverses is not null)
     or p_operation is null or nullif(trim(p_reason),'') is null or length(p_reason)>240 then
    raise exception using errcode='22023',message='Invalid card adjustment';
  end if;
  select * into strict m from public.commander_members where venue_id=p_venue and id=p_member for update;
  select * into receipt from public.commander_card_time_receipts where operation_id=p_operation;
  if found then
    if receipt.request_hash is distinct from request_hash
       and receipt.request_hash is distinct from legacy_request_hash then
      raise exception using errcode='23505',message='Operation already used';
    end if;
    return jsonb_build_object('member',to_jsonb(m),'receipt',to_jsonb(receipt)-'request_hash','replayed',true);
  end if;
  if p_reverses is not null then
    select * into receipt from public.commander_card_time_receipts where id=p_reverses and member_id=p_member and venue_id=p_venue and kind='manual';
    if not found or exists(select from public.commander_card_time_receipts where reverses_id=p_reverses) then
      raise exception using errcode='22023',message='Receipt cannot be reversed';
    end if;
    next_minutes := coalesce(m.time_balance_minutes,0)+receipt.before_minutes-receipt.after_minutes;
  else
    next_minutes := coalesce(m.time_balance_minutes,0)+p_delta;
  end if;
  if next_minutes is null or next_minutes < 0 then raise exception using errcode='22023',message='Insufficient card time'; end if;
  if exists(select from jsonb_object_keys(p_updates) k where k <> all(array['first_name','last_name','email','phone','date_of_birth','id_type','id_number','id_state','id_expiry','photo_url','address','membership_tier','membership_status','membership_expires','notes','comp_balance','comp_lifetime_earned','comp_lifetime_redeemed','user_id'])) then
    raise exception using errcode='22023',message='Invalid member fields';
  end if;
  perform set_config('commander.card_receipt',jsonb_build_object('member_id',p_member,'actor_id',p_actor,'actor_name',p_actor_name,'kind',p_kind,'reason',p_reason,'operation_id',p_operation,'request_hash',request_hash,'reverses_id',p_reverses)::text,true);
  select string_agg(format('%1$I=(jsonb_populate_record(NULL::public.commander_members,$1)).%1$I',k),',') into sets from jsonb_object_keys(p_updates) k;
  execute 'update public.commander_members set '|| coalesce(sets||',','') ||
    'time_balance_minutes=$2, last_edited_by_staff_id=$3::uuid,last_edited_by=$4,last_edited_at=now(),updated_at=now() where venue_id=$5 and id=$6 returning *'
    into strict m using p_updates,next_minutes,p_actor,p_actor_name,p_venue,p_member;
  perform set_config('commander.card_receipt','',true);
  select * into strict receipt from public.commander_card_time_receipts where operation_id=p_operation;
  return jsonb_build_object('member',to_jsonb(m),'receipt',to_jsonb(receipt)-'request_hash','replayed',false);
end $function$;

REVOKE ALL ON FUNCTION public.commander_adjust_card_minutes(bigint,uuid,integer,jsonb,text,text,text,text,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_adjust_card_minutes(bigint,uuid,integer,jsonb,text,text,text,text,uuid,uuid) TO service_role;

DROP FUNCTION IF EXISTS public.log_audit_event(integer, uuid, uuid, text, text, text, text, text, jsonb, jsonb);

CREATE OR REPLACE FUNCTION public.log_audit_event(
  p_venue_id integer,
  p_user_id uuid,
  p_staff_id uuid,
  p_actor_type text,
  p_action text,
  p_action_category text,
  p_target_type text,
  p_target_id text,
  p_changes jsonb,
  p_metadata jsonb,
  p_target_name text DEFAULT NULL,
  p_status text DEFAULT 'success'
) RETURNS uuid
LANGUAGE plpgsql
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_id uuid;
  v_ip inet;
  v_category text;
  v_actor_type text;
  v_raw_actor_type text;
  v_status text;
  v_target_name text;
  v_meta jsonb;
  v_user uuid;
  v_staff uuid;
  v_actor uuid;
BEGIN
  BEGIN
    v_ip := NULLIF(p_metadata->>'ip_address', '')::inet;
  EXCEPTION WHEN OTHERS THEN
    v_ip := NULL;
  END;

  v_meta := (COALESCE(p_metadata, '{}'::jsonb)) - 'ip_address' - 'user_agent' - 'request_id';
  v_category := lower(COALESCE(NULLIF(btrim(p_action_category), ''), 'admin'));
  IF v_category NOT IN ('auth','waitlist','game','table','tournament','player',
                        'promotion','comp','settings','staff','export','admin') THEN
    v_meta := v_meta || jsonb_build_object('category_detail', v_category);
    v_category := 'admin';
  END IF;

  v_raw_actor_type := lower(COALESCE(NULLIF(btrim(p_actor_type), ''), 'user'));
  IF v_raw_actor_type IN ('user','staff','system','api') THEN
    v_actor_type := v_raw_actor_type;
  ELSIF v_raw_actor_type = 'device' THEN
    v_actor_type := 'api';
    v_meta := v_meta || jsonb_build_object('actor_access', 'device');
  ELSE
    v_actor_type := 'user';
    v_meta := v_meta || jsonb_build_object('actor_type_detail', v_raw_actor_type);
  END IF;

  v_status := lower(COALESCE(NULLIF(btrim(p_status), ''), 'success'));
  IF v_status NOT IN ('success','failure','warning') THEN
    v_status := 'success';
  END IF;

  v_target_name := NULLIF(btrim(COALESCE(p_target_name, '')), '');

  SELECT s.id INTO v_staff FROM public.commander_staff s WHERE s.id = p_staff_id;
  SELECT p.id INTO v_user FROM public.profiles p WHERE p.id = p_user_id;
  IF v_staff IS NULL AND p_user_id IS NOT NULL AND v_user IS NULL THEN
    SELECT s.id INTO v_staff FROM public.commander_staff s WHERE s.id = p_user_id;
  END IF;
  IF v_user IS NULL AND p_staff_id IS NOT NULL AND v_staff IS DISTINCT FROM p_staff_id THEN
    SELECT p.id INTO v_user FROM public.profiles p WHERE p.id = p_staff_id;
  END IF;
  IF v_user IS NULL AND v_staff IS NULL THEN
    v_actor := COALESCE(p_staff_id, p_user_id);
    IF v_actor IS NOT NULL THEN
      v_meta := v_meta || jsonb_build_object('unresolved_actor_id', v_actor);
    END IF;
  END IF;

  INSERT INTO public.commander_audit_logs (
    venue_id, user_id, staff_id, actor_type, action, action_category,
    target_type, target_id, target_name, changes, metadata,
    ip_address, user_agent, request_id, status, created_at
  ) VALUES (
    p_venue_id, v_user, v_staff, v_actor_type,
    p_action, v_category,
    p_target_type, p_target_id, v_target_name, p_changes,
    v_meta,
    v_ip,
    p_metadata->>'user_agent',
    p_metadata->>'request_id',
    v_status,
    now()
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.log_audit_event(integer, uuid, uuid, text, text, text, text, text, jsonb, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_audit_event(integer, uuid, uuid, text, text, text, text, text, jsonb, jsonb, text, text) TO service_role;
