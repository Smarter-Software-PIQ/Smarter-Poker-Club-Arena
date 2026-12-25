-- @live-proof: md5(pg_get_functiondef('public.fn_spin_tier_availability()'::regprocedure)) = '14e66ca76ab442d0cd0fe08dd8817150' AND md5(pg_get_functiondef('public.fn_spin_reserve_owner(uuid)'::regprocedure)) = '6c28a9dbb936d147b30ca543c573d5eb' AND NOT has_table_privilege('anon', 'public.spin_bonus_pools', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.spin_bonus_pools', 'SELECT') AND NOT has_table_privilege('anon', 'public.union_announcements', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.daily_spins', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.table_activity', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.flash_pool_players', 'SELECT') AND NOT has_function_privilege('authenticated', 'public.fn_check_anti_farming_gift_cap(uuid,uuid,integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_player_rakeback_rate(uuid,uuid,numeric)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.get_unique_players_24h(uuid)', 'EXECUTE') AND has_table_privilege('authenticated', 'public.v_spin_tier_availability', 'SELECT')
--
-- 20261210154224_money_and_private_rows_leave_the_browser_roles.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- MONEY AND PRIVATE ROWS LEAVE THE BROWSER ROLES (2026-12-10).
-- Continuation of the 2026-12-08/10 security review (lane CA-E, the findings
-- the earlier lanes left). Every grant, policy, view and function body named
-- here was read from production's catalog on 2026-12-10 (pg_class.relacl,
-- pg_policies, pg_views, pg_proc; no user rows).
--
-- WHAT WAS WRONG:
--   1. public.spin_bonus_pools holds every Spin owner's live reserve: balance,
--      seed, deposits, draws, the wallet it was seeded from and who activated
--      it. It carried the policy "Anon read access" USING (true) for PUBLIC,
--      and anon and authenticated held SELECT, so the public API key alone
--      could list every club's and union's pool balance. Club Arena's own
--      source (src/hooks/useSpinsWallet.ts) records the intended rule: "a
--      money table ... no client-readable policy, deliberately"; the only
--      sanctioned reads are fn_spin_owner_state (checked) and the server.
--      The open policy was load-bearing for one thing: the security_invoker
--      view v_spin_tier_availability (one boolean per club for the lobby's
--      100x badge) read the table as the caller.
--   2. Four tables holding account ids were readable by every caller through
--      a USING (true) policy, with no reader anywhere (Club Arena, the engine,
--      the World Hub and Commander, read-only search on 2026-12-10):
--        union_announcements  PUBLIC (anon too): union and club staff
--                             messages and their authors. Retired as a feed
--                             on 2026-07-21 (UnionDashboardPage); the World
--                             Hub floor admin reads it with the service role.
--        daily_spins          anon and authenticated: each account's rewards.
--        table_activity       authenticated: who cashed out how much where.
--        flash_pool_players   authenticated: who sat in which fast-fold pool
--                             with what buy-in.
--   3. Three SECURITY DEFINER functions answered about an account or club the
--      caller names, executable by authenticated, with no caller check:
--        fn_check_anti_farming_gift_cap(sender, recipient, amount)
--          another account's 24-hour diamond sending totals, its farming flag
--          and whether a broadcaster banned it;
--        fn_player_rakeback_rate(account, club, volume)
--          another player's private rakeback deal;
--        get_unique_players_24h(club)
--          any club's 24-hour player count from its chip ledger. Its two
--          siblings on the same World Hub page (sum_chip_transactions,
--          get_daily_chip_summary) are already service_role only.
--      Their callers are SECURITY DEFINER functions (send_stream_gift,
--      send_wallet_diamond_transfer, fn_member_rakeback_terms,
--      fn_club_set_member_role, ca_club_members_page, fn_ca_hierarchy_payables,
--      fn_close_settlement_period), two invoker trigger functions on
--      club_members and diamond_transactions (neither table is writable by a
--      browser role, so they fire as the service role or a definer owner),
--      and the World Hub route pages/api/club-arena/club-analytics.js with
--      the service role. No browser, engine or Commander code calls them.
--
-- THE FIX:
--   1. fn_spin_tier_availability() answers the view's one question as its
--      owner: (club_id, can_draw_100x), the same rows the view returned to a
--      signed-in caller (the clubs policy is USING (true), so the owner sees
--      the same clubs). It answers only a caller with an account (auth.uid()
--      present): it is the signed-in lobby's badge, and no caller without one
--      could read the view before either.
--      v_spin_tier_availability keeps its two columns and security_invoker
--      and now selects from the function. Browser roles lose every privilege
--      on spin_bonus_pools; the open policy is dropped by 20261210154229 in
--      the daily window (the table is written by every Spin settlement, and a
--      DROP POLICY takes ACCESS EXCLUSIVE). Without a grant that policy admits
--      nobody in the meantime.
--   2. The four tables lose their browser grants and their open policies
--      (all four are cold: no writer runs during play).
--   3. The three functions keep EXECUTE for service_role only.
--
-- WHAT A USER OR ROOM WILL NOTICE: nothing for a signed-in player; the lobby
-- 100x badge reads the same boolean. anon loses its SELECT on the view, which
-- changes nothing: anon never held EXECUTE on fn_spin_reserve_owner, so the
-- invoker view already refused it (42501) before this file.
-- Nothing here writes a row. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- The objects are the ones read on 2026-12-10. The view is either the
-- production definition read that day (md5 of pg_get_viewdef, pretty) or the
-- one this file installs (second install).
DO $preimage$
DECLARE
  v_view text;
  v_sig text;
