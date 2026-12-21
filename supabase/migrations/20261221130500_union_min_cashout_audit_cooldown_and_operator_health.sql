-- 20261221130500_union_min_cashout_audit_cooldown_and_operator_health.sql
--
-- Track 2: Union Minimum Cash Out Standard, Audit Trail, Club Cash-Out Cooldown
-- Guard, Operator Promo/Cash-Out Health Summary, and Agent Verified Cashable
-- Breakdown.
--
-- Ordinary migration ONLY:
--   - Zero ALTER TABLE on existing live tables.
--   - Zero cross-table REFERENCES FKs onto existing live tables.
--   - New table public.ca_cashout_settings_audit carries RLS enabled,
--     REVOKE ALL FROM PUBLIC, anon, authenticated, service_role, and
--     GRANT SELECT TO service_role.
--   - All three patched functions pin their exact live pre-image MD5s and
--     declare their exact PG17 post-image MD5s.
--
-- @live-proof: (to_regclass('public.ca_cashout_settings_audit') IS NOT NULL AND to_regprocedure('public.fn_cashout_settings_audit_history(text,uuid,integer)') IS NOT NULL AND to_regprocedure('public.fn_union_min_cashout_setting(uuid)') IS NOT NULL AND to_regprocedure('public.fn_set_union_min_cashout(uuid,numeric)') IS NOT NULL AND to_regprocedure('public.fn_club_effective_cashout_cooldown_hours(uuid)') IS NOT NULL AND to_regprocedure('public.fn_set_club_cashout_cooldown(uuid,integer)') IS NOT NULL AND to_regprocedure('public.fn_ca_promo_operator_health_summary(text,uuid)') IS NOT NULL AND to_regprocedure('public.fn_cashier_player_cashout_verification(uuid,uuid)') IS NOT NULL AND position('UNION_CASHOUT_CONTROLS_20261221' IN pg_get_functiondef('public.fn_club_min_cashout_setting(uuid)'::regprocedure)) > 0 AND position('UNION_CASHOUT_CONTROLS_20261221' IN pg_get_functiondef('public.fn_set_club_min_cashout(uuid,numeric)'::regprocedure)) > 0 AND position('UNION_CASHOUT_CONTROLS_20261221' IN pg_get_functiondef('public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)'::regprocedure)) > 0)
BEGIN;

SET LOCAL lock_timeout = '2s';

-- Pin exact live production pre-image MD5s for all three patched functions.
DO $preimage$
DECLARE
  r record;
  v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_club_min_cashout_setting(uuid)', 'e136aaf7e3567b7acd1ee7c329d87875'),
    ('public.fn_set_club_min_cashout(uuid,numeric)', '33b1cccd1b7178fcc1a9f36d3a00a63c'),
    ('public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)', 'bf5c5df41d7e7189fbf01c1c0f577baa')
  ) AS t(sig, expected) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'union-cashout-controls: pre-image drift on % (got %, expected %)',
        r.sig, v_actual, r.expected;
    END IF;
  END LOOP;
END $preimage$;

-- ---------------------------------------------------------------------------
-- A. Audit log table for club and union cashout policy changes (no live-table FK).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ca_cashout_settings_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_type text NOT NULL CHECK (scope_type IN ('club', 'union')),
  scope_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  setting_key text NOT NULL CHECK (setting_key IN ('min_cashout', 'cashout_cooldown_hours')),
  old_value jsonb,
  new_value jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

COMMENT ON TABLE public.ca_cashout_settings_audit IS
  'Audit history for club and union minimum cashout and cashout cooldown policy changes.';

CREATE INDEX IF NOT EXISTS idx_ca_cashout_settings_audit_scope
  ON public.ca_cashout_settings_audit(scope_type, scope_id, created_at DESC);

ALTER TABLE public.ca_cashout_settings_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_cashout_settings_audit FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.ca_cashout_settings_audit TO service_role;

CREATE OR REPLACE FUNCTION public.fn_cashout_settings_audit_history(
  p_scope_type text,
  p_scope_id uuid,
  p_limit integer DEFAULT 20
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100);
  v_entries jsonb := '[]'::jsonb;
