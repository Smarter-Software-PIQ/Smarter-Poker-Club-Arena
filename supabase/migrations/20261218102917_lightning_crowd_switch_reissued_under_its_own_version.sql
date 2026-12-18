-- REISSUED UNDER ITS OWN VERSION (2026-12-18). This is #13648's migration,
-- byte for byte below this note. It first landed as
-- 20261218041000_lightning_switches_on_for_a_crowd_not_five.sql, the same
-- version #13649 gave 20261218041000_home_game_round3_schema.sql. Both merged
-- in the 4:15 AM window on 2026-12-18; production recorded 20261218041000 as
-- the home game schema, so this file never ran. The version and name here come
-- from scripts/new-migration.mjs. The SQL is unchanged.
--
-- LIGHTNING SWITCHES ON FOR A CROWD, NOT FOR FIVE (Dan 2026-12-17: "HOW ARE
-- LIGHTNING GAMES STARTING WITH ONLY 5 PLAYERS AT THE TABLE ANYWAYS?!").
--
-- The written Lightning specification lives in one place,
-- fn_cash_cluster_lightning_thresholds_probe: 6-max ON 18 / OFF 12, 9-max and
-- full ring ON 27 / OFF 18. The canonical Classic/Lightning standard (#7858,
-- 2026-10-23) set "at least five ready participants" for FORMING A HAND, and
-- the same change stamped that five into every new game's CONVERSION
-- threshold: fn_cash_game_create_impl_20260905 writes on_threshold 5 /
-- off_threshold 4 into ruleset_snapshot.lightning. Twelve games carried the
-- stamp; the NLH and PLO4 0.50/1 Lightning Games turned Lightning with seven
-- players on 2026-12-17. Hand formation (five ready, three seconds) is a
-- different rule and is untouched here.
--
-- 1. The creator stops stamping a threshold: the specification answers.
-- 2. The stamped games lose the stamp (only the exact 5/4 creator stamp on a
--    non-always_on game; an operator's own value, e.g. PLO4 1/2's 10/4 that
--    scripts/ci/verify-plo-lightning-lifecycle.mjs checks, stays).
-- 3. The rule is held by the data, so no later creator or migration can bring
--    it back: a non-always_on Lightning game can never be configured to switch
--    on with no more players than one of its tables seats. A Lightning pool
--    exists to deal fresh opponents every hand; at or below one table it can
--    only deal the same people faster.
--
-- Live games already in Lightning below the new OFF line go back to Must Move
-- through the original OFF conversion (settlement barrier, feeder reversion):
-- seats, stacks and sessions keep their owners. No mode or seat is written here.

-- @live-proof: (SELECT count(*) FROM pg_constraint WHERE conname = 'cash_games_lightning_switches_on_above_one_table' AND conrelid = 'public.cash_games'::regclass AND convalidated) = 1 AND position('''on_threshold'',5' in pg_get_functiondef('public.fn_cash_game_create_impl_20260905'::regproc)) = 0

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- @probe-exempt: public.fn_cash_game_create_impl_20260905 runs only for an authenticated club owner with a live, unrevoked session (auth.uid() plus the session revocation check), which a migration cannot hold; the change is one jsonb expression, the DO block below re-reads the installed body and refuses the migration if it still stamps a threshold, and the CHECK constraint refuses any game row that would carry one

DO $create$
DECLARE
  s text := pg_get_functiondef('public.fn_cash_game_create_impl_20260905'::regproc);
  o constant text := $o$ELSE '{}'::jsonb END ||
      jsonb_build_object('always_on',false,'on_threshold',5,'off_threshold',4,'worker_mode','form'))$o$;
  r constant text := $r$ELSE '{}'::jsonb END - 'on_threshold'::text - 'off_threshold'::text ||
      jsonb_build_object('always_on',false,'worker_mode','form'))$r$;
BEGIN
  IF strpos(s, o) = 0 THEN
    -- Already installed (replay): the creator must not stamp a threshold.
    IF s LIKE '%''on_threshold'',5%' THEN
      RAISE EXCEPTION 'fn_cash_game_create_impl_20260905 stamps a threshold in an unexpected shape';
    END IF;
  ELSE
    IF (length(s) - length(replace(s, o, ''))) / length(o) <> 1 THEN
      RAISE EXCEPTION 'creator threshold stamp found more than once';
    END IF;
    EXECUTE replace(s, o, r);
  END IF;
  IF pg_get_functiondef('public.fn_cash_game_create_impl_20260905'::regproc) LIKE '%''on_threshold'',5%' THEN
    RAISE EXCEPTION 'creator still stamps a conversion threshold';
  END IF;
END $create$;

UPDATE public.cash_games
   SET ruleset_snapshot = jsonb_set(ruleset_snapshot, '{lightning}',
         (ruleset_snapshot -> 'lightning') - 'on_threshold'::text - 'off_threshold'::text),
       updated_at = now()
 WHERE jsonb_typeof(ruleset_snapshot -> 'lightning') = 'object'
   AND coalesce(ruleset_snapshot #>> '{lightning,always_on}', 'false') <> 'true'
   AND ruleset_snapshot #>> '{lightning,on_threshold}' = '5'
   AND ruleset_snapshot #>> '{lightning,off_threshold}' = '4';

ALTER TABLE public.cash_games
  DROP CONSTRAINT IF EXISTS cash_games_lightning_switches_on_above_one_table;
ALTER TABLE public.cash_games
  ADD CONSTRAINT cash_games_lightning_switches_on_above_one_table CHECK (
    jsonb_typeof(ruleset_snapshot -> 'lightning') IS DISTINCT FROM 'object'
    OR coalesce(ruleset_snapshot #>> '{lightning,always_on}', 'false') = 'true'
    OR jsonb_typeof(ruleset_snapshot #> '{lightning,on_threshold}') IS DISTINCT FROM 'number'
    OR (ruleset_snapshot #>> '{lightning,on_threshold}')::numeric > coalesce(handedness, 6)
  ) NOT VALID;
-- Two-phase: the rows were corrected above; VALIDATE reads them under SHARE
-- UPDATE EXCLUSIVE instead of an ACCESS EXCLUSIVE full-table check.
ALTER TABLE public.cash_games
  VALIDATE CONSTRAINT cash_games_lightning_switches_on_above_one_table;

DO $verify$
DECLARE v jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.cash_games WHERE id = '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid) THEN
    SELECT public.fn_cash_cluster_lightning_thresholds('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid) INTO v;
    IF (v ->> 'on')::integer <> 18 OR (v ->> 'off')::integer <> 12 THEN
      RAISE EXCEPTION 'NLH 0.50/1 Lightning Games still reads %', v;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.cash_games WHERE id = 'c79d8ec2-2281-411d-b4e1-42b5610849e2'::uuid
             AND ruleset_snapshot #>> '{lightning,on_threshold}' IS DISTINCT FROM '10') THEN
    RAISE EXCEPTION 'the PLO4 1/2 operator threshold was touched';
  END IF;
END $verify$;

COMMIT;