BEGIN
  IF to_regclass('public.v_spin_tier_availability') IS NULL THEN
    RAISE EXCEPTION 'MONEY_ROWS_PRECONDITION: public.v_spin_tier_availability is not installed';
  END IF;
  v_view := pg_get_viewdef('public.v_spin_tier_availability'::regclass, true);
  IF md5(v_view) <> 'de10d909a6ba3402ffbd7628b1d48b30'
     AND v_view !~ 'fn_spin_tier_availability\(\)' THEN
    RAISE EXCEPTION 'MONEY_ROWS_PRECONDITION: v_spin_tier_availability is not the definition read on 2026-12-10 (md5 %)', md5(v_view);
  END IF;
  IF md5(pg_get_functiondef('public.fn_spin_reserve_owner(uuid)'::regprocedure)) <> '6c28a9dbb936d147b30ca543c573d5eb' THEN
    RAISE EXCEPTION 'MONEY_ROWS_PRECONDITION: fn_spin_reserve_owner changed since it was read';
  END IF;
  FOREACH v_sig IN ARRAY ARRAY[
    'public.fn_check_anti_farming_gift_cap(uuid,uuid,integer)',
    'public.fn_player_rakeback_rate(uuid,uuid,numeric)',
    'public.get_unique_players_24h(uuid)'
  ] LOOP
    IF to_regprocedure(v_sig) IS NULL THEN
      RAISE EXCEPTION 'MONEY_ROWS_PRECONDITION: % is not installed under the signature it was read with', v_sig;
    END IF;
  END LOOP;
  IF to_regclass('public.spin_bonus_pools') IS NULL OR to_regclass('public.union_announcements') IS NULL
     OR to_regclass('public.daily_spins') IS NULL OR to_regclass('public.table_activity') IS NULL
     OR to_regclass('public.flash_pool_players') IS NULL THEN
    RAISE EXCEPTION 'MONEY_ROWS_PRECONDITION: a table this migration closes is not installed';
  END IF;
END
$preimage$;

