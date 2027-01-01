-- 20270101123837_agents_read_no_flagged_hand_of_the_club.sql
--
-- WHOEVER MAY WORK THE FLAGGED HAND QUEUE MAY READ IT, AND NOBODY ELSE
--
-- On October 20 (20261020210238) agents and super agents were held to their own
-- players, and fn_ca_is_club_staff, which guards the flagged hand queue, became
-- owner, co-owner and admin. The read policy on the table kept the older list, so
-- an agent refused by the queue could still read every flag and note of the club
-- from the table. It now names the same three roles. A player still reads his own.
--
-- No row is changed and no chip moves.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ca_hand_flags' AND policyname = 'ca_hand_flags_select_staff' AND qual NOT LIKE '%agent%' AND qual LIKE '%co_owner%')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

ALTER POLICY ca_hand_flags_select_staff ON public.ca_hand_flags
  USING (
    EXISTS (
      SELECT 1
        FROM public.club_members m
       WHERE m.club_id = ca_hand_flags.club_id
         AND m.user_id = (SELECT auth.uid())
         AND COALESCE(m.is_active, true)
         AND COALESCE(m.status, 'active') IN ('active', 'approved')
         AND m.role IN ('owner', 'co_owner', 'admin')
    )
    OR EXISTS (
      SELECT 1 FROM public.clubs c
       WHERE c.id = ca_hand_flags.club_id AND c.owner_id = (SELECT auth.uid())
    )
  );

COMMIT;
