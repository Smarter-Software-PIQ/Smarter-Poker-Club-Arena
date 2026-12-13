-- 20261212001820_a_club_bank_check_never_answers_unknown_so_a_non_member_is_r.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @replaces-md5: public.fn_can_use_club_bank(uuid)=df7501979b239698403f40d970feeb43
-- @live-proof: position('coalesce(' IN pg_get_functiondef('public.fn_can_use_club_bank(uuid)'::regprocedure)) > 0
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Security attack-copy scan, 2026-12-11. fn_can_use_club_bank(p_club_id) is
--   auth.uid() IS NOT NULL AND fn_club_bank_role(p_club_id) IN ('owner','co_owner','admin')
-- and fn_club_bank_role answers NULL for anyone who is neither the club's owner
-- nor an active member. NULL IN (...) is NULL, so for a signed-in stranger the
-- check answered NULL, not false. Its callers test it as
--   IF NOT public.fn_can_use_club_bank(p_club_id) THEN <refuse>
-- and IF NOT NULL does not take the branch, so the stranger was let through:
--   fn_club_bank_ledger     returned any club's bank ledger (every transfer,
--                           player names and ids, amounts, notes, totals);
--   fn_promo_wallet_ledger  returned any club's promo wallet ledger;
--   fn_club_money_panel     kept the BBJ backup and promo-in-pool figures it
--                           strips for non-staff.
-- Shown on a local copy of production's schema: an account with no role in
-- club B read club B's ledger with authorized=true. A plain member was refused
-- correctly (their role is 'player', so the IN is false), which is why it
-- looked right in every member test.
--
-- The fix is at the predicate: it answers false, never unknown. Same name,
-- signature, owner, grants, volatility and search_path; every caller (and
-- fn_actor_can_manage_club_treasury, which already wrapped it in COALESCE)
-- keeps working, and owners, co-owners and admins are unchanged.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_can_use_club_bank(p_club_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select coalesce(
    auth.uid() is not null
      and public.fn_club_bank_role(p_club_id) in ('owner', 'co_owner', 'admin'),
    false);
$function$;

REVOKE ALL ON FUNCTION public.fn_can_use_club_bank(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_can_use_club_bank(uuid) TO authenticated, service_role;

-- Probe: a caller with no role in a club is answered false, not unknown.
DO $probe$
DECLARE v boolean;
BEGIN
  PERFORM set_config('request.jwt.claims',
    '{"role":"authenticated","sub":"00000000-0000-4000-8000-00000000dead"}', true);
  v := public.fn_can_use_club_bank('00000000-0000-4000-8000-00000000beef');
  PERFORM set_config('request.jwt.claims', '', true);
  IF v IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'fn_can_use_club_bank answered % for a stranger, expected false', v;
  END IF;
END
$probe$;

COMMIT;
