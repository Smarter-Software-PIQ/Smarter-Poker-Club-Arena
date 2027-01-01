-- 20270101163320_messenger_chips_name_the_clubs_a_sender_may_use.sql
--
-- SEND CHIPS AND CLAIM BACK INSIDE A MESSENGER CHAT, IN EVERY CLUB
--
-- The two buttons were drawn for KINGS CLUB alone: the app held its id. The money
-- doors never did. fn_club_bank_send, fn_agent_wallet_send and the others take any
-- club and decide for themselves who may move what. What was missing is the answer to
-- one question: in which clubs may I move chips to the person in this chat?
--
-- fn_messenger_chip_clubs answers it for the caller and one other person, with the
-- cashier's own checks: fn_club_bank_role, fn_club_cashier_can_transact (an agent
-- reaches his own players only) and fn_cashier_member_is_active. Chip clubs that are
-- open only. A player, a stranger and a suspended member get an empty list.
--
-- It is a read. No row is changed, no chip moves, and no money door is touched: each
-- one still checks everything again when the chips move.
--
-- @live-proof: to_regprocedure('public.fn_messenger_chip_clubs(uuid)') IS NOT NULL AND has_function_privilege('authenticated','public.fn_messenger_chip_clubs(uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_messenger_chip_clubs(uuid)','EXECUTE')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_messenger_chip_clubs(p_peer uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_me uuid := auth.uid();
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'Not Authenticated' USING ERRCODE = '42501';
  END IF;
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF p_peer IS NULL OR p_peer = v_me THEN
    RETURN '[]'::jsonb;
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'club_id', x.id, 'code', x.club_id, 'slug', x.slug, 'name', x.name, 'role', x.role)
             ORDER BY x.name, x.id), '[]'::jsonb)
      FROM (
        SELECT c.id, c.club_id, c.slug, c.name, public.fn_club_bank_role(c.id, v_me) AS role
          FROM public.club_members m
          JOIN public.clubs c ON c.id = m.club_id
         WHERE m.user_id = p_peer
           AND m.is_active IS NOT FALSE
           AND coalesce(m.membership_lifecycle_status, 'active') = 'active'
           AND c.lifecycle_status IS DISTINCT FROM 'retired'
           AND c.asset = 'chips'
           AND c.is_platform IS NOT TRUE
           AND public.fn_cashier_member_is_active(c.id, p_peer)
           AND public.fn_club_cashier_can_transact(c.id, v_me, p_peer)
      ) x
  );
END
$function$;

REVOKE ALL ON FUNCTION public.fn_messenger_chip_clubs(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_messenger_chip_clubs(uuid) TO authenticated, service_role;

-- @probe-for: public.fn_messenger_chip_clubs
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'service_role')::text, true);
  IF public.fn_messenger_chip_clubs(gen_random_uuid()) IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'a stranger was offered a club';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