-- 1. The lobby's one boolean per club, answered by the owner.
CREATE OR REPLACE FUNCTION public.fn_spin_tier_availability()
 RETURNS TABLE(club_id uuid, can_draw_100x boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT c.id AS club_id,
         p.balance >= (p.highest_stake * 100::numeric * 1.5) AS can_draw_100x
    FROM public.clubs c
    JOIN public.spin_bonus_pools p ON p.club_id = public.fn_spin_reserve_owner(c.id)
   WHERE (SELECT auth.uid()) IS NOT NULL;
$function$;

REVOKE ALL ON FUNCTION public.fn_spin_tier_availability() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_spin_tier_availability() TO authenticated, service_role;

CREATE OR REPLACE VIEW public.v_spin_tier_availability
  WITH (security_invoker = true) AS
  SELECT a.club_id, a.can_draw_100x
    FROM public.fn_spin_tier_availability() a;

REVOKE ALL ON public.v_spin_tier_availability FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.v_spin_tier_availability TO authenticated, service_role;

REVOKE ALL ON public.spin_bonus_pools FROM PUBLIC, anon, authenticated;

-- 2. Four cold tables with account ids and no browser reader.
REVOKE ALL ON public.union_announcements FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.daily_spins FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.table_activity FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.flash_pool_players FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS union_announcements_select ON public.union_announcements;
DROP POLICY IF EXISTS daily_spins_public_select ON public.daily_spins;
DROP POLICY IF EXISTS allow_read_table_activity ON public.table_activity;
DROP POLICY IF EXISTS flash_pool_players_read ON public.flash_pool_players;

-- 3. Three definer functions keep the server only. PUBLIC is named with anon
-- (tests/a-revoke-from-anon-must-name-public).
REVOKE ALL ON FUNCTION public.fn_check_anti_farming_gift_cap(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_player_rakeback_rate(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_unique_players_24h(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_check_anti_farming_gift_cap(uuid, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_player_rakeback_rate(uuid, uuid, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_unique_players_24h(uuid) TO service_role;

-- The installed result is what this migration meant to install.
DO $post$
DECLARE
  v_open text;
BEGIN
  SELECT string_agg(t.rel || ' -> ' || r.rolname, ', ') INTO v_open
    FROM unnest(ARRAY['public.spin_bonus_pools', 'public.union_announcements', 'public.daily_spins',
                      'public.table_activity', 'public.flash_pool_players']) AS t(rel)
   CROSS JOIN (SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')) r
   WHERE has_table_privilege(r.rolname, t.rel, 'SELECT,INSERT,UPDATE,DELETE');
  IF v_open IS NOT NULL THEN
    RAISE EXCEPTION 'MONEY_ROWS_POSTCONDITION: a browser role still holds a table privilege: %', v_open;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
              AND tablename IN ('union_announcements', 'daily_spins', 'table_activity', 'flash_pool_players')
              AND qual = 'true' AND NOT (roles = ARRAY['service_role']::name[])) THEN
    RAISE EXCEPTION 'MONEY_ROWS_POSTCONDITION: an open read policy remains on a closed table';
  END IF;
  SELECT string_agg(f.sig || ' -> ' || r.rolname, ', ') INTO v_open
    FROM unnest(ARRAY['public.fn_check_anti_farming_gift_cap(uuid,uuid,integer)',
                      'public.fn_player_rakeback_rate(uuid,uuid,numeric)',
                      'public.get_unique_players_24h(uuid)']) AS f(sig)
   CROSS JOIN (SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')) r
   WHERE has_function_privilege(r.rolname, f.sig, 'EXECUTE');
  IF v_open IS NOT NULL THEN
    RAISE EXCEPTION 'MONEY_ROWS_POSTCONDITION: a browser role can still execute: %', v_open;
  END IF;
  IF NOT has_function_privilege('service_role', 'public.fn_player_rakeback_rate(uuid,uuid,numeric)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_check_anti_farming_gift_cap(uuid,uuid,integer)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.get_unique_players_24h(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'MONEY_ROWS_POSTCONDITION: the server lost a function';
  END IF;
  IF has_function_privilege('anon', 'public.fn_spin_tier_availability()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.fn_spin_tier_availability()', 'EXECUTE')
     OR has_table_privilege('anon', 'public.v_spin_tier_availability', 'SELECT')
     OR NOT has_table_privilege('authenticated', 'public.v_spin_tier_availability', 'SELECT') THEN
    RAISE EXCEPTION 'MONEY_ROWS_POSTCONDITION: the lobby availability reader has the wrong grants';
  END IF;
  -- The view answers through the function, not through the table, and keeps
  -- its two columns.
  IF pg_get_viewdef('public.v_spin_tier_availability'::regclass, true) !~ 'fn_spin_tier_availability\(\)'
     OR (SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod), ',' ORDER BY a.attnum)
           FROM pg_attribute a WHERE a.attrelid = 'public.v_spin_tier_availability'::regclass AND a.attnum > 0)
        <> 'club_id:uuid,can_draw_100x:boolean' THEN
    RAISE EXCEPTION 'MONEY_ROWS_POSTCONDITION: v_spin_tier_availability does not have its expected shape';
  END IF;
END
$post$;

COMMIT;
