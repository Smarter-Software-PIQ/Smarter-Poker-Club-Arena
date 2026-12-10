-- @install-window: daily-maintenance
-- @locks: public.tournament_players, public.tournament_bounties, public.tournament_deal_votes, public.tournament_final_table_events
-- @live-proof: NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('tournament_bounties', 'tournament_deal_votes', 'tournament_final_table_events') AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND qual = 'true' AND NOT (roles = ARRAY['service_role']::name[])) AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'tournament_players' AND permissive = 'RESTRICTIVE' AND qual ~ 'fn_ca_player_account_is_closed') = 2 AND NOT has_table_privilege('anon', 'public.ca_closed_player_labels', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.ca_closed_player_labels', 'SELECT')
--
-- 20261210053038_tournament_children_and_closed_labels_follow_their_tournamen.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- THE OTHER TOURNAMENT CHILDREN FOLLOW THEIR TOURNAMENT, AND THE CLOSED-PERSON
-- LIST IS ASKED, NOT READ (2026-12-10). Continuation of security review F5.2
-- ("the other tournament child tables", left by 20261208170417) and of the
-- database linter's security_definer_view finding on ca_closed_player_labels.
-- Policies, grants and the view read from production's catalog on 2026-12-09.
--
-- WHAT WAS WRONG:
--   1. Three child tables of public.tournaments were still read by a rule that
--      ignores the tournament they belong to:
--        tournament_bounties            "tournament_bounties_public_read"
--                                       USING (true), every role, the public
--                                       key included: who knocked out whom, and
--                                       for how much, in every club's events.
--        tournament_deal_votes          "tdv_read" USING (true) for every
--                                       signed-in account, and the table is in
--                                       the Realtime publication: who voted for
--                                       a deal in any tournament, streamed.
--        tournament_final_table_events  "tournament_final_table_events_read"
--                                       USING (true) for anon and signed-in,
--                                       also published: when a private club's
--                                       event reached its final table.
--      public.tournaments is scoped (20261208170417 states the rule once in
--      fn_ca_can_read_tournament_roster). These three ignored it.
--   2. ca_closed_player_labels is an owner-rights view that anon and
--      authenticated could SELECT, because the two restrictive policies on
--      tournament_players ask it as the reader. It lists the account id and
--      label of every closed person a tournament result names. Since
--      2026-12-08 a roster is read only by callers who may read its
--      tournament, so the view had become the one place that still listed
--      closed people from tournaments the reader cannot open.
--
-- WHAT THIS CHANGES:
--   1. Each of the three tables is read by the people it names, or by a caller
--      who may read its tournament (fn_ca_can_read_tournament_roster, unchanged).
--      anon loses its grants on tournament_deal_votes: no policy admits it.
--   2. fn_ca_player_account_is_closed(account) answers one bit, as the view's
--      owner, from the view itself, so the definition of "closed person" stays
--      in one place (tests/a-closed-persons-tournament-name-is-not-public).
--      The two restrictive policies ask the function instead of selecting the
--      view, and anon and authenticated lose SELECT on the view. The public
--      roster view tournament_players_public reads it with its owner's rights
--      and is not touched. A caller can still learn, for an account id it
--      already holds, whether that account is a closed person a result names:
--      that is the bit the policy has to decide and the bit
--      tournament_players_public shows (a label in place of a name). Nobody can
--      list them any more.
--
-- CALLERS TRACED (Club Arena, World Hub, Commander, workers; 2026-12-09):
--   tournament_bounties: RewardsTab and TournamentService.getBountyHistory
--     (signed in, a tournament the caller has open); the engine and the
--     tournament-bounty-detect worker (service role).
--   tournament_deal_votes: TournamentDealService (signed in, at the table, reads
--     the voter ids of its own tournament); the engine (service role, and its
--     Realtime listener).
--   tournament_final_table_events: one Realtime listener in TablePage (signed
--     in, at that tournament's table).
--   ca_closed_player_labels: no code in any repository reads it. In the
--     database: the two policies below and tournament_players_public.
--
-- COST: the restrictive policies already probed the view once per roster row
-- (20261110152707 measured 2.5 ms for 193 rows); the probe is the same, now
-- inside one SQL function call per row.
--
-- WHY THE WINDOW: CREATE/DROP POLICY takes ACCESS EXCLUSIVE on
-- tournament_players, which live tournaments hold continuously, and on three
-- tables the engine writes during play. CLAUDE.md section 2 rule 10.
-- Nothing here writes a row. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- 1. The closed-person question, asked for one account.
CREATE OR REPLACE FUNCTION public.fn_ca_player_account_is_closed(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.ca_closed_player_labels closed WHERE closed.id = p_user_id
  );
$function$;

COMMENT ON FUNCTION public.fn_ca_player_account_is_closed(uuid) IS
  'True when this account id is a closed person a tournament result names (public.ca_closed_player_labels, the one definition). One bit about an id the caller already holds; asked by the two restrictive read policies on tournament_players, which are evaluated as the reader, anon included.';

-- anon is revoked and granted back on purpose: the anon policy on
-- tournament_players calls this as a signed-out reader.
REVOKE ALL ON FUNCTION public.fn_ca_player_account_is_closed(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_player_account_is_closed(uuid) TO anon, authenticated, service_role;

-- 2. tournament_players: the same two restrictive rules, asking the function.
DROP POLICY IF EXISTS a_closed_persons_rows_are_read_through_the_public_view ON public.tournament_players;
CREATE POLICY a_closed_persons_rows_are_read_through_the_public_view
  ON public.tournament_players
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    (SELECT public.fn_is_platform_admin())
    OR NOT public.fn_ca_player_account_is_closed(user_id)
  );

DROP POLICY IF EXISTS a_closed_persons_rows_are_read_through_the_public_view_anon ON public.tournament_players;
CREATE POLICY a_closed_persons_rows_are_read_through_the_public_view_anon
  ON public.tournament_players
  AS RESTRICTIVE
  FOR SELECT
  TO anon
  USING (NOT public.fn_ca_player_account_is_closed(user_id));

-- Nobody but the owner and the server reads the list itself.
REVOKE ALL ON public.ca_closed_player_labels FROM PUBLIC, anon, authenticated;

-- 3. The three children follow their tournament.
DROP POLICY IF EXISTS tournament_bounties_public_read ON public.tournament_bounties;
DROP POLICY IF EXISTS tournament_bounties_read_follows_the_tournament ON public.tournament_bounties;
CREATE POLICY tournament_bounties_read_follows_the_tournament
  ON public.tournament_bounties
  FOR SELECT TO public
  USING (
    eliminated_player_id = (SELECT auth.uid())
    OR collector_player_id = (SELECT auth.uid())
    OR public.fn_ca_can_read_tournament_roster(tournament_id)
  );

DROP POLICY IF EXISTS tdv_read ON public.tournament_deal_votes;
DROP POLICY IF EXISTS tdv_read_follows_the_tournament ON public.tournament_deal_votes;
CREATE POLICY tdv_read_follows_the_tournament
  ON public.tournament_deal_votes
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR public.fn_ca_can_read_tournament_roster(tournament_id)
  );

REVOKE ALL ON public.tournament_deal_votes FROM anon;

DROP POLICY IF EXISTS tournament_final_table_events_read ON public.tournament_final_table_events;
DROP POLICY IF EXISTS tournament_final_table_events_read_follows_the_tournament ON public.tournament_final_table_events;
CREATE POLICY tournament_final_table_events_read_follows_the_tournament
  ON public.tournament_final_table_events
  FOR SELECT TO anon, authenticated
  USING (public.fn_ca_can_read_tournament_roster(tournament_id));

-- 4. The installed result is what this migration meant to install.
DO $post$
DECLARE
  v_open text;
BEGIN
  SELECT string_agg(tablename || '/' || policyname, ', ') INTO v_open
    FROM pg_policies
   WHERE schemaname = 'public'
     AND tablename IN ('tournament_bounties', 'tournament_deal_votes', 'tournament_final_table_events')
     AND cmd IN ('SELECT', 'ALL')
     AND permissive = 'PERMISSIVE'
     AND NOT (roles = ARRAY['service_role']::name[])
     AND COALESCE(qual, 'true') !~ 'fn_ca_can_read_tournament_roster';
  IF v_open IS NOT NULL THEN
    RAISE EXCEPTION 'TOURNAMENT_CHILDREN_POSTCONDITION: a read policy does not follow its tournament: %', v_open;
  END IF;
  SELECT string_agg(policyname, ', ') INTO v_open
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'tournament_players'
     AND qual ~ 'ca_closed_player_labels';
  IF v_open IS NOT NULL THEN
    RAISE EXCEPTION 'CLOSED_LABELS_POSTCONDITION: a policy still selects the closed-person list as the reader: %', v_open;
  END IF;
  IF (SELECT count(*) FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'tournament_players'
         AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT'
         AND qual ~ 'fn_ca_player_account_is_closed') <> 2 THEN
    RAISE EXCEPTION 'CLOSED_LABELS_POSTCONDITION: the two restrictive closed-person policies are not both installed';
  END IF;
  IF has_table_privilege('anon', 'public.ca_closed_player_labels', 'SELECT')
     OR has_table_privilege('authenticated', 'public.ca_closed_player_labels', 'SELECT') THEN
    RAISE EXCEPTION 'CLOSED_LABELS_POSTCONDITION: a browser role can still select the closed-person list';
  END IF;
  IF NOT has_function_privilege('anon', 'public.fn_ca_player_account_is_closed(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'CLOSED_LABELS_POSTCONDITION: the anon policy names a function anon cannot call';
  END IF;
END
$post$;

COMMIT;
