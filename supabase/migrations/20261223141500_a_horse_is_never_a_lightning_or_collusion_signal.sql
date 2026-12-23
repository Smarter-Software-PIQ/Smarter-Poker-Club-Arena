-- ═══════════════════════════════════════════════════════════════════════
-- 20261223141500_a_horse_is_never_a_lightning_or_collusion_signal.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:         3
-- AUTHOR:       Antigravity (Horse collusion hardening follow-up, 2026-12-23)
-- AFFECTS:      1. function public.fn_lightning_integrity_scan(uuid, timestamptz, timestamptz):
--                  excludes Horse players (profiles.is_horse) from Lightning
--                  pair CTEs (hp, COORDINATED_JOIN_LEAVE) and the
--                  ca_collusion_signals mirror so Horses cannot consume the
--                  c_max_signals = 500 pair cap; single-player SESSION_LENGTH
--                  findings are preserved unchanged.
--               2. closes the 21 remaining non-cleared Horse pair rows
--                  (status = 'reviewed', player_b IS NOT NULL) in
--                  public.lightning_integrity_signal.
--               3. adds fail-closed BEFORE INSERT OR UPDATE trigger
--                  a_horse_pair_is_never_a_collusion_signal on
--                  public.ca_collusion_signals.
-- IRREVERSIBLE: no (trigger and function edit are reversible; closed rows keep history)
--
-- OWNER RULING (Dan, 2026-12-22): "there can never be collusion if its against a
--   horse". A Horse is a house player.
--
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_lightning_integrity_scan(uuid,timestamp with time zone,timestamp with time zone)'::regprocedure)) = '97ec3915434e070e238e558f9a49560c' AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'a_horse_pair_is_never_a_collusion_signal' AND tgrelid = 'public.ca_collusion_signals'::regclass AND NOT tgisinternal) AND NOT EXISTS (SELECT 1 FROM public.lightning_integrity_signal s WHERE s.player_b IS NOT NULL AND s.status <> 'cleared' AND EXISTS (SELECT 1 FROM public.profiles h WHERE h.id IN (s.player_a, s.player_b) AND h.is_horse)))
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- 1. Pin the installed body of public.fn_lightning_integrity_scan before patching.
DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_integrity_scan(uuid,timestamp with time zone,timestamp with time zone)'::regprocedure))
     IS DISTINCT FROM '5454a3674ac80ebd920507464d224de5' THEN
    RAISE EXCEPTION 'pre-flight failed: fn_lightning_integrity_scan changed since it was read';
  END IF;
END
$pre$;

-- 2. Exclude Horses from Lightning pair signals (hp, COORDINATED_JOIN_LEAVE)
--    and the ca_collusion_signals CHIP_FLOW mirror. Single-player SESSION_LENGTH
--    remains unchanged per no-detector-records-a-horse-pair-as-collusion.
DO $skip_horses$
DECLARE
  s text;
  n text;
  k integer;
  c_sig constant text := 'public.fn_lightning_integrity_scan(uuid,timestamp with time zone,timestamp with time zone)';
  c_hp_old constant text :=
