-- ═══════════════════════════════════════════════════════════════════════
-- 20261227184500_growth_referral_attribution_and_city.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:        2
-- AUTHOR:      World Hub growth loops
-- AFFECTS:     tables: signup_page_attributions, growth_referral_holds,
--                      growth_city_welcome
--              rpcs: fn_growth_referral_fraud_verdict,
--                    fn_growth_record_signup_attribution,
--                    fn_growth_signup_attribution_report,
--                    fn_growth_save_home_city
--              fraud: World Hub settle doors call fn_growth_referral_fraud_verdict
-- IRREVERSIBLE: no
--
-- WHY:
--   Personal invite links already settle through fn_settle_signup_referral
--   (Club Arena). That function already refuses a self referral and a blocked
--   club invite, but a same-phone, same-device or high-volume farm could still
--   be paid. First-touch landing and UTM lived only in auth metadata, so the
--   owner report could not group signups by landing page from a durable row.
--
-- HOW:
--   New World Hub tables and functions only. The live settlement function is
--   not replaced. profiles.city and profiles.state already exist, so the city
--   welcome writes those columns and records skip on growth_city_welcome.
--   World Hub settlement doors refuse to call fn_settle_signup_referral when
--   the verdict holds. A diamond_transactions trigger is left for the merged
--   applier because MCP cannot CREATE TRIGGER on that live table.
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
    IF to_regclass('public.profiles') IS NULL THEN
        RAISE EXCEPTION 'pre-flight failed: public.profiles not found';
    END IF;
    IF to_regclass('public.diamond_transactions') IS NULL THEN
        RAISE EXCEPTION 'pre-flight failed: public.diamond_transactions not found';
    END IF;
    IF to_regprocedure('public.fn_growth_referral_fraud_verdict(uuid)') IS NOT NULL THEN
        RAISE EXCEPTION 'pre-flight failed: fn_growth_referral_fraud_verdict already exists';
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.signup_page_attributions (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    landing_path text,
    referrer_host text,
    utm_source text,
    utm_medium text,
    utm_campaign text,
    utm_term text,
    utm_content text,
    fbclid text,
    gclid text,
    rdt_cid text,
    ref_code text,
    captured_at timestamptz,
    recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.growth_referral_holds (
    referee_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    referrer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    reason text NOT NULL CHECK (reason IN ('self_referral', 'same_phone', 'same_device', 'daily_cap', 'invalid_input')),
    held_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.growth_city_welcome (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    skipped_at timestamptz,
    saved_at timestamptz
);

REVOKE ALL ON TABLE public.signup_page_attributions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.growth_referral_holds FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.growth_city_welcome FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.signup_page_attributions TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.growth_referral_holds TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.growth_city_welcome TO service_role;

-- No authenticated policies: these tables are service-role only. CREATE POLICY
-- that reads public.profiles is live-table DDL and cannot install from MCP.

CREATE FUNCTION public.fn_growth_referral_fraud_verdict(p_referee uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_referrer uuid;
    v_ref_phone text;
    v_ree_phone text;
    v_paid integer;
    v_chicago_day date;
BEGIN
    IF p_referee IS NULL THEN
        RETURN jsonb_build_object('hold', true, 'reason', 'invalid_input');
    END IF;

    SELECT r.referrer_id INTO v_referrer
      FROM public.referrals r
     WHERE r.referee_id = p_referee;
    IF v_referrer IS NULL THEN
        SELECT s.referrer_id INTO v_referrer
          FROM public.fn_signup_referrer(p_referee) s;
    END IF;
    IF v_referrer IS NULL THEN
        RETURN jsonb_build_object('hold', false, 'reason', NULL);
    END IF;
    IF v_referrer = p_referee THEN
        RETURN jsonb_build_object('hold', true, 'reason', 'self_referral', 'referrer_id', v_referrer);
    END IF;

    SELECT regexp_replace(COALESCE(p.phone, ''), '\D', '', 'g') INTO v_ref_phone
      FROM public.profiles p WHERE p.id = v_referrer;
    SELECT regexp_replace(COALESCE(p.phone, ''), '\D', '', 'g') INTO v_ree_phone
      FROM public.profiles p WHERE p.id = p_referee;
    IF length(v_ref_phone) >= 10 AND v_ref_phone = v_ree_phone THEN
        RETURN jsonb_build_object('hold', true, 'reason', 'same_phone', 'referrer_id', v_referrer);
    END IF;

    IF EXISTS (
        SELECT 1
          FROM public.account_sign_in_devices a
          JOIN public.account_sign_in_devices b
            ON a.device_key = b.device_key
         WHERE a.user_id = v_referrer
           AND b.user_id = p_referee
           AND a.device_key IS NOT NULL
           AND length(a.device_key) > 0
    ) THEN
        RETURN jsonb_build_object('hold', true, 'reason', 'same_device', 'referrer_id', v_referrer);
    END IF;

    v_chicago_day := (now() AT TIME ZONE 'America/Chicago')::date;
    SELECT count(*)::integer INTO v_paid
      FROM public.referrals r
     WHERE r.referrer_id = v_referrer
       AND r.status = 'completed'
       AND r.referee_id <> p_referee
       AND (r.completed_at AT TIME ZONE 'America/Chicago')::date = v_chicago_day;
    IF COALESCE(v_paid, 0) >= 10 THEN
        RETURN jsonb_build_object('hold', true, 'reason', 'daily_cap', 'referrer_id', v_referrer);
    END IF;

    RETURN jsonb_build_object('hold', false, 'reason', NULL, 'referrer_id', v_referrer);
END;
$$;

CREATE FUNCTION public.fn_growth_record_signup_attribution(
    p_user uuid,
    p_landing text,
    p_referrer text,
    p_utm_source text,
    p_utm_medium text,
    p_utm_campaign text,
    p_utm_term text,
    p_utm_content text,
    p_fbclid text,
    p_gclid text,
    p_rdt_cid text,
    p_ref_code text,
    p_captured_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
    IF p_user IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'invalid_input');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user) THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'no_profile');
    END IF;

    INSERT INTO public.signup_page_attributions (
        user_id, landing_path, referrer_host, utm_source, utm_medium, utm_campaign,
        utm_term, utm_content, fbclid, gclid, rdt_cid, ref_code, captured_at
    ) VALUES (
        p_user, p_landing, p_referrer, p_utm_source, p_utm_medium, p_utm_campaign,
        p_utm_term, p_utm_content, p_fbclid, p_gclid, p_rdt_cid, p_ref_code, p_captured_at
    )
    ON CONFLICT (user_id) DO NOTHING;

    RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE FUNCTION public.fn_growth_signup_attribution_report(p_days integer DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_days integer := GREATEST(1, LEAST(COALESCE(p_days, 30), 90));
    v_since timestamptz := now() - make_interval(days => v_days);
BEGIN
    RETURN jsonb_build_object(
        'days', v_days,
        'total', (SELECT count(*) FROM public.signup_page_attributions WHERE recorded_at >= v_since),
        'byLanding', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('key', landing, 'count', n) ORDER BY n DESC, landing)
              FROM (
                    SELECT COALESCE(landing_path, '(unknown)') AS landing, count(*)::integer AS n
                      FROM public.signup_page_attributions
                     WHERE recorded_at >= v_since
                     GROUP BY 1
                     ORDER BY 2 DESC, 1
                     LIMIT 50
              ) s
        ), '[]'::jsonb),
        'bySource', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('key', source, 'count', n) ORDER BY n DESC, source)
              FROM (
                    SELECT COALESCE(utm_source, referrer_host, CASE WHEN ref_code IS NOT NULL THEN 'invite' END, '(direct)') AS source,
                           count(*)::integer AS n
                      FROM public.signup_page_attributions
                     WHERE recorded_at >= v_since
                     GROUP BY 1
                     ORDER BY 2 DESC, 1
                     LIMIT 50
              ) s
        ), '[]'::jsonb)
    );
