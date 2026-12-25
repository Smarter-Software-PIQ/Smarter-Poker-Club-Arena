-- 20261222020017_only_heads_up_gets_rake_discount.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY
-- ============================================================================
--
-- Dan, 2026-12-21, verbatim:
--
--   "the only discount on rake is given heads up, everything other then heads
--    up is full rake. fix that logic and fix that in the rake schedule."
--
-- Prior to this migration (Dan 2026-09-14), `ca_rake_rules.short_handed_cap_factor`
-- was 0.75 (gated on `short_handed_min_seats = 9`), giving three-handed pots on
-- nine-seat tables a 25% cap reduction.
--
-- Setting `short_handed_cap_factor = 1` removes the three-handed discount at
-- every table size (including nine-max) while preserving the existing schema,
-- canonical JSON keys, and 60-row `ca_rake_schedule_caps` structure:
--   - Heads-up (2 dealt): unchanged (5% rate ceiling, 50% of full cap).
--   - Everything other than heads-up (3+ dealt, any seat count): 100% full rake.
--   - `fn_bbj_chip_rake_brackets()` reads `ca_rake_rules` directly, so the client
--     Rake Schedule UI immediately sees `short_factor = 1` and displays only
--     `2 Dealt` and `3+ Dealt` with no 9-seat discount split.
--
-- Wrapped in a single transaction so DDL fires at most one schema-cache reload.
-- @live-proof: (SELECT pg_get_expr(d.adbin, d.adrelid) = '1' FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum WHERE d.adrelid = 'public.ca_rake_rules'::regclass AND a.attname = 'short_handed_cap_factor') AND NOT EXISTS (SELECT 1 FROM public.ca_rake_rules WHERE id = 1 AND short_handed_cap_factor IS DISTINCT FROM 1)

BEGIN;

SET LOCAL lock_timeout = '3s';

ALTER TABLE public.ca_rake_rules
  ALTER COLUMN short_handed_cap_factor SET DEFAULT 1;

UPDATE public.ca_rake_rules
   SET short_handed_cap_factor = 1,
       updated_at              = now()
 WHERE id = 1;

COMMENT ON COLUMN public.ca_rake_rules.short_handed_min_seats IS
  'Retained for schema/checksum compatibility. Dan 2026-12-21: only heads-up (2 dealt) receives a rake discount; short_handed_cap_factor = 1 means 3+ dealt pays the full cap at every table size, including nine-max.';

COMMENT ON FUNCTION public.fn_rake_cap_for_dealt(numeric, integer, integer) IS
  'The cap for a pot by players dealt, mirroring capsByPlayersDealt in server/src/config/rakeSpec.ts. Dan 2026-12-21: only heads-up (2 dealt) gets 50% cap; 3+ dealt pays the full cap at every table size.';

COMMENT ON FUNCTION public.fn_effective_rake(numeric, numeric, integer, boolean, numeric, numeric, numeric, integer) IS
  'What the engine charges for a pot, mirroring PokerEngine.calculateRake. Dan 2026-12-21: only heads-up (2 dealt) receives a rake discount; 3+ dealt pays full rake at every table size.';

-- Rebuild ca_rake_schedule_caps so every players_dealt = 3 row equals full cap.
SELECT public.fn_rake_spec_rebuild_caps();

-- Post-apply proof in the same transaction.
-- Schema-only rehearsal DBs carry the production DDL with 0 data rows, so the
-- live-row assertions run whenever `ca_rake_rules` row 1 is present (always true
-- in production).
DO $$
DECLARE
  -- rakeSpecChecksum() from server/src/config/rakeSpec.ts on this branch.
  -- RakeSpecParity.law.test.ts reads this literal out of this file and asserts
  -- the two are the same string, so they cannot be edited apart.
  c_expected constant text := 'f840f289eb710c0bf06bebf6eaabc237';
  v_sum   text;
  v_bad   integer;
  v_hu6   numeric;
  v_hu9   numeric;
  v_3x9   numeric;
  v_3x6   numeric;
  v_3xnul numeric;
  v_4x6   numeric;
  v_nfnd  numeric;
  v_caps  integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ca_rake_rules WHERE id = 1) THEN
    RETURN;
  END IF;

  SELECT count(*) INTO v_bad FROM public.fn_rake_spec_self_check();
  IF v_bad <> 0 THEN
    RAISE EXCEPTION 'rake spec self-check: % caps row(s) disagree with their derivation', v_bad;
  END IF;

  SELECT count(*) INTO v_caps FROM public.ca_rake_schedule_caps;
  IF v_caps <> 60 THEN
    RAISE EXCEPTION 'expected 60 caps rows (20 stakes x 3 rungs), found %', v_caps;
  END IF;

  -- 1/2 is 10% with a 5.00 cap. A 100 pot on the flop:
  SELECT e.rake INTO v_hu6   FROM public.fn_effective_rake(2, 100, 2, true, 1, NULL, NULL, 6) e;
  SELECT e.rake INTO v_hu9   FROM public.fn_effective_rake(2, 100, 2, true, 1, NULL, NULL, 9) e;
  SELECT e.rake INTO v_3x9   FROM public.fn_effective_rake(2, 100, 3, true, 1, NULL, NULL, 9) e;
  SELECT e.rake INTO v_3x6   FROM public.fn_effective_rake(2, 100, 3, true, 1, NULL, NULL, 6) e;
  SELECT e.rake INTO v_3xnul FROM public.fn_effective_rake(2, 100, 3, true, 1) e;
  SELECT e.rake INTO v_4x6   FROM public.fn_effective_rake(2, 100, 4, true, 1, NULL, NULL, 6) e;
  SELECT e.rake INTO v_nfnd  FROM public.fn_effective_rake(2, 100, 6, false, 1, NULL, NULL, 9) e;

  -- Heads-up keeps 50% cap at every table size.
  IF v_hu6 <> 2.50 THEN RAISE EXCEPTION 'heads-up rake at 6-max expected 2.50, got %', v_hu6; END IF;
  IF v_hu9 <> 2.50 THEN RAISE EXCEPTION 'heads-up rake at 9-max expected 2.50, got %', v_hu9; END IF;
  -- Three-handed pays FULL cap at every table size (including 9-max and NULL seats).
  IF v_3x9 <> 5.00 THEN RAISE EXCEPTION 'three-handed rake at 9-max expected 5.00, got %', v_3x9; END IF;
  IF v_3x6 <> 5.00 THEN RAISE EXCEPTION 'three-handed rake at 6-max expected 5.00, got %', v_3x6; END IF;
  IF v_3xnul <> 5.00 THEN RAISE EXCEPTION 'three-handed rake with no seats expected 5.00, got %', v_3xnul; END IF;
  -- Four-handed is full everywhere.
  IF v_4x6 <> 5.00 THEN RAISE EXCEPTION 'four-handed rake at 6-max expected 5.00, got %', v_4x6; END IF;
  IF v_nfnd <> 0 THEN RAISE EXCEPTION 'no flop no drop expected 0, got %', v_nfnd; END IF;

  SELECT public.fn_rake_spec_checksum() INTO v_sum;
  IF v_sum IS DISTINCT FROM c_expected THEN
    RAISE EXCEPTION 'rake spec checksum % does not match the engine''s %', v_sum, c_expected;
  END IF;
END;
$$;

COMMIT;
