-- ═══════════════════════════════════════════════════════════════════════
-- 20261222195500_no_detector_records_a_horse_pair_as_collusion.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:         3
-- AUTHOR:       Claude (Horse ruling, 2026-12-22)
-- AFFECTS:      trigger a_horse_pair_is_never_a_lightning_signal on
--               public.lightning_integrity_signal and its function
--               smarter_private.lightning_signal_skips_a_horse_pair() (new);
--               function public.fn_ca_duel_pairing_scan(integer), one clause added;
--               rows: open Lightning pair findings that name a Horse are closed (status
--               cleared, with the reason). No table, column, index, cron or grant
--               change. No chips move. No row is deleted.
-- IRREVERSIBLE: no (rollback below)
--
-- OWNER RULING (Dan, 2026-12-22): "there can never be collusion if its against a
--   horse". A Horse is a house player.
--
-- WHY: 20261222170143 and 20261222171903 cover collusion_tracking, the collusion
--   flags and the daily scan. Two other detectors could still record a pair that
--   includes a Horse. Checked on production, read-only, 2026-12-22:
--   1. lightning_integrity_signal holds 371 pair findings (timing correlation and
--      pairing concentration), every one between two Horses; 246 are open and the
--      newest is from 2026-12-19. Its CHIP_FLOW findings are also copied to
--      ca_collusion_signals.
--   2. fn_ca_duel_pairing_scan (daily) files a signal and an incident for two
--      accounts that keep meeting heads-up. It has never fired, but it never asked
--      whether one of them is a Horse.
--
-- WHAT CHANGES: a Lightning pair finding that includes a Horse is skipped at the
--   table, so neither the scan nor the engine report needs a new body and both still
--   store the findings between two people. Single-player findings (session length,
--   decision latency) name no pair and are unchanged. The duel scan gets one
--   clause. Every threshold is as it was.
--
-- NOT CHANGED: fn_union_integrity_sweep still leaves out only pairs of two Horses
--   from its co-seating signal, so a person who shares many tables with a Horse can
--   raise it (once in 45 days, 2026-11-11). A redefinition of the sweep must rehearse
--   the whole sweep before commit, which is not shown to fit this file's 8 seconds.
--
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_duel_pairing_scan(integer)'::regprocedure)) = 'd6b024f065908d30c5dc9726d57a6a8a' AND EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.lightning_integrity_signal'::regclass AND t.tgname = 'a_horse_pair_is_never_a_lightning_signal' AND t.tgenabled = 'O')
--
-- ROLLBACK (a new migration, one BEGIN/COMMIT): drop the trigger and its function,
--   and remove the marked clause by the same anchored edit, restoring md5
--   a8ae3ead6251f53cfabafa8f871fe657.
--   Leave the closed rows closed.
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_duel_pairing_scan(integer)'::regprocedure))
     IS DISTINCT FROM 'a8ae3ead6251f53cfabafa8f871fe657' THEN
    RAISE EXCEPTION 'pre-flight failed: fn_ca_duel_pairing_scan changed since it was read';
  END IF;
END
$pre$;

-- 1. LIGHTNING: the table skips a pair finding that includes a Horse.
CREATE OR REPLACE FUNCTION smarter_private.lightning_signal_skips_a_horse_pair()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $guard$
BEGIN
  IF NEW.player_b IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.profiles o
                  WHERE o.id IN (NEW.player_a, NEW.player_b) AND o.is_horse) THEN
    -- Skipped, not refused: the findings between two people in the same
    -- statement must still land.
    RETURN NULL;
  END IF;
  RETURN NEW;
END
$guard$;

REVOKE ALL ON FUNCTION smarter_private.lightning_signal_skips_a_horse_pair() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS a_horse_pair_is_never_a_lightning_signal ON public.lightning_integrity_signal;
CREATE TRIGGER a_horse_pair_is_never_a_lightning_signal
  BEFORE INSERT ON public.lightning_integrity_signal
  FOR EACH ROW EXECUTE FUNCTION smarter_private.lightning_signal_skips_a_horse_pair();

UPDATE public.lightning_integrity_signal s
   SET status = 'cleared', updated_at = now(),
       notes = 'Closed by owner ruling 2026-12-22: a Horse is a house player, so a pair that includes a Horse is never collusion or chip dumping.'
 WHERE s.status = 'open'
   AND s.player_b IS NOT NULL
   AND EXISTS (SELECT 1 FROM public.profiles o
                WHERE o.id IN (s.player_a, s.player_b) AND o.is_horse);

-- 2. THE DUEL SCAN: one clause.
DO $skip_horse_pairs$
DECLARE
  s text;
  k integer;
  c_duel_old constant text :=
'     WHERE meetings >= v_min_meetings
';
  c_duel_new constant text :=
'     WHERE meetings >= v_min_meetings
       -- A_HORSE_PAIR_IS_NEVER_A_DUEL_SIGNAL_20261222: a Horse is a house
       -- player. Meeting one heads-up, however often, is not collusion.
       AND NOT EXISTS (SELECT 1 FROM public.profiles h
                        WHERE h.id IN (pairflow.ua, pairflow.ub) AND h.is_horse)
';
BEGIN
  s := pg_get_functiondef('public.fn_ca_duel_pairing_scan(integer)'::regprocedure);
  k := (length(s) - length(replace(s, c_duel_old, ''))) / length(c_duel_old);
  IF k IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'anchor failed: the meetings clause was found % times', k;
  END IF;
  EXECUTE replace(s, c_duel_old, c_duel_new);
END
$skip_horse_pairs$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_duel_pairing_scan(integer)'::regprocedure))
     IS DISTINCT FROM 'd6b024f065908d30c5dc9726d57a6a8a' THEN
    RAISE EXCEPTION 'post-image mismatch: fn_ca_duel_pairing_scan';
  END IF;
  IF EXISTS (SELECT 1 FROM public.lightning_integrity_signal s
              WHERE s.status = 'open' AND s.player_b IS NOT NULL
                AND EXISTS (SELECT 1 FROM public.profiles o
                             WHERE o.id IN (s.player_a, s.player_b) AND o.is_horse)) THEN
    RAISE EXCEPTION 'post-apply failed: an open Lightning pair finding still names a Horse';
  END IF;
END
$post$;

-- The probe follows every statement that names the function's text. It reads one
-- day of finished duels (8 ms, measured on production).
-- @probe-for: public.fn_ca_duel_pairing_scan
DO $probe$
BEGIN
  PERFORM public.fn_ca_duel_pairing_scan(0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
