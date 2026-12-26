-- A FREE CHIP NOTICE SAYS WHEN UNPLAYED CHIPS GO BACK (2026-12-26)
--
-- Since 4:12 PM Central today, promo chips a club, union or agent sends go back after 7 days when
-- their player has played nothing. The Terms say so, and a warning goes out 2 days before. The
-- notice he gets with the chips did not say it, and his wallet page showed only the 30 day
-- expiry: the first player under the rule signed up at 4:28 PM and was told neither.
--
-- Both now read one date, from the same settings the return job uses. The page asks for it only
-- when he opens it; no hand, purchase or roster read does.
--
-- @replaces-md5: smarter_private.promo_rule_words(text,uuid,uuid,uuid[],text,numeric,numeric)=644d941c51151f0bb056a264a793e650
-- @replaces-md5: public.fn_ca_my_promo_play_through(uuid)=40723468aa75292c2c7cddc7d3fe03e1
-- @replaces-md5: public.fn_ca_my_promo_play_through_refresh(uuid)=96b2de5de04daf024b0f1c3fe8f3a5fc
-- @live-proof: to_regprocedure('smarter_private.promo_unplayed_back(uuid,uuid)') IS NOT NULL AND position('Or They Go Back.' in pg_get_functiondef('smarter_private.promo_rule_words(text,uuid,uuid,uuid[],text,numeric,numeric)'::regprocedure)) > 0 AND position('promo_unplayed_back' in pg_get_functiondef('public.fn_ca_my_promo_play_through_refresh(uuid)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION smarter_private.promo_unplayed_back(p_club_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  -- The chips a player must play before they go back, and the first day they do. The filters
  -- before the question are the question's own, so it is asked only of the last few days' chips.
  WITH waiting AS (
    SELECT g.amount, d.due_at
      FROM public.ca_promo_only_policy s
      JOIN public.ca_promo_play_through_grants g ON g.club_id = p_club_id AND g.user_id = p_user_id
     CROSS JOIN LATERAL (SELECT public.fn_ca_promo_unplayed_due_at(g.id) AS due_at OFFSET 0) d
     WHERE s.id AND g.closed_at IS NULL AND g.remaining = g.amount AND g.amount >= 1
       AND g.source_kind IN ('union_promo', 'club_promo', 'agent_promo')
       AND g.granted_at >= s.promo_unplayed_counts_from
       AND d.due_at > clock_timestamp()
  )
  SELECT jsonb_build_object('unplayed_back_at', min(due_at), 'unplayed_back_chips', COALESCE(sum(amount), 0))
    FROM waiting WHERE due_at < (SELECT min(w.due_at) FROM waiting w) + interval '1 day';
$function$;
REVOKE ALL ON FUNCTION smarter_private.promo_unplayed_back(uuid, uuid) FROM PUBLIC, anon, authenticated;

DO $edits$
DECLARE
  v_edit record; v_fn regprocedure; v_def text; v_before jsonb; v_after jsonb;
BEGIN
  FOR v_edit IN SELECT * FROM (VALUES
    ('smarter_private.promo_rule_words(text,uuid,uuid,uuid[],text,numeric,numeric)', '644d941c51151f0bb056a264a793e650',
     '      || smarter_private.promo_cashouts_open_words(p_user);', $new$      -- UNPLAYED_WORDS_20261226: these chips are his to keep only once he plays.
      || COALESCE((SELECT ' Play One Hand Or Event Before '
             || to_char((min(g.granted_at) + make_interval(days => min(s.promo_unplayed_return_days))) AT TIME ZONE 'America/Chicago', 'FMMonth FMDD')
             || CASE WHEN p_chips = 1 THEN ', Or It Goes Back.' ELSE ', Or They Go Back.' END
           FROM public.ca_promo_play_through_grants g CROSS JOIN public.ca_promo_only_policy s
          WHERE g.id = ANY (p_grants) AND s.id AND g.closed_at IS NULL AND g.amount >= 1
            AND g.source_kind IN ('union_promo', 'club_promo', 'agent_promo')
            AND g.granted_at >= s.promo_unplayed_counts_from
         HAVING count(*) > 0), '')
      || smarter_private.promo_cashouts_open_words(p_user);$new$),
    ('public.fn_ca_my_promo_play_through(uuid)', '40723468aa75292c2c7cddc7d3fe03e1',
     '|| public.fn_ca_promo_play_through_summary(p_club_id, v_me);',
     '|| smarter_private.promo_unplayed_back(p_club_id, v_me) || public.fn_ca_promo_play_through_summary(p_club_id, v_me);'),
    ('public.fn_ca_my_promo_play_through_refresh(uuid)', '96b2de5de04daf024b0f1c3fe8f3a5fc',
     '|| public.fn_ca_promo_play_through_summary(p_club_id, v_me);',
     '|| smarter_private.promo_unplayed_back(p_club_id, v_me) || public.fn_ca_promo_play_through_summary(p_club_id, v_me);')
  ) e(fn, preimage, old_text, new_text) LOOP
    v_fn := v_edit.fn::regprocedure;
    v_def := pg_get_functiondef(v_fn);
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_fn) <> v_edit.preimage THEN
      RAISE EXCEPTION 'unplayed_words_preimage_refused: %', v_edit.fn;
    END IF;
    IF (length(v_def) - length(replace(v_def, v_edit.old_text, ''))) / length(v_edit.old_text) <> 1 THEN
      RAISE EXCEPTION 'unplayed_words_anchor_refused: %', v_edit.fn;
    END IF;
    SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
      INTO v_before FROM pg_proc p WHERE p.oid = v_fn;
    EXECUTE replace(v_def, v_edit.old_text, v_edit.new_text);
    SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
      INTO v_after FROM pg_proc p WHERE p.oid = v_fn;
    IF v_after IS DISTINCT FROM v_before THEN
      RAISE EXCEPTION 'unplayed_words_identity_changed: %', v_edit.fn;
    END IF;
  END LOOP;
END
$edits$;

-- @probe-for: smarter_private.promo_unplayed_back
-- @probe-for: smarter_private.promo_rule_words
-- @probe-for: public.fn_ca_my_promo_play_through
-- @probe-for: public.fn_ca_my_promo_play_through_refresh
DO $probe$
BEGIN
  IF smarter_private.promo_unplayed_back(gen_random_uuid(), gen_random_uuid()) ->> 'unplayed_back_chips' <> '0' THEN
    RAISE EXCEPTION 'probe_nobody_has_chips_to_play';
  END IF;
  IF smarter_private.promo_rule_words('received', gen_random_uuid(), gen_random_uuid(), ARRAY[gen_random_uuid()], NULL, 25, 100)
     LIKE '%Go Back%' THEN
    RAISE EXCEPTION 'probe_a_promo_nobody_sent_goes_back';
  END IF;
  PERFORM public.fn_ca_my_promo_play_through(gen_random_uuid());
  PERFORM public.fn_ca_my_promo_play_through_refresh(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
