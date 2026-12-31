CREATE OR REPLACE FUNCTION public.fn_club_bbj_switch_allows_drop(p_club_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_club_bbj       boolean;
  v_club_lifecycle text;
BEGIN
  IF p_club_id IS NULL THEN RETURN true; END IF;
  SELECT c.bbj_rake_enabled, c.lifecycle_status
    INTO v_club_bbj, v_club_lifecycle
    FROM public.clubs c
   WHERE c.id = p_club_id;
  -- A retired club deals nothing; retiring flips bbj_rake_enabled = false AFTER
  -- its hands were played, so its post-retirement switch never zeroes drops.
  IF v_club_bbj IS FALSE AND COALESCE(v_club_lifecycle, '') <> 'retired' THEN
    RETURN false;
  END IF;
  RETURN true;
END;
$function$
