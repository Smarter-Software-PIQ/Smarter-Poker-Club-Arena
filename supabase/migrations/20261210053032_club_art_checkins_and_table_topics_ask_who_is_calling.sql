-- @live-proof: EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'club cards authenticated insert' AND with_check ~ 'fn_ca_can_write_club_art') AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'commander_checkins' AND policyname = 'commander_checkins_read_by_room_staff') AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'commander_checkins' AND cmd = 'SELECT' AND qual = 'true' AND NOT (roles = ARRAY['service_role']::name[])) AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'realtime' AND tablename = 'messages' AND policyname IN ('table viewers receive table topics', 'table viewers send on table topics', 'tournament viewers receive tournament events')) = 3
--
-- 20261210053032_club_art_checkins_and_table_topics_ask_who_is_calling.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- CLUB ART, ROOM CHECK-INS AND TABLE TOPICS ASK WHO IS CALLING (2026-12-10).
-- Continuation of the 2026-12-08 security review: the first write of a club
-- card (left open by 20261208170409), commander_checkins (left by the same
-- lane), and the database half of F5.8 for the per-table and per-tournament
-- Realtime topics that are still public. Policies read from production's
-- catalog on 2026-12-09 (pg_policies, storage.buckets; no user rows).
--
-- WHAT WAS WRONG:
--   1. CLUB ART, FIRST WRITE. "club cards authenticated insert" on
--      storage.objects was WITH CHECK (bucket_id = 'club-assets' AND name LIKE
--      'club-cards/%'): any signed-in account could create the object a club's
--      card or banner is served from, for any club. A card's name is
--      deterministic (club-cards/<club number>-card-v2.<ext>), so an account
--      could plant another club's card before its owner wrote one, and
--      20261208170409 then let it keep overwriting that object: its update
--      rule admits "whoever uploaded it".
--   2. ROOM CHECK-INS. commander_checkins ("authenticated read for realtime",
--      USING (true)) let every signed-in account read, and stream through the
--      Realtime publication, which member checked in at which card room and
--      when, for every room.
--   3. TABLE AND TOURNAMENT TOPICS. The Realtime topics table:<table>,
--      table-observers-<table>, mystery-chest-<table> and t-break-<tournament>
--      are opened as PUBLIC channels, and realtime.messages has no policy for
--      them. A public channel is not governed by any policy: anyone holding
--      the public key can listen to a private club's table (reactions, throws,
--      shown cards, time bank, presence counts, break and bubble events) and
--      can send events into it. The engine and the browsers cannot move those
--      topics to private channels until the database can say who may join.
--
-- WHAT THIS CHANGES:
--   1. fn_ca_can_write_club_art(name): the CALLER owns, co-owns or administers
--      the club the object name points at: club-cards/<club number>-card... or
--      club-cards/<club uuid>-banner-... No other name under club-cards/ is
--      writable. The insert policy asks it, and the update policy asks it IN
--      ADDITION to fn_ca_can_overwrite_club_card, so an object planted before
--      today cannot be overwritten again by the account that planted it.
--   2. commander_checkins is read by active staff of the room the row belongs
--      to. A check-in row names a room member, not an account
--      (commander_members has no account column), so there is no "own row".
--   3. fn_ca_realtime_table_viewer(topic) and
--      fn_ca_realtime_tournament_viewer(topic) restate, for a topic, the rule
--      the table and the tournament already carry (fn_ca_can_read_table_chat,
--      fn_ca_can_read_tournament_roster). Three realtime.messages policies let
--      a signed-in account that may read the table receive and send on
--      table:<id> and table-observers-<id>, receive on mystery-chest-<id>, and
--      let an account that may read the tournament receive on t-break-<id>.
--      Policies on realtime.messages govern PRIVATE channels only, so this
--      changes nothing for today's public channels: it is the step that has to
--      be installed before the browsers and the engine open those topics
--      private (see docs/changelog/2026-12-10-remaining-database-access-rules.md
--      for the order). The engine sends as service_role, which no policy binds.
--
-- CALLERS TRACED (Club Arena, World Hub, Commander, workers; 2026-12-09):
--   club-cards/: ClubsService.createClub (the creator, who is the owner),
--     ClubCardBackfill (HomePage sends it only for clubs the viewer owns),
--     ClubBannerService.uploadClubBannerImage (ClubBannerDisplaysPage saves
--     only for the owner). Nothing in the World Hub, Commander or the workers
--     writes club-assets. Reads are public URLs and are not touched.
--   commander_checkins: written by Commander API routes with the service role
--     (checkin/self, members/checkin, dealer/seat, dealer/player-scan-in). Two
--     World Hub player pages (hub/commander/check-in/[venueId],
--     hub/commander/leaderboard/[venueId]) subscribe to its changes only as a
--     "refetch now" signal; both also subscribe to another table and read
--     through API routes, so they keep working and stop being told about other
--     members' check-ins.
--   Realtime topics: TableWebSocket, RealTimeResultPanel, HorseTableGestures,
--     timeBankBroadcast, TournamentManagerBase (t-break), and
--     TournamentManagerEliminations (mystery-chest). None opens a private
--     channel yet.
--
-- WHY NOT THE WINDOW: storage.objects, commander_checkins and
-- realtime.messages are not tables play holds; 20261208170409, 20261208204131
-- and 20261209025630 changed policies on the same relations as ordinary
-- installs. One short lock each, 2 s lock_timeout, one attempt.
-- Nothing here writes a row. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Club art: the first write asks who is calling.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_can_write_club_art(p_object_name text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.clubs c
     WHERE (
             c.club_id::text = substring(p_object_name FROM '^club-cards/([0-9]{1,12})-card')
             OR c.id::text = substring(p_object_name FROM
                  '^club-cards/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-banner-')
           )
       AND (
             c.owner_id = auth.uid()
             OR EXISTS (
               SELECT 1 FROM public.club_members cm
                WHERE cm.club_id = c.id
                  AND cm.user_id = auth.uid()
                  AND cm.role IN ('owner', 'co_owner', 'admin')
                  AND COALESCE(cm.status, 'approved') IN ('active', 'approved')
             )
           )
  );
