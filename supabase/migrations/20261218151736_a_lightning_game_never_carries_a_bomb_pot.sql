-- @live-proof: (SELECT count(*) FROM pg_constraint WHERE conname = 'cash_games_lightning_has_no_bomb_pots' AND conrelid = 'public.cash_games'::regclass AND convalidated) = 1 AND position('lightning_bomb_pot' IN pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) > 0 AND NOT EXISTS (SELECT 1 FROM public.cash_games g WHERE coalesce(g.lightning_enabled, false) AND g.ruleset_snapshot #>> '{bombs,enabled}' = 'true') AND md5(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) = '51e5ebccd6a71c7921d85b384df7e300'
-- 20261218151736_a_lightning_game_never_carries_a_bomb_pot.sql
--
-- OWNER RULING (Dan 2026-12-17 20:56 Chicago): "ALSO LIGHTNING GAMES DO NOT HAVE
-- BOMB POTS, SO REMOVE THIS FROM THE TABLE AND FROM THE GAME FUNCTIONALITY", and
-- 2026-12-18 08:15: "FIGURE OUT WHY IT BROKE AND HOW. THEN HARDEN EACH AND EVERY
-- ONE OF THE ISSUES THAT YOU FIXED SO THEY CAN'T BREAK OR REGRESS AGAIN!"
--
-- HOW IT BROKE: a Lightning game is created from the Madness template, whose
-- defaults turn bombs on, and fn_cash_game_floor_from_template re-stamps the
-- template on every write to the game. Nothing said "not for Lightning", so
-- any edit put the bombs back, the tick projected them onto every table and
-- the felt showed "Bomb Pot In 24:26". 20261218031113 taught the stamp.
--
-- THIS FILE KEEPS IT TAUGHT:
--   * cash_games_lightning_has_no_bomb_pots: the game row refuses an enabled
--     bomb pot on a lightning_enabled game. The stamp already writes false
--     before every insert and update, so no write is refused today; a later
--     rewrite of the stamp that forgets Lightning fails loudly on its first
--     write instead of dealing bomb pots. NOT VALID then VALIDATE, so the
--     existing rows are read under SHARE UPDATE EXCLUSIVE (the same two-phase
--     form 20261218102917 used on this table).
--   * fn_lightning_prime_time_check (every five minutes, any hour) also pages
--     lightning_bomb_pot for any open table of a Lightning game with its bomb
--     pot on, and closes the alert (fn_lightning_alert_close) when the table
--     is clean. The felt and the engine (BombPotScheduler) read the TABLE row,
--     so that is what is checked. Patched in place: the body installed by
--     20261218142726 is pinned.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure))
       IS DISTINCT FROM '94771d9ee0867e9c6d0c447517554636' THEN
    RAISE EXCEPTION 'lightning_bomb_pot_predecessor_changed:fn_lightning_prime_time_check (20261218142726 must be installed first)';
  END IF;
END $preimage$;

-- ── 1. The rule is held by the data ────────────────────────────────────────
DO $rows$
BEGIN
  IF EXISTS (SELECT 1 FROM public.cash_games g
              WHERE coalesce(g.lightning_enabled, false)
                AND g.ruleset_snapshot #>> '{bombs,enabled}' = 'true') THEN
    RAISE EXCEPTION 'a Lightning game still carries an enabled bomb pot; the stamp of 20261218031113 is not in force';
  END IF;
END $rows$;
ALTER TABLE public.cash_games
  DROP CONSTRAINT IF EXISTS cash_games_lightning_has_no_bomb_pots;
ALTER TABLE public.cash_games
  ADD CONSTRAINT cash_games_lightning_has_no_bomb_pots CHECK (
    NOT (coalesce(lightning_enabled, false)
         AND coalesce(ruleset_snapshot #>> '{bombs,enabled}', 'false') = 'true')
  ) NOT VALID;
ALTER TABLE public.cash_games
  VALIDATE CONSTRAINT cash_games_lightning_has_no_bomb_pots;

-- ── 2. The five-minute check also reads the bomb clock on Lightning tables ─
DO $check$
DECLARE
  s text := pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure);
  o constant text := $o$  DELETE FROM public.cash_lightning_prime_time_checks
   WHERE checked_at < clock_timestamp() - interval '60 days';$o$;
  r constant text := $r$  -- A LIGHTNING GAME HAS NO BOMB POTS (Dan 2026-12-17 20:56; 20261218031113
  -- stamps it, cash_games_lightning_has_no_bomb_pots holds the game row). The
  -- felt shows the clock from the TABLE row, which the tick projects: any open
  -- table of a Lightning game with its bomb pot on is paged, at any hour, and
  -- the alert closes when the table is clean again.
  FOR r IN
    SELECT lg.id AS game_id, lg.name,
           (SELECT count(*) FROM public.tables t
             WHERE t.cluster_id = lg.id AND NOT coalesce(t.is_deleted, false)
               AND coalesce(t.lifecycle, '') <> 'closed' AND t.tournament_id IS NULL
               AND coalesce(t.bomb_pot_enabled, false))::integer AS bomb_tables
      FROM public.cash_games lg
     WHERE coalesce(lg.lightning_enabled, false) AND coalesce(lg.enabled, false)
     ORDER BY lg.id
  LOOP
    v_key := 'lightning_bomb_pot:' || r.game_id;
    IF r.bomb_tables > 0 THEN
      PERFORM public.fn_lightning_alert_raise('lightning_bomb_pot', r.game_id, v_key, 'critical',
        format('%s is a Lightning game with a bomb pot switched on at %s open table(s)', r.name, r.bomb_tables),
        jsonb_build_object('bomb_tables', r.bomb_tables));
    ELSE
      PERFORM public.fn_lightning_alert_close(v_key);
    END IF;
  END LOOP;
  DELETE FROM public.cash_lightning_prime_time_checks
   WHERE checked_at < clock_timestamp() - interval '60 days';$r$;
BEGIN
  IF (length(s) - length(replace(s, o, ''))) / length(o) <> 1 THEN
    RAISE EXCEPTION 'fn_lightning_prime_time_check: the retention tail was not found exactly once';
  END IF;
  EXECUTE replace(s, o, r);
  IF position('lightning_bomb_pot' IN pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'fn_lightning_prime_time_check does not read the Lightning bomb clock';
  END IF;
END $check$;

-- @probe-for: public.fn_lightning_prime_time_check
DO $probe$
BEGIN
  PERFORM public.fn_lightning_prime_time_check();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
