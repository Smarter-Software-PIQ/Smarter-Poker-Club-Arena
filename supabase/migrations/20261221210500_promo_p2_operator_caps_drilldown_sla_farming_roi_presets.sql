-- 20261221210500_promo_p2_operator_caps_drilldown_sla_farming_roi_presets.sql
--
-- Phase 2 Track B: Operator Risk Controls, Max Cash-Out Caps, Stale Cash-Out
-- Auto-Return TTL, Union Rescue Escalation, Expiring-Soon Human Drill-Down,
-- Per-Player Promo Forensic Ledger, Freeroll Shared-Device/IP Farming Flags,
-- Promo ROI Analytics + CSV Audit Export, and Per-Campaign Promo Presets.
--
-- Ordinary migration ONLY:
--   - Zero ALTER TABLE on hot live tables (only widens the CHECK constraint on
--     the newly created low-traffic metadata table ca_cashout_settings_audit).
--   - Zero cross-table REFERENCES FKs onto existing live tables.
--   - Pins exact live pre-image MD5 and PG17 post-image MD5 of
--     public.fn_cashier_cashout_transition.
--   - Every SECURITY DEFINER function pins SET search_path TO 'public', 'pg_temp'.
--   - All interactive operator/staff RPCs are revoked from PUBLIC, anon and
--     granted to authenticated, service_role. Stale auto-expire sweeper is
--     service_role only.
--
-- @live-proof: (to_regprocedure('public.fn_club_effective_cashout_caps(uuid)') IS NOT NULL AND to_regprocedure('public.fn_union_cashout_risk_controls(uuid)') IS NOT NULL AND to_regprocedure('public.fn_set_union_cashout_risk_controls(uuid,numeric,numeric,integer)') IS NOT NULL AND to_regprocedure('public.fn_set_club_cashout_risk_controls(uuid,numeric,numeric,integer)') IS NOT NULL AND to_regprocedure('public.fn_ca_expire_club_stale_cashouts(integer)') IS NOT NULL AND to_regprocedure('public.fn_cashout_union_rescue_escalate(uuid,uuid,text)') IS NOT NULL AND to_regprocedure('public.fn_ca_promo_operator_expiring_humans(text,uuid,integer,integer)') IS NOT NULL AND to_regprocedure('public.fn_ca_promo_player_forensic_ledger(uuid,uuid)') IS NOT NULL AND to_regprocedure('public.fn_ca_freeroll_shared_infra_flags(uuid,uuid[])') IS NOT NULL AND to_regprocedure('public.fn_ca_promo_roi_summary(text,uuid,integer)') IS NOT NULL AND to_regprocedure('public.fn_ca_promo_audit_export(text,uuid,integer)') IS NOT NULL AND to_regprocedure('public.fn_ca_promo_campaign_presets(text,uuid)') IS NOT NULL AND to_regprocedure('public.fn_set_promo_campaign_preset(text,uuid,text,numeric,numeric,integer)') IS NOT NULL AND position('PROMO_P2_OPERATOR_RISK_20261221' IN pg_get_functiondef('public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)'::regprocedure)) > 0)
BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- Pin exact live production pre-image MD5 for fn_cashier_cashout_transition.
DO $preimage$
DECLARE
  v_actual text;
  v_sig text := 'public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)';
  v_expected text := '672a97bc4418c8d70fbd117297265ee7';
BEGIN
  SELECT md5(pg_get_functiondef(v_sig::regprocedure)) INTO v_actual;
  IF v_actual IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'promo-p2-operator-risk: pre-image drift on % (got %, expected %)',
      v_sig, v_actual, v_expected;
  END IF;
END $preimage$;

-- ---------------------------------------------------------------------------
-- A. Widen ca_cashout_settings_audit setting_key CHECK constraint to record
--    caps, auto-expire TTL, union rescue escalations, and campaign presets.
-- ---------------------------------------------------------------------------
ALTER TABLE public.ca_cashout_settings_audit
  DROP CONSTRAINT IF EXISTS ca_cashout_settings_audit_setting_key_check;

ALTER TABLE public.ca_cashout_settings_audit
  ADD CONSTRAINT ca_cashout_settings_audit_setting_key_check CHECK (
    setting_key IN (
      'min_cashout',
      'cashout_cooldown_hours',
      'max_cashout_per_request',
      'max_daily_cashout',
      'cashout_auto_expire_hours',
      'cashout_union_rescue_escalate',
      'promo_campaign_presets'
    )
  ) NOT VALID;

ALTER TABLE public.ca_cashout_settings_audit
  VALIDATE CONSTRAINT ca_cashout_settings_audit_setting_key_check;

