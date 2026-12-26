-- 20261226021043_a_co_owner_stored_as_approved_is_still_a_co_owner.sql
-- IRREVERSIBLE: no
--
-- A CO OWNER STORED AS APPROVED IS STILL A CO OWNER (2026-12-25).
--
-- 20261225194134 repaired four functions that asked club_members for 'active'
-- and left out 'approved', the older word for the same thing. It searched for
-- `cm.status = 'active'` and so missed the check written bare, and written as
-- COALESCE(status, 'active') = 'active':
--   is_club_admin(club, user)   audit trail, tournament approvals, schedules,
--                               member review, tournament and table creation
--   fn_is_club_admin_uid        invoices, disputes, jackpot settings, rake exports
--   fn_is_club_member_uid       jackpot thresholds, filing a dispute
--   fn_my_club_ids              a member's own club's rake history
--   daily_v1_status, sp_daily_rewards_v1
--                               the club daily reward, refused with
--                               club_membership_required
-- Production holds one manager stored as approved, a co owner of KINGS CLUB, and
-- four memberships of three players. The one argument is_club_admin(club) already
-- admits both words.
--
-- NOT TOUCHED, ON PURPOSE: is_club_member and the private game readers named in
-- 20261225194134, which the engine mirrors and tests.
--
-- ROLLBACK: the same change backwards, with the fingerprints swapped.
--
-- @replaces-md5: public.is_club_admin(uuid,uuid)=eb0b2e9bae84dbf1075f8d995c336e56
-- @replaces-md5: public.fn_is_club_admin_uid(uuid)=021940a1e457cf22312eb139d3d05267
-- @replaces-md5: public.fn_is_club_member_uid(uuid)=0f5705ec1e7bf9d8f231a18f2ed845f4
-- @replaces-md5: public.fn_my_club_ids()=6cea485af30db17eac832fc150f04b97
-- @replaces-md5: smarter_private.daily_v1_status(uuid,text,date)=ee3c0c53ad6e3989c6e900f013fc5098
-- @replaces-md5: public.sp_daily_rewards_v1(text,text,date,text,integer,text)=c31b6a7e71de1bf547a528e573dc122e
-- @live-proof: SELECT md5(pg_get_functiondef('public.is_club_admin(uuid,uuid)'::regprocedure)) = 'f438b5a65c6843e1910737484c26ef86'
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_is_club_admin_uid(uuid)'::regprocedure)) = 'd8f56bc9320e157c18cf6be7affbb73d'
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_is_club_member_uid(uuid)'::regprocedure)) = 'd91ec0ed4f0795bd38afcd90c93b4448'
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_my_club_ids()'::regprocedure)) = '52a3f2d4e23cc1beea47c3bb65bd51cf'
-- @live-proof: SELECT md5(pg_get_functiondef('smarter_private.daily_v1_status(uuid,text,date)'::regprocedure)) = '637348d96235e2c07d3a3c7a23851e49'
-- @live-proof: SELECT md5(pg_get_functiondef('public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure)) = 'd82b037b231ab5b57571e71fe9427a81'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $change$
DECLARE
  f record;
  body text;
  access text;
BEGIN
  FOR f IN SELECT * FROM (VALUES
      ('public.is_club_admin(uuid,uuid)', 'eb0b2e9bae84dbf1075f8d995c336e56', 'f438b5a65c6843e1910737484c26ef86'),
      ('public.fn_is_club_admin_uid(uuid)', '021940a1e457cf22312eb139d3d05267', 'd8f56bc9320e157c18cf6be7affbb73d'),
      ('public.fn_is_club_member_uid(uuid)', '0f5705ec1e7bf9d8f231a18f2ed845f4', 'd91ec0ed4f0795bd38afcd90c93b4448'),
      ('public.fn_my_club_ids()', '6cea485af30db17eac832fc150f04b97', '52a3f2d4e23cc1beea47c3bb65bd51cf'),
      ('smarter_private.daily_v1_status(uuid,text,date)', 'ee3c0c53ad6e3989c6e900f013fc5098', '637348d96235e2c07d3a3c7a23851e49'),
      ('public.sp_daily_rewards_v1(text,text,date,text,integer,text)', 'c31b6a7e71de1bf547a528e573dc122e', 'd82b037b231ab5b57571e71fe9427a81')
    ) AS v(signature, reviewed, expected)
  LOOP
    body := pg_get_functiondef(f.signature::regprocedure);
    IF md5(body) IS DISTINCT FROM f.reviewed THEN
      RAISE EXCEPTION 'changed since this was written, re-read first: %', f.signature;
    END IF;
    SELECT proacl::text INTO access FROM pg_proc WHERE oid = f.signature::regprocedure;
    EXECUTE regexp_replace(
      regexp_replace(body, '(coalesce\((?:m\.|cm\.)?status,\s*''active''\))\s*=\s*''active''', '\1 IN (''active'',''approved'')', 'gi'),
      '(\s)status = ''active''', '\1status IN (''active'',''approved'')', 'g');
    IF md5(pg_get_functiondef(f.signature::regprocedure)) IS DISTINCT FROM f.expected THEN
      RAISE EXCEPTION 'post-apply failed: unexpected body for %', f.signature;
    END IF;
    IF (SELECT proacl::text FROM pg_proc WHERE oid = f.signature::regprocedure) IS DISTINCT FROM access THEN
      RAISE EXCEPTION 'post-apply failed: access changed for %', f.signature;
    END IF;
  END LOOP;
END $change$;

COMMIT;