'    ), hp AS MATERIALIZED (
      SELECT p.hand_id, p.player_id, coalesce(p.net_result, 0) AS net, h.formed_at
        FROM public.lightning_hand_player p JOIN h ON h.hand_id = p.hand_id
    ), per AS (';
  c_hp_new constant text :=
'    ), hp AS MATERIALIZED (
      SELECT p.hand_id, p.player_id, coalesce(p.net_result, 0) AS net, h.formed_at
        FROM public.lightning_hand_player p JOIN h ON h.hand_id = p.hand_id
       -- A_HORSE_PAIR_IS_NEVER_A_LIGHTNING_SIGNAL_20261223: a Horse is a house
       -- player; excluding Horses from pair CTEs prevents them from crowding
       -- real two-person pairs out of the c_max_signals = 500 cap.
       WHERE NOT EXISTS (SELECT 1 FROM public.profiles hr
                          WHERE hr.id = p.player_id AND hr.is_horse)
    ), per AS (';
  c_sess_old constant text :=
'        FROM public.lightning_pool_session ps
       WHERE ps.cluster_id = v_cluster AND ps.entered_at >= v_from AND ps.entered_at < v_to
       ORDER BY ps.entered_at DESC, ps.id';
  c_sess_new constant text :=
'        FROM public.lightning_pool_session ps
       WHERE ps.cluster_id = v_cluster AND ps.entered_at >= v_from AND ps.entered_at < v_to
         AND NOT EXISTS (SELECT 1 FROM public.profiles hr
                          WHERE hr.id = ps.player_id AND hr.is_horse)
       ORDER BY ps.entered_at DESC, ps.id';
  c_mir_old constant text :=
'     WHERE t.cluster_id = v_cluster AND t.pattern_type = ''CHIP_FLOW''
       AND t.window_start <= v_from AND t.window_end >= v_to
       AND NOT EXISTS (';
  c_mir_new constant text :=
'     WHERE t.cluster_id = v_cluster AND t.pattern_type = ''CHIP_FLOW''
       AND t.window_start <= v_from AND t.window_end >= v_to
       AND NOT EXISTS (SELECT 1 FROM public.profiles hr
                        WHERE hr.id IN (t.player_a, t.player_b) AND hr.is_horse)
       AND NOT EXISTS (';
BEGIN
  s := pg_get_functiondef(c_sig::regprocedure);
  FOREACH n IN ARRAY ARRAY[c_hp_old, c_sess_old, c_mir_old] LOOP
    k := (length(s) - length(replace(s, n, ''))) / length(n);
    IF k IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'anchor failed: expected 1 match, got % in %', k, c_sig;
    END IF;
  END LOOP;
  s := replace(s, c_hp_old, c_hp_new);
  s := replace(s, c_sess_old, c_sess_new);
  s := replace(s, c_mir_old, c_mir_new);
  EXECUTE s;
END
$skip_horses$;

DO $post$
DECLARE
  d text := pg_get_functiondef('public.fn_lightning_integrity_scan(uuid,timestamp with time zone,timestamp with time zone)'::regprocedure);
BEGIN
  IF md5(d) IS DISTINCT FROM '97ec3915434e070e238e558f9a49560c' THEN
    RAISE EXCEPTION 'post-image mismatch: fn_lightning_integrity_scan got %', md5(d);
  END IF;
  IF position('A_HORSE_PAIR_IS_NEVER_A_LIGHTNING_SIGNAL_20261223' IN d) = 0 THEN
    RAISE EXCEPTION 'post-apply failed: fn_lightning_integrity_scan missing Horse pair guard';
  END IF;
END
$post$;

-- @probe-for: public.fn_lightning_integrity_scan
DO $probe$
BEGIN
  PERFORM public.fn_lightning_integrity_scan(
    '00000000-0000-0000-0000-000000000000'::uuid,
    '2026-01-01T00:00:00Z'::timestamptz,
    '2026-01-01T00:00:00Z'::timestamptz
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 3. Close all remaining non-cleared Horse PAIR rows in public.lightning_integrity_signal
--    (e.g. the 21 status = 'reviewed' pair rows missed when only 'open' was closed).
--    Single-player findings (player_b IS NULL) and reviewed_at/reviewed_by stay untouched.
UPDATE public.lightning_integrity_signal s
   SET status = 'cleared',
       notes = CASE
                 WHEN COALESCE(s.notes, '') = '' THEN
                   'Closed by owner ruling 2026-12-22: a Horse is a house player, so a pair that includes a Horse is never collusion or chip dumping.'
                 ELSE
                   s.notes || ' | Closed by owner ruling 2026-12-22: a Horse is a house player, so a pair that includes a Horse is never collusion or chip dumping.'
               END,
       updated_at = now()
 WHERE s.player_b IS NOT NULL
   AND s.status <> 'cleared'
   AND EXISTS (
     SELECT 1 FROM public.profiles h
      WHERE h.id IN (s.player_a, s.player_b) AND h.is_horse
   );

-- 4. Fail-closed trigger on public.ca_collusion_signals refusing Horse pairs.
CREATE OR REPLACE FUNCTION smarter_private.ca_collusion_signals_refuses_a_horse_pair()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.profiles o
              WHERE o.id IN (NEW.user_a, NEW.user_b) AND o.is_horse) THEN
    IF TG_OP = 'INSERT' THEN
      RETURN NULL;
    END IF;
    RAISE EXCEPTION 'a pair that includes a Horse is never a collusion signal'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$guard$;

REVOKE ALL ON FUNCTION smarter_private.ca_collusion_signals_refuses_a_horse_pair() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS a_horse_pair_is_never_a_collusion_signal ON public.ca_collusion_signals;
CREATE TRIGGER a_horse_pair_is_never_a_collusion_signal
  BEFORE INSERT OR UPDATE OF user_a, user_b ON public.ca_collusion_signals
  FOR EACH ROW EXECUTE FUNCTION smarter_private.ca_collusion_signals_refuses_a_horse_pair();

COMMIT;
