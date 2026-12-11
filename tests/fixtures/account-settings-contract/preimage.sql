-- Production READ ONLY capture: 2026-12-10 18:57:51.715881 UTC.
-- Signature: public.fn_patch_account_settings(uuid,uuid,jsonb,text).
-- pg_get_functiondef MD5: f3fbebe60b38957c9505f348dd8b5e2c.
-- Includes 20261012061427's 55P03 refusal; no live credentials or profile data.

CREATE OR REPLACE FUNCTION public.fn_patch_account_settings(p_expected_user_id uuid, p_mutation_id uuid, p_settings_patch jsonb, p_interface_theme text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_result jsonb;
  v_patch jsonb;
  v_prior_operation text;
  v_prior_request jsonb;
  v_prior_result jsonb;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;
  IF p_expected_user_id IS NULL OR p_expected_user_id IS DISTINCT FROM v_user_id THEN
    RAISE EXCEPTION 'Authenticated account changed before settings were saved'
      USING ERRCODE = '42501';
  END IF;
  IF p_settings_patch IS NULL OR jsonb_typeof(p_settings_patch) <> 'object' THEN
    RAISE EXCEPTION 'Settings patch must be an object' USING ERRCODE = '22023';
  END IF;
  IF octet_length(p_settings_patch::text) > 65536 THEN
    RAISE EXCEPTION 'Settings patch is too large' USING ERRCODE = '22023';
  END IF;
  IF p_interface_theme IS NULL OR NOT (p_interface_theme IN ('light', 'dark')) THEN
    RAISE EXCEPTION 'Invalid interface theme' USING ERRCODE = '22023';
  END IF;
  IF p_mutation_id IS NULL
     OR p_mutation_id = '00000000-0000-0000-0000-000000000000'::uuid THEN
    RAISE EXCEPTION 'Mutation id is required' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM jsonb_object_keys(p_settings_patch) AS key
     WHERE key NOT IN (
       'soundEnabled', 'soundVolume', 'theme', 'cardBack', 'fourColorDeck',
       'animationSpeed', 'showPotOdds', 'showTicker', 'confirmAllIn',
       'autoMuckWinners', 'tournamentReminders', 'clubActivity',
       'handWonNotifications', 'achievementNotifications', 'friendAlerts',
       'settlementAlerts'
     )
  ) THEN
    RAISE EXCEPTION 'Settings patch contains an unsupported key' USING ERRCODE = '22023';
  END IF;
  IF (p_settings_patch ? 'soundVolume') AND NOT (CASE
    WHEN jsonb_typeof(p_settings_patch -> 'soundVolume') = 'number'
      THEN (p_settings_patch ->> 'soundVolume')::numeric BETWEEN 0 AND 100
    ELSE false
  END) THEN
    RAISE EXCEPTION 'Invalid sound volume' USING ERRCODE = '22023';
  END IF;
  IF (p_settings_patch ? 'theme') AND (
    jsonb_typeof(p_settings_patch -> 'theme') <> 'string'
    OR p_settings_patch ->> 'theme' NOT IN ('dark', 'light', 'auto')
  ) THEN
    RAISE EXCEPTION 'Invalid requested theme' USING ERRCODE = '22023';
  END IF;
  IF (p_settings_patch ? 'theme')
     AND p_settings_patch ->> 'theme' <> 'auto'
     AND p_settings_patch ->> 'theme' IS DISTINCT FROM p_interface_theme THEN
    RAISE EXCEPTION 'Resolved interface theme does not match the requested preference'
      USING ERRCODE = '22023';
  END IF;
  IF (p_settings_patch ? 'animationSpeed') AND (
    jsonb_typeof(p_settings_patch -> 'animationSpeed') <> 'string'
    OR p_settings_patch ->> 'animationSpeed' NOT IN ('slow', 'normal', 'fast')
  ) THEN
    RAISE EXCEPTION 'Invalid animation speed' USING ERRCODE = '22023';
  END IF;
  IF (p_settings_patch ? 'cardBack') AND (
    jsonb_typeof(p_settings_patch -> 'cardBack') <> 'string'
    OR NOT EXISTS (
      SELECT 1 FROM public.cosmetic_catalog c
       WHERE c.category = 'cards_id' AND c.asset_id = p_settings_patch ->> 'cardBack'
    )
  ) THEN
    RAISE EXCEPTION 'Invalid card back' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM jsonb_each(p_settings_patch) AS setting(key, value)
     WHERE key IN (
       'soundEnabled', 'fourColorDeck', 'showPotOdds', 'showTicker', 'confirmAllIn',
       'autoMuckWinners', 'tournamentReminders', 'clubActivity',
       'handWonNotifications', 'achievementNotifications', 'friendAlerts',
       'settlementAlerts'
     )
       AND jsonb_typeof(value) <> 'boolean'
  ) THEN
    RAISE EXCEPTION 'Settings patch contains an invalid boolean' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.customization_settings_mutation_receipts
    (user_id, mutation_id, operation, request, result)
  VALUES (
    v_user_id,
    p_mutation_id,
    'account_settings',
    jsonb_build_object('settings_patch', p_settings_patch, 'interface_theme', p_interface_theme),
    NULL
  )
  ON CONFLICT (user_id, mutation_id) DO NOTHING;

  IF NOT FOUND THEN
    SELECT operation, request, result
      INTO v_prior_operation, v_prior_request, v_prior_result
      FROM public.customization_settings_mutation_receipts
     WHERE user_id = v_user_id AND mutation_id = p_mutation_id;
    IF v_prior_operation <> 'account_settings'
       OR v_prior_request IS DISTINCT FROM jsonb_build_object(
         'settings_patch', p_settings_patch,
         'interface_theme', p_interface_theme
       ) THEN
      RAISE EXCEPTION 'Mutation id was already used for another request'
        USING ERRCODE = '22023';
    END IF;
    IF v_prior_result IS NULL THEN
      RAISE EXCEPTION 'Mutation is still in progress; retry with the same mutation id'
        USING ERRCODE = '55P03';
    END IF;
    RETURN v_prior_result;
  END IF;

  -- Preserve the account preference exactly, including "auto". The resolved
  -- light/dark value is a consistency fence for this request, not durable
  -- cross-device state.
  v_patch := p_settings_patch;

  SELECT (
    CASE
      WHEN jsonb_typeof(settings) = 'object' THEN settings
      ELSE '{}'::jsonb
    END
  ) || v_patch
    INTO v_result
    FROM public.profiles
   WHERE id = v_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found' USING ERRCODE = 'P0002';
  END IF;
  IF octet_length(v_result::text) > 65536 THEN
    RAISE EXCEPTION 'Resulting settings document is too large' USING ERRCODE = '22023';
  END IF;

  UPDATE public.profiles SET settings = v_result WHERE id = v_user_id;
  UPDATE public.customization_settings_mutation_receipts
     SET result = v_result
   WHERE user_id = v_user_id AND mutation_id = p_mutation_id;
  RETURN v_result;
END;
$function$
;

