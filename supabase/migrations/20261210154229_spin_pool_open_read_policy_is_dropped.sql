-- @install-window: daily-maintenance
-- @locks: public.spin_bonus_pools
-- @live-proof: NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'spin_bonus_pools' AND policyname = 'Anon read access') AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'spin_bonus_pools' AND policyname = 'spin_bonus_pools_service') AND NOT has_table_privilege('anon', 'public.spin_bonus_pools', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.spin_bonus_pools', 'SELECT')
--
-- 20261210154229_spin_pool_open_read_policy_is_dropped.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- THE SPIN POOL'S OPEN READ POLICY IS DROPPED (2026-12-10). Second half of
-- 20261210154224_money_and_private_rows_leave_the_browser_roles, which must be
-- installed first (it is an ordinary install and lands at merge).
--
-- WHAT WAS WRONG: public.spin_bonus_pools (every Spin owner's live reserve
-- balance) carried "Anon read access" FOR SELECT TO PUBLIC USING (true), read
-- from production's catalog on 2026-12-10. 20261210154224 withdrew the browser
-- grants, so the policy admits nobody now, but it would reopen the table to
-- the public key the moment any later migration grants SELECT again. The only
-- other policy, "spin_bonus_pools_service" (service_role, ALL), stays.
--
-- WHY THE DAILY WINDOW: DROP POLICY takes ACCESS EXCLUSIVE on the table, and
-- every Spin buy-in and settlement writes it (fn_spin_book_entry,
-- fn_spin_draw_and_settle), so a queued lock would hold Spins up during play
-- (CLAUDE.md section 2 rules 9 and 10). The installer sends it inside the
-- 04:00 America/Chicago freeze.
--
-- WHAT A USER OR ROOM WILL NOTICE: nothing. Nothing here writes a row.
-- periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $preimage$
BEGIN
  IF has_table_privilege('anon', 'public.spin_bonus_pools', 'SELECT')
     OR has_table_privilege('authenticated', 'public.spin_bonus_pools', 'SELECT') THEN
    RAISE EXCEPTION 'SPIN_POOL_POLICY_PRECONDITION: 20261210154224 is not installed (a browser role still reads spin_bonus_pools)';
  END IF;
END
$preimage$;

DROP POLICY IF EXISTS "Anon read access" ON public.spin_bonus_pools;

DO $post$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'spin_bonus_pools'
              AND cmd IN ('SELECT', 'ALL') AND NOT (roles = ARRAY['service_role']::name[])) THEN
    RAISE EXCEPTION 'SPIN_POOL_POLICY_POSTCONDITION: a browser-visible read policy remains on spin_bonus_pools';
  END IF;
END
$post$;

COMMIT;
