-- A JOIN READS THE REFERRER SAVED ON THE ACCOUNT AT SIGNUP (2026-12-22).
--
-- A new player could sign up from an agent's link, have that link saved on the
-- account, and still land under the club owner. Placement read three places
-- (the claimed club invite, public.referrals, profiles.referred_by). All three
-- are written AFTER signup, by a later step. When that step never ran, or the
-- automatic KINGS CLUB join ran first, the record on the account was ignored.
-- Read from production: Mighty0521 (2026-12-08) carries
-- club_join_path=/hub/club-arena/tournaments/<id>?i=4D83858 and ARCHIKNOCK
-- (2026-12-15) carries referral_player_number=1022644. Both joined under the
-- owner because nothing at the join read those fields.
--
-- The fix is at the one choke point every member-creating door already asks:
-- smarter_private.club_placement_referrer. When no later record exists it now
-- reads the account's own signup record. Precedence is unchanged, a blocked
-- invite still places nobody under the inviter it names, and with nothing on
-- the account the club owner is still the fallback.
--
-- This decides placement only. It pays nothing, moves no existing member and
-- changes no table. Referral diamonds keep their one door,
-- fn_settle_signup_referral.
--
-- @live-proof: SELECT to_regprocedure('smarter_private.signup_record_referrer(uuid)') IS NOT NULL AND pg_get_functiondef('smarter_private.club_placement_referrer(uuid,uuid)'::regprocedure) LIKE '%signup_record_referrer(%'
BEGIN;
SET LOCAL lock_timeout = '1s';

-- Refuse to overwrite a body this file was not written against.
DO $pre$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.oid = 'smarter_private.club_placement_referrer(uuid,uuid)'::regprocedure)
     IS DISTINCT FROM '6d4f407d3ef9817a0d0738fb3da31361' THEN
    RAISE EXCEPTION 'club_placement_referrer changed since this was written; re-read it first';
  END IF;
END $pre$;

-- Who the account itself says sent this player: the referral number or legacy
-- code (public.fn_signup_referrer), else the personal invite code, either saved
-- on its own or inside the shared page the player was sent to.
CREATE OR REPLACE FUNCTION smarter_private.signup_record_referrer(p_user uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  SELECT coalesce(
    (SELECT s.referrer_id FROM public.fn_signup_referrer(p_user) s LIMIT 1),
    (SELECT l.inviter_id
       FROM auth.users u
       CROSS JOIN LATERAL (VALUES
         (1, u.raw_user_meta_data ->> 'club_invite_code'),
         (2, substring(u.raw_user_meta_data ->> 'club_join_path' FROM '[?&]i=([A-Za-z0-9]{7})(?:[&#]|\Z)')),
         (3, substring(u.raw_user_meta_data ->> 'club_join_path' FROM '/i/([A-Za-z0-9]{7})(?:[/?#]|\Z)'))
       ) c(rank, code)
       JOIN public.club_invite_links l ON l.code = upper(btrim(c.code))
      WHERE u.id = p_user AND l.inviter_id <> p_user
      ORDER BY c.rank LIMIT 1))
$fn$;
REVOKE ALL ON FUNCTION smarter_private.signup_record_referrer(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.club_placement_referrer(p_club uuid, p_user uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  SELECT coalesce(
    (SELECT a.inviter_id FROM public.club_invite_attributions a
      WHERE a.club_id=p_club AND a.user_id=p_user AND (a.status='joined' OR
            (a.status IN ('signed_up','verified') AND a.claimed_at > now()-interval '30 days'))),
    (SELECT r.referrer_id FROM public.referrals r WHERE r.referee_id=p_user
       AND NOT EXISTS (SELECT 1 FROM public.club_invite_attributions b
        WHERE b.club_id=p_club AND b.user_id=p_user AND b.status='blocked' AND b.inviter_id=r.referrer_id)),
    (SELECT p.referred_by FROM public.profiles p WHERE p.id=p_user
       AND NOT EXISTS (SELECT 1 FROM public.club_invite_attributions b
        WHERE b.club_id=p_club AND b.user_id=p_user AND b.status='blocked' AND b.inviter_id=p.referred_by)),
    (SELECT s.referrer FROM (SELECT smarter_private.signup_record_referrer(p_user) AS referrer) s
      WHERE NOT EXISTS (SELECT 1 FROM public.club_invite_attributions b
        WHERE b.club_id=p_club AND b.user_id=p_user AND b.status='blocked' AND b.inviter_id=s.referrer)))
$fn$;
REVOKE ALL ON FUNCTION smarter_private.club_placement_referrer(uuid,uuid) FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.signup_record_referrer
DO $probe$
BEGIN
  IF smarter_private.signup_record_referrer(gen_random_uuid()) IS NOT NULL THEN
    RAISE EXCEPTION 'an unknown account named a referrer';
  END IF;
END $probe$;

-- @probe-for: smarter_private.club_placement_referrer
DO $probe$
BEGIN
  IF smarter_private.club_placement_referrer(gen_random_uuid(), gen_random_uuid()) IS NOT NULL THEN
    RAISE EXCEPTION 'an unknown account was given a referrer';
  END IF;
END $probe$;

COMMIT;