$function$;

COMMENT ON FUNCTION public.fn_ca_can_write_club_art(text) IS
  'True when the CALLER owns, co-owns or administers the club a club-assets object name points at: club-cards/<club number>-card... or club-cards/<club uuid>-banner-... Asked by the storage INSERT and UPDATE policies for club cards.';

REVOKE ALL ON FUNCTION public.fn_ca_can_write_club_art(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_can_write_club_art(text) TO authenticated, service_role;

DO $storage$
BEGIN
  -- A schema copy without the storage schema has no object to protect.
  IF to_regclass('storage.objects') IS NOT NULL THEN
    EXECUTE 'DROP POLICY IF EXISTS "club cards authenticated insert" ON storage.objects';
    EXECUTE $policy$
      CREATE POLICY "club cards authenticated insert"
        ON storage.objects
        FOR INSERT TO authenticated
        WITH CHECK (
          bucket_id = 'club-assets'
          AND name LIKE 'club-cards/%'
          AND public.fn_ca_can_write_club_art(name)
        )
    $policy$;
    EXECUTE 'DROP POLICY IF EXISTS "club cards owner update" ON storage.objects';
    EXECUTE $policy$
      CREATE POLICY "club cards owner update"
        ON storage.objects
        FOR UPDATE TO authenticated
        USING (
          bucket_id = 'club-assets'
          AND name LIKE 'club-cards/%'
          AND public.fn_ca_can_overwrite_club_card(name, owner)
          AND public.fn_ca_can_write_club_art(name)
        )
        WITH CHECK (
          bucket_id = 'club-assets'
          AND name LIKE 'club-cards/%'
          AND public.fn_ca_can_overwrite_club_card(name, owner)
          AND public.fn_ca_can_write_club_art(name)
        )
    $policy$;
  END IF;
END
$storage$;

-- ---------------------------------------------------------------------------
-- 2. Room check-ins are read by that room's active staff.
--    venue_id is bigint here and integer on commander_staff: the CASE keeps an
--    out-of-range value from raising inside a policy.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "authenticated read for realtime" ON public.commander_checkins;
DROP POLICY IF EXISTS commander_checkins_read_by_room_staff ON public.commander_checkins;
CREATE POLICY commander_checkins_read_by_room_staff
  ON public.commander_checkins
  FOR SELECT TO authenticated
  USING (
    public.fn_user_is_active_staff_at_venue(
      CASE WHEN venue_id BETWEEN 1 AND 2147483647 THEN venue_id::integer END
    )
  );

-- ---------------------------------------------------------------------------
-- 3. F5.8: who may join the per-table and per-tournament topics as PRIVATE
--    channels. CASE, not AND: a policy on realtime.messages is evaluated for
--    every private topic on the platform, and a cast that raised on somebody
--    else's topic would refuse that join.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_realtime_table_viewer(p_topic text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL
     AND COALESCE(
       public.fn_ca_can_read_table_chat(
         CASE
           WHEN p_topic ~ '^(table:|table-observers-|mystery-chest-)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           THEN right(p_topic, 36)::uuid
         END
       ),
       false
     );
$function$;

COMMENT ON FUNCTION public.fn_ca_realtime_table_viewer(text) IS
  'True when the signed-in CALLER may read the table named by a "table:<table>", "table-observers-<table>" or "mystery-chest-<table>" realtime topic, by the rule public.tables states (fn_ca_can_read_table_chat). Asked by the realtime.messages policies for those topics.';

REVOKE ALL ON FUNCTION public.fn_ca_realtime_table_viewer(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_realtime_table_viewer(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_realtime_tournament_viewer(p_topic text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL
     AND COALESCE(
       public.fn_ca_can_read_tournament_roster(
         CASE
           WHEN p_topic ~ '^t-break-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           THEN right(p_topic, 36)::uuid
         END
       ),
       false
     );
$function$;

COMMENT ON FUNCTION public.fn_ca_realtime_tournament_viewer(text) IS
  'True when the signed-in CALLER may read the tournament named by a "t-break-<tournament>" realtime topic, by the rule public.tournaments states (fn_ca_can_read_tournament_roster). Asked by the realtime.messages policy for that topic.';

REVOKE ALL ON FUNCTION public.fn_ca_realtime_tournament_viewer(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_realtime_tournament_viewer(text) TO authenticated, service_role;

DROP POLICY IF EXISTS "table viewers receive table topics" ON realtime.messages;
CREATE POLICY "table viewers receive table topics" ON realtime.messages
  FOR SELECT TO authenticated
  USING (extension IN ('broadcast', 'presence') AND topic = realtime.topic()
         AND public.fn_ca_realtime_table_viewer(realtime.topic()));

-- The chest topic is written by the engine alone: a browser never sends on it.
DROP POLICY IF EXISTS "table viewers send on table topics" ON realtime.messages;
CREATE POLICY "table viewers send on table topics" ON realtime.messages
  FOR INSERT TO authenticated
  WITH CHECK (extension IN ('broadcast', 'presence') AND topic = realtime.topic()
              AND left(COALESCE(realtime.topic(), ''), 14) <> 'mystery-chest-'
              AND public.fn_ca_realtime_table_viewer(realtime.topic()));

DROP POLICY IF EXISTS "tournament viewers receive tournament events" ON realtime.messages;
CREATE POLICY "tournament viewers receive tournament events" ON realtime.messages
  FOR SELECT TO authenticated
  USING (extension = 'broadcast' AND topic = realtime.topic()
         AND public.fn_ca_realtime_tournament_viewer(realtime.topic()));

-- ---------------------------------------------------------------------------
-- 4. The installed result is what this migration meant to install.
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  v_open text;
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    SELECT string_agg(policyname, ', ') INTO v_open
      FROM pg_policies
     WHERE schemaname = 'storage' AND tablename = 'objects'
       AND cmd IN ('INSERT', 'UPDATE', 'ALL')
       AND permissive = 'PERMISSIVE'
       AND NOT (roles = ARRAY['service_role']::name[])
       AND COALESCE(with_check, qual, '') ~ 'club-cards/'
       AND COALESCE(with_check, '') !~ 'fn_ca_can_write_club_art';
    IF v_open IS NOT NULL THEN
      RAISE EXCEPTION 'CLUB_ART_POSTCONDITION: a club-cards write policy does not ask who is calling: %', v_open;
    END IF;
  END IF;
  SELECT string_agg(policyname, ', ') INTO v_open
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'commander_checkins'
     AND permissive = 'PERMISSIVE'
     AND NOT (roles = ARRAY['service_role']::name[])
     AND COALESCE(qual, with_check, 'true') !~ 'fn_user_is_active_staff_at_venue';
  IF v_open IS NOT NULL THEN
    RAISE EXCEPTION 'CHECKINS_POSTCONDITION: a check-in policy does not ask for room staff: %', v_open;
  END IF;
  IF has_function_privilege('anon', 'public.fn_ca_can_write_club_art(text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_ca_realtime_table_viewer(text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_ca_realtime_tournament_viewer(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: anon can execute a helper written for signed-in callers';
  END IF;
  -- A topic that is not one of ours answers false and never raises.
  IF public.fn_ca_realtime_table_viewer('club:not-a-uuid')
     OR public.fn_ca_realtime_table_viewer(NULL)
     OR public.fn_ca_realtime_tournament_viewer('t-break-not-a-uuid') THEN
    RAISE EXCEPTION 'REALTIME_POSTCONDITION: a topic helper admitted a topic it does not own';
  END IF;
END
$post$;

COMMIT;
