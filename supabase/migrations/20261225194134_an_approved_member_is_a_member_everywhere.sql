-- 20261225194134_an_approved_member_is_a_member_everywhere.sql
-- IRREVERSIBLE: no
--
-- AN APPROVED MEMBER IS A MEMBER (2026-12-25).
--
-- club_members.status holds two words for a member in good standing: 'active',
-- and 'approved' on older rows. Most of the database asks for both. Four
-- functions asked for 'active' alone and left the older members out:
--   ca_club_my_downline              an agent's tree and direct member counts
--   fn_bbj_notify_thresholds         the jackpot notice "every active member" gets
--   fn_refresh_club_activity_counts  clubs.active_players, which its own comment
--                                    says matches fn_batch_active_player_counts
--   mtt_branding_policy              the managers offered as branding editors
--
-- Only that comparison changes. Each body is read, checked against the
-- fingerprint it was reviewed at, and written back.
--
-- NOT TOUCHED, ON PURPOSE: private tournaments and private tables admit 'active'
-- only (fn_ca_can_read_tournament_roster, fn_ca_can_read_table_chat and the two
-- satellite plans). The engine holds the same rule with its own test,
-- server/src/transport/aTournamentChannelNeedsTheLobbysReadRule.test.ts.
--
-- ROLLBACK: the same change backwards, with the fingerprints swapped.
--
-- @replaces-md5: public.ca_club_my_downline(uuid)=c9762e37ed56da8fb5bbfe9a404caac2
-- @replaces-md5: public.fn_bbj_notify_thresholds()=301f9b8aa8d1539d4aa2089d2259ff37
-- @replaces-md5: public.fn_refresh_club_activity_counts(uuid)=0c2730f1e83519c9fe49b05dca63bf82
-- @replaces-md5: public.mtt_branding_policy(uuid,uuid,jsonb)=62298a8ba26a3eee8cc45b3cc82b80f5
-- @live-proof: SELECT md5(pg_get_functiondef('public.ca_club_my_downline(uuid)'::regprocedure)) = 'f0abdb9494401e92a0ad1ee7e8bdf3c7'
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_bbj_notify_thresholds()'::regprocedure)) = '11055544535282e3c85028b6b0d6a00e'
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_refresh_club_activity_counts(uuid)'::regprocedure)) = 'a9678cc3d4ba22566d80afc8d83d37ab'
-- @live-proof: SELECT md5(pg_get_functiondef('public.mtt_branding_policy(uuid,uuid,jsonb)'::regprocedure)) = '4ba5c005f5083bcfbc0d2e3c31f3b4c0'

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
      ('public.ca_club_my_downline(uuid)', 'c9762e37ed56da8fb5bbfe9a404caac2', 'f0abdb9494401e92a0ad1ee7e8bdf3c7'),
      ('public.fn_bbj_notify_thresholds()', '301f9b8aa8d1539d4aa2089d2259ff37', '11055544535282e3c85028b6b0d6a00e'),
      ('public.fn_refresh_club_activity_counts(uuid)', '0c2730f1e83519c9fe49b05dca63bf82', 'a9678cc3d4ba22566d80afc8d83d37ab'),
      ('public.mtt_branding_policy(uuid,uuid,jsonb)', '62298a8ba26a3eee8cc45b3cc82b80f5', '4ba5c005f5083bcfbc0d2e3c31f3b4c0')
    ) AS v(signature, reviewed, expected)
  LOOP
    body := pg_get_functiondef(f.signature::regprocedure);
    IF md5(body) IS DISTINCT FROM f.reviewed THEN
      RAISE EXCEPTION 'changed since this was written, re-read first: %', f.signature;
    END IF;
    SELECT proacl::text INTO access FROM pg_proc WHERE oid = f.signature::regprocedure;
    EXECUTE regexp_replace(body, '(cm|child)\.status\s*=\s*''active''', '\1.status IN (''active'',''approved'')', 'g');
    IF md5(pg_get_functiondef(f.signature::regprocedure)) IS DISTINCT FROM f.expected THEN
      RAISE EXCEPTION 'post-apply failed: unexpected body for %', f.signature;
    END IF;
    IF (SELECT proacl::text FROM pg_proc WHERE oid = f.signature::regprocedure) IS DISTINCT FROM access THEN
      RAISE EXCEPTION 'post-apply failed: access changed for %', f.signature;
    END IF;
  END LOOP;
END $change$;

COMMIT;
