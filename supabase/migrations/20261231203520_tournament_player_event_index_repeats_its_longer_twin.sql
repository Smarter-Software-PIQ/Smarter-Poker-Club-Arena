-- @install-window: daily-maintenance
-- @locks: public.tournament_players
-- @live-proof: to_regclass('public.idx_tourn_players_tourn') IS NULL AND to_regclass('public.tournament_players_tournament_id_user_id_key') IS NOT NULL
--
-- 20261231203520_tournament_player_event_index_repeats_its_longer_twin.sql
--
-- THE TOURNAMENT PLAYER EVENT INDEX REPEATS ITS LONGER TWIN (2026-12-31, tournament hand delays).
--
-- (tournament_id), 118 MB, is the first column of the unique key (tournament_id, user_id), of
-- idx_tournament_players_status and of idx_tournament_players_basis. It is READ (15.9M scans); those reads move to one of
-- them. About 4.1M updates since 2026-12-13 were not in-page updates, and each wrote this index too.
--
-- Reads are not a reason to refuse here: the index that stays gives the same rows. What must still be true at install is
-- checked first, and anything else rolls the whole file back: each dropped index is exactly the one measured and enforces
-- nothing, and the one that stays is valid and still covers it.
--
-- A drop holds the table for an instant and scans nothing, so it is made in the daily break. No row changes. The installer
-- sets the time limits.

BEGIN;

DO $still_covered$
DECLARE
  v_drop text;
  v_keep text;
  v_drop_def text;
  v_keep_def text;
  v_d regclass;
  v_k regclass;
BEGIN
  FOR v_drop, v_keep, v_drop_def, v_keep_def IN
    SELECT * FROM (VALUES
      ('idx_tourn_players_tourn', 'tournament_players_tournament_id_user_id_key',
       'CREATE INDEX idx_tourn_players_tourn ON public.tournament_players USING btree (tournament_id)',
       NULL)
    ) AS t(dropped, kept, dropped_def, kept_def)
  LOOP
    v_d := to_regclass('public.' || v_drop);
    v_k := to_regclass('public.' || v_keep);
    CONTINUE WHEN v_d IS NULL;

    IF pg_get_indexdef(v_d) IS DISTINCT FROM v_drop_def THEN
      RAISE EXCEPTION 'MONEY_INDEX_CHANGED: % is now %', v_drop, pg_get_indexdef(v_d);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_index i WHERE i.indexrelid = v_d
                  AND (i.indisunique OR i.indisprimary OR i.indisexclusion OR i.indisreplident))
       OR EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = v_d) THEN
      RAISE EXCEPTION 'MONEY_INDEX_ENFORCES: % enforces a rule', v_drop;
    END IF;
    IF v_k IS NULL OR NOT EXISTS (
      SELECT 1 FROM pg_index i WHERE i.indexrelid = v_k AND i.indrelid = 'public.tournament_players'::regclass
         AND i.indisvalid AND i.indisready AND i.indislive) THEN
      RAISE EXCEPTION 'MONEY_INDEX_NOT_COVERED: % is not there to answer instead of %', v_keep, v_drop;
    END IF;

    IF v_keep_def IS NOT NULL THEN
      IF pg_get_indexdef(v_k) IS DISTINCT FROM v_keep_def THEN
        RAISE EXCEPTION 'MONEY_INDEX_NOT_COVERED: % is now %', v_keep, pg_get_indexdef(v_k);
      END IF;
    ELSIF NOT EXISTS (
      -- One plain column, and it leads the index that stays, over the same rows.
      SELECT 1 FROM pg_index d JOIN pg_index k ON k.indexrelid = v_k
       WHERE d.indexrelid = v_d AND d.indrelid = k.indrelid
         AND d.indnatts = 1 AND d.indkey[0] > 0 AND k.indnkeyatts > 1
         AND k.indkey[0] = d.indkey[0] AND k.indclass[0] = d.indclass[0] AND k.indcollation[0] = d.indcollation[0]
         AND pg_get_expr(k.indpred, k.indrelid) IS NOT DISTINCT FROM pg_get_expr(d.indpred, d.indrelid)) THEN
      RAISE EXCEPTION 'MONEY_INDEX_NOT_COVERED: % no longer starts with the column of %', v_keep, v_drop;
    END IF;
  END LOOP;
END
$still_covered$;

DROP INDEX IF EXISTS public.idx_tourn_players_tourn;

COMMIT;
