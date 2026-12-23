-- @live-proof: md5(pg_get_functiondef('public.fn_hg_require_onboarded_on_write()'::regprocedure)) = '57225a669082512e642916c0f4f730f2'
--
-- TIER:    3
-- AFFECTS: public.fn_hg_require_onboarded_on_write (trigger function on 16
--          Home Games tables) replaced.
-- NEEDS:   20261217183046_home_game_trust_safety (hg_terms_acceptance,
--          smarter_private.hg_terms_version).
--
-- WHAT WAS WRONG: no account created since 2026-04-27 could join a Home Game,
-- claim a seat, RSVP or create a group through its own session. The gate
-- raises ONBOARDING_REQUIRED unless profiles.home_games_onboarded_at is set,
-- and only the retired welcome flow ever set it (the 2026-04-26 grandfather
-- release covered accounts that existed then). 7,070 later accounts had it
-- empty. The screens now record the Home Game Host Terms and the player age
-- confirmation in hg_terms_acceptance, and the join and host triggers require
-- those, but this older gate never learned to read them. Found by the first
-- signed-in production check (home-games-player@probe.smarter.poker, which
-- had confirmed its age and was still refused on join).
--
-- WHAT THIS CHANGES: a current acceptance of either kind satisfies the gate.
-- Accounts that were onboarded stay onboarded; an account with neither is
-- still refused. The table-to-column map is unchanged but is read through
-- to_jsonb(NEW), so every table's row type compiles. The installed body must
-- match its fingerprint before and after.
-- periodic-work: none.
-- @probe-exempt: public.fn_hg_require_onboarded_on_write is a trigger function and cannot be called directly; the DO block below fires it through a follow insert and requires its refusal.
--
-- UNDO: restore the previous body (pre-image md5 81ba1c9f7404ff990e28aeacfc35abf3).

BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

DO $pre$
BEGIN
  IF to_regclass('public.hg_terms_acceptance') IS NULL
     OR to_regprocedure('smarter_private.hg_terms_version(text)') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: apply 20261217183046_home_game_trust_safety first';
  END IF;
  IF md5(pg_get_functiondef('public.fn_hg_require_onboarded_on_write()'::regprocedure)) IS DISTINCT FROM '81ba1c9f7404ff990e28aeacfc35abf3' THEN
    RAISE EXCEPTION 'preimage drift: public.fn_hg_require_onboarded_on_write()';
  END IF;
END $pre$;

-- The whole body, so the review reads what will run. The account a row names is
-- read by key from the row's JSON, because one function serves 16 tables and a
-- direct NEW.owner_id exists on only one of them: plpgsql_check refuses the
-- other fifteen, and a table attached without the column would fail every write.
CREATE OR REPLACE FUNCTION public.fn_hg_require_onboarded_on_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid            uuid;
  v_target_user_id uuid;
  v_onboarded_at   timestamptz;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN RETURN NEW; END IF;
  IF auth.role() = 'service_role' THEN RETURN NEW; END IF;

  v_target_user_id := (to_jsonb(NEW) ->> (CASE TG_TABLE_NAME
    WHEN 'commander_home_groups'          THEN 'owner_id'
    WHEN 'commander_home_games'           THEN 'host_id'
    WHEN 'commander_home_posts'           THEN 'author_id'
    WHEN 'commander_home_post_comments'   THEN 'author_id'
    WHEN 'commander_home_post_likes'      THEN 'user_id'
    WHEN 'commander_home_members'         THEN 'user_id'
    WHEN 'commander_home_rsvps'           THEN 'user_id'
    WHEN 'commander_home_game_photos'     THEN 'uploader_id'
    WHEN 'commander_home_poll_votes'      THEN 'user_id'
    WHEN 'commander_home_polls'           THEN 'created_by'
    WHEN 'commander_home_invite_tokens'   THEN 'created_by'
    WHEN 'commander_home_ban_appeals'     THEN 'user_id'
    WHEN 'commander_home_content_reports' THEN 'reporter_id'
    WHEN 'commander_home_game_reviews'    THEN 'reviewer_id'
    WHEN 'commander_home_group_follows'   THEN 'user_id'
    WHEN 'commander_home_game_templates'  THEN 'created_by'
  END))::uuid;

  IF v_target_user_id IS NULL OR v_target_user_id <> v_uid THEN
    RETURN NEW;
  END IF;

  SELECT home_games_onboarded_at INTO v_onboarded_at
    FROM public.profiles WHERE id = v_uid;
  IF v_onboarded_at IS NOT NULL THEN RETURN NEW; END IF;

  -- 2026-12-18: the Home Game Terms (host) and age confirmation (player) are
  -- the onboarding the screens record today; either, at its current version,
  -- satisfies this gate.
  IF EXISTS (SELECT 1 FROM public.hg_terms_acceptance a
              WHERE a.user_id = v_uid AND a.version = smarter_private.hg_terms_version(a.kind)) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'ONBOARDING_REQUIRED'
    USING HINT = 'Complete the Home Games welcome flow (age, jurisdiction, policy acceptance) before using Home Games.';
END;
$function$;

-- The grants production already holds, named so the replace cannot reopen one.
REVOKE ALL ON FUNCTION public.fn_hg_require_onboarded_on_write() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_hg_require_onboarded_on_write() TO service_role;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_hg_require_onboarded_on_write()'::regprocedure)) IS DISTINCT FROM '57225a669082512e642916c0f4f730f2' THEN
    RAISE EXCEPTION 'post-apply assertion failed: the edited body is not the reviewed one';
  END IF;
END $post$;

-- Fires the edited trigger: an unknown session user with neither onboarding
-- nor an acceptance is still refused. Always undone.
DO $fire$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  BEGIN
    INSERT INTO public.commander_home_group_follows(group_id, user_id) VALUES (gen_random_uuid(), auth.uid());
    RAISE EXCEPTION 'probe failed: the onboarding gate let an unknown account write';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'ONBOARDING_REQUIRED' THEN RAISE; END IF;
  END;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
END $fire$;

COMMIT;