-- ---------------------------------------------------------------------------
-- B. Effective Max Cash-Out Caps & Stale Auto-Return TTL resolvers and writers.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_resolve_club_cashout_caps_internal(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club_settings jsonb;
  v_union_id uuid;
  v_union_settings jsonb;
  v_club_max_req numeric := NULL;
  v_club_max_daily numeric := NULL;
  v_club_ttl integer := NULL;
  v_union_max_req numeric := NULL;
  v_union_max_daily numeric := NULL;
  v_union_ttl integer := NULL;
  v_eff_max_req numeric := 0;
  v_eff_max_daily numeric := 0;
  v_eff_ttl integer := 0;
  v_source text := 'standard_default';
  v_raw text;
  v_num numeric;
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object(
      'club_id', NULL,
      'union_id', NULL,
      'in_union', false,
      'max_cashout_per_request', 0,
      'max_daily_cashout', 0,
      'cashout_auto_expire_hours', 0,
      'source', 'standard_default'
    );
  END IF;

  SELECT c.settings, c.union_id
    INTO v_club_settings, v_union_id
    FROM public.clubs c
   WHERE c.id = p_club_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'club_id', p_club_id,
      'union_id', NULL,
      'in_union', false,
      'max_cashout_per_request', 0,
      'max_daily_cashout', 0,
      'cashout_auto_expire_hours', 0,
      'source', 'standard_default'
    );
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

    IF v_union_settings IS NOT NULL THEN
      IF v_union_settings ? 'max_cashout_per_request'
         AND jsonb_typeof(v_union_settings -> 'max_cashout_per_request') = 'number' THEN
        v_raw := v_union_settings ->> 'max_cashout_per_request';
        BEGIN
          v_num := v_raw::numeric;
          IF v_num IS NOT NULL AND v_num::text NOT IN ('NaN', 'Infinity', '-Infinity')
             AND v_num >= 0 AND v_num <= 1000000000 AND v_num = round(v_num, 2) THEN
            v_union_max_req := round(v_num, 2);
          END IF;
        EXCEPTION WHEN others THEN NULL;
        END;
      END IF;

      IF v_union_settings ? 'max_daily_cashout'
         AND jsonb_typeof(v_union_settings -> 'max_daily_cashout') = 'number' THEN
        v_raw := v_union_settings ->> 'max_daily_cashout';
        BEGIN
          v_num := v_raw::numeric;
          IF v_num IS NOT NULL AND v_num::text NOT IN ('NaN', 'Infinity', '-Infinity')
             AND v_num >= 0 AND v_num <= 1000000000 AND v_num = round(v_num, 2) THEN
            v_union_max_daily := round(v_num, 2);
          END IF;
        EXCEPTION WHEN others THEN NULL;
        END;
      END IF;

      IF v_union_settings ? 'cashout_auto_expire_hours'
         AND jsonb_typeof(v_union_settings -> 'cashout_auto_expire_hours') = 'number' THEN
        v_raw := v_union_settings ->> 'cashout_auto_expire_hours';
        BEGIN
          v_num := v_raw::numeric;
          IF v_num IS NOT NULL AND v_num::text NOT IN ('NaN', 'Infinity', '-Infinity')
             AND v_num = trunc(v_num) AND (v_num = 0 OR (v_num >= 1 AND v_num <= 720)) THEN
            v_union_ttl := v_num::integer;
          END IF;
        EXCEPTION WHEN others THEN NULL;
        END;
      END IF;
    END IF;
  END IF;

  IF v_club_settings IS NOT NULL THEN
    IF v_club_settings ? 'max_cashout_per_request'
       AND jsonb_typeof(v_club_settings -> 'max_cashout_per_request') = 'number' THEN
      v_raw := v_club_settings ->> 'max_cashout_per_request';
      BEGIN
        v_num := v_raw::numeric;
        IF v_num IS NOT NULL AND v_num::text NOT IN ('NaN', 'Infinity', '-Infinity')
           AND v_num >= 0 AND v_num <= 1000000000 AND v_num = round(v_num, 2) THEN
          v_club_max_req := round(v_num, 2);
        END IF;
      EXCEPTION WHEN others THEN NULL;
      END;
    END IF;

    IF v_club_settings ? 'max_daily_cashout'
       AND jsonb_typeof(v_club_settings -> 'max_daily_cashout') = 'number' THEN
      v_raw := v_club_settings ->> 'max_daily_cashout';
      BEGIN
        v_num := v_raw::numeric;
        IF v_num IS NOT NULL AND v_num::text NOT IN ('NaN', 'Infinity', '-Infinity')
           AND v_num >= 0 AND v_num <= 1000000000 AND v_num = round(v_num, 2) THEN
          v_club_max_daily := round(v_num, 2);
        END IF;
      EXCEPTION WHEN others THEN NULL;
      END;
    END IF;

    IF v_club_settings ? 'cashout_auto_expire_hours'
       AND jsonb_typeof(v_club_settings -> 'cashout_auto_expire_hours') = 'number' THEN
      v_raw := v_club_settings ->> 'cashout_auto_expire_hours';
      BEGIN
        v_num := v_raw::numeric;
        IF v_num IS NOT NULL AND v_num::text NOT IN ('NaN', 'Infinity', '-Infinity')
           AND v_num = trunc(v_num) AND (v_num = 0 OR (v_num >= 1 AND v_num <= 720)) THEN
          v_club_ttl := v_num::integer;
        END IF;
      EXCEPTION WHEN others THEN NULL;
      END;
    END IF;
  END IF;

  v_eff_max_req := COALESCE(v_club_max_req, v_union_max_req, 0);
  v_eff_max_daily := COALESCE(v_club_max_daily, v_union_max_daily, 0);
  v_eff_ttl := COALESCE(v_club_ttl, v_union_ttl, 0);

  IF v_club_max_req IS NOT NULL OR v_club_max_daily IS NOT NULL OR v_club_ttl IS NOT NULL THEN
    v_source := 'club';
  ELSIF v_union_max_req IS NOT NULL OR v_union_max_daily IS NOT NULL OR v_union_ttl IS NOT NULL THEN
    v_source := 'union_default';
  ELSE
    v_source := 'standard_default';
  END IF;

  RETURN jsonb_build_object(
    'club_id', p_club_id,
    'union_id', v_union_id,
    'in_union', (v_union_id IS NOT NULL),
    'max_cashout_per_request', v_eff_max_req,
    'max_daily_cashout', v_eff_max_daily,
    'cashout_auto_expire_hours', v_eff_ttl,
    'source', v_source,
    'club_max_cashout_per_request', v_club_max_req,
    'club_max_daily_cashout', v_club_max_daily,
    'club_cashout_auto_expire_hours', v_club_ttl,
    'union_max_cashout_per_request', COALESCE(v_union_max_req, 0),
    'union_max_daily_cashout', COALESCE(v_union_max_daily, 0),
    'union_cashout_auto_expire_hours', COALESCE(v_union_ttl, 0)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_resolve_club_cashout_caps_internal(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_club_effective_cashout_caps(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_union_id uuid;
  v_caps jsonb;
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
  IF v_uid IS NULL OR p_club_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT c.union_id INTO v_union_id FROM public.clubs c WHERE c.id = p_club_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_union_id IS NULL THEN
    SELECT uc.union_id INTO v_union_id
      FROM public.union_clubs uc
     WHERE uc.club_id = p_club_id
     ORDER BY uc.joined_at ASC
     LIMIT 1;
  END IF;

  IF public.fn_club_role(v_uid, p_club_id) IS NULL
     AND NOT (v_union_id IS NOT NULL AND public.fn_is_union_operator(v_union_id, v_uid)) THEN
    RETURN NULL;
  END IF;

  v_caps := public.fn_ca_resolve_club_cashout_caps_internal(p_club_id);
  RETURN jsonb_build_object(
    'contract', 'club_effective_cashout_caps.v1',
    'can_edit', public.fn_ca_is_club_staff(p_club_id, v_uid)
  ) || v_caps;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_effective_cashout_caps(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_effective_cashout_caps(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_union_cashout_risk_controls(p_union_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_settings jsonb;
  v_max_req numeric := 0;
  v_max_daily numeric := 0;
  v_ttl integer := 0;
  v_raw text;
  v_num numeric;
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
  IF v_uid IS NULL OR p_union_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT public.fn_is_union_operator(p_union_id, v_uid) THEN
    RETURN NULL;
  END IF;

  SELECT u.settings INTO v_settings FROM public.unions u WHERE u.id = p_union_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_settings IS NOT NULL THEN
    IF v_settings ? 'max_cashout_per_request'
       AND jsonb_typeof(v_settings -> 'max_cashout_per_request') = 'number' THEN
      v_raw := v_settings ->> 'max_cashout_per_request';
      BEGIN
        v_num := v_raw::numeric;
        IF v_num IS NOT NULL AND v_num >= 0 AND v_num <= 1000000000 AND v_num = round(v_num, 2) THEN
          v_max_req := round(v_num, 2);
        END IF;
      EXCEPTION WHEN others THEN NULL;
      END;
    END IF;

    IF v_settings ? 'max_daily_cashout'
       AND jsonb_typeof(v_settings -> 'max_daily_cashout') = 'number' THEN
      v_raw := v_settings ->> 'max_daily_cashout';
      BEGIN
        v_num := v_raw::numeric;
        IF v_num IS NOT NULL AND v_num >= 0 AND v_num <= 1000000000 AND v_num = round(v_num, 2) THEN
          v_max_daily := round(v_num, 2);
        END IF;
      EXCEPTION WHEN others THEN NULL;
      END;
    END IF;

    IF v_settings ? 'cashout_auto_expire_hours'
       AND jsonb_typeof(v_settings -> 'cashout_auto_expire_hours') = 'number' THEN
      v_raw := v_settings ->> 'cashout_auto_expire_hours';
      BEGIN
        v_num := v_raw::numeric;
        IF v_num IS NOT NULL AND v_num = trunc(v_num) AND (v_num = 0 OR (v_num >= 1 AND v_num <= 720)) THEN
          v_ttl := v_num::integer;
        END IF;
      EXCEPTION WHEN others THEN NULL;
      END;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'contract', 'union_cashout_risk_controls.v1',
    'union_id', p_union_id,
    'max_cashout_per_request', v_max_req,
    'max_daily_cashout', v_max_daily,
    'cashout_auto_expire_hours', v_ttl,
    'can_edit', true
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_union_cashout_risk_controls(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_union_cashout_risk_controls(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_set_union_cashout_risk_controls(
  p_union_id uuid,
  p_max_per_request numeric DEFAULT NULL::numeric,
  p_max_daily numeric DEFAULT NULL::numeric,
  p_auto_expire_hours integer DEFAULT NULL::integer
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_old_settings jsonb;
  v_min_cashout numeric := 50.00;
  v_norm_req numeric := NULL;
  v_norm_daily numeric := NULL;
  v_norm_ttl integer := NULL;
  v_eff_req numeric := 0;
  v_eff_daily numeric := 0;
  v_old_val jsonb;
  v_new_val jsonb;
  v_raw text;
  v_num numeric;
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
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

  IF p_max_per_request IS NOT NULL THEN
    IF p_max_per_request::text IN ('NaN', 'Infinity', '-Infinity')
       OR p_max_per_request < 0
       OR p_max_per_request > 1000000000
       OR p_max_per_request <> round(p_max_per_request, 2) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_max_per_request');
    END IF;
    v_norm_req := round(p_max_per_request, 2);
  END IF;

  IF p_max_daily IS NOT NULL THEN
    IF p_max_daily::text IN ('NaN', 'Infinity', '-Infinity')
       OR p_max_daily < 0
       OR p_max_daily > 1000000000
       OR p_max_daily <> round(p_max_daily, 2) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_max_daily');
    END IF;
    v_norm_daily := round(p_max_daily, 2);
  END IF;

  IF p_auto_expire_hours IS NOT NULL THEN
    IF p_auto_expire_hours <> 0 AND (p_auto_expire_hours < 1 OR p_auto_expire_hours > 720) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_auto_expire_hours');
    END IF;
    v_norm_ttl := p_auto_expire_hours;
  END IF;

  -- Resolve union effective min_cashout for cross-field validation.
  IF v_old_settings IS NOT NULL
     AND v_old_settings ? 'min_cashout'
     AND jsonb_typeof(v_old_settings -> 'min_cashout') = 'number' THEN
    v_raw := v_old_settings ->> 'min_cashout';
    BEGIN
      v_num := v_raw::numeric;
      IF v_num IS NOT NULL AND v_num >= 0 AND v_num <= 1000000000 AND v_num = round(v_num, 2) THEN
        v_min_cashout := round(v_num, 2);
      END IF;
    EXCEPTION WHEN others THEN NULL;
    END;
  END IF;

  v_eff_req := COALESCE(v_norm_req, 0);
  v_eff_daily := COALESCE(v_norm_daily, 0);

  IF v_eff_req > 0 AND v_eff_daily > 0 AND v_eff_daily < v_eff_req THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'daily_below_per_request');
  END IF;
  IF v_min_cashout > 0 AND v_eff_req > 0 AND v_eff_req < v_min_cashout THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'cap_below_min_cashout');
  END IF;
  IF v_min_cashout > 0 AND v_eff_daily > 0 AND v_eff_daily < v_min_cashout THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'cap_below_min_cashout');
  END IF;

  -- Single-key updates only: never rewrite the whole unions.settings document.
  v_old_val := CASE WHEN v_old_settings IS NOT NULL AND v_old_settings ? 'max_cashout_per_request'
                    THEN v_old_settings -> 'max_cashout_per_request' ELSE NULL END;
  v_new_val := CASE WHEN v_norm_req IS NULL THEN NULL ELSE to_jsonb(v_norm_req) END;
  IF v_norm_req IS NULL THEN
    UPDATE public.unions SET settings = coalesce(settings, '{}'::jsonb) - 'max_cashout_per_request' WHERE id = p_union_id;
  ELSE
    UPDATE public.unions SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{max_cashout_per_request}', to_jsonb(v_norm_req), true) WHERE id = p_union_id;
  END IF;
  IF v_old_val IS DISTINCT FROM v_new_val THEN
    INSERT INTO public.ca_cashout_settings_audit(scope_type, scope_id, actor_id, setting_key, old_value, new_value)
    VALUES ('union', p_union_id, v_uid, 'max_cashout_per_request', v_old_val, v_new_val);
  END IF;

  v_old_val := CASE WHEN v_old_settings IS NOT NULL AND v_old_settings ? 'max_daily_cashout'
                    THEN v_old_settings -> 'max_daily_cashout' ELSE NULL END;
  v_new_val := CASE WHEN v_norm_daily IS NULL THEN NULL ELSE to_jsonb(v_norm_daily) END;
  IF v_norm_daily IS NULL THEN
    UPDATE public.unions SET settings = coalesce(settings, '{}'::jsonb) - 'max_daily_cashout' WHERE id = p_union_id;
  ELSE
    UPDATE public.unions SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{max_daily_cashout}', to_jsonb(v_norm_daily), true) WHERE id = p_union_id;
  END IF;
  IF v_old_val IS DISTINCT FROM v_new_val THEN
    INSERT INTO public.ca_cashout_settings_audit(scope_type, scope_id, actor_id, setting_key, old_value, new_value)
    VALUES ('union', p_union_id, v_uid, 'max_daily_cashout', v_old_val, v_new_val);
  END IF;

  v_old_val := CASE WHEN v_old_settings IS NOT NULL AND v_old_settings ? 'cashout_auto_expire_hours'
                    THEN v_old_settings -> 'cashout_auto_expire_hours' ELSE NULL END;
  v_new_val := CASE WHEN v_norm_ttl IS NULL THEN NULL ELSE to_jsonb(v_norm_ttl) END;
  IF v_norm_ttl IS NULL THEN
    UPDATE public.unions SET settings = coalesce(settings, '{}'::jsonb) - 'cashout_auto_expire_hours' WHERE id = p_union_id;
  ELSE
    UPDATE public.unions SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{cashout_auto_expire_hours}', to_jsonb(v_norm_ttl), true) WHERE id = p_union_id;
  END IF;
  IF v_old_val IS DISTINCT FROM v_new_val THEN
    INSERT INTO public.ca_cashout_settings_audit(scope_type, scope_id, actor_id, setting_key, old_value, new_value)
    VALUES ('union', p_union_id, v_uid, 'cashout_auto_expire_hours', v_old_val, v_new_val);
  END IF;

  RETURN jsonb_build_object('ok', true) || COALESCE(public.fn_union_cashout_risk_controls(p_union_id), '{}'::jsonb);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_set_union_cashout_risk_controls(uuid, numeric, numeric, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_union_cashout_risk_controls(uuid, numeric, numeric, integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_set_club_cashout_risk_controls(
  p_club_id uuid,
  p_max_per_request numeric DEFAULT NULL::numeric,
  p_max_daily numeric DEFAULT NULL::numeric,
  p_auto_expire_hours integer DEFAULT NULL::integer
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_old_settings jsonb;
  v_min_cashout numeric;
  v_union_caps jsonb;
  v_norm_req numeric := NULL;
  v_norm_daily numeric := NULL;
  v_norm_ttl integer := NULL;
  v_eff_req numeric := 0;
  v_eff_daily numeric := 0;
  v_old_val jsonb;
  v_new_val jsonb;
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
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

  IF p_max_per_request IS NOT NULL THEN
    IF p_max_per_request::text IN ('NaN', 'Infinity', '-Infinity')
       OR p_max_per_request < 0
       OR p_max_per_request > 1000000000
       OR p_max_per_request <> round(p_max_per_request, 2) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_max_per_request');
    END IF;
    v_norm_req := round(p_max_per_request, 2);
  END IF;

  IF p_max_daily IS NOT NULL THEN
    IF p_max_daily::text IN ('NaN', 'Infinity', '-Infinity')
       OR p_max_daily < 0
       OR p_max_daily > 1000000000
       OR p_max_daily <> round(p_max_daily, 2) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_max_daily');
    END IF;
    v_norm_daily := round(p_max_daily, 2);
  END IF;

  IF p_auto_expire_hours IS NOT NULL THEN
    IF p_auto_expire_hours <> 0 AND (p_auto_expire_hours < 1 OR p_auto_expire_hours > 720) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_auto_expire_hours');
    END IF;
    v_norm_ttl := p_auto_expire_hours;
  END IF;

  v_min_cashout := public.fn_club_effective_min_cashout(p_club_id);
  v_union_caps := public.fn_ca_resolve_club_cashout_caps_internal(p_club_id);
  v_eff_req := COALESCE(v_norm_req, (v_union_caps ->> 'union_max_cashout_per_request')::numeric, 0);
  v_eff_daily := COALESCE(v_norm_daily, (v_union_caps ->> 'union_max_daily_cashout')::numeric, 0);

  IF v_eff_req > 0 AND v_eff_daily > 0 AND v_eff_daily < v_eff_req THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'daily_below_per_request');
  END IF;
  IF v_min_cashout > 0 AND v_norm_req IS NOT NULL AND v_norm_req > 0 AND v_norm_req < v_min_cashout THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'cap_below_min_cashout');
  END IF;
  IF v_min_cashout > 0 AND v_norm_daily IS NOT NULL AND v_norm_daily > 0 AND v_norm_daily < v_min_cashout THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'cap_below_min_cashout');
  END IF;

  -- Single-key updates only: never rewrite the whole clubs.settings document.
  v_old_val := CASE WHEN v_old_settings IS NOT NULL AND v_old_settings ? 'max_cashout_per_request'
                    THEN v_old_settings -> 'max_cashout_per_request' ELSE NULL END;
  v_new_val := CASE WHEN v_norm_req IS NULL THEN NULL ELSE to_jsonb(v_norm_req) END;
  IF v_norm_req IS NULL THEN
    UPDATE public.clubs SET settings = coalesce(settings, '{}'::jsonb) - 'max_cashout_per_request' WHERE id = p_club_id;
  ELSE
    UPDATE public.clubs SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{max_cashout_per_request}', to_jsonb(v_norm_req), true) WHERE id = p_club_id;
  END IF;
  IF v_old_val IS DISTINCT FROM v_new_val THEN
    INSERT INTO public.ca_cashout_settings_audit(scope_type, scope_id, actor_id, setting_key, old_value, new_value)
    VALUES ('club', p_club_id, v_uid, 'max_cashout_per_request', v_old_val, v_new_val);
  END IF;

  v_old_val := CASE WHEN v_old_settings IS NOT NULL AND v_old_settings ? 'max_daily_cashout'
                    THEN v_old_settings -> 'max_daily_cashout' ELSE NULL END;
  v_new_val := CASE WHEN v_norm_daily IS NULL THEN NULL ELSE to_jsonb(v_norm_daily) END;
  IF v_norm_daily IS NULL THEN
    UPDATE public.clubs SET settings = coalesce(settings, '{}'::jsonb) - 'max_daily_cashout' WHERE id = p_club_id;
  ELSE
    UPDATE public.clubs SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{max_daily_cashout}', to_jsonb(v_norm_daily), true) WHERE id = p_club_id;
  END IF;
  IF v_old_val IS DISTINCT FROM v_new_val THEN
    INSERT INTO public.ca_cashout_settings_audit(scope_type, scope_id, actor_id, setting_key, old_value, new_value)
    VALUES ('club', p_club_id, v_uid, 'max_daily_cashout', v_old_val, v_new_val);
  END IF;

  v_old_val := CASE WHEN v_old_settings IS NOT NULL AND v_old_settings ? 'cashout_auto_expire_hours'
                    THEN v_old_settings -> 'cashout_auto_expire_hours' ELSE NULL END;
  v_new_val := CASE WHEN v_norm_ttl IS NULL THEN NULL ELSE to_jsonb(v_norm_ttl) END;
  IF v_norm_ttl IS NULL THEN
    UPDATE public.clubs SET settings = coalesce(settings, '{}'::jsonb) - 'cashout_auto_expire_hours' WHERE id = p_club_id;
  ELSE
    UPDATE public.clubs SET settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{cashout_auto_expire_hours}', to_jsonb(v_norm_ttl), true) WHERE id = p_club_id;
  END IF;
  IF v_old_val IS DISTINCT FROM v_new_val THEN
    INSERT INTO public.ca_cashout_settings_audit(scope_type, scope_id, actor_id, setting_key, old_value, new_value)
    VALUES ('club', p_club_id, v_uid, 'cashout_auto_expire_hours', v_old_val, v_new_val);
  END IF;

  RETURN jsonb_build_object('ok', true) || COALESCE(public.fn_club_effective_cashout_caps(p_club_id), '{}'::jsonb);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_set_club_cashout_risk_controls(uuid, numeric, numeric, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_club_cashout_risk_controls(uuid, numeric, numeric, integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- C. Atomic Max Per-Request & Daily Cash-Out Cap enforcement inside
--    fn_cashier_cashout_transition on new 'hold' requests only.
-- ---------------------------------------------------------------------------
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
 v_caps jsonb;v_max_per_req numeric;v_max_daily numeric;v_used_24h numeric;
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
  -- PROMO_P2_OPERATOR_RISK_20261221
  v_caps:=public.fn_ca_resolve_club_cashout_caps_internal(p_club_id);
  v_max_per_req:=COALESCE((v_caps->>'max_cashout_per_request')::numeric,0);
  v_max_daily:=COALESCE((v_caps->>'max_daily_cashout')::numeric,0);
  IF v_max_per_req>0 AND p_amount>v_max_per_req THEN
   RAISE EXCEPTION 'cashier_max_cashout_exceeded'
    USING ERRCODE='23514',
          DETAIL=round(v_max_per_req,2)::text,
          HINT='cashier_max_cashout_exceeded';
  END IF;
  IF v_max_daily>0 THEN
   SELECT COALESCE(sum(cr.amount),0)
     INTO v_used_24h
     FROM public.cashout_requests cr
    WHERE cr.club_id=p_club_id
      AND cr.player_id=actor
      AND cr.status IN('approved','pending')
      AND COALESCE(cr.completed_at,cr.created_at) >= clock_timestamp() - interval '24 hours';
   IF v_used_24h + p_amount > v_max_daily THEN
    RAISE EXCEPTION 'cashier_daily_cashout_cap_exceeded'
     USING ERRCODE='23514',
           DETAIL=round(GREATEST(0,v_max_daily-v_used_24h),2)::text,
           HINT='cashier_daily_cashout_cap_exceeded';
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
-- D. Stale Cash-Out Auto-Return Sweeper (respects per-club/union TTL hours).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_expire_club_stale_cashouts(p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
  v_now timestamptz := clock_timestamp();
  v_row record;
  v_caps jsonb;
  v_ttl integer;
  v_expired integer := 0;
  v_failed integer := 0;
  v_expired_ids uuid[] := '{}'::uuid[];
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-expire-club-stale-cashouts', 0)) THEN
    RETURN jsonb_build_object(
      'ok', true,
      'skipped', true,
      'reason', 'already_running',
      'expired_count', 0,
      'failed_count', 0,
      'expired_ids', '[]'::jsonb
    );
  END IF;

  FOR v_row IN
    SELECT cr.id, cr.club_id, cr.amount, cr.created_at
      FROM public.cashout_requests cr
     WHERE cr.status = 'pending'
     ORDER BY cr.created_at ASC, cr.id ASC
     LIMIT v_limit * 4
  LOOP
    EXIT WHEN v_expired + v_failed >= v_limit;
    v_caps := public.fn_ca_resolve_club_cashout_caps_internal(v_row.club_id);
    v_ttl := COALESCE((v_caps ->> 'cashout_auto_expire_hours')::integer, 0);
    IF v_ttl > 0 AND v_row.created_at <= v_now - make_interval(hours => v_ttl) THEN
      BEGIN
        PERFORM public.fn_cashier_cashout_transition(
          'expiry_refund',
          v_row.club_id,
          v_row.id,
          v_row.amount,
          NULL,
          gen_random_uuid(),
          'Stale Cash Out Auto-Returned After ' || v_ttl::text || 'h Club TTL'
        );
        v_expired := v_expired + 1;
        v_expired_ids := array_append(v_expired_ids, v_row.id);
      EXCEPTION WHEN OTHERS THEN
        v_failed := v_failed + 1;
      END;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'skipped', false,
    'expired_count', v_expired,
    'failed_count', v_failed,
    'expired_ids', to_jsonb(v_expired_ids)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_expire_club_stale_cashouts(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_expire_club_stale_cashouts(integer) TO service_role;

-- ---------------------------------------------------------------------------
-- E. Union Admin / Club Staff Rescue Escalation to Club Bank Notice Board.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_cashout_union_rescue_escalate(
  p_club_id uuid,
  p_cashout_id uuid,
  p_reason text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_club public.clubs%ROWTYPE;
  v_union_id uuid;
  v_is_club_staff boolean := false;
  v_is_union_op boolean := false;
  v_req public.cashout_requests%ROWTYPE;
  v_prior public.club_cashout_escalations%ROWTYPE;
  v_hold_id uuid;
  v_notice_id uuid := gen_random_uuid();
  v_op_id uuid := gen_random_uuid();
  v_reason text := COALESCE(NULLIF(btrim(p_reason), ''), 'Overdue cashout rescued to club bank approval lane');
  v_scope_type text;
  v_scope_id uuid;
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_club_id IS NULL OR p_cashout_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'incomplete');
  END IF;
  IF length(v_reason) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'reason_too_long');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:' || p_club_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0));

  SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_not_found');
  END IF;

  v_union_id := v_club.union_id;
  IF v_union_id IS NULL THEN
    SELECT uc.union_id INTO v_union_id
      FROM public.union_clubs uc
     WHERE uc.club_id = p_club_id
     ORDER BY uc.joined_at ASC
     LIMIT 1;
  END IF;

  v_is_club_staff := public.fn_ca_is_club_staff(p_club_id, v_uid);
  v_is_union_op := (v_union_id IS NOT NULL AND public.fn_is_union_operator(v_union_id, v_uid));

  IF NOT v_is_club_staff AND NOT v_is_union_op THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  SELECT * INTO v_req FROM public.cashout_requests WHERE id = p_cashout_id FOR UPDATE;
  IF NOT FOUND OR v_req.club_id IS DISTINCT FROM p_club_id THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'cashout_not_found');
  END IF;
  IF v_req.player_id = v_uid THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'cannot_escalate_own_cashout');
  END IF;

  SELECT * INTO v_prior FROM public.club_cashout_escalations WHERE cashout_id = p_cashout_id;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true,
      'already_escalated', true,
      'cashout_id', p_cashout_id,
      'club_id', p_club_id,
      'notice_id', v_prior.notice_id,
      'approval_destination', 'club_bank'
    );
  END IF;

  IF v_req.status IS DISTINCT FROM 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'cashout_not_pending');
  END IF;

  SELECT e.id INTO v_hold_id
    FROM public.accounting_cashier_events e
   WHERE e.cashout_id = v_req.id
     AND e.event_slot = 'hold';
  IF v_hold_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'hold_unverified');
  END IF;

  INSERT INTO public.club_notice_board (
    id, club_id, author_id, content, status, is_pinned, cashout_id
  ) VALUES (
    v_notice_id,
    p_club_id,
    v_uid,
    'Rescue Escalation: ' || v_reason,
    'pending_payout',
    true,
    p_cashout_id
  );

  INSERT INTO public.club_cashout_escalations (
    cashout_id, notice_id, club_id, actor_id, op_id
  ) VALUES (
    p_cashout_id, v_notice_id, p_club_id, v_uid, v_op_id
  );

  IF to_regclass('public.club_notice_board_audit') IS NOT NULL THEN
    INSERT INTO public.club_notice_board_audit (notice_id, actor_id, action, after_row)
    SELECT n.id, v_uid, 'escalate', to_jsonb(n)
      FROM public.club_notice_board n
     WHERE n.id = v_notice_id;
  END IF;

  v_scope_type := CASE WHEN v_is_union_op AND NOT v_is_club_staff THEN 'union' ELSE 'club' END;
  v_scope_id := CASE WHEN v_scope_type = 'union' THEN v_union_id ELSE p_club_id END;

  INSERT INTO public.ca_cashout_settings_audit (
    scope_type, scope_id, actor_id, setting_key, old_value, new_value
  ) VALUES (
    v_scope_type,
    v_scope_id,
    v_uid,
    'cashout_union_rescue_escalate',
    jsonb_build_object(
      'cashout_id', p_cashout_id,
      'club_id', p_club_id,
      'status', v_req.status,
      'assigned_agent_id', v_req.agent_id
    ),
    jsonb_build_object(
      'cashout_id', p_cashout_id,
      'club_id', p_club_id,
      'notice_id', v_notice_id,
      'reason', v_reason,
      'approval_destination', 'club_bank'
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'already_escalated', false,
    'cashout_id', p_cashout_id,
    'club_id', p_club_id,
    'notice_id', v_notice_id,
    'approval_destination', 'club_bank'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_cashout_union_rescue_escalate(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cashout_union_rescue_escalate(uuid, uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- F. Clickable "Expiring in 7d" Human Drill-Down & Per-Player Forensic Ledger.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_promo_operator_expiring_humans(
  p_scope_type text,
  p_scope_id uuid,
  p_days integer DEFAULT 7,
  p_limit integer DEFAULT 50
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := clock_timestamp();
  v_days integer := LEAST(GREATEST(COALESCE(p_days, 7), 1), 90);
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_club_ids uuid[];
  v_players jsonb := '[]'::jsonb;
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in', 'players', '[]'::jsonb);
  END IF;
  IF p_scope_id IS NULL OR p_scope_type IS NULL OR p_scope_type NOT IN ('club', 'union') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_scope', 'players', '[]'::jsonb);
  END IF;
  IF p_scope_type = 'club' AND NOT public.fn_ca_is_club_staff(p_scope_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized', 'players', '[]'::jsonb);
  END IF;
  IF p_scope_type = 'union' AND NOT public.fn_is_union_operator(p_scope_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized', 'players', '[]'::jsonb);
  END IF;

  IF p_scope_type = 'club' THEN
    SELECT array_agg(c.id) INTO v_club_ids FROM public.clubs c WHERE c.id = p_scope_id;
  ELSE
    SELECT array_agg(DISTINCT c.id)
      INTO v_club_ids
      FROM public.clubs c
     WHERE c.union_id = p_scope_id
        OR EXISTS (
          SELECT 1 FROM public.union_clubs uc
           WHERE uc.union_id = p_scope_id AND uc.club_id = c.id
        );
  END IF;

  IF v_club_ids IS NOT NULL AND cardinality(v_club_ids) > 0 THEN
    SELECT COALESCE(jsonb_agg(row_obj ORDER BY earliest_expires_at ASC, remaining_principal DESC), '[]'::jsonb)
      INTO v_players
      FROM (
        SELECT
          min(g.expires_at) AS earliest_expires_at,
          round(COALESCE(sum(g.remaining), 0), 2) AS remaining_principal,
          jsonb_build_object(
            'user_id', g.user_id,
            'username', NULLIF(btrim(to_jsonb(p) ->> 'username'), ''),
            'display_name', COALESCE(
              NULLIF(btrim(to_jsonb(p) ->> 'display_name'), ''),
              NULLIF(btrim(to_jsonb(p) ->> 'username'), ''),
              'Player'
            ),
            'club_id', g.club_id,
            'club_name', COALESCE(NULLIF(btrim(c.name), ''), 'Club'),
            'open_grants', count(*)::integer,
            'remaining_principal', round(COALESCE(sum(g.remaining), 0), 2),
            'earliest_expires_at', min(g.expires_at),
            'hours_remaining', round(GREATEST(0, extract(epoch FROM (min(g.expires_at) - v_now)) / 3600.0)::numeric, 1),
            'wallet_balance', round(COALESCE(cm.chip_balance, 0), 2)
          ) AS row_obj
          FROM public.ca_promo_play_through_grants g
          JOIN public.clubs c ON c.id = g.club_id
          LEFT JOIN public.profiles p ON p.id = g.user_id
          LEFT JOIN public.club_members cm ON cm.club_id = g.club_id AND cm.user_id = g.user_id
         WHERE g.club_id = ANY(v_club_ids)
           AND g.closed_at IS NULL
           AND g.remaining > 0
           AND g.expires_at IS NOT NULL
           AND g.expires_at > v_now
           AND g.expires_at <= v_now + make_interval(days => v_days)
           AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false
         GROUP BY g.club_id, g.user_id, c.name, p.id, cm.chip_balance
         ORDER BY min(g.expires_at) ASC, sum(g.remaining) DESC
         LIMIT v_limit
      ) sub;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'contract', 'promo_operator_expiring_humans.v1',
    'scope_type', p_scope_type,
    'scope_id', p_scope_id,
    'days', v_days,
    'players', v_players
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_operator_expiring_humans(text, uuid, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_operator_expiring_humans(text, uuid, integer, integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_player_forensic_ledger(
  p_club_id uuid,
  p_user_id uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_union_id uuid;
  v_summary jsonb;
  v_pending_rakeback numeric := 0;
  v_min_cashout numeric;
  v_cooldown_hours integer;
  v_caps jsonb;
  v_player_name text := 'Player';
  v_player_username text := NULL;
  v_club_name text := 'Club';
  v_recent_cashouts jsonb := '[]'::jsonb;
  v_grants jsonb := '[]'::jsonb;
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_club_id IS NULL OR p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'incomplete');
  END IF;

  SELECT c.union_id, COALESCE(NULLIF(btrim(c.name), ''), 'Club')
    INTO v_union_id, v_club_name
    FROM public.clubs c
   WHERE c.id = p_club_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_not_found');
  END IF;

  IF v_union_id IS NULL THEN
    SELECT uc.union_id INTO v_union_id
      FROM public.union_clubs uc
     WHERE uc.club_id = p_club_id
     ORDER BY uc.joined_at ASC
     LIMIT 1;
  END IF;

  IF NOT (
    public.fn_ca_is_club_staff(p_club_id, v_uid)
    OR (v_union_id IS NOT NULL AND public.fn_is_union_operator(v_union_id, v_uid))
    OR (
      COALESCE(public.fn_club_bank_role(p_club_id, v_uid), '') IN ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent')
      AND public.fn_club_cashier_can_transact(p_club_id, v_uid, p_user_id) IS TRUE
    )
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  SELECT
    COALESCE(NULLIF(btrim(to_jsonb(p) ->> 'display_name'), ''), NULLIF(btrim(to_jsonb(p) ->> 'username'), ''), 'Player'),
    NULLIF(btrim(to_jsonb(p) ->> 'username'), '')
    INTO v_player_name, v_player_username
    FROM public.profiles p
   WHERE p.id = p_user_id;

  v_summary := COALESCE(public.fn_ca_promo_play_through_summary(p_club_id, p_user_id), '{}'::jsonb);

  SELECT round(COALESCE(sum(rp.rakeback_amount), 0), 2)
    INTO v_pending_rakeback
    FROM public.rakeback_periods rp
   WHERE rp.club_id = p_club_id
     AND rp.user_id = p_user_id
     AND rp.status = 'pending';

  v_min_cashout := public.fn_club_effective_min_cashout(p_club_id);
  v_cooldown_hours := public.fn_club_effective_cashout_cooldown_hours(p_club_id);
  v_caps := public.fn_ca_resolve_club_cashout_caps_internal(p_club_id);

  SELECT COALESCE(jsonb_agg(row_obj ORDER BY created_at DESC, id DESC), '[]'::jsonb)
    INTO v_recent_cashouts
    FROM (
      SELECT
        cr.id,
        cr.created_at,
        jsonb_build_object(
          'id', cr.id,
          'amount', round(cr.amount, 2),
          'status', cr.status,
          'agent_id', cr.agent_id,
          'created_at', cr.created_at,
          'completed_at', cr.completed_at,
          'cancelled_at', cr.cancelled_at,
          'is_escalated', EXISTS (SELECT 1 FROM public.club_cashout_escalations ce WHERE ce.cashout_id = cr.id)
        ) AS row_obj
        FROM public.cashout_requests cr
       WHERE cr.club_id = p_club_id
         AND cr.player_id = p_user_id
       ORDER BY cr.created_at DESC, cr.id DESC
       LIMIT 10
    ) sub;

  SELECT COALESCE(jsonb_agg(row_obj ORDER BY granted_at DESC, id DESC), '[]'::jsonb)
    INTO v_grants
    FROM (
      SELECT
        g.id,
        g.granted_at,
        jsonb_build_object(
          'id', g.id,
          'source_kind', g.source_kind,
          'source_ref', g.source_ref,
          'amount', round(g.amount, 2),
          'remaining', round(g.remaining, 2),
          'multiplier', g.multiplier,
          'fee_target', round(COALESCE((to_jsonb(g) ->> 'fee_target')::numeric, g.amount * g.multiplier), 2),
          'granted_at', g.granted_at,
          'expires_at', g.expires_at,
          'closed_at', g.closed_at,
          'close_reason', g.close_reason
        ) AS row_obj
        FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = p_club_id
         AND g.user_id = p_user_id
       ORDER BY g.granted_at DESC, g.id DESC
       LIMIT 25
    ) sub;

  RETURN jsonb_build_object(
    'ok', true,
    'contract', 'promo_player_forensic_ledger.v1',
    'club_id', p_club_id,
    'club_name', v_club_name,
    'user_id', p_user_id,
    'player_name', COALESCE(v_player_name, 'Player'),
    'player_username', v_player_username,
    'wallet_balance', COALESCE((v_summary ->> 'wallet')::numeric, 0),
    'cashable_now', COALESCE((v_summary ->> 'cashable')::numeric, 0),
    'locked_principal', COALESCE((v_summary ->> 'locked')::numeric, 0),
    'locked_profit', COALESCE((v_summary ->> 'profit_locked')::numeric, 0),
    'play_through_percent', COALESCE((v_summary ->> 'percent')::numeric, 100),
    'fee_remaining', COALESCE((v_summary ->> 'fee_remaining')::numeric, 0),
    'integrity_held', COALESCE((v_summary ->> 'integrity_held')::numeric, 0),
    'pending_rakeback', COALESCE(v_pending_rakeback, 0),
    'effective_min_cashout', v_min_cashout,
    'cashout_cooldown_hours', v_cooldown_hours,
    'effective_caps', v_caps,
    'recent_cashouts', v_recent_cashouts,
    'grants', v_grants
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_player_forensic_ledger(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_player_forensic_ledger(uuid, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- G. Freeroll Multi-Account Shared-Device/IP Farming Flags.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_freeroll_shared_infra_flags(
  p_club_id uuid,
  p_user_ids uuid[]
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_union_id uuid;
  v_club_ids uuid[];
  v_target_ids uuid[];
  v_has_device_sightings boolean := (to_regclass('public.anti_cheat_device_sightings') IS NOT NULL);
  v_has_anti_farming_ips boolean := (to_regclass('public.anti_farming_ips') IS NOT NULL);
  v_has_abuse_logs boolean := (to_regclass('public.abuse_logs') IS NOT NULL);
  v_target uuid;
  v_shared_devices integer;
  v_shared_ips integer;
  v_open_abuse integer;
  v_risk text;
  v_flags jsonb := '[]'::jsonb;
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in', 'flags', '[]'::jsonb);
  END IF;
  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'incomplete', 'flags', '[]'::jsonb);
  END IF;

  SELECT c.union_id INTO v_union_id FROM public.clubs c WHERE c.id = p_club_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_not_found', 'flags', '[]'::jsonb);
  END IF;

  IF v_union_id IS NULL THEN
    SELECT uc.union_id INTO v_union_id
      FROM public.union_clubs uc
     WHERE uc.club_id = p_club_id
     ORDER BY uc.joined_at ASC
     LIMIT 1;
  END IF;

  IF NOT (
    public.fn_ca_is_club_staff(p_club_id, v_uid)
    OR (v_union_id IS NOT NULL AND public.fn_is_union_operator(v_union_id, v_uid))
    OR COALESCE(public.fn_club_bank_role(p_club_id, v_uid), '') IN ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized', 'flags', '[]'::jsonb);
  END IF;

  IF p_user_ids IS NULL OR cardinality(p_user_ids) = 0 THEN
    RETURN jsonb_build_object(
      'ok', true,
      'contract', 'freeroll_shared_infra_flags.v1',
      'club_id', p_club_id,
      'flags', '[]'::jsonb
    );
  END IF;

  SELECT array_agg(u ORDER BY u)
    INTO v_target_ids
    FROM (
      SELECT DISTINCT u
        FROM unnest(p_user_ids) AS t(u)
       WHERE u IS NOT NULL
       LIMIT 100
    ) dedup;

  IF v_target_ids IS NULL OR cardinality(v_target_ids) = 0 THEN
    RETURN jsonb_build_object(
      'ok', true,
      'contract', 'freeroll_shared_infra_flags.v1',
      'club_id', p_club_id,
      'flags', '[]'::jsonb
    );
  END IF;

  IF v_union_id IS NOT NULL THEN
    SELECT array_agg(DISTINCT c.id)
      INTO v_club_ids
      FROM public.clubs c
     WHERE c.id = p_club_id
        OR c.union_id = v_union_id
        OR EXISTS (
          SELECT 1 FROM public.union_clubs uc
           WHERE uc.union_id = v_union_id AND uc.club_id = c.id
        );
  ELSE
    v_club_ids := ARRAY[p_club_id];
  END IF;

  FOREACH v_target IN ARRAY v_target_ids LOOP
    v_shared_devices := 0;
    v_shared_ips := 0;
    v_open_abuse := 0;

    -- Shared device_id (anti_cheat_device_sightings) or fingerprint (abuse_logs)
    -- with >=1 other human account that also has promo/freeroll grants in scope.
    WITH peer_promo_humans AS (
      SELECT DISTINCT g.user_id
        FROM public.ca_promo_play_through_grants g
        LEFT JOIN public.profiles p ON p.id = g.user_id
       WHERE g.club_id = ANY(v_club_ids)
         AND g.user_id <> v_target
         AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false
    ),
    device_peers AS (
      SELECT DISTINCT other.user_id
        FROM public.anti_cheat_device_sightings mine
        JOIN public.anti_cheat_device_sightings other
          ON other.device_id = mine.device_id
         AND other.user_id <> v_target
        JOIN peer_promo_humans ph ON ph.user_id = other.user_id
       WHERE v_has_device_sightings
         AND mine.user_id = v_target
         AND NULLIF(btrim(mine.device_id), '') IS NOT NULL
      UNION
      SELECT DISTINCT other.user_id
        FROM public.abuse_logs mine
        JOIN public.abuse_logs other
          ON other.fingerprint = mine.fingerprint
         AND other.user_id IS NOT NULL
         AND other.user_id <> v_target
        JOIN peer_promo_humans ph ON ph.user_id = other.user_id
       WHERE v_has_abuse_logs
         AND mine.user_id = v_target
         AND NULLIF(btrim(mine.fingerprint), '') IS NOT NULL
    )
    SELECT count(*)::integer INTO v_shared_devices FROM device_peers;

    -- Shared IP across anti_cheat_device_sightings, anti_farming_ips, and abuse_logs
    -- with >=1 other human account holding promo/freeroll grants in scope.
    WITH peer_promo_humans AS (
      SELECT DISTINCT g.user_id
        FROM public.ca_promo_play_through_grants g
        LEFT JOIN public.profiles p ON p.id = g.user_id
       WHERE g.club_id = ANY(v_club_ids)
         AND g.user_id <> v_target
         AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false
    ),
    target_ips AS (
      SELECT DISTINCT btrim(s.ip) AS ip_val
        FROM public.anti_cheat_device_sightings s
       WHERE v_has_device_sightings
         AND s.user_id = v_target
         AND NULLIF(btrim(s.ip), '') IS NOT NULL
         AND lower(btrim(s.ip)) NOT IN ('redacted', 'unknown', '0.0.0.0', '127.0.0.1', '::1')
      UNION
      SELECT DISTINCT btrim(f.ip_address) AS ip_val
        FROM public.anti_farming_ips f
       WHERE v_has_anti_farming_ips
         AND f.user_id = v_target
         AND NULLIF(btrim(f.ip_address), '') IS NOT NULL
         AND lower(btrim(f.ip_address)) NOT IN ('redacted', 'unknown', '0.0.0.0', '127.0.0.1', '::1')
      UNION
      SELECT DISTINCT btrim(a.ip_address) AS ip_val
        FROM public.abuse_logs a
       WHERE v_has_abuse_logs
         AND a.user_id = v_target
         AND NULLIF(btrim(a.ip_address), '') IS NOT NULL
         AND lower(btrim(a.ip_address)) NOT IN ('redacted', 'unknown', '0.0.0.0', '127.0.0.1', '::1')
    ),
    ip_peers AS (
      SELECT DISTINCT s.user_id
        FROM public.anti_cheat_device_sightings s
        JOIN target_ips ti ON btrim(s.ip) = ti.ip_val
        JOIN peer_promo_humans ph ON ph.user_id = s.user_id
       WHERE v_has_device_sightings
         AND s.user_id <> v_target
      UNION
      SELECT DISTINCT f.user_id
        FROM public.anti_farming_ips f
        JOIN target_ips ti ON btrim(f.ip_address) = ti.ip_val
        JOIN peer_promo_humans ph ON ph.user_id = f.user_id
       WHERE v_has_anti_farming_ips
         AND f.user_id <> v_target
      UNION
      SELECT DISTINCT a.user_id
        FROM public.abuse_logs a
        JOIN target_ips ti ON btrim(a.ip_address) = ti.ip_val
        JOIN peer_promo_humans ph ON ph.user_id = a.user_id
       WHERE v_has_abuse_logs
         AND a.user_id IS NOT NULL
         AND a.user_id <> v_target
    )
    SELECT count(*)::integer INTO v_shared_ips FROM ip_peers;

    IF v_has_abuse_logs THEN
      SELECT count(*)::integer
        INTO v_open_abuse
        FROM public.abuse_logs a
       WHERE a.user_id = v_target
         AND COALESCE(a.resolved, false) = false;
    END IF;

    v_risk := CASE
      WHEN v_shared_devices >= 1 OR v_open_abuse >= 1 OR v_shared_ips >= 2 THEN 'high'
      WHEN v_shared_ips >= 1 THEN 'watch'
      ELSE 'none'
    END;

    v_flags := v_flags || jsonb_build_array(
      jsonb_build_object(
        'user_id', v_target,
        'shared_device_accounts', v_shared_devices,
        'shared_ip_accounts', v_shared_ips,
        'open_abuse_flags', v_open_abuse,
        'risk_level', v_risk
      )
    );
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'contract', 'freeroll_shared_infra_flags.v1',
    'club_id', p_club_id,
    'flags', v_flags
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_freeroll_shared_infra_flags(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_freeroll_shared_infra_flags(uuid, uuid[]) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- H. Freeroll & Promo ROI Analytics + One-Click CSV Audit Export.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_promo_roi_summary(
  p_scope_type text,
  p_scope_id uuid,
  p_days integer DEFAULT 30
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_days integer := LEAST(GREATEST(COALESCE(p_days, 30), 1), 365);
  v_since timestamptz := clock_timestamp() - make_interval(days => v_days);
  v_club_ids uuid[];
  v_buckets jsonb := '[]'::jsonb;
  v_total_granted numeric := 0;
  v_total_cashouts_approved numeric := 0;
  v_net_cashout_ratio numeric := 0;
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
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
    SELECT array_agg(c.id) INTO v_club_ids FROM public.clubs c WHERE c.id = p_scope_id;
  ELSE
    SELECT array_agg(DISTINCT c.id)
      INTO v_club_ids
      FROM public.clubs c
     WHERE c.union_id = p_scope_id
        OR EXISTS (
          SELECT 1 FROM public.union_clubs uc
           WHERE uc.union_id = p_scope_id AND uc.club_id = c.id
        );
  END IF;

  IF v_club_ids IS NOT NULL AND cardinality(v_club_ids) > 0 THEN
    WITH all_buckets(bucket, sort_order) AS (
      VALUES
        ('freeroll', 1),
        ('leaderboard', 2),
        ('wheel_arcade', 3),
        ('promo_ticket', 4),
        ('club_union_promo', 5),
        ('agent_promo', 6)
    ),
    classified AS (
      SELECT
        CASE
          WHEN g.source_ref LIKE 'freeroll%' THEN 'freeroll'
          WHEN g.source_ref LIKE 'leaderboard%' THEN 'leaderboard'
          WHEN g.source_kind = 'wheel_prize' THEN 'wheel_arcade'
          WHEN g.source_kind IN ('promo_ticket_prize', 'promo_ticket_redeem') THEN 'promo_ticket'
          WHEN g.source_kind = 'agent_promo' THEN 'agent_promo'
          ELSE 'club_union_promo'
        END AS bucket,
        g.user_id,
        g.amount,
        g.remaining,
        g.multiplier,
        COALESCE((to_jsonb(g) ->> 'fee_target')::numeric, round(g.amount * g.multiplier, 4)) AS fee_target,
        g.closed_at,
        g.close_reason
        FROM public.ca_promo_play_through_grants g
        LEFT JOIN public.profiles p ON p.id = g.user_id
       WHERE g.club_id = ANY(v_club_ids)
         AND g.granted_at >= v_since
         AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false
    ),
    agg AS (
      SELECT
        ab.bucket,
        ab.sort_order,
        round(COALESCE(sum(c.amount), 0), 2) AS granted,
        round(COALESCE(sum(c.remaining) FILTER (WHERE c.closed_at IS NULL), 0), 2) AS open_locked,
        round(COALESCE(sum(c.amount) FILTER (WHERE c.close_reason IN ('met', 'override')), 0), 2) AS unlocked,
        round(COALESCE(sum(c.amount) FILTER (WHERE c.close_reason IN ('expired', 'returned', 'left_club')), 0), 2) AS expired_reclaimed,
        round(COALESCE(sum(c.amount) FILTER (WHERE c.close_reason = 'spent'), 0), 2) AS spent,
        round(COALESCE(sum(c.fee_target), 0), 2) AS estimated_fee_target,
        count(DISTINCT c.user_id)::integer AS human_players
        FROM all_buckets ab
        LEFT JOIN classified c ON c.bucket = ab.bucket
       GROUP BY ab.bucket, ab.sort_order
    )
    SELECT
      COALESCE(jsonb_agg(
        jsonb_build_object(
          'bucket', a.bucket,
          'granted', a.granted,
          'open_locked', a.open_locked,
          'unlocked', a.unlocked,
          'expired_reclaimed', a.expired_reclaimed,
          'spent', a.spent,
          'estimated_fee_target', a.estimated_fee_target,
          'human_players', a.human_players
        ) ORDER BY a.sort_order
      ), '[]'::jsonb),
      round(COALESCE(sum(a.granted), 0), 2)
      INTO v_buckets, v_total_granted
      FROM agg a;

    SELECT round(COALESCE(sum(cr.amount), 0), 2)
      INTO v_total_cashouts_approved
      FROM public.cashout_requests cr
      LEFT JOIN public.profiles p ON p.id = cr.player_id
     WHERE cr.club_id = ANY(v_club_ids)
       AND cr.status = 'approved'
       AND COALESCE(cr.completed_at, cr.updated_at, cr.created_at) >= v_since
       AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false;

    IF v_total_granted > 0 THEN
      v_net_cashout_ratio := round(v_total_cashouts_approved / v_total_granted, 4);
    ELSE
      v_net_cashout_ratio := 0;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'contract', 'promo_roi_summary.v1',
    'scope_type', p_scope_type,
    'scope_id', p_scope_id,
    'days', v_days,
    'buckets', v_buckets,
    'total_granted', v_total_granted,
    'total_cashouts_approved', v_total_cashouts_approved,
    'net_cashout_ratio', v_net_cashout_ratio
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_roi_summary(text, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_roi_summary(text, uuid, integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_audit_export(
  p_scope_type text,
  p_scope_id uuid,
  p_days integer DEFAULT 30
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_days integer := LEAST(GREATEST(COALESCE(p_days, 30), 1), 365);
  v_since timestamptz := clock_timestamp() - make_interval(days => v_days);
  v_club_ids uuid[];
  v_promo_grants jsonb := '[]'::jsonb;
  v_cashouts jsonb := '[]'::jsonb;
  v_settings_audit jsonb := '[]'::jsonb;
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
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
    SELECT array_agg(c.id) INTO v_club_ids FROM public.clubs c WHERE c.id = p_scope_id;
  ELSE
    SELECT array_agg(DISTINCT c.id)
      INTO v_club_ids
      FROM public.clubs c
     WHERE c.union_id = p_scope_id
        OR EXISTS (
          SELECT 1 FROM public.union_clubs uc
           WHERE uc.union_id = p_scope_id AND uc.club_id = c.id
        );
  END IF;

  IF v_club_ids IS NOT NULL AND cardinality(v_club_ids) > 0 THEN
    SELECT COALESCE(jsonb_agg(row_obj ORDER BY granted_at DESC, id DESC), '[]'::jsonb)
      INTO v_promo_grants
      FROM (
        SELECT
          g.id,
          g.granted_at,
          jsonb_build_object(
            'id', g.id,
            'club_id', g.club_id,
            'club_name', COALESCE(NULLIF(btrim(c.name), ''), 'Club'),
            'user_id', g.user_id,
            'username', COALESCE(NULLIF(btrim(to_jsonb(p) ->> 'username'), ''), NULLIF(btrim(to_jsonb(p) ->> 'display_name'), ''), 'Player'),
            'source_kind', g.source_kind,
            'source_ref', g.source_ref,
            'amount', round(g.amount, 2),
            'remaining', round(g.remaining, 2),
            'multiplier', g.multiplier,
            'fee_target', round(COALESCE((to_jsonb(g) ->> 'fee_target')::numeric, g.amount * g.multiplier), 2),
            'granted_at', g.granted_at,
            'expires_at', g.expires_at,
            'closed_at', g.closed_at,
            'close_reason', g.close_reason
          ) AS row_obj
          FROM public.ca_promo_play_through_grants g
          JOIN public.clubs c ON c.id = g.club_id
          LEFT JOIN public.profiles p ON p.id = g.user_id
         WHERE g.club_id = ANY(v_club_ids)
           AND g.granted_at >= v_since
           AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false
         ORDER BY g.granted_at DESC, g.id DESC
         LIMIT 500
      ) sub;

    SELECT COALESCE(jsonb_agg(row_obj ORDER BY created_at DESC, id DESC), '[]'::jsonb)
      INTO v_cashouts
      FROM (
        SELECT
          cr.id,
          cr.created_at,
          jsonb_build_object(
            'id', cr.id,
            'club_id', cr.club_id,
            'club_name', COALESCE(NULLIF(btrim(c.name), ''), 'Club'),
            'player_id', cr.player_id,
            'player_username', COALESCE(NULLIF(btrim(to_jsonb(p) ->> 'username'), ''), NULLIF(btrim(to_jsonb(p) ->> 'display_name'), ''), 'Player'),
            'agent_id', cr.agent_id,
            'amount', round(cr.amount, 2),
            'status', cr.status,
            'created_at', cr.created_at,
            'completed_at', cr.completed_at,
            'cancelled_at', cr.cancelled_at
          ) AS row_obj
          FROM public.cashout_requests cr
          JOIN public.clubs c ON c.id = cr.club_id
          LEFT JOIN public.profiles p ON p.id = cr.player_id
         WHERE cr.club_id = ANY(v_club_ids)
           AND cr.created_at >= v_since
         ORDER BY cr.created_at DESC, cr.id DESC
         LIMIT 500
      ) sub;
  END IF;

  SELECT COALESCE(jsonb_agg(row_obj ORDER BY created_at DESC, id DESC), '[]'::jsonb)
    INTO v_settings_audit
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
          'setting_key', a.setting_key,
          'old_value', a.old_value,
          'new_value', a.new_value,
          'created_at', a.created_at
        ) AS row_obj
        FROM public.ca_cashout_settings_audit a
        LEFT JOIN public.profiles p ON p.id = a.actor_id
       WHERE a.created_at >= v_since
         AND (
           (a.scope_type = p_scope_type AND a.scope_id = p_scope_id)
           OR (p_scope_type = 'union' AND a.scope_type = 'club' AND v_club_ids IS NOT NULL AND a.scope_id = ANY(v_club_ids))
         )
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT 200
    ) sub;

  RETURN jsonb_build_object(
    'ok', true,
    'contract', 'promo_audit_export.v1',
    'scope_type', p_scope_type,
    'scope_id', p_scope_id,
    'days', v_days,
    'generated_at', clock_timestamp(),
    'promo_grants', v_promo_grants,
    'cashout_requests', v_cashouts,
    'settings_audit', v_settings_audit
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_audit_export(text, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_audit_export(text, uuid, integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- I. Per-Campaign Promo Multiplier & Expiry Presets.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_promo_campaign_presets(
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
  v_club_settings jsonb;
  v_union_settings jsonb;
  v_union_id uuid;
  v_club_presets jsonb := '{}'::jsonb;
  v_union_presets jsonb := '{}'::jsonb;
  v_effective jsonb := '{}'::jsonb;
  v_default_preset jsonb := jsonb_build_object(
    'profit_multiplier', 2,
    'principal_multiplier', 4,
    'expiry_days', 30,
    'source', 'standard_default'
  );
  v_key text;
  v_item jsonb;
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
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

  IF p_scope_type = 'union' THEN
    SELECT u.settings INTO v_union_settings FROM public.unions u WHERE u.id = p_scope_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'union_not_found');
    END IF;
    IF v_union_settings IS NOT NULL AND jsonb_typeof(v_union_settings -> 'promo_campaign_presets') = 'object' THEN
      v_union_presets := v_union_settings -> 'promo_campaign_presets';
    END IF;
  ELSE
    SELECT c.settings, c.union_id INTO v_club_settings, v_union_id FROM public.clubs c WHERE c.id = p_scope_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'club_not_found');
    END IF;
    IF v_club_settings IS NOT NULL AND jsonb_typeof(v_club_settings -> 'promo_campaign_presets') = 'object' THEN
      v_club_presets := v_club_settings -> 'promo_campaign_presets';
    END IF;
    IF v_union_id IS NULL THEN
      SELECT uc.union_id INTO v_union_id
        FROM public.union_clubs uc
       WHERE uc.club_id = p_scope_id
       ORDER BY uc.joined_at ASC
       LIMIT 1;
    END IF;
    IF v_union_id IS NOT NULL THEN
      SELECT u.settings INTO v_union_settings FROM public.unions u WHERE u.id = v_union_id;
      IF v_union_settings IS NOT NULL AND jsonb_typeof(v_union_settings -> 'promo_campaign_presets') = 'object' THEN
        v_union_presets := v_union_settings -> 'promo_campaign_presets';
      END IF;
    END IF;
  END IF;

  FOR v_key IN
    SELECT DISTINCT k
      FROM (
        SELECT unnest(ARRAY['freeroll', 'leaderboard', 'wheel_arcade', 'promo_ticket', 'club_union_promo', 'agent_promo']) AS k
        UNION
        SELECT jsonb_object_keys(v_union_presets) AS k
        UNION
        SELECT jsonb_object_keys(v_club_presets) AS k
      ) keys
     ORDER BY k
  LOOP
    IF p_scope_type = 'club' AND v_club_presets ? v_key AND jsonb_typeof(v_club_presets -> v_key) = 'object' THEN
      v_item := (v_club_presets -> v_key) || jsonb_build_object('source', 'club');
    ELSIF v_union_presets ? v_key AND jsonb_typeof(v_union_presets -> v_key) = 'object' THEN
      v_item := (v_union_presets -> v_key) || jsonb_build_object('source', CASE WHEN p_scope_type = 'union' THEN 'union' ELSE 'union_default' END);
    ELSE
      v_item := v_default_preset;
    END IF;
    v_effective := jsonb_set(v_effective, ARRAY[v_key], v_item, true);
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'contract', 'promo_campaign_presets.v1',
    'scope_type', p_scope_type,
    'scope_id', p_scope_id,
    'presets', v_effective,
    'can_edit', true
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_campaign_presets(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_campaign_presets(text, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_set_promo_campaign_preset(
  p_scope_type text,
  p_scope_id uuid,
  p_preset_key text,
  p_profit_multiplier numeric,
  p_principal_multiplier numeric,
  p_expiry_days integer
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_key text := lower(btrim(COALESCE(p_preset_key, '')));
  v_old_settings jsonb;
  v_old_presets jsonb;
  v_old_preset jsonb;
  v_new_preset jsonb;
  v_norm_profit numeric;
  v_norm_principal numeric;
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_scope_id IS NULL OR p_scope_type IS NULL OR p_scope_type NOT IN ('club', 'union') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_scope');
  END IF;
  IF v_key !~ '^[a-z0-9_]{2,40}$' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_preset_key');
  END IF;
  IF p_profit_multiplier IS NULL
     OR p_profit_multiplier::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_profit_multiplier < 1
     OR p_profit_multiplier > 6
     OR p_profit_multiplier <> round(p_profit_multiplier, 2) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_profit_multiplier');
  END IF;
  IF p_principal_multiplier IS NULL
     OR p_principal_multiplier::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_principal_multiplier < 2
     OR p_principal_multiplier > 8
     OR p_principal_multiplier <> round(p_principal_multiplier, 2) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_principal_multiplier');
  END IF;
  IF p_principal_multiplier < p_profit_multiplier THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'principal_below_profit');
  END IF;
  IF p_expiry_days IS NULL OR p_expiry_days < 7 OR p_expiry_days > 90 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_expiry_days');
  END IF;

  v_norm_profit := round(p_profit_multiplier, 2);
  v_norm_principal := round(p_principal_multiplier, 2);
  v_new_preset := jsonb_build_object(
    'profit_multiplier', v_norm_profit,
    'principal_multiplier', v_norm_principal,
    'expiry_days', p_expiry_days
  );

  IF p_scope_type = 'union' THEN
    SELECT u.settings INTO v_old_settings FROM public.unions u WHERE u.id = p_scope_id FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'union_not_found');
    END IF;
    IF NOT public.fn_is_union_operator(p_scope_id, v_uid) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_a_union_operator');
    END IF;
    v_old_presets := CASE WHEN v_old_settings IS NOT NULL AND jsonb_typeof(v_old_settings -> 'promo_campaign_presets') = 'object'
                          THEN v_old_settings -> 'promo_campaign_presets' ELSE '{}'::jsonb END;
    v_old_preset := CASE WHEN v_old_presets ? v_key THEN v_old_presets -> v_key ELSE NULL END;

    UPDATE public.unions
       SET settings = jsonb_set(
             coalesce(settings, '{}'::jsonb),
             '{promo_campaign_presets}',
             jsonb_set(v_old_presets, ARRAY[v_key], v_new_preset, true),
             true
           )
     WHERE id = p_scope_id;
  ELSE
    SELECT c.settings INTO v_old_settings FROM public.clubs c WHERE c.id = p_scope_id FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'club_not_found');
    END IF;
    IF NOT public.fn_ca_is_club_staff(p_scope_id, v_uid) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_a_club_admin');
    END IF;
    v_old_presets := CASE WHEN v_old_settings IS NOT NULL AND jsonb_typeof(v_old_settings -> 'promo_campaign_presets') = 'object'
                          THEN v_old_settings -> 'promo_campaign_presets' ELSE '{}'::jsonb END;
    v_old_preset := CASE WHEN v_old_presets ? v_key THEN v_old_presets -> v_key ELSE NULL END;

    UPDATE public.clubs
       SET settings = jsonb_set(
             coalesce(settings, '{}'::jsonb),
             '{promo_campaign_presets}',
             jsonb_set(v_old_presets, ARRAY[v_key], v_new_preset, true),
             true
           )
     WHERE id = p_scope_id;
  END IF;

  IF v_old_preset IS DISTINCT FROM v_new_preset THEN
    INSERT INTO public.ca_cashout_settings_audit(
      scope_type, scope_id, actor_id, setting_key, old_value, new_value
    ) VALUES (
      p_scope_type,
      p_scope_id,
      v_uid,
      'promo_campaign_presets',
      CASE WHEN v_old_preset IS NULL THEN NULL ELSE jsonb_build_object('preset_key', v_key) || v_old_preset END,
      jsonb_build_object('preset_key', v_key) || v_new_preset
    );
  END IF;

  RETURN public.fn_ca_promo_campaign_presets(p_scope_type, p_scope_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_set_promo_campaign_preset(text, uuid, text, numeric, numeric, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_promo_campaign_preset(text, uuid, text, numeric, numeric, integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Bounded install probes for every new and modified function.
-- ---------------------------------------------------------------------------

-- @probe-for: public.fn_ca_resolve_club_cashout_caps_internal
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_ca_resolve_club_cashout_caps_internal(gen_random_uuid());
  IF v_res ->> 'source' IS DISTINCT FROM 'standard_default' THEN
    RAISE EXCEPTION 'fn_ca_resolve_club_cashout_caps_internal probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_effective_cashout_caps
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_club_effective_cashout_caps(gen_random_uuid());
  IF v_res IS NOT NULL THEN
    RAISE EXCEPTION 'fn_club_effective_cashout_caps probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_union_cashout_risk_controls
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_union_cashout_risk_controls(gen_random_uuid());
  IF v_res IS NOT NULL THEN
    RAISE EXCEPTION 'fn_union_cashout_risk_controls probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_set_union_cashout_risk_controls
DO $probe$
DECLARE v_res jsonb;
BEGIN
  BEGIN
    v_res := public.fn_set_union_cashout_risk_controls(gen_random_uuid(), 500, 1000, 48);
    IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'fn_set_union_cashout_risk_controls probe unexpected: %', v_res;
    END IF;
  EXCEPTION WHEN SQLSTATE '28000' THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_set_club_cashout_risk_controls
DO $probe$
DECLARE v_res jsonb;
BEGIN
  BEGIN
    v_res := public.fn_set_club_cashout_risk_controls(gen_random_uuid(), 500, 1000, 48);
    IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'fn_set_club_cashout_risk_controls probe unexpected: %', v_res;
    END IF;
  EXCEPTION WHEN SQLSTATE '28000' THEN NULL;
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
  EXCEPTION WHEN SQLSTATE '42501' OR SQLSTATE '28000' THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_expire_club_stale_cashouts
DO $probe$
DECLARE v_res jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ca-expire-club-stale-cashouts', 0));
  v_res := public.fn_ca_expire_club_stale_cashouts(1);
  IF v_res ->> 'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'fn_ca_expire_club_stale_cashouts probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cashout_union_rescue_escalate
DO $probe$
DECLARE v_res jsonb;
BEGIN
  BEGIN
    v_res := public.fn_cashout_union_rescue_escalate(gen_random_uuid(), gen_random_uuid(), 'probe');
    IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'fn_cashout_union_rescue_escalate probe unexpected: %', v_res;
    END IF;
  EXCEPTION WHEN SQLSTATE '28000' THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_operator_expiring_humans
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_ca_promo_operator_expiring_humans('club', gen_random_uuid(), 7, 5);
  IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'fn_ca_promo_operator_expiring_humans probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_player_forensic_ledger
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_ca_promo_player_forensic_ledger(gen_random_uuid(), gen_random_uuid());
  IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'fn_ca_promo_player_forensic_ledger probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_freeroll_shared_infra_flags
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_ca_freeroll_shared_infra_flags(gen_random_uuid(), ARRAY[gen_random_uuid()]);
  IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'fn_ca_freeroll_shared_infra_flags probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_roi_summary
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_ca_promo_roi_summary('club', gen_random_uuid(), 30);
  IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'fn_ca_promo_roi_summary probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_audit_export
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_ca_promo_audit_export('club', gen_random_uuid(), 30);
  IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'fn_ca_promo_audit_export probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_campaign_presets
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_ca_promo_campaign_presets('club', gen_random_uuid());
  IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'fn_ca_promo_campaign_presets probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_set_promo_campaign_preset
DO $probe$
DECLARE v_res jsonb;
BEGIN
  BEGIN
    v_res := public.fn_set_promo_campaign_preset('club', gen_random_uuid(), 'freeroll', 2, 4, 30);
    IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'fn_set_promo_campaign_preset probe unexpected: %', v_res;
    END IF;
  EXCEPTION WHEN SQLSTATE '28000' THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
DECLARE
  v_sig text := 'public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)';
  v_expected text := '0b6ca6cbae38487362a9398701b5b04c';
  v_actual text;
BEGIN
  SELECT md5(pg_get_functiondef(v_sig::regprocedure)) INTO v_actual;
  IF v_actual IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'promo-p2-operator-risk: post-image drift on % (got %, expected %)',
      v_sig, v_actual, v_expected;
  END IF;
END $postimage$;

DO $postcheck$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_proc p
     WHERE p.oid IN (
       'public.fn_ca_resolve_club_cashout_caps_internal(uuid)'::regprocedure,
       'public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)'::regprocedure
     )
       AND (NOT p.prosecdef OR p.proacl::text IS DISTINCT FROM '{postgres=X/postgres}')
  ) THEN
    RAISE EXCEPTION 'promo-p2-operator-risk: private SECURITY DEFINER or ACL post-check failed';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_proc p
     WHERE p.oid = 'public.fn_ca_expire_club_stale_cashouts(integer)'::regprocedure
       AND (NOT p.prosecdef
            OR has_function_privilege('anon', p.oid, 'EXECUTE')
            OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
            OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE'))
  ) THEN
    RAISE EXCEPTION 'promo-p2-operator-risk: sweeper SECURITY DEFINER or ACL post-check failed';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_proc p
     WHERE p.oid IN (
       'public.fn_club_effective_cashout_caps(uuid)'::regprocedure,
       'public.fn_union_cashout_risk_controls(uuid)'::regprocedure,
       'public.fn_set_union_cashout_risk_controls(uuid,numeric,numeric,integer)'::regprocedure,
       'public.fn_set_club_cashout_risk_controls(uuid,numeric,numeric,integer)'::regprocedure,
       'public.fn_cashout_union_rescue_escalate(uuid,uuid,text)'::regprocedure,
       'public.fn_ca_promo_operator_expiring_humans(text,uuid,integer,integer)'::regprocedure,
       'public.fn_ca_promo_player_forensic_ledger(uuid,uuid)'::regprocedure,
       'public.fn_ca_freeroll_shared_infra_flags(uuid,uuid[])'::regprocedure,
       'public.fn_ca_promo_roi_summary(text,uuid,integer)'::regprocedure,
       'public.fn_ca_promo_audit_export(text,uuid,integer)'::regprocedure,
       'public.fn_ca_promo_campaign_presets(text,uuid)'::regprocedure,
       'public.fn_set_promo_campaign_preset(text,uuid,text,numeric,numeric,integer)'::regprocedure
     )
       AND (NOT p.prosecdef
            OR has_function_privilege('anon', p.oid, 'EXECUTE')
            OR NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
            OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE'))
  ) THEN
    RAISE EXCEPTION 'promo-p2-operator-risk: public RPC SECURITY DEFINER or ACL post-check failed';
  END IF;
END $postcheck$;

COMMIT;
