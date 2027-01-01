-- 20261231061916_a_banked_drop_on_a_hand_with_no_rake_is_banked.sql
--
-- A BANKED DROP ON A HAND WITH NO RAKE IS BANKED (2026-12-31).
--
-- fn_rake_bbj_audit raised a critical money alert at 06:09Z (alert row 466408)
-- for eight hands at one 0.01/0.02 table opened on December 30. Read on
-- production: each pot was 0.04 to 0.08, 4% of it rounds to 0.00, the drop was
-- 0.01, and every drop reached that club's own pool within one second of the
-- hand. Nothing is owed and nobody is short.
--
-- I7 asks whether a hand with a fee has a rake_records row. A hand whose rake
-- rounds to nothing never gets one, so a correct drop read as never banked, and
-- would on every such hand at stakes this small.
--
-- WHAT CHANGES: I7 accepts a zero-rake hand only when bbj_contributions holds
-- exactly the drop taken, in the pool of the game it came from. A missing,
-- short, doubled or misplaced drop on such a hand is still I7. A hand with any
-- rake is judged exactly as before. Read only: this function writes nothing.
--
-- @replaces-md5: public.fn_rake_bbj_invariants(integer)=62c0cb58c24070cbeb26b28d654790e3
-- @live-proof: md5(pg_get_functiondef('public.fn_rake_bbj_invariants(integer)'::regprocedure)) = 'e6ba6ee8bf107f0f300083d6754bce2d'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $zero$
DECLARE
  v_def text := pg_get_functiondef('public.fn_rake_bbj_invariants(integer)'::regprocedure);
  v_from constant text := $from$                                AND COALESCE(hh.rake_amount,0) = 0)
           LIMIT 20) x
$from$;
  v_to constant text := $to$                                AND COALESCE(hh.rake_amount,0) = 0)
             -- A HAND WITH NO RAKE HAS NO rake_records ROW (2026-12-31): 4% of a
             -- 0.06 pot rounds to nothing while the drop is 0.01. It is banked
             -- when its contributions are the drop, to the cent, in the pool of
             -- the game it came from (I5's own test); anything else stays I7.
             AND NOT (COALESCE(hh.rake_amount, 0) = 0 AND EXISTS (
                   SELECT 1 FROM bbj_contributions b
                     LEFT JOIN public.bbj_pools p ON p.id = b.pool_id
                    WHERE b.hand_id = hh.id
                   HAVING sum(b.amount) = hh.bbj_amount
                      AND bool_and(b.club_id IS NOT DISTINCT FROM t.club_id
                        AND p.id IS NOT NULL
                        AND ((p.union_id IS NOT NULL AND p.union_id IS NOT DISTINCT FROM t.union_id)
                          OR (p.union_id IS NULL AND p.club_id IS NOT DISTINCT FROM t.club_id))
                        AND COALESCE(b.main_portion, 0) + COALESCE(b.backup_portion, 0)
                            + COALESCE(b.promo_portion, 0) = b.amount)))
           LIMIT 20) x
$to$;
BEGIN
  IF md5(v_def) <> '62c0cb58c24070cbeb26b28d654790e3' THEN
    RAISE EXCEPTION 'RAKE_INVARIANTS_PREIMAGE_MISMATCH';
  END IF;
  v_def := replace(v_def, v_from, v_to);
  IF md5(v_def) <> 'e6ba6ee8bf107f0f300083d6754bce2d' THEN
    RAISE EXCEPTION 'RAKE_INVARIANTS_PATCH_MISMATCH';
  END IF;
  EXECUTE v_def;
END $zero$;

-- @probe-for: public.fn_rake_bbj_invariants
DO $probe$
BEGIN
  PERFORM * FROM public.fn_rake_bbj_invariants(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