BEGIN
  -- UNION_CASHOUT_CONTROLS_20261221
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in', 'entries', '[]'::jsonb);
  END IF;
  IF p_scope_id IS NULL OR p_scope_type IS NULL OR p_scope_type NOT IN ('club', 'union') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_scope', 'entries', '[]'::jsonb);
  END IF;
  IF p_scope_type = 'club' AND NOT public.fn_ca_is_club_staff(p_scope_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized', 'entries', '[]'::jsonb);
  END IF;
  IF p_scope_type = 'union' AND NOT public.fn_is_union_operator(p_scope_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized', 'entries', '[]'::jsonb);
  END IF;

  SELECT COALESCE(jsonb_agg(row_obj ORDER BY created_at DESC, id DESC), '[]'::jsonb)
    INTO v_entries
    FROM (
      SELECT
        a.id,
        a.created_at,
        jsonb_build_object(
          'id', a.id,
          'scope_type', a.scope_type,
          'scope_id', a.scope_id,
          'actor_id', a.actor_id,
          'actor_name', COALESCE(
            NULLIF(btrim(to_jsonb(p) ->> 'display_name'), ''),
            NULLIF(btrim(to_jsonb(p) ->> 'username'), ''),
            'Staff'
          ),
          'actor_username', NULLIF(btrim(to_jsonb(p) ->> 'username'), ''),
          'setting_key', a.setting_key,
          'old_value', a.old_value,
          'new_value', a.new_value,
          'created_at', a.created_at
        ) AS row_obj
        FROM public.ca_cashout_settings_audit a
        LEFT JOIN public.profiles p ON p.id = a.actor_id
       WHERE a.scope_type = p_scope_type
         AND a.scope_id = p_scope_id
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT v_limit
    ) sub;

  RETURN jsonb_build_object(
    'ok', true,
    'scope_type', p_scope_type,
    'scope_id', p_scope_id,
    'entries', v_entries
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_cashout_settings_audit_history(text, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cashout_settings_audit_history(text, uuid, integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- B. Union standard minimum cashout reader and writer.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_union_min_cashout_setting(p_union_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_union_settings jsonb;
  v_min_cashout numeric := 50.00;
  v_is_custom boolean := false;
  v_raw text;
  v_val numeric;
  v_clubs jsonb := '[]'::jsonb;
BEGIN
  -- UNION_CASHOUT_CONTROLS_20261221
  IF v_uid IS NULL OR p_union_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT public.fn_is_union_operator(p_union_id, v_uid) THEN
    RETURN NULL;
  END IF;

  SELECT u.settings
    INTO v_union_settings
    FROM public.unions u
   WHERE u.id = p_union_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_union_settings IS NOT NULL
     AND v_union_settings ? 'min_cashout'
     AND jsonb_typeof(v_union_settings -> 'min_cashout') = 'number' THEN
    v_raw := v_union_settings ->> 'min_cashout';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL
         AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity')
         AND v_val >= 0
         AND v_val <= 1000000000
         AND v_val = round(v_val, 2) THEN
        v_min_cashout := round(v_val, 2);
        v_is_custom := true;
      END IF;
    EXCEPTION WHEN others THEN
      NULL;
    END;
  END IF;

  SELECT COALESCE(jsonb_agg(club_obj ORDER BY club_name ASC, club_id ASC), '[]'::jsonb)
    INTO v_clubs
    FROM (
      SELECT
        c.id AS club_id,
        COALESCE(NULLIF(btrim(c.name), ''), 'Club') AS club_name,
        jsonb_build_object(
          'club_id', c.id,
          'club_name', COALESCE(NULLIF(btrim(c.name), ''), 'Club'),
          'club_min_cashout', CASE
            WHEN c.settings IS NOT NULL
                 AND c.settings ? 'min_cashout'
                 AND jsonb_typeof(c.settings -> 'min_cashout') = 'number'
                 AND (c.settings ->> 'min_cashout')::numeric >= 0
                 AND (c.settings ->> 'min_cashout')::numeric <= 1000000000
                 AND (c.settings ->> 'min_cashout')::numeric = round((c.settings ->> 'min_cashout')::numeric, 2)
            THEN round((c.settings ->> 'min_cashout')::numeric, 2)
            ELSE NULL
          END,
          'effective_min_cashout', public.fn_club_effective_min_cashout(c.id),
          'source', CASE
            WHEN c.settings IS NOT NULL
                 AND c.settings ? 'min_cashout'
                 AND jsonb_typeof(c.settings -> 'min_cashout') = 'number'
                 AND (c.settings ->> 'min_cashout')::numeric >= 0
                 AND (c.settings ->> 'min_cashout')::numeric <= 1000000000
                 AND (c.settings ->> 'min_cashout')::numeric = round((c.settings ->> 'min_cashout')::numeric, 2)
            THEN 'club'
            ELSE 'union_default'
          END
        ) AS club_obj
        FROM public.clubs c
       WHERE c.union_id = p_union_id
          OR EXISTS (
            SELECT 1
              FROM public.union_clubs uc
             WHERE uc.union_id = p_union_id
               AND uc.club_id = c.id
          )
    ) sub;

  RETURN jsonb_build_object(
    'contract', 'union_min_cashout_setting.v1',
    'union_id', p_union_id,
    'min_cashout', v_min_cashout,
    'default_min_cashout', 50.00::numeric,
    'is_custom', v_is_custom,
    'can_edit', true,
    'clubs', v_clubs
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_union_min_cashout_setting(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_union_min_cashout_setting(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_set_union_min_cashout(
  p_union_id uuid,
  p_min_cashout numeric DEFAULT NULL::numeric
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_old_settings jsonb;
  v_old_value jsonb;
  v_new_value jsonb;
  v_norm numeric := NULL;
  v_setting jsonb;
BEGIN
  -- UNION_CASHOUT_CONTROLS_20261221
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_union_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'incomplete');
  END IF;

  SELECT u.settings
    INTO v_old_settings
    FROM public.unions u
   WHERE u.id = p_union_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'union_not_found');
  END IF;
  IF NOT public.fn_is_union_operator(p_union_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_a_union_operator');
  END IF;

  IF p_min_cashout IS NOT NULL THEN
    IF p_min_cashout::text IN ('NaN', 'Infinity', '-Infinity')
       OR p_min_cashout < 0
       OR p_min_cashout > 1000000000
       OR p_min_cashout <> round(p_min_cashout, 2) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_amount');
    END IF;
    v_norm := round(p_min_cashout, 2);
  END IF;

  v_old_value := CASE
    WHEN v_old_settings IS NOT NULL AND v_old_settings ? 'min_cashout'
    THEN v_old_settings -> 'min_cashout'
    ELSE NULL
  END;
  v_new_value := CASE
    WHEN v_norm IS NULL THEN NULL
    ELSE to_jsonb(v_norm)
  END;

  -- ONE KEY ONLY: never rewrite the whole unions.settings document.
  IF v_norm IS NULL THEN
    UPDATE public.unions
       SET settings = coalesce(settings, '{}'::jsonb) - 'min_cashout'
     WHERE id = p_union_id;
  ELSE
    UPDATE public.unions
       SET settings = jsonb_set(
             coalesce(settings, '{}'::jsonb),
             '{min_cashout}',
             to_jsonb(v_norm),
             true
           )
     WHERE id = p_union_id;
  END IF;

  IF v_old_value IS DISTINCT FROM v_new_value THEN
    INSERT INTO public.ca_cashout_settings_audit(
      scope_type, scope_id, actor_id, setting_key, old_value, new_value
    ) VALUES (
      'union', p_union_id, v_uid, 'min_cashout', v_old_value, v_new_value
    );
  END IF;

  v_setting := public.fn_union_min_cashout_setting(p_union_id);
  RETURN jsonb_build_object('ok', true) || COALESCE(v_setting, '{}'::jsonb);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_set_union_min_cashout(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_union_min_cashout(uuid, numeric) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- C. Club cashout cooldown resolver, writer, patched settings reader/writer,
--    and patched fn_cashier_cashout_transition cooldown guard.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_club_effective_cashout_cooldown_hours(p_club_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club_settings jsonb;
  v_raw text;
  v_num numeric;
BEGIN
  -- UNION_CASHOUT_CONTROLS_20261221
  IF p_club_id IS NULL THEN
    RETURN 0;
  END IF;

  SELECT c.settings
    INTO v_club_settings
    FROM public.clubs c
   WHERE c.id = p_club_id;

  IF NOT FOUND OR v_club_settings IS NULL THEN
    RETURN 0;
  END IF;

  IF v_club_settings ? 'cashout_cooldown_hours'
     AND jsonb_typeof(v_club_settings -> 'cashout_cooldown_hours') = 'number' THEN
    v_raw := v_club_settings ->> 'cashout_cooldown_hours';
    BEGIN
      v_num := v_raw::numeric;
      IF v_num IS NOT NULL
         AND v_num::text NOT IN ('NaN', 'Infinity', '-Infinity')
         AND v_num >= 0
         AND v_num <= 168
         AND v_num = trunc(v_num) THEN
        RETURN v_num::integer;
      END IF;
    EXCEPTION WHEN others THEN
      NULL;
    END;
  END IF;

  RETURN 0;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_effective_cashout_cooldown_hours(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_club_min_cashout_setting(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_club_settings jsonb;
  v_union_id uuid;
  v_union_settings jsonb;
  v_club_override numeric := NULL;
  v_default_min numeric := 50.00;
  v_effective numeric;
  v_source text;
  v_raw text;
  v_val numeric;
BEGIN
  -- CLUB_MIN_CASHOUT_50_20261219
  -- UNION_CASHOUT_CONTROLS_20261221
  IF v_uid IS NULL OR p_club_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF public.fn_club_role(v_uid, p_club_id) IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT c.settings, c.union_id
    INTO v_club_settings, v_union_id
    FROM public.clubs c
   WHERE c.id = p_club_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_union_id IS NULL THEN
    SELECT uc.union_id
      INTO v_union_id
      FROM public.union_clubs uc
     WHERE uc.club_id = p_club_id
     ORDER BY uc.joined_at ASC
     LIMIT 1;
  END IF;

  IF v_union_id IS NOT NULL THEN
    SELECT u.settings
      INTO v_union_settings
      FROM public.unions u
     WHERE u.id = v_union_id;

    IF v_union_settings IS NOT NULL
       AND v_union_settings ? 'min_cashout'
       AND jsonb_typeof(v_union_settings -> 'min_cashout') = 'number' THEN
      v_raw := v_union_settings ->> 'min_cashout';
      BEGIN
        v_val := v_raw::numeric;
        IF v_val IS NOT NULL
           AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity')
           AND v_val >= 0
           AND v_val <= 1000000000
           AND v_val = round(v_val, 2) THEN
          v_default_min := round(v_val, 2);
        END IF;
      EXCEPTION WHEN others THEN
        NULL;
      END;
    END IF;
  END IF;

  IF v_club_settings IS NOT NULL
     AND v_club_settings ? 'min_cashout'
     AND jsonb_typeof(v_club_settings -> 'min_cashout') = 'number' THEN
    v_raw := v_club_settings ->> 'min_cashout';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL
         AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity')
         AND v_val >= 0
         AND v_val <= 1000000000
         AND v_val = round(v_val, 2) THEN
        v_club_override := round(v_val, 2);
      END IF;
    EXCEPTION WHEN others THEN
      NULL;
    END;
  END IF;

  v_effective := public.fn_club_effective_min_cashout(p_club_id);
  v_source := CASE
    WHEN v_club_override IS NOT NULL THEN 'club'
    WHEN v_union_id IS NOT NULL THEN 'union_default'
    ELSE 'standard_default'
  END;

  RETURN jsonb_build_object(
    'contract', 'club_min_cashout_setting.v1',
    'club_id', p_club_id,
    'min_cashout', v_effective,
    'club_min_cashout', v_club_override,
    'default_min_cashout', v_default_min,
    'source', v_source,
    'in_union', (v_union_id IS NOT NULL),
    'can_edit', public.fn_ca_is_club_staff(p_club_id, v_uid),
    'cashout_cooldown_hours', public.fn_club_effective_cashout_cooldown_hours(p_club_id)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_min_cashout_setting(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_min_cashout_setting(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_set_club_min_cashout(
  p_club_id uuid,
  p_min_cashout numeric DEFAULT NULL::numeric
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_old_settings jsonb;
  v_old_value jsonb;
  v_new_value jsonb;
  v_norm numeric := NULL;
  v_setting jsonb;
BEGIN
  -- CLUB_MIN_CASHOUT_50_20261219
  -- UNION_CASHOUT_CONTROLS_20261221
  -- A dead session moves no money and changes no role or club rule.
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'incomplete');
  END IF;

  SELECT c.settings
    INTO v_old_settings
    FROM public.clubs c
   WHERE c.id = p_club_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_not_found');
  END IF;
  IF NOT public.fn_ca_is_club_staff(p_club_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_a_club_admin');
  END IF;

  IF p_min_cashout IS NOT NULL THEN
    IF p_min_cashout::text IN ('NaN', 'Infinity', '-Infinity')
       OR p_min_cashout < 0
       OR p_min_cashout > 1000000000
       OR p_min_cashout <> round(p_min_cashout, 2) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_amount');
    END IF;
    v_norm := round(p_min_cashout, 2);
  END IF;

  v_old_value := CASE
    WHEN v_old_settings IS NOT NULL AND v_old_settings ? 'min_cashout'
    THEN v_old_settings -> 'min_cashout'
    ELSE NULL
  END;
  v_new_value := CASE
    WHEN v_norm IS NULL THEN NULL
    ELSE to_jsonb(v_norm)
  END;

  -- ONE KEY ONLY: never rewrite the whole settings jsonb document.
  IF v_norm IS NULL THEN
    UPDATE public.clubs
       SET settings = coalesce(settings, '{}'::jsonb) - 'min_cashout'
     WHERE id = p_club_id;
  ELSE
    UPDATE public.clubs
       SET settings = jsonb_set(
             coalesce(settings, '{}'::jsonb),
             '{min_cashout}',
             to_jsonb(v_norm),
             true
           )
     WHERE id = p_club_id;
  END IF;

  IF v_old_value IS DISTINCT FROM v_new_value THEN
    INSERT INTO public.ca_cashout_settings_audit(
      scope_type, scope_id, actor_id, setting_key, old_value, new_value
    ) VALUES (
      'club', p_club_id, v_uid, 'min_cashout', v_old_value, v_new_value
    );
  END IF;

  v_setting := public.fn_club_min_cashout_setting(p_club_id);
  RETURN jsonb_build_object(
    'ok', true,
    'club_id', p_club_id,
    'min_cashout', (v_setting -> 'min_cashout'),
    'club_min_cashout', (v_setting -> 'club_min_cashout'),
    'default_min_cashout', (v_setting -> 'default_min_cashout'),
    'source', (v_setting ->> 'source'),
    'in_union', (v_setting -> 'in_union'),
    'cashout_cooldown_hours', (v_setting -> 'cashout_cooldown_hours')
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_set_club_min_cashout(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_club_min_cashout(uuid, numeric) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_set_club_cashout_cooldown(
  p_club_id uuid,
  p_cooldown_hours integer DEFAULT NULL::integer
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_old_settings jsonb;
  v_old_value jsonb;
  v_new_value jsonb;
  v_setting jsonb;
BEGIN
  -- UNION_CASHOUT_CONTROLS_20261221
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'incomplete');
  END IF;

  SELECT c.settings
    INTO v_old_settings
    FROM public.clubs c
   WHERE c.id = p_club_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_not_found');
  END IF;
  IF NOT public.fn_ca_is_club_staff(p_club_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_a_club_admin');
  END IF;

  IF p_cooldown_hours IS NOT NULL AND (p_cooldown_hours < 0 OR p_cooldown_hours > 168) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_cooldown');
  END IF;

  v_old_value := CASE
    WHEN v_old_settings IS NOT NULL AND v_old_settings ? 'cashout_cooldown_hours'
    THEN v_old_settings -> 'cashout_cooldown_hours'
    ELSE NULL
  END;
  v_new_value := CASE
    WHEN p_cooldown_hours IS NULL THEN NULL
    ELSE to_jsonb(p_cooldown_hours)
  END;

  -- ONE KEY ONLY: never rewrite the whole settings jsonb document.
  IF p_cooldown_hours IS NULL THEN
    UPDATE public.clubs
       SET settings = coalesce(settings, '{}'::jsonb) - 'cashout_cooldown_hours'
     WHERE id = p_club_id;
  ELSE
    UPDATE public.clubs
       SET settings = jsonb_set(
             coalesce(settings, '{}'::jsonb),
             '{cashout_cooldown_hours}',
             to_jsonb(p_cooldown_hours),
             true
           )
     WHERE id = p_club_id;
  END IF;

  IF v_old_value IS DISTINCT FROM v_new_value THEN
    INSERT INTO public.ca_cashout_settings_audit(
      scope_type, scope_id, actor_id, setting_key, old_value, new_value
    ) VALUES (
      'club', p_club_id, v_uid, 'cashout_cooldown_hours', v_old_value, v_new_value
    );
  END IF;

  v_setting := public.fn_club_min_cashout_setting(p_club_id);
  RETURN jsonb_build_object(
    'ok', true,
    'club_id', p_club_id,
    'min_cashout', (v_setting -> 'min_cashout'),
    'club_min_cashout', (v_setting -> 'club_min_cashout'),
    'default_min_cashout', (v_setting -> 'default_min_cashout'),
    'source', (v_setting ->> 'source'),
    'in_union', (v_setting -> 'in_union'),
    'cashout_cooldown_hours', (v_setting -> 'cashout_cooldown_hours')
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_set_club_cashout_cooldown(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_club_cashout_cooldown(uuid, integer) TO authenticated, service_role;

-- Enforce club cashout cooldown atomically inside fn_cashier_cashout_transition
-- on new 'hold' requests only (preserving live-session gate, replay receipts,
-- minimum cashout check, escalations, approvals, cancellations, declines and expiries).
CREATE OR REPLACE FUNCTION public.fn_cashier_cashout_transition(p_action text, p_club_id uuid, p_cashout_id uuid, p_amount numeric, p_expected_actor_id uuid, p_op_id uuid, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE bank_approval boolean:=false; escalated boolean:=false; actor uuid:=auth.uid();actual_role text;kind text;request_status text;v_release_type text;
 note text:=NULLIF(btrim(p_note),'');fingerprint jsonb;prior public.accounting_cashier_events%ROWTYPE;
 r public.cashout_requests%ROWTYPE;s public.chip_escrow%ROWTYPE;h public.accounting_cashier_events%ROWTYPE;
 e public.accounting_cashier_events%ROWTYPE;member public.club_members%ROWTYPE;agent public.agents%ROWTYPE;
 club public.clubs%ROWTYPE;wallet_before numeric;wallet_after numeric;agent_row_id uuid;assigned uuid;
 v_min_cashout numeric;
 v_cooldown_hours integer;v_last_approved_at timestamptz;v_next_eligible_at timestamptz;
 request_id uuid:=p_cashout_id;escrow_id uuid;event_id uuid:=gen_random_uuid();invoice_id uuid:=gen_random_uuid();tx_id uuid:=gen_random_uuid();leg_id uuid;
 at_time timestamptz:=transaction_timestamp();issue_time timestamptz;leg_count int;rows_written int;persisted numeric;
 tx_type text;tx_note text;tx_from uuid;tx_to uuid;audience uuid[];payload jsonb;result jsonb;wallet_user uuid;
 old_category text:=current_setting('app.ledger_category',true);old_cp text:=current_setting('app.ledger_counterparty',true);
 old_entity text:=current_setting('app.ledger_counterparty_entity',true);old_key text:=current_setting('app.ledger_idempotency_key',true);
 old_settlement text:=current_setting('app.ledger_settlement',true);old_tournament text:=current_setting('app.ledger_tournament',true);
 old_hand text:=current_setting('app.ledger_hand_id',true);old_tournament_id text:=current_setting('app.ledger_tournament_id',true);
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  -- Serialize the existing agreement before any operation/hierarchy/row lock.
  -- Nested callers reacquire the same transaction lock; no new money path.
  IF p_club_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||p_club_id::text,0));
  END IF;

 IF p_action IS NULL OR p_action NOT IN('hold','approval','release','expiry_refund') OR p_club_id IS NULL OR p_op_id IS NULL
  OR (p_action='hold' AND p_cashout_id IS NOT NULL) OR (p_action<>'hold' AND p_cashout_id IS NULL)
 THEN RAISE EXCEPTION 'cashier_intent_incomplete' USING ERRCODE='22023';END IF;
 IF p_action='expiry_refund' THEN
  IF actor IS NOT NULL OR p_expected_actor_id IS NOT NULL
  THEN RAISE EXCEPTION 'cashier_system_actor_required' USING ERRCODE='42501';END IF;
 ELSE
  IF actor IS NULL OR actor IS DISTINCT FROM p_expected_actor_id
  THEN RAISE EXCEPTION 'cashier_account_changed' USING ERRCODE='42501';END IF;
 END IF;
 IF p_amount IS NULL OR p_amount::text IN('NaN','Infinity','-Infinity') OR p_amount<=0
    OR p_amount>1000000000 OR p_amount<>round(p_amount,2)
 THEN RAISE EXCEPTION 'cashier_invalid_amount' USING ERRCODE='22023';END IF;
 fingerprint:=jsonb_build_object('action',p_action,'actor',actor,'club_id',p_club_id,'cashout_id',p_cashout_id,
   'amount',round(p_amount,2)::text,'note',note);
 PERFORM pg_advisory_xact_lock(hashtextextended('cashout-op:'||COALESCE(actor::text,'system')||':'||p_op_id::text,0));
 -- Hierarchy first: never take a request or wallet row before this scope lock.
 PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||p_club_id::text,0));
 SELECT * INTO club FROM public.clubs WHERE id=p_club_id FOR UPDATE;
 IF NOT FOUND OR club.owner_id IS NULL THEN RAISE EXCEPTION 'cashier_club_unavailable' USING ERRCODE='23514';END IF;
 SELECT * INTO prior FROM public.accounting_cashier_events WHERE actor_user_id IS NOT DISTINCT FROM actor AND op_id=p_op_id;
 IF FOUND THEN
  IF prior.operation_fingerprint IS DISTINCT FROM fingerprint
  THEN RAISE EXCEPTION 'cashier_operation_conflict' USING ERRCODE='22023';END IF;
  RETURN public.fn_cashier_operation_receipt(prior.id,true);
 END IF;
 IF note IS NOT NULL AND length(note)>2000 THEN RAISE EXCEPTION 'cashier_note_too_long' USING ERRCODE='22023'; END IF;
 -- Legacy chips alone cannot certify a canonical hold, delivery or replay.
 IF EXISTS(SELECT 1 FROM public.chip_transactions t WHERE t.metadata->>'op_id'=p_op_id::text
   AND t.transaction_type IN('cashout_request_escrow','cashout_approved','cashout_cancelled','cashout_denied','cashout_expired_refund')
   AND (t.from_user_id=actor OR t.to_user_id=actor OR (actor IS NULL AND t.transaction_type='cashout_expired_refund')))
 THEN RAISE EXCEPTION 'cashier_legacy_operation_unverified' USING ERRCODE='23514';END IF;
 IF current_setting('app.ledger_autoskip_club_members',true)='1' OR current_setting('app.ledger_autoskip_agents',true)='1'
 THEN RAISE EXCEPTION 'cashier_journal_is_suppressed' USING ERRCODE='23514';END IF;
 IF p_action='hold' THEN
  -- CLUB_MIN_CASHOUT_50_20261219
  v_min_cashout:=public.fn_club_effective_min_cashout(p_club_id);
  IF v_min_cashout>0 AND p_amount<v_min_cashout THEN
   RAISE EXCEPTION 'cashier_below_min_cashout'
    USING ERRCODE='23514',
          DETAIL=round(v_min_cashout,2)::text,
          HINT='cashier_below_min_cashout';
  END IF;
  -- UNION_CASHOUT_CONTROLS_20261221
  v_cooldown_hours:=public.fn_club_effective_cashout_cooldown_hours(p_club_id);
  IF v_cooldown_hours>0 THEN
   SELECT max(COALESCE(cr.completed_at,cr.updated_at,cr.created_at))
     INTO v_last_approved_at
     FROM public.cashout_requests cr
    WHERE cr.club_id=p_club_id
      AND cr.player_id=actor
      AND cr.status='approved'
      AND COALESCE(cr.completed_at,cr.updated_at,cr.created_at) > clock_timestamp() - make_interval(hours => v_cooldown_hours);
   IF v_last_approved_at IS NOT NULL THEN
    v_next_eligible_at:=v_last_approved_at + make_interval(hours => v_cooldown_hours);
    RAISE EXCEPTION 'cashier_cooldown_active'
     USING ERRCODE='23514',
           DETAIL=to_char(v_next_eligible_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           HINT='cashier_cooldown_active';
   END IF;
  END IF;
  SELECT agent_id INTO assigned FROM public.club_members WHERE club_id=p_club_id AND user_id=actor;
  PERFORM public.fn_cashier_lock_authority(p_club_id,actor,actor,COALESCE(assigned,club.owner_id));
  SELECT * INTO member FROM public.club_members WHERE club_id=p_club_id AND user_id=actor FOR UPDATE;
  IF NOT FOUND OR COALESCE(member.status,'active') NOT IN('active','approved')
    OR member.role NOT IN('owner','co_owner','admin','super_agent','agent','sub_agent','player','member')
  THEN RAISE EXCEPTION 'cashier_player_wallet_unavailable' USING ERRCODE='42501';END IF;
  actual_role:=member.role;assigned:=COALESCE(member.agent_id,club.owner_id);
  IF assigned IS NULL OR assigned=actor OR public.fn_club_cashier_can_transact(p_club_id,assigned,actor) IS NOT TRUE
    OR COALESCE(public.fn_club_bank_role(p_club_id,assigned),'') NOT IN('owner','co_owner','admin','super_agent','agent','sub_agent')
  THEN RAISE EXCEPTION 'cashier_assigned_cashier_unavailable' USING ERRCODE='42501';END IF;
  IF EXISTS(SELECT 1 FROM public.cashout_requests WHERE club_id=p_club_id AND player_id=actor AND status='pending')
  THEN RAISE EXCEPTION 'cashier_pending_request_exists' USING ERRCODE='23514';END IF;
  request_id:=gen_random_uuid();escrow_id:=gen_random_uuid();kind:='hold';request_status:='pending';wallet_user:=actor;
  wallet_before:=member.chip_balance;
 ELSE
  SELECT * INTO r FROM public.cashout_requests WHERE id=p_cashout_id FOR UPDATE;
  IF NOT FOUND OR r.club_id IS DISTINCT FROM p_club_id OR r.amount IS DISTINCT FROM p_amount
  THEN RAISE EXCEPTION 'cashier_request_intent_mismatch' USING ERRCODE='22023';END IF;
  IF r.status IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'cashier_request_already_terminal' USING ERRCODE='23514';END IF;
  SELECT * INTO s FROM public.chip_escrow WHERE cashout_request_id=r.id FOR UPDATE;
  IF NOT FOUND OR s.club_id IS DISTINCT FROM r.club_id OR s.player_id IS DISTINCT FROM r.player_id
    OR s.amount IS DISTINCT FROM r.amount OR s.table_id IS NOT NULL OR s.released_at IS NOT NULL OR s.release_type IS NOT NULL
    OR s.locked_at IS DISTINCT FROM r.created_at
  THEN RAISE EXCEPTION 'cashier_escrow_unverified' USING ERRCODE='23514';END IF;
  SELECT * INTO h FROM public.accounting_cashier_events WHERE cashout_id=r.id AND event_slot='hold';
  IF NOT FOUND THEN RAISE EXCEPTION 'cashier_legacy_hold_unverified' USING ERRCODE='23514';END IF;
  PERFORM public.fn_cashier_operation_receipt(h.id,true);
  escrow_id:=s.id;assigned:=r.agent_id;
  PERFORM public.fn_cashier_lock_authority(p_club_id,actor,r.player_id,assigned);
  escalated:=EXISTS(SELECT 1 FROM public.club_cashout_escalations WHERE cashout_id=r.id);
  IF p_action='expiry_refund' THEN kind:='expiry_refund';actual_role:='system';
  ELSIF p_action='release' AND actor=r.player_id THEN kind:='cancellation';
  ELSE
   actual_role:=public.fn_club_bank_role(p_club_id,actor);
   IF actor=r.player_id OR COALESCE(actual_role,'') NOT IN('owner','co_owner','admin','super_agent','agent','sub_agent')
      OR public.fn_club_cashier_can_transact(p_club_id,actor,r.player_id) IS NOT TRUE
   THEN RAISE EXCEPTION 'cashier_current_authority_required' USING ERRCODE='42501';END IF;
   IF escalated AND coalesce(public.fn_club_notice_role(p_club_id,actor),'') NOT IN ('owner','co_owner','admin') THEN RAISE EXCEPTION 'Escalated Cashouts Require Club Management' USING ERRCODE='42501'; END IF;
   kind:=CASE p_action WHEN 'approval' THEN 'approval' ELSE 'decline' END;
  END IF;
  request_status:=CASE kind WHEN 'approval' THEN 'approved' WHEN 'cancellation' THEN 'cancelled' WHEN 'decline' THEN 'rejected' ELSE 'expired' END;
  v_release_type:=CASE kind WHEN 'approval' THEN 'completed' ELSE request_status END;
  bank_approval:=kind='approval' AND escalated;
  IF bank_approval THEN
   wallet_before:=club.chip_treasury;wallet_user:=p_club_id;
  ELSIF kind='approval' THEN
   agent_row_id:=public.fn_ensure_agent_row(p_club_id,actor,actual_role);
   SELECT * INTO agent FROM public.agents WHERE id=agent_row_id AND club_id=p_club_id AND user_id=actor FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'cashier_destination_wallet_unavailable' USING ERRCODE='23503';END IF;
   wallet_before:=agent.agent_wallet_balance;wallet_user:=actor;
  ELSE
   SELECT * INTO member FROM public.club_members WHERE club_id=p_club_id AND user_id=r.player_id FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'cashier_refund_wallet_missing' USING ERRCODE='23503';END IF;
   IF kind='cancellation' THEN
    actual_role:=member.role;
    IF actual_role IS NULL OR actual_role NOT IN('owner','co_owner','admin','super_agent','agent','sub_agent','player','member')
    THEN RAISE EXCEPTION 'cashier_player_role_unavailable' USING ERRCODE='42501';END IF;
   END IF;
   wallet_before:=member.chip_balance;wallet_user:=r.player_id;
  END IF;
 END IF;
 IF wallet_before IS NULL OR wallet_before<0 OR wallet_before::text IN('NaN','Infinity','-Infinity') OR wallet_before<>round(wallet_before,2)
   OR (kind='hold' AND wallet_before<p_amount)
 THEN RAISE EXCEPTION 'cashier_wallet_balance_unverified' USING ERRCODE='23514';END IF;
 wallet_after:=wallet_before+CASE WHEN kind='hold' THEN -p_amount ELSE p_amount END;
 -- Ambient unrelated ledger context must never contaminate this custody leg.
 PERFORM set_config('app.ledger_settlement','',true);PERFORM set_config('app.ledger_tournament','',true);
 PERFORM set_config('app.ledger_hand_id','',true);PERFORM set_config('app.ledger_tournament_id','',true);
 PERFORM public.fn_ca_declare_ledger(CASE WHEN kind='hold' THEN 'escrow_hold' ELSE 'escrow_release' END,
  'escrow',escrow_id,NULL,'cashout:'||request_id::text||CASE WHEN kind='hold' THEN ':hold' ELSE ':release' END,NULL);
 IF bank_approval THEN
  UPDATE public.clubs SET chip_treasury=wallet_after,updated_at=at_time WHERE id=p_club_id RETURNING chip_treasury INTO persisted;
 ELSIF kind='approval' THEN
  UPDATE public.agents SET agent_wallet_balance=wallet_after,updated_at=at_time WHERE id=agent.id RETURNING agent_wallet_balance INTO persisted;
 ELSE
  UPDATE public.club_members SET chip_balance=wallet_after,updated_at=at_time WHERE club_id=member.club_id AND user_id=member.user_id RETURNING chip_balance INTO persisted;
 END IF;
 GET DIAGNOSTICS rows_written=ROW_COUNT;
 IF rows_written<>1 OR persisted IS DISTINCT FROM wallet_after THEN RAISE EXCEPTION 'cashier_wallet_write_missing' USING ERRCODE='23514';END IF;
 PERFORM set_config('app.ledger_category',COALESCE(old_category,''),true);PERFORM set_config('app.ledger_counterparty',COALESCE(old_cp,''),true);
 PERFORM set_config('app.ledger_counterparty_entity',COALESCE(old_entity,''),true);PERFORM set_config('app.ledger_idempotency_key',COALESCE(old_key,''),true);
 PERFORM set_config('app.ledger_settlement',COALESCE(old_settlement,''),true);PERFORM set_config('app.ledger_tournament',COALESCE(old_tournament,''),true);
 PERFORM set_config('app.ledger_hand_id',COALESCE(old_hand,''),true);PERFORM set_config('app.ledger_tournament_id',COALESCE(old_tournament_id,''),true);
 IF kind='hold' THEN
  INSERT INTO public.cashout_requests(id,club_id,player_id,agent_id,amount,status,player_note,created_at,updated_at)
   VALUES(request_id,p_club_id,actor,assigned,p_amount,'pending',note,at_time,at_time) RETURNING * INTO r;
  IF NOT FOUND THEN RAISE EXCEPTION 'cashier_request_write_missing' USING ERRCODE='23514';END IF;
  INSERT INTO public.chip_escrow(id,cashout_request_id,club_id,player_id,amount,locked_at)
   VALUES(escrow_id,request_id,p_club_id,actor,p_amount,at_time) RETURNING * INTO s;
  IF NOT FOUND THEN RAISE EXCEPTION 'cashier_escrow_write_missing' USING ERRCODE='23514';END IF;
 ELSE
  UPDATE public.chip_escrow SET released_at=at_time,release_type=v_release_type WHERE id=escrow_id RETURNING * INTO s;
  IF NOT FOUND THEN RAISE EXCEPTION 'cashier_escrow_write_missing' USING ERRCODE='23514';END IF;
  UPDATE public.cashout_requests SET status=request_status,
   agent_note=CASE WHEN kind IN('approval','decline') THEN note ELSE agent_note END,
   acknowledged_at=CASE WHEN kind IN('approval','decline') THEN at_time ELSE NULL END,
   completed_at=CASE WHEN kind='approval' THEN at_time ELSE NULL END,
   cancelled_at=CASE WHEN kind IN('cancellation','decline','expiry_refund') THEN at_time ELSE NULL END,updated_at=at_time
   WHERE id=request_id RETURNING * INTO r;
  IF NOT FOUND THEN RAISE EXCEPTION 'cashier_request_write_missing' USING ERRCODE='23514';END IF;
 END IF;
 SELECT count(*),(array_agg(id))[1] INTO leg_count,leg_id FROM public.chip_ledger
  WHERE idempotency_key='cashout:'||request_id::text||CASE WHEN kind='hold' THEN ':hold' ELSE ':release' END;
 IF leg_count<>1 THEN RAISE EXCEPTION 'cashier_physical_ledger_missing_or_duplicate' USING ERRCODE='23514';END IF;
 tx_type:=CASE kind WHEN 'hold' THEN 'cashout_request_escrow' WHEN 'approval' THEN 'cashout_approved'
   WHEN 'cancellation' THEN 'cashout_cancelled' WHEN 'decline' THEN 'cashout_denied' ELSE 'cashout_expired_refund' END;
 tx_note:=COALESCE(note,CASE kind WHEN 'hold' THEN 'Cash Out Requested. Chips Held In Escrow'
  WHEN 'approval' THEN CASE WHEN bank_approval THEN 'Cash Out Approved. Escrow Released Into The Club Chip Bank' ELSE 'Cash Out Approved. Escrow Released Into The Agent Wallet' END
  WHEN 'cancellation' THEN 'Cash Out Cancelled. Escrow Returned To Player'
  WHEN 'decline' THEN 'Cash Out Declined. Escrow Returned To Player' ELSE 'Stale Cash Out Expired. Escrow Returned To Player' END);
 tx_from:=CASE WHEN kind IN('hold','approval') THEN r.player_id ELSE actor END;
 tx_to:=CASE kind WHEN 'hold' THEN assigned WHEN 'approval' THEN actor ELSE r.player_id END;
 INSERT INTO public.chip_transactions(id,club_id,from_user_id,to_user_id,amount,transaction_type,notes,related_cashout_id,metadata,balance_after,created_at)
  VALUES(tx_id,p_club_id,tx_from,tx_to,p_amount,tx_type,tx_note,request_id,
   jsonb_build_object('op_id',p_op_id,'cashier_document_version',1,'event_id',event_id,'assigned_agent_id',assigned,
     'actor_user_id',actor,'actor_role',actual_role)||CASE WHEN bank_approval THEN jsonb_build_object('approval_destination','club_bank','destination_club_id',p_club_id) ELSE '{}'::jsonb END,wallet_after,at_time);
 GET DIAGNOSTICS rows_written=ROW_COUNT;
 IF rows_written<>1 THEN RAISE EXCEPTION 'cashier_transaction_write_missing' USING ERRCODE='23514';END IF;
 -- Owner rule (2026-11-24): club owners never receive notifications of other
 -- agents' downline payout requests or decisions unless the owner is the
 -- assigned agent, the acting decider, the payout was escalated to the club
 -- bank, or the assigned agent profile is missing (preserving cardinality>=2).
 SELECT array_agg(DISTINCT x ORDER BY x) INTO audience FROM unnest(
   ARRAY[r.player_id]
   ||CASE WHEN kind IN('approval','decline') THEN ARRAY[actor]
          WHEN assigned IS NOT NULL AND EXISTS(SELECT 1 FROM public.profiles ap WHERE ap.id=assigned) THEN ARRAY[assigned]
          ELSE ARRAY[club.owner_id] END
   ||CASE WHEN kind IN('approval','decline') AND assigned IS NOT NULL
        AND EXISTS(SELECT 1 FROM public.profiles ap WHERE ap.id=assigned)
      THEN ARRAY[assigned] ELSE ARRAY[]::uuid[] END
   ||CASE WHEN kind<>'hold' AND escalated THEN ARRAY[club.owner_id] ELSE ARRAY[]::uuid[] END) x;
 IF cardinality(audience)<2 OR EXISTS(SELECT 1 FROM unnest(audience) x WHERE x IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=x))
 THEN RAISE EXCEPTION 'cashier_document_audience_unavailable' USING ERRCODE='23514';END IF;
 issue_time:=clock_timestamp();
 INSERT INTO public.accounting_cashier_events(id,contract_version,cashout_id,escrow_id,source_transaction_id,source_ledger_id,invoice_id,event_slot,event_kind,
  hold_event_id,hold_invoice_id,club_id,player_id,assigned_agent_id,actor_user_id,actor_role,ledger_actor_user_id,
  issuer_representative_id,issuer_name,player_name,audience_user_ids,op_id,operation_fingerprint,accepted_note,transaction_note,amount,
  ledger_from_type,ledger_from_entity_id,ledger_to_type,ledger_to_entity_id,wallet_owner_id,wallet_before,wallet_after,occurred_at,issued_at)
 VALUES(event_id,1,request_id,escrow_id,tx_id,leg_id,invoice_id,CASE WHEN kind='hold' THEN 'hold' ELSE 'terminal' END,kind,
  h.id,h.invoice_id,p_club_id,r.player_id,assigned,actor,actual_role,COALESCE(actor,'2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
  club.owner_id,COALESCE(NULLIF(btrim(club.name),''),'Club'),public.fn_notify_display_name(r.player_id),audience,p_op_id,fingerprint,note,tx_note,p_amount,
  CASE WHEN kind='hold' THEN 'player_wallet' ELSE 'escrow' END,CASE WHEN kind='hold' THEN r.player_id ELSE escrow_id END,
  CASE kind WHEN 'hold' THEN 'escrow' WHEN 'approval' THEN CASE WHEN bank_approval THEN 'club_treasury' ELSE 'agent_wallet' END ELSE 'player_wallet' END,
  CASE kind WHEN 'hold' THEN escrow_id WHEN 'approval' THEN CASE WHEN bank_approval THEN p_club_id ELSE actor END ELSE r.player_id END,wallet_user,wallet_before,wallet_after,at_time,issue_time)
 RETURNING * INTO e;
 IF NOT FOUND THEN RAISE EXCEPTION 'cashier_event_write_missing' USING ERRCODE='23514';END IF;
 payload:=public.fn_cashier_event_payload(e);
 INSERT INTO public.settlement_invoices(id,club_id,invoice_type,from_entity_type,from_entity_id,to_entity_type,to_entity_id,
  gross_amount,net_amount,deductions,breakdown,status,chips_transferred,transferred_at,source_ledger_id,notes,created_at,updated_at)
 VALUES(invoice_id,p_club_id,'cashier_cashout','club',p_club_id::text,'player',r.player_id::text,p_amount,p_amount,0,
  jsonb_build_object('kind','cashier_cashout','cashier',payload),CASE WHEN kind='hold' THEN 'generated' ELSE 'paid' END,kind<>'hold',
  CASE WHEN kind='hold' THEN NULL ELSE at_time END,leg_id,'Recorded cashier chip custody event.',issue_time,issue_time);
 GET DIAGNOSTICS rows_written=ROW_COUNT;
 IF rows_written<>1 THEN RAISE EXCEPTION 'cashier_invoice_write_missing' USING ERRCODE='23514';END IF;
 -- Read stored rows after all triggers; RETURNING alone cannot establish survival.
 IF bank_approval THEN SELECT chip_treasury INTO persisted FROM public.clubs WHERE id=p_club_id;
 ELSIF kind='approval' THEN SELECT agent_wallet_balance INTO persisted FROM public.agents WHERE id=agent.id AND club_id=p_club_id AND user_id=actor;
 ELSE SELECT chip_balance INTO persisted FROM public.club_members WHERE club_id=member.club_id AND user_id=member.user_id AND club_id=p_club_id AND user_id=wallet_user;END IF;
 IF NOT FOUND OR persisted IS DISTINCT FROM wallet_after THEN RAISE EXCEPTION 'cashier_wallet_write_changed' USING ERRCODE='23514';END IF;
 result:=public.fn_cashier_operation_receipt(event_id,false);
 RETURN result;
END $function$;

REVOKE ALL ON FUNCTION public.fn_cashier_cashout_transition(text, uuid, uuid, numeric, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- D. Operator Promo and Cash-Out Health Summary RPC (Human vs AI Horse split).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_promo_operator_health_summary(
  p_scope_type text,
  p_scope_id uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := clock_timestamp();
  v_club_ids uuid[];
  v_human_open_grants integer := 0;
  v_human_locked_principal numeric := 0;
  v_human_profit_locked numeric := 0;
  v_human_expiring_7d_amount numeric := 0;
  v_human_expiring_7d_grants integer := 0;
  v_horse_open_grants integer := 0;
  v_horse_locked_principal numeric := 0;
  v_pending_cashouts_count integer := 0;
  v_pending_cashouts_amount numeric := 0;
  v_clubs_total integer := 0;
  v_clubs_custom_min integer := 0;
  v_clubs_standard_min integer := 0;
BEGIN
  -- UNION_CASHOUT_CONTROLS_20261221
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_scope_id IS NULL OR p_scope_type IS NULL OR p_scope_type NOT IN ('club', 'union') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_scope');
  END IF;
  IF p_scope_type = 'club' AND NOT public.fn_ca_is_club_staff(p_scope_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;
  IF p_scope_type = 'union' AND NOT public.fn_is_union_operator(p_scope_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  IF p_scope_type = 'club' THEN
    SELECT array_agg(c.id)
      INTO v_club_ids
      FROM public.clubs c
     WHERE c.id = p_scope_id;
  ELSE
    SELECT array_agg(DISTINCT c.id)
      INTO v_club_ids
      FROM public.clubs c
     WHERE c.union_id = p_scope_id
        OR EXISTS (
          SELECT 1
            FROM public.union_clubs uc
           WHERE uc.union_id = p_scope_id
             AND uc.club_id = c.id
        );
  END IF;

  IF v_club_ids IS NOT NULL AND cardinality(v_club_ids) > 0 THEN
    SELECT
      count(*) FILTER (WHERE NOT COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false))::integer,
      round(COALESCE(sum(g.remaining) FILTER (WHERE NOT COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false)), 0), 2),
      count(*) FILTER (
        WHERE NOT COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false)
          AND g.expires_at IS NOT NULL
          AND g.expires_at > v_now
          AND g.expires_at <= v_now + interval '7 days'
      )::integer,
      round(COALESCE(sum(g.remaining) FILTER (
        WHERE NOT COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false)
          AND g.expires_at IS NOT NULL
          AND g.expires_at > v_now
          AND g.expires_at <= v_now + interval '7 days'
      ), 0), 2),
      count(*) FILTER (WHERE COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false))::integer,
      round(COALESCE(sum(g.remaining) FILTER (WHERE COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false)), 0), 2)
      INTO
        v_human_open_grants,
        v_human_locked_principal,
        v_human_expiring_7d_grants,
        v_human_expiring_7d_amount,
        v_horse_open_grants,
        v_horse_locked_principal
      FROM public.ca_promo_play_through_grants g
      LEFT JOIN public.profiles p ON p.id = g.user_id
     WHERE g.club_id = ANY(v_club_ids)
       AND g.closed_at IS NULL
       AND g.remaining > 0;

    SELECT round(COALESCE(sum(c.amount), 0), 2)
      INTO v_human_profit_locked
      FROM public.ca_promo_profit_custody c
      JOIN public.ca_promo_profit_gates w
        ON w.grant_id = c.grant_id
       AND w.unlocked_at IS NULL
      LEFT JOIN public.ca_promo_profit_overrides o
        ON o.grant_id = c.grant_id
      LEFT JOIN public.profiles p
        ON p.id = c.user_id
     WHERE c.club_id = ANY(v_club_ids)
       AND c.amount > 0
       AND o.grant_id IS NULL
       AND NOT COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false);

    SELECT
      count(*)::integer,
      round(COALESCE(sum(cr.amount), 0), 2)
      INTO v_pending_cashouts_count, v_pending_cashouts_amount
      FROM public.cashout_requests cr
     WHERE cr.club_id = ANY(v_club_ids)
       AND cr.status = 'pending';

    SELECT
      count(*)::integer,
      count(*) FILTER (
        WHERE c.settings IS NOT NULL
          AND c.settings ? 'min_cashout'
          AND jsonb_typeof(c.settings -> 'min_cashout') = 'number'
      )::integer
      INTO v_clubs_total, v_clubs_custom_min
      FROM public.clubs c
     WHERE c.id = ANY(v_club_ids);

    v_clubs_standard_min := GREATEST(v_clubs_total - v_clubs_custom_min, 0);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'contract', 'promo_operator_health_summary.v1',
    'scope_type', p_scope_type,
    'scope_id', p_scope_id,
    'human_open_grants', v_human_open_grants,
    'human_locked_principal', v_human_locked_principal,
    'human_profit_locked', v_human_profit_locked,
    'human_expiring_7d_amount', v_human_expiring_7d_amount,
    'human_expiring_7d_grants', v_human_expiring_7d_grants,
    'horse_open_grants', v_horse_open_grants,
    'horse_locked_principal', v_horse_locked_principal,
    'pending_cashouts_count', v_pending_cashouts_count,
    'pending_cashouts_amount', v_pending_cashouts_amount,
    'clubs_total', v_clubs_total,
    'clubs_custom_min_cashout', v_clubs_custom_min,
    'clubs_standard_min_cashout', v_clubs_standard_min
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_operator_health_summary(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_operator_health_summary(text, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- E. Agent cashout approval card verified cashable breakdown RPC.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_cashier_player_cashout_verification(
  p_club_id uuid,
  p_player_id uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_summary jsonb;
  v_pending_rakeback numeric := 0;
  v_min_cashout numeric;
  v_cooldown_hours integer;
BEGIN
  -- UNION_CASHOUT_CONTROLS_20261221
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_club_id IS NULL OR p_player_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'incomplete');
  END IF;
  IF NOT (
    public.fn_ca_is_club_staff(p_club_id, v_uid)
    OR (
      COALESCE(public.fn_club_bank_role(p_club_id, v_uid), '') IN ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent')
      AND public.fn_club_cashier_can_transact(p_club_id, v_uid, p_player_id) IS TRUE
    )
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  v_summary := COALESCE(public.fn_ca_promo_play_through_summary(p_club_id, p_player_id), '{}'::jsonb);

  SELECT round(COALESCE(sum(rp.rakeback_amount), 0), 2)
    INTO v_pending_rakeback
    FROM public.rakeback_periods rp
   WHERE rp.club_id = p_club_id
     AND rp.user_id = p_player_id
     AND rp.status = 'pending';

  v_min_cashout := public.fn_club_effective_min_cashout(p_club_id);
  v_cooldown_hours := public.fn_club_effective_cashout_cooldown_hours(p_club_id);

  RETURN jsonb_build_object(
    'ok', true,
    'contract', 'cashier_player_cashout_verification.v1',
    'club_id', p_club_id,
    'player_id', p_player_id,
    'wallet', COALESCE((v_summary ->> 'wallet')::numeric, 0),
    'cashable', COALESCE((v_summary ->> 'cashable')::numeric, 0),
    'locked', COALESCE((v_summary ->> 'locked')::numeric, 0),
    'profit_locked', COALESCE((v_summary ->> 'profit_locked')::numeric, 0),
    'percent', COALESCE((v_summary ->> 'percent')::numeric, 100),
    'fee_remaining', COALESCE((v_summary ->> 'fee_remaining')::numeric, 0),
    'open_grants', COALESCE((v_summary ->> 'open_grants')::integer, 0),
    'integrity_held', COALESCE((v_summary ->> 'integrity_held')::numeric, 0),
    'pending_rakeback', COALESCE(v_pending_rakeback, 0),
    'effective_min_cashout', v_min_cashout,
    'cashout_cooldown_hours', v_cooldown_hours
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_cashier_player_cashout_verification(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cashier_player_cashout_verification(uuid, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Bounded install probes for every new and modified function.
-- ---------------------------------------------------------------------------

-- @probe-for: public.fn_cashout_settings_audit_history
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_cashout_settings_audit_history('club', gen_random_uuid(), 5);
  IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'fn_cashout_settings_audit_history probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_union_min_cashout_setting
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_union_min_cashout_setting(gen_random_uuid());
  IF v_res IS NOT NULL THEN
    RAISE EXCEPTION 'fn_union_min_cashout_setting probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_set_union_min_cashout
DO $probe$
DECLARE v_res jsonb;
BEGIN
  BEGIN
    v_res := public.fn_set_union_min_cashout(gen_random_uuid(), 50);
    IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'fn_set_union_min_cashout probe unexpected: %', v_res;
    END IF;
  EXCEPTION WHEN SQLSTATE '28000' THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_effective_cashout_cooldown_hours
DO $probe$
DECLARE v_val integer;
BEGIN
  v_val := public.fn_club_effective_cashout_cooldown_hours(gen_random_uuid());
  IF v_val IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'fn_club_effective_cashout_cooldown_hours probe unexpected: %', v_val;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_min_cashout_setting
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_club_min_cashout_setting(gen_random_uuid());
  IF v_res IS NOT NULL THEN
    RAISE EXCEPTION 'fn_club_min_cashout_setting probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_set_club_min_cashout
DO $probe$
DECLARE v_res jsonb;
BEGIN
  BEGIN
    v_res := public.fn_set_club_min_cashout(gen_random_uuid(), 50);
    IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'fn_set_club_min_cashout probe unexpected: %', v_res;
    END IF;
  EXCEPTION WHEN SQLSTATE '28000' THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_set_club_cashout_cooldown
DO $probe$
DECLARE v_res jsonb;
BEGIN
  BEGIN
    v_res := public.fn_set_club_cashout_cooldown(gen_random_uuid(), 24);
    IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'fn_set_club_cashout_cooldown probe unexpected: %', v_res;
    END IF;
  EXCEPTION WHEN SQLSTATE '28000' THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cashier_cashout_transition
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_cashier_cashout_transition('hold', gen_random_uuid(), NULL, 10, gen_random_uuid(), gen_random_uuid(), NULL);
  EXCEPTION WHEN SQLSTATE '42501' OR SQLSTATE '28000' THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_operator_health_summary
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_ca_promo_operator_health_summary('club', gen_random_uuid());
  IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'fn_ca_promo_operator_health_summary probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cashier_player_cashout_verification
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_cashier_player_cashout_verification(gen_random_uuid(), gen_random_uuid());
  IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'fn_cashier_player_cashout_verification probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_club_min_cashout_setting(uuid)', '8ba2bf27765c34b016917ac260e4a8fb'),
    ('public.fn_set_club_min_cashout(uuid,numeric)', '1ee4f612139f2121a782d0b92885c91b'),
    ('public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)', '672a97bc4418c8d70fbd117297265ee7')
  ) AS t(sig, expected) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'union-cashout-controls: post-image drift on % (got %, expected %)',
        r.sig, md5(pg_get_functiondef(r.sig::regprocedure)), r.expected;
    END IF;
  END LOOP;
END $postimage$;

DO $postcheck$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_proc p
     WHERE p.oid IN (
       'public.fn_club_effective_cashout_cooldown_hours(uuid)'::regprocedure,
       'public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)'::regprocedure
     )
       AND (NOT p.prosecdef OR p.proacl::text IS DISTINCT FROM '{postgres=X/postgres}')
  ) THEN
    RAISE EXCEPTION 'union-cashout-controls: private SECURITY DEFINER or ACL post-check failed';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_proc p
     WHERE p.oid IN (
       'public.fn_cashout_settings_audit_history(text,uuid,integer)'::regprocedure,
       'public.fn_union_min_cashout_setting(uuid)'::regprocedure,
       'public.fn_set_union_min_cashout(uuid,numeric)'::regprocedure,
       'public.fn_club_min_cashout_setting(uuid)'::regprocedure,
       'public.fn_set_club_min_cashout(uuid,numeric)'::regprocedure,
       'public.fn_set_club_cashout_cooldown(uuid,integer)'::regprocedure,
       'public.fn_ca_promo_operator_health_summary(text,uuid)'::regprocedure,
       'public.fn_cashier_player_cashout_verification(uuid,uuid)'::regprocedure
     )
       AND (NOT p.prosecdef
            OR has_function_privilege('anon', p.oid, 'EXECUTE')
            OR NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
            OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE'))
  ) THEN
    RAISE EXCEPTION 'union-cashout-controls: public RPC SECURITY DEFINER or ACL post-check failed';
  END IF;
END $postcheck$;

COMMIT;
