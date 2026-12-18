-- @live-proof: md5(pg_get_functiondef('public.fn_hg_require_onboarded_on_write()'::regprocedure)) = '5f531115981144d727cb2fb90796e230'
--
-- TIER:    3
-- AFFECTS: public.fn_hg_require_onboarded_on_write (trigger function on 16
--          Home Games tables) edited in place.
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
-- WHAT THIS CHANGES: one statement inserted after the onboarded test: a
-- current acceptance of either kind satisfies the gate. Accounts that were
-- onboarded stay onboarded; an account with neither is still refused.
-- The body must match its fingerprint and the anchor must occur once.
-- periodic-work: none.
-- @probe-exempt: public.fn_hg_require_onboarded_on_write is a trigger function and cannot be called directly; the DO block below fires it through a follow insert and requires its refusal.
--
-- UNDO: remove the inserted statement (pre-image md5 81ba1c9f7404ff990e28aeacfc35abf3).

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

DO $edit$
DECLARE
  fn text := pg_get_functiondef('public.fn_hg_require_onboarded_on_write()'::regprocedure);
  at_ constant text := E'  IF v_onboarded_at IS NOT NULL THEN RETURN NEW; END IF;\n';
BEGIN
  IF (length(fn) - length(replace(fn, at_, ''))) / length(at_) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: insertion point is not unique';
  END IF;
  EXECUTE replace(fn, at_, at_ || E'  -- 2026-12-18: the Home Game Terms (host) and age confirmation (player)\n'
    || E'  -- are the onboarding the screens record today; either, at its current\n'
    || E'  -- version, satisfies this gate.\n'
    || E'  IF EXISTS (SELECT 1 FROM public.hg_terms_acceptance a\n'
    || E'              WHERE a.user_id = v_uid AND a.version = smarter_private.hg_terms_version(a.kind)) THEN\n'
    || E'    RETURN NEW;\n'
    || E'  END IF;\n');
END $edit$;

-- The grants production already holds, named so the replace cannot reopen one.
REVOKE ALL ON FUNCTION public.fn_hg_require_onboarded_on_write() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_hg_require_onboarded_on_write() TO service_role;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_hg_require_onboarded_on_write()'::regprocedure)) IS DISTINCT FROM '5f531115981144d727cb2fb90796e230' THEN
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
