-- 20270101154551_the_free_signup_chips_window_has_one_source.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE FREE 25 SIGNUP CHIPS RUN THROUGH JANUARY 31, 2027, AND THEIR DATES LIVE IN ONE PLACE.
--
-- OWNER ORDER (Dan, 2026-12-26), verbatim: "THE $1 OFFER NEVER ENDS, EVERY PLAYER GETS IT ONE TIME ... EXTEND IT UNTIL FEBURARY 1ST".
--
-- WHAT WAS WRONG. Migrations since 20261228150743 typed the end into fourteen function bodies as
-- 2027-03-01 00:00 Chicago. The owner's challenge board and its review kept
-- 2027-01-01 23:30, so a player who signs up after that is paid and never shown to
-- the owner, and a held one cannot be approved. The phone reminder and the wallet
-- note still say December.
--
-- WHAT CHANGES
--   * smarter_private.free_signup_chips_from() and free_signup_chips_until(): the
--     window, in one place. An account made from 2026-12-23 00:00 Chicago until,
--     and not including, 2027-02-01 00:00 Chicago. The next change of date
--     replaces the second function and nothing else in this database.
--   * public.fn_free_signup_chips_window(): the same two instants for the World
--     Hub's hourly job, which compares them with the date its pages use. Service
--     role only.
--   * the bodies below ask those functions instead of holding a date.
--   * the wallet note and the KINGS CLUB phone reminder no longer say December.
--
-- WHAT DOES NOT CHANGE. The amount, who qualifies, the verified phone, the club
-- join, one payment per player, the ticket35 exception, play-through and cashout
-- rules, and the 1 USD VIP signup, which has no end date and stays once per player
-- (vip_signup_promo_awards is keyed by the player). The function names keep the
-- word december: callers in two repositories use them.
--
-- MONEY: none moves here. LOCKS: none on a table. ROLLBACK: a new migration that
-- replaces free_signup_chips_until() with the earlier instant.
--
-- @replaces-md5: public.fn_bankroll_challenge_board()=e7007f9f1b8a6f92506f9f27bdd230be
-- @replaces-md5: public.fn_bankroll_challenge_my_status()=d4e603a366559d7c296c2ffdb9c5b2e4
-- @replaces-md5: public.fn_bankroll_challenge_review(uuid,text,text)=f3ce6f34230f40b1ddb0add994575830
-- @replaces-md5: public.fn_ca_kingfish_signup_bonus_on_event()=84e7516dcb627511af2774b43bdc4a1b
-- @replaces-md5: public.fn_ca_signup_bonus(uuid)=baf84bba681c11825fe61ed365f7af87
-- @replaces-md5: public.fn_ca_signup_bonus_on_device_sighting()=83957775634e9bed8cc7e20fbaa72af6
-- @replaces-md5: public.fn_ca_signup_bonus_on_member()=5bcffba5fb90b18a3a41db11689daf6a
-- @replaces-md5: public.fn_club_growth_overview(uuid)=fa1d250d6c4aad886fe5aab71cfe514d
-- @replaces-md5: public.fn_sp_vip_signup_promo_claim_chips(uuid)=a86c4e8a92f11311c70e73e7ddb16a68
-- @replaces-md5: public.fn_tell_owners_about_owed_signup_chips(timestamptz)=8bbd5a6bdd9acb973fda2af8f389c2ed
-- @replaces-md5: smarter_private.december_signup_chips_unclaimed(uuid)=3d3afa8dd6fc4ab4f824dea400e3c8a1
-- @replaces-md5: smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)=5f0e63306c49a928986676dcf39726f3
-- @replaces-md5: smarter_private.fn_player_signup_offer_state(uuid)=33ba4290b8c4e2ec9fcbaf7b02bef225
-- @replaces-md5: smarter_private.fn_reconcile_verified_signup_bonuses(integer)=a2d72e82c9c3db044bdb1ea5899b055c
-- @replaces-md5: smarter_private.is_december_free_signup(uuid)=5cdebeb9ed49343c52f8ab9aa76260e8
-- @replaces-md5: smarter_private.owed_signup_chips(uuid)=3c28dbb0cd6e9da1ac8de3a64b207f9f
-- @replaces-md5: smarter_private.signup_promo_summary(uuid)=f6f41d71d3948ce507bf80a796313970
-- @probe-exempt: public.fn_ca_signup_bonus_on_member Trigger function (RETURNS trigger), not callable outside a trigger; executed in tests/the-free-signup-chips-window-has-one-source.law.test.ts.
-- @probe-exempt: public.fn_ca_kingfish_signup_bonus_on_event Trigger function (RETURNS trigger), not callable outside a trigger; executed in tests/the-free-signup-chips-window-has-one-source.law.test.ts.
-- @probe-exempt: public.fn_ca_signup_bonus_on_device_sighting Trigger function (RETURNS trigger), not callable outside a trigger; executed in tests/the-free-signup-chips-window-has-one-source.law.test.ts.
-- @live-proof: smarter_private.free_signup_chips_until() = '2027-02-01 00:00 America/Chicago'::timestamptz AND smarter_private.free_signup_chips_from() = '2026-12-23 00:00 America/Chicago'::timestamptz
-- @live-proof: NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public', 'smarter_private') AND p.prokind = 'f' AND (p.prosrc LIKE '%2027-03-01 06:00:00+00%' OR p.prosrc LIKE '%2027-01-02 05:30:00%'))
-- @live-proof: has_function_privilege('service_role', 'public.fn_free_signup_chips_window()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_free_signup_chips_window()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_free_signup_chips_window()', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_bankroll_challenge_board()', 'e7007f9f1b8a6f92506f9f27bdd230be'),
    ('public.fn_bankroll_challenge_my_status()', 'd4e603a366559d7c296c2ffdb9c5b2e4'),
    ('public.fn_bankroll_challenge_review(uuid,text,text)', 'f3ce6f34230f40b1ddb0add994575830'),
    ('public.fn_ca_kingfish_signup_bonus_on_event()', '84e7516dcb627511af2774b43bdc4a1b'),
    ('public.fn_ca_signup_bonus(uuid)', 'baf84bba681c11825fe61ed365f7af87'),
    ('public.fn_ca_signup_bonus_on_device_sighting()', '83957775634e9bed8cc7e20fbaa72af6'),
    ('public.fn_ca_signup_bonus_on_member()', '5bcffba5fb90b18a3a41db11689daf6a'),
    ('public.fn_club_growth_overview(uuid)', 'fa1d250d6c4aad886fe5aab71cfe514d'),
    ('public.fn_sp_vip_signup_promo_claim_chips(uuid)', 'a86c4e8a92f11311c70e73e7ddb16a68'),
    ('public.fn_tell_owners_about_owed_signup_chips(timestamptz)', '8bbd5a6bdd9acb973fda2af8f389c2ed'),
    ('smarter_private.december_signup_chips_unclaimed(uuid)', '3d3afa8dd6fc4ab4f824dea400e3c8a1'),
    ('smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)', '5f0e63306c49a928986676dcf39726f3'),
    ('smarter_private.fn_player_signup_offer_state(uuid)', '33ba4290b8c4e2ec9fcbaf7b02bef225'),
    ('smarter_private.fn_reconcile_verified_signup_bonuses(integer)', 'a2d72e82c9c3db044bdb1ea5899b055c'),
    ('smarter_private.is_december_free_signup(uuid)', '5cdebeb9ed49343c52f8ab9aa76260e8'),
    ('smarter_private.owed_signup_chips(uuid)', '3c28dbb0cd6e9da1ac8de3a64b207f9f'),
    ('smarter_private.signup_promo_summary(uuid)', 'f6f41d71d3948ce507bf80a796313970')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'free-signup-window: pre-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $pin$;

CREATE FUNCTION smarter_private.free_signup_chips_from()
RETURNS timestamptz
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'pg_catalog'
AS $fn$ SELECT '2026-12-23 06:00:00+00'::timestamptz $fn$;
COMMENT ON FUNCTION smarter_private.free_signup_chips_from() IS
  'First instant of the free 25 signup chips: 2026-12-23 00:00 America/Chicago. The only place this database holds it.';

CREATE FUNCTION smarter_private.free_signup_chips_until()
RETURNS timestamptz
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'pg_catalog'
AS $fn$ SELECT '2027-02-01 06:00:00+00'::timestamptz $fn$;
COMMENT ON FUNCTION smarter_private.free_signup_chips_until() IS
  'End of the free 25 signup chips, exclusive: 2027-02-01 00:00 America/Chicago. The only place this database holds it; the pages read src/config/freeSignupChips.ts here and src/lib/decemberSignupChips.mjs in the World Hub.';

CREATE FUNCTION public.fn_free_signup_chips_window()
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $fn$
  SELECT jsonb_build_object('from', smarter_private.free_signup_chips_from(),
                            'until', smarter_private.free_signup_chips_until())
$fn$;
COMMENT ON FUNCTION public.fn_free_signup_chips_window() IS
  'The free 25 signup chips window, for the World Hub job that checks its pages use the same one. Service role only.';

REVOKE ALL ON FUNCTION smarter_private.free_signup_chips_from() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.free_signup_chips_until() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_free_signup_chips_window() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_free_signup_chips_window() TO service_role;

DO $edit$
DECLARE
  r record;
  v_def text;
  v_acl aclitem[];
BEGIN
  FOR r IN SELECT * FROM (VALUES
    (1, 'public.fn_bankroll_challenge_board()', 1, $q$'2027-01-02 05:30:00+00'$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (2, 'public.fn_bankroll_challenge_my_status()', 1, $q$'2026-12-23 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_from()$q$),
    (3, 'public.fn_bankroll_challenge_my_status()', 1, $q$'2027-03-01 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (4, 'public.fn_bankroll_challenge_review(uuid,text,text)', 1, $q$'2027-01-02 05:30:00+00'$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (5, 'public.fn_ca_kingfish_signup_bonus_on_event()', 1, $q$'2026-12-23 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_from()$q$),
    (6, 'public.fn_ca_kingfish_signup_bonus_on_event()', 1, $q$'2027-03-01 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (7, 'public.fn_ca_signup_bonus(uuid)', 4, $q$'2026-12-23 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_from()$q$),
    (8, 'public.fn_ca_signup_bonus(uuid)', 3, $q$'2027-03-01 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (9, 'public.fn_ca_signup_bonus(uuid)', 1, $q$'2027-01-02 05:30:00+00'$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (10, 'public.fn_ca_signup_bonus(uuid)', 1, $q$'December Signup - 25 free chips from the Midway Union promo fund in %s'$q$, $q$'New Player Signup - 25 free chips from the Midway Union promo fund in %s'$q$),
    (11, 'public.fn_ca_signup_bonus_on_device_sighting()', 1, $q$'2026-12-23 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_from()$q$),
    (12, 'public.fn_ca_signup_bonus_on_device_sighting()', 1, $q$'2027-03-01 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (13, 'public.fn_ca_signup_bonus_on_member()', 1, $q$'2026-12-23 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_from()$q$),
    (14, 'public.fn_ca_signup_bonus_on_member()', 1, $q$'2027-03-01 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (15, 'public.fn_club_growth_overview(uuid)', 1, $q$'2026-12-23 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_from()$q$),
    (16, 'public.fn_club_growth_overview(uuid)', 1, $q$'2027-03-01 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (17, 'public.fn_sp_vip_signup_promo_claim_chips(uuid)', 1, $q$'2026-12-23 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_from()$q$),
    (18, 'public.fn_sp_vip_signup_promo_claim_chips(uuid)', 1, $q$'2027-03-01 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (19, 'public.fn_tell_owners_about_owed_signup_chips(timestamptz)', 1, $q$'2026-12-23 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_from()$q$),
    (20, 'public.fn_tell_owners_about_owed_signup_chips(timestamptz)', 1, $q$'2027-03-01 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (21, 'smarter_private.december_signup_chips_unclaimed(uuid)', 1, $q$'2026-12-23 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_from()$q$),
    (22, 'smarter_private.december_signup_chips_unclaimed(uuid)', 1, $q$'2027-03-01 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (23, 'smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)', 1, $q$Your December signup also earns$q$, $q$Your new account also earns$q$),
    (24, 'smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)', 1, $q$Tu registro de diciembre también te da$q$, $q$Tu cuenta nueva también te da$q$),
    (25, 'smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)', 1, $q$Seu cadastro de dezembro também dá$q$, $q$Sua conta nova também dá$q$),
    (26, 'smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)', 1, $q$Votre inscription de décembre vous donne aussi$q$, $q$Votre nouveau compte vous donne aussi$q$),
    (27, 'smarter_private.fn_player_signup_offer_state(uuid)', 1, $q$'2026-12-23 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_from()$q$),
    (28, 'smarter_private.fn_player_signup_offer_state(uuid)', 1, $q$'2027-03-01 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (29, 'smarter_private.fn_reconcile_verified_signup_bonuses(integer)', 1, $q$'2026-12-23 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_from()$q$),
    (30, 'smarter_private.fn_reconcile_verified_signup_bonuses(integer)', 1, $q$'2027-03-01 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (31, 'smarter_private.is_december_free_signup(uuid)', 1, $q$'2026-12-23 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_from()$q$),
    (32, 'smarter_private.is_december_free_signup(uuid)', 1, $q$'2027-03-01 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (33, 'smarter_private.owed_signup_chips(uuid)', 1, $q$'2026-12-23 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_from()$q$),
    (34, 'smarter_private.owed_signup_chips(uuid)', 1, $q$'2027-03-01 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_until()$q$),
    (35, 'smarter_private.signup_promo_summary(uuid)', 1, $q$'2026-12-23 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_from()$q$),
    (36, 'smarter_private.signup_promo_summary(uuid)', 1, $q$'2027-03-01 06:00:00+00'::timestamptz$q$, $q$smarter_private.free_signup_chips_until()$q$)
  ) AS edits(n, signature, times, old_text, new_text) ORDER BY n LOOP
    v_def := pg_get_functiondef(r.signature::regprocedure);
    SELECT p.proacl INTO v_acl FROM pg_proc p WHERE p.oid = r.signature::regprocedure;
    IF (length(v_def) - length(replace(v_def, r.old_text, ''))) / length(r.old_text) <> r.times THEN
      RAISE EXCEPTION 'free-signup-window: edit % does not fit % time(s) in %', r.n, r.times, r.signature;
    END IF;
    EXECUTE replace(v_def, r.old_text, r.new_text);
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = r.signature::regprocedure
                    AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
      RAISE EXCEPTION 'free-signup-window: grants changed on %', r.signature;
    END IF;
  END LOOP;
END $edit$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_bankroll_challenge_board()', 'de7470743af4c5120db84e04d53f1790'),
    ('public.fn_bankroll_challenge_my_status()', 'b45fcf4a6b0b13d4788b6b4412bf471e'),
    ('public.fn_bankroll_challenge_review(uuid,text,text)', '49c918d9bca3a328f1a90474d222b7d8'),
    ('public.fn_ca_kingfish_signup_bonus_on_event()', 'dc4a979f848b998bce62ef56221963a2'),
    ('public.fn_ca_signup_bonus(uuid)', 'fe5e379cde1b1706c095d8bb82a9321d'),
    ('public.fn_ca_signup_bonus_on_device_sighting()', '531982a1935a1900d9cca91aeecfd3e7'),
    ('public.fn_ca_signup_bonus_on_member()', 'b353c0b97f1d73d665646bcb710a43b2'),
    ('public.fn_club_growth_overview(uuid)', '8e698fe218afaf90f9ad61b20969890e'),
    ('public.fn_sp_vip_signup_promo_claim_chips(uuid)', '6a83f8d981022c71a7635b57e14fb449'),
    ('public.fn_tell_owners_about_owed_signup_chips(timestamptz)', 'f60da17dfde9f5933f074cc242547ffe'),
    ('smarter_private.december_signup_chips_unclaimed(uuid)', '1d3b941189c1ae874956ca2a265744b4'),
    ('smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)', '6982a8b5d0815bbff96c9ea6b53a5867'),
    ('smarter_private.fn_player_signup_offer_state(uuid)', 'aad475c8492ccbc24259315109c20a00'),
    ('smarter_private.fn_reconcile_verified_signup_bonuses(integer)', '2be9b01ecd8f9910d1fa396ff51653f9'),
    ('smarter_private.is_december_free_signup(uuid)', '195240b75a725f692b3fd290a3b6ebbe'),
    ('smarter_private.owed_signup_chips(uuid)', 'e646a2c849273244b8b92d8c70558a19'),
    ('smarter_private.signup_promo_summary(uuid)', '58802b848f40137529b417c2c86749ea')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'free-signup-window: post-image mismatch on %: %', r.signature,
        md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

-- @probe-for: smarter_private.free_signup_chips_from
-- @probe-for: smarter_private.free_signup_chips_until
-- @probe-for: public.fn_free_signup_chips_window
-- @probe-for: public.fn_ca_signup_bonus
-- @probe-for: public.fn_sp_vip_signup_promo_claim_chips
-- @probe-for: public.fn_bankroll_challenge_my_status
-- @probe-for: public.fn_bankroll_challenge_board
-- @probe-for: public.fn_bankroll_challenge_review
-- @probe-for: public.fn_club_growth_overview
-- @probe-for: public.fn_tell_owners_about_owed_signup_chips
-- @probe-for: smarter_private.is_december_free_signup
-- @probe-for: smarter_private.december_signup_chips_unclaimed
-- @probe-for: smarter_private.owed_signup_chips
-- @probe-for: smarter_private.signup_promo_summary
-- @probe-for: smarter_private.deliver_arena_message
DO $probe$
DECLARE
  v_nobody constant uuid := '00000000-0000-0000-0000-00000000dead';
  v_res jsonb;
  v_job public.arena_onboarding_deliveries;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  BEGIN
    IF (public.fn_free_signup_chips_window() ->> 'until')::timestamptz
         IS DISTINCT FROM '2027-02-01 00:00 America/Chicago'::timestamptz
       OR (public.fn_free_signup_chips_window() ->> 'from')::timestamptz
         IS DISTINCT FROM '2026-12-23 00:00 America/Chicago'::timestamptz THEN
      RAISE EXCEPTION 'free-signup-window: the window is %', public.fn_free_signup_chips_window();
    END IF;
    v_res := public.fn_ca_signup_bonus(NULL::uuid);
    IF v_res ->> 'status' IS DISTINCT FROM 'invalid_user' THEN
      RAISE EXCEPTION 'free-signup-window: fn_ca_signup_bonus(NULL) returned %', v_res;
    END IF;
    v_res := public.fn_sp_vip_signup_promo_claim_chips(NULL::uuid);
    IF v_res ->> 'status' IS DISTINCT FROM 'vip_signup_required' THEN
      RAISE EXCEPTION 'free-signup-window: claim_chips(NULL) returned %', v_res;
    END IF;
    IF smarter_private.is_december_free_signup(v_nobody)
       OR smarter_private.december_signup_chips_unclaimed(v_nobody)
       OR EXISTS (SELECT 1 FROM smarter_private.owed_signup_chips(v_nobody))
       OR smarter_private.signup_promo_summary(v_nobody) ->> 'december_signups' IS DISTINCT FROM '0' THEN
      RAISE EXCEPTION 'free-signup-window: an unknown account or club was recognized';
    END IF;
    -- 3 AM Chicago: the owners' notice answers before it reads or writes anything.
    IF public.fn_tell_owners_about_owed_signup_chips('2027-01-15 09:00:00+00') IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'free-signup-window: the owners notice ran at night';
    END IF;
    -- No signed-in player: each answers that and stops.
    IF public.fn_bankroll_challenge_my_status() ->> 'signed_in' IS DISTINCT FROM 'false'
       OR public.fn_bankroll_challenge_board() ->> 'allowed' IS DISTINCT FROM 'false'
       OR public.fn_bankroll_challenge_review(v_nobody, 'approved', NULL) ->> 'status' IS DISTINCT FROM 'not_allowed'
       OR public.fn_club_growth_overview(v_nobody) ->> 'code' IS DISTINCT FROM 'not_authorized' THEN
      RAISE EXCEPTION 'free-signup-window: a signed-out caller was answered';
    END IF;
    -- An unknown player is skipped before any message is written.
    v_job.user_id := v_nobody;
    v_job.kind := 'arena_phone_reminder';
    v_job.variant := 'B';
    v_job.created_at := now();
    IF smarter_private.deliver_arena_message(v_job) IS DISTINCT FROM 'skipped' THEN
      RAISE EXCEPTION 'free-signup-window: a message was built for an unknown player';
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END $probe$;

COMMIT;