END;
$$;

CREATE FUNCTION public.fn_growth_save_home_city(
    p_user uuid,
    p_city text,
    p_state text,
    p_skip boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_city text := NULLIF(btrim(p_city), '');
    v_state text := NULLIF(btrim(p_state), '');
BEGIN
    IF p_user IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'invalid_input');
    END IF;
    IF p_skip IS TRUE THEN
        INSERT INTO public.growth_city_welcome (user_id, skipped_at)
        VALUES (p_user, now())
        ON CONFLICT (user_id) DO UPDATE
            SET skipped_at = COALESCE(public.growth_city_welcome.skipped_at, now());
        RETURN jsonb_build_object('ok', true, 'skipped', true);
    END IF;
    IF v_city IS NULL OR char_length(v_city) < 2 OR char_length(v_city) > 80 THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'invalid_city');
    END IF;
    UPDATE public.profiles
       SET city = v_city,
           state = COALESCE(v_state, state)
     WHERE id = p_user;
    INSERT INTO public.growth_city_welcome (user_id, saved_at, skipped_at)
    VALUES (p_user, now(), NULL)
    ON CONFLICT (user_id) DO UPDATE
        SET saved_at = now(),
            skipped_at = NULL;
    RETURN jsonb_build_object('ok', true, 'city', v_city, 'state', v_state);
END;
$$;

REVOKE ALL ON FUNCTION public.fn_growth_referral_fraud_verdict(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_growth_record_signup_attribution(uuid, text, text, text, text, text, text, text, text, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_growth_signup_attribution_report(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_growth_save_home_city(uuid, text, text, boolean) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.fn_growth_referral_fraud_verdict(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_growth_record_signup_attribution(uuid, text, text, text, text, text, text, text, text, text, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_growth_signup_attribution_report(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_growth_save_home_city(uuid, text, text, boolean) TO service_role;

DO $$
BEGIN
    IF to_regclass('public.signup_page_attributions') IS NULL THEN
        RAISE EXCEPTION 'post-apply failed: signup_page_attributions missing';
    END IF;
    IF to_regprocedure('public.fn_growth_referral_fraud_verdict(uuid)') IS NULL THEN
        RAISE EXCEPTION 'post-apply failed: fraud verdict missing';
    END IF;
END $$;

COMMIT;
