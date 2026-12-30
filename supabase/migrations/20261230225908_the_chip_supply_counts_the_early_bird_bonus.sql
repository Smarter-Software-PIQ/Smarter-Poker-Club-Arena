-- 20261230225908_the_chip_supply_counts_the_early_bird_bonus.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE CHIP SUPPLY COUNTS THE EARLY BIRD BONUS (2026-12-30)
--
-- QUICKSHOP POKER 2027 (165a5cd9, POW poker) got its third entrant at 4:05 PM
-- Chicago on 2026-12-30 and the engine claimed its launch four seconds later.
-- It never dealt. The event pays a 100 chip Early Bird bonus to anyone who
-- registers before the start. Two players had it and were seated with 7,600.
-- The third seat (7,500, registered after the start) was refused on every try,
-- about every 8 seconds, 400 times by 4:58 PM:
--
--   TOURNAMENT_FELT_WOULD_EXCEED_SUPPLY: ... leaving 22700.00 on the felt
--   against 22500 ever bought in
--
-- Every registration door writes the bonus into tournament_players.chips when
-- now() < start_time, and fn_ca_assign_tournament_player_seat_locked seats
-- starting_chips + that bonus. fn_ca_tournament_chip_supply (2026-09-11/12)
-- never counted it, so the guard added on 2026-09-12 refuses the last seat of
-- any Early Bird event, by construction. The last Early Bird events before
-- this one ran in August, before the guard, so nobody met it until POW did.
--
-- The supply now adds early_bird_chips for each entrant registered before
-- start_time, on an event with the bonus switched on: the same condition, on
-- the same clock, as the doors that grant it (registered_at defaults to the
-- registering transaction's now()). The guard, the chip grant assertion and
-- the conservation check all read this one function. An event without the
-- bonus reads exactly what it read before. No stack, wallet or row is written.
--
-- Regression: tests/unit/theChipSupplyCountsTheEarlyBirdBonus.pg.test.ts on
-- real PostgreSQL, the installed preimage failing and the postimage passing.
--
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_tournament_chip_supply(uuid)'::regprocedure)) = '7f670c7f9735ce8adf97957de3fccf1f'

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $early_bird$
DECLARE
  c_sig constant regprocedure := 'public.fn_ca_tournament_chip_supply(uuid)'::regprocedure;
  c_old1 constant text := $o1$       + COALESCE(a.chips,0)
    FROM public.tournaments t$o1$;
  c_new1 constant text := $n1$       + COALESCE(r.early_birds,0)
         *CASE WHEN COALESCE(t.early_bird_enabled,false)
               THEN GREATEST(COALESCE(t.early_bird_chips,0),0) ELSE 0 END
       + COALESCE(a.chips,0)
    FROM public.tournaments t$n1$;
  c_old2 constant text := $o2$             count(*) FILTER (WHERE tp.add_on) AS addons
$o2$;
  c_new2 constant text := $n2$             count(*) FILTER (WHERE tp.add_on) AS addons,
             -- The bonus every registration door grants before the start:
             -- the same test, on the same clock (registered_at = its now()).
             count(*) FILTER (WHERE tp.registered_at<t.start_time) AS early_birds
$n2$;
  v_def text := pg_get_functiondef(c_sig);
  v_before record;
BEGIN
  IF md5(v_def) <> 'eedae6a3bf094c1672a3bc023e0cea44' THEN
    RAISE EXCEPTION 'fn_ca_tournament_chip_supply is not the pinned text (md5 %)', md5(v_def);
  END IF;
  SELECT p.proacl::text AS acl, p.proowner, p.prosecdef, p.proconfig
    INTO v_before FROM pg_proc p WHERE p.oid = c_sig;

  EXECUTE replace(replace(v_def, c_old1, c_new1), c_old2, c_new2);

  IF md5(pg_get_functiondef(c_sig)) <> '7f670c7f9735ce8adf97957de3fccf1f' THEN
    RAISE EXCEPTION 'fn_ca_tournament_chip_supply does not read back as the postimage (md5 %)',
      md5(pg_get_functiondef(c_sig));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = c_sig
                    AND p.proacl::text IS NOT DISTINCT FROM v_before.acl
                    AND p.proowner = v_before.proowner
                    AND p.prosecdef = v_before.prosecdef
                    AND p.proconfig IS NOT DISTINCT FROM v_before.proconfig) THEN
    RAISE EXCEPTION 'fn_ca_tournament_chip_supply owner, security, settings or grants moved';
  END IF;
END $early_bird$;

COMMIT;
