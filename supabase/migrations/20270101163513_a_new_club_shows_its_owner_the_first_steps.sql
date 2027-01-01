-- 20270101163513_a_new_club_shows_its_owner_the_first_steps.sql
--
-- THE FIRST STEPS OF A NEW CLUB, READ FROM WHAT HAPPENED (owner order, January 1, 2027).
--
-- The owner of a new club is shown three steps until all three are done: Invite Players,
-- Send Chips, Start The First Game. This is the one read behind them. It writes nothing.
--
-- WHO IT ANSWERS: the owner, and a co-owner whose membership is in force. Anybody else,
-- a union, the platform arena, a closed club, and a club older than the opening marker
-- (KINGS CLUB and every club made before September 2026) get NULL, and the page shows
-- nothing. It is the same for a standalone club and a club inside a union.
--
-- WHAT COUNTS
--   chipsSent   a Cashier send in this club's history, to somebody other than the owner
--               and other than the sender.
--   invited     somebody besides the owner is an active member, or chips were sent to
--               somebody (they had to be in the club). The owner of the union this club
--               belongs to is made a member by the union rule, so that one is not counted.
--   gamePlayed  a hand dealt at one of this club's tables, or a hand or a started event
--               played by this club's members at the union's tables.
-- A send and a played game are never taken out of the history, and a send settles the
-- first step too. So once all three are true they stay true, whoever leaves afterwards.
--
-- @live-proof: to_regprocedure('public.fn_club_first_steps(uuid)') IS NOT NULL
-- @live-proof: NOT has_function_privilege('anon', 'public.fn_club_first_steps(uuid)', 'EXECUTE')
-- @live-proof: has_function_privilege('authenticated', 'public.fn_club_first_steps(uuid)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION public.fn_club_first_steps(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_club public.clubs%ROWTYPE;
  v_sent boolean;
  v_invited boolean;
  v_played boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO v_club FROM public.clubs c
   WHERE c.id = p_club_id
     AND c.lifecycle_status = 'active'
     AND c.opening_checklist_started_at IS NOT NULL
     AND NOT COALESCE(c.is_union, false)
     AND NOT COALESCE(c.is_platform, false)
     AND (c.owner_id = v_uid OR EXISTS (
       SELECT 1 FROM public.club_members m
        WHERE m.club_id = c.id AND m.user_id = v_uid
          AND m.role = 'co_owner' AND m.status IN ('active', 'approved')));
  IF NOT FOUND THEN RETURN NULL; END IF;

  v_sent := EXISTS (
    SELECT 1 FROM public.chip_transactions t
     WHERE t.club_id = v_club.id
       AND t.transaction_type IN ('club_bank_send', 'agent_wallet_send', 'promo_wallet_send', 'club_promo_send')
       AND t.to_user_id <> v_club.owner_id
       AND t.to_user_id IS DISTINCT FROM t.from_user_id);

  v_invited := v_sent OR EXISTS (
    SELECT 1 FROM public.club_members m
     WHERE m.club_id = v_club.id
       AND m.user_id <> v_club.owner_id
       AND m.status IN ('active', 'approved')
       AND NOT EXISTS (
         SELECT 1 FROM public.unions u
          WHERE u.owner_id = m.user_id
            AND (u.id = v_club.union_id
              OR u.id IN (SELECT uc.union_id FROM public.union_clubs uc WHERE uc.club_id = v_club.id))));

  v_played := EXISTS (
      SELECT 1 FROM public.player_stats p
       WHERE p.club_id = v_club.id AND p.hands_played > 0)
    OR EXISTS (
      SELECT 1 FROM public.rake_attributions r WHERE r.club_id = v_club.id)
    OR EXISTS (
      SELECT 1 FROM public.tournament_players p
        JOIN public.tournaments t ON t.id = p.tournament_id
       WHERE p.club_id = v_club.id
         AND t.started_at IS NOT NULL
         AND upper(t.status::text) IN ('RUNNING', 'BREAK', 'COMPLETING', 'COMPLETED'));

  RETURN jsonb_build_object(
    'clubId', v_club.id, 'invited', v_invited, 'chipsSent', v_sent, 'gamePlayed', v_played);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_club_first_steps(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_first_steps(uuid) TO authenticated, service_role;

-- @probe-for: public.fn_club_first_steps
DO $probe$
DECLARE
  v_club uuid;
  v_sub text := gen_random_uuid()::text;
  v_answer jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_sub, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_sub, true);
  SELECT c.id, c.owner_id::text INTO v_club, v_sub FROM public.clubs c
   WHERE c.lifecycle_status = 'active' AND c.opening_checklist_started_at IS NOT NULL
     AND NOT COALESCE(c.is_union, false) AND NOT COALESCE(c.is_platform, false)
   ORDER BY c.created_at DESC LIMIT 1;
  v_answer := public.fn_club_first_steps(COALESCE(v_club, gen_random_uuid()));
  IF v_answer IS NOT NULL THEN
    RAISE EXCEPTION 'somebody outside the club was answered %', v_answer;
  END IF;
  v_sub := COALESCE(v_sub, gen_random_uuid()::text);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_sub, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_sub, true);
  v_answer := public.fn_club_first_steps(COALESCE(v_club, gen_random_uuid()));
  -- A copy of production without rows has no club to ask as its owner.
  IF v_club IS NOT NULL AND (
       v_answer ->> 'clubId' IS DISTINCT FROM v_club::text
       OR jsonb_typeof(v_answer -> 'invited') IS DISTINCT FROM 'boolean'
       OR jsonb_typeof(v_answer -> 'chipsSent') IS DISTINCT FROM 'boolean'
       OR jsonb_typeof(v_answer -> 'gamePlayed') IS DISTINCT FROM 'boolean') THEN
    RAISE EXCEPTION 'the owner was answered %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
