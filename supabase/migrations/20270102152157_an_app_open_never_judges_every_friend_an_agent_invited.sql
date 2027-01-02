-- 20270102152157_an_app_open_never_judges_every_friend_an_agent_invited.sql
--
-- AN APP OPEN NEVER JUDGES EVERY FRIEND AN AGENT INVITED (2027-01-02).
--
-- WHAT WAS WRONG. Each app open reports its device through public.ca_record_device_sighting, which then asks whether
-- this player's invites have earned a reward. On January 1 and 2 that call ran into its time limit 782 times in a day,
-- 648 of them for one person. Everything in the call was undone with it: the device was not recorded, and sign-up
-- chips or a reward the same call would have paid waited for another try. Each failure also kept the database busy
-- for the whole limit.
--
-- WHY. Two things, each measured on production, read only, on January 2:
--   1. smarter_private.midway_referral_settle_inviter judges every friend the caller ever invited. Owners, agents and
--      staff earn nothing from this reward, and the judgement itself says so ('players_only'), but only after it has
--      read everything else. One owner has 396 such friends: 30 seconds on every app open to pay nothing. 29 agents
--      and staff accounts, with 617 friends between them, paid that price.
--   2. Judging one friend asks who else used their devices, by lower(device_id). The table had an index on device_id
--      and none on lower(device_id), so each of a friend's devices read the whole table: 51,000 blocks a friend.
--      Since 20270101074500 put that question in every judgement, it is asked far more often.
--
-- NOW. An account that can earn nothing is answered first, by the same smarter_private.midway_referral_is_player that
-- the judgement uses, so nobody's reward changes. And the device question has its index, which also serves the free
-- entry, the sign-up bonus and the other rules that ask it.
--
-- Nobody is paid, unpaid or refused differently. Nothing the poker engine reads or writes is altered.
--
-- Regression: tests/unit/anAppOpenNeverJudgesAnAgentsFriends.pg.test.ts.
--
-- @standalone-clubs: one rule for every club, in a union or not.
-- @replaces-md5: smarter_private.midway_referral_settle_inviter(uuid)=89bfe0460e08f518ffef12c457ff1025
-- @live-proof: md5(pg_get_functiondef('smarter_private.midway_referral_settle_inviter(uuid)'::regprocedure)) = 'b8c154e2331cd1844a8c32695f708a7e'
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.midway_referral_settle_inviter(uuid)', 'EXECUTE')
-- @live-proof: (SELECT count(*) = 1 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE x.indrelid = 'public.anti_cheat_device_sightings'::regclass AND x.indisvalid AND x.indisready AND x.indislive AND i.relname = 'idx_anti_cheat_device_sightings_device_lower')

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_anti_cheat_device_sightings_device_lower
  ON public.anti_cheat_device_sightings (lower(device_id));

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.midway_referral_settle_inviter(uuid)'::regprocedure)) IS DISTINCT FROM '89bfe0460e08f518ffef12c457ff1025' THEN
    RAISE EXCEPTION 'not the definition this was written against: smarter_private.midway_referral_settle_inviter(uuid)';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index x
     WHERE x.indexrelid = to_regclass('public.idx_anti_cheat_device_sightings_device_lower')
       AND x.indrelid = 'public.anti_cheat_device_sightings'::regclass
       AND x.indisvalid AND x.indisready AND x.indislive) THEN
    RAISE EXCEPTION 'idx_anti_cheat_device_sightings_device_lower is not valid';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION smarter_private.midway_referral_settle_inviter(p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.club_invite_attributions a WHERE a.inviter_id = p_user_id)
     -- PLAYERS_ONLY_ASKED_FIRST_20270102: the verdict refuses these accounts for
     -- every friend. Asked here it costs one read, not one judgement per friend.
     OR NOT smarter_private.midway_referral_is_player(p_user_id)
     OR smarter_private.midway_referral_closed(p_user_id) IS NOT NULL THEN RETURN; END IF;
  FOR v_id IN
    SELECT a.id FROM public.club_invite_attributions a
      JOIN smarter_private.midway_referral_campaign c ON c.singleton AND a.claimed_at >= c.launched_at
      JOIN public.profiles p ON p.id = a.user_id AND p.phone_verified
      CROSS JOIN LATERAL smarter_private.midway_referral_verdict(a.id) x
     WHERE a.inviter_id = p_user_id AND a.fresh_signup AND x.state = 'earned'
       AND NOT EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r WHERE r.referee_id = a.user_id)
     ORDER BY a.claimed_at, a.id LIMIT 5
  LOOP
    EXIT WHEN smarter_private.midway_referral_try(v_id) <> 'paid';
  END LOOP;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'referral reward check for inviter % failed: %', p_user_id, SQLERRM;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.midway_referral_settle_inviter(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.midway_referral_settle_inviter
DO $probe$
BEGIN
  PERFORM smarter_private.midway_referral_settle_inviter(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
