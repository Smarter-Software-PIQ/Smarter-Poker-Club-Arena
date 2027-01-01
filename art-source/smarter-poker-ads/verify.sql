DO $v$
DECLARE u uuid := gen_random_uuid(); a jsonb; x uuid;
BEGIN
  IF jsonb_array_length(public.fn_lobby_ads()) <> 0 THEN RAISE EXCEPTION 'signed out sees ads'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', u)::text, true);
  PERFORM set_config('request.jwt.claim.sub', u::text, true);
  a := public.fn_lobby_ads();
  IF jsonb_array_length(a) <> 14 OR a->0->>'key' <> 'feature_daily_trivia' OR (a->0->>'used')::boolean
    THEN RAISE EXCEPTION 'unexpected list %', a; END IF;
  SELECT id INTO x FROM public.ad_catalog WHERE ad_key = 'feature_home_games';
  UPDATE public.ad_catalog SET weight = 90 WHERE id = x;
  IF jsonb_array_length(public.fn_lobby_ads()) <> 14 THEN RAISE EXCEPTION 'a weight took approval away'; END IF;
  UPDATE public.ad_catalog SET image_url = '/ad-creatives/house/x.webp' WHERE id = x;
  IF jsonb_array_length(public.fn_lobby_ads()) <> 13 THEN RAISE EXCEPTION 'a new picture kept approval'; END IF;
  UPDATE public.ad_catalog SET approved_at = now() WHERE id = x;
  IF jsonb_array_length(public.fn_lobby_ads()) <> 14 THEN RAISE EXCEPTION 'approval did not show it'; END IF;
  UPDATE public.ad_catalog SET ends_at = now() - interval '1 minute' WHERE id = x;
  IF jsonb_array_length(public.fn_lobby_ads()) <> 13 THEN RAISE EXCEPTION 'an ended ad still shows'; END IF;
END $v$;
SELECT 'pass' AS verdict;
