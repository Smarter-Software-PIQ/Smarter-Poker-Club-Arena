-- @live-proof: (SELECT public.fn_cash_hourly_table_settle() = interval '30 minutes' AND to_regprocedure('public.fn_cash_hourly_slot_plan()') IS NOT NULL AND (SELECT count(*) FROM public.fn_cash_hourly_slot_plan() WHERE drains) = (SELECT greatest(0, count(*) FILTER (WHERE occupied) - coalesce(max(budget), 0)) FROM public.fn_cash_hourly_slot_plan()) AND NOT EXISTS (SELECT 1 FROM public.fn_cash_hourly_slot_plan() d, public.fn_cash_hourly_slot_plan() k WHERE d.drains AND NOT d.settled AND k.occupied AND NOT k.drains AND k.settled) AND position('p.drains' IN pg_get_functiondef('public.fn_cash_hourly_table_excess(uuid)'::regprocedure)) > 0 AND position('p.drains' IN pg_get_functiondef('public.fn_cash_hourly_table_drain_candidate()'::regprocedure)) > 0 AND position('pl.occupied AND pl.settled' IN pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_slot_plan()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_cash_hourly_slot_plan()', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_cash_hourly_slot_plan()', 'EXECUTE') AND (SELECT hourly_fingerprint IS NOT NULL FROM public.fn_lightning_admission_policy()))
-- 20261201152918_a_new_table_holds_its_slot_for_thirty_minutes.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A NEW TABLE HOLDS ITS SLOT FOR THIRTY MINUTES.
--
-- Dan, 2026-11-29: "WHY AREN'T THEIR 2 OR 3 TABLES RUNNING FOR THE POPULAR
-- GAMES, WITH WAITING LISTS?" and "GAMES SHOULD BE CONSOLIDATED INTO SMALLER
-- GAMES WITH MORE PLAYER IN EACH GAME". 2026-12-01 09:19 Chicago: build the
-- churn fixes (a new table that vanishes minutes later; a low-ranked game that
-- starts and is drained within minutes).
--
-- WHAT PRODUCTION SHOWED (read 2026-12-01 15:00-15:20 UTC):
--   * 129 hourly-cap closures in 24 hours; 30 closed a table under 15 minutes
--     old, 40 under 30 minutes. 28 of the 30 were a popular game's new feeder
--     (PLO6 0.10/0.25, PLO4 0.25/0.50, PLO5 1/2 Madness, NLH 0.05/0.10 ...),
--     closed 4 to 8 minutes after it opened, with the hour's cap unchanged.
--   * 25 of the 30 had another table open during their short life. Example:
--     at 18:07:02 Chicago PLO6 0.10/0.25 (15 tables played by people in 7
--     days) and NLH 0.05/0.10 (22) each opened a feeder. Both seated; the floor
--     was one over; PLO6's 5-minute-old feeder ranked worst and was closed at
--     18:12:27 with its Horses cashed out.
--   * NLH 0.50/1.00 Lightning filled to five, switched to Lightning at 19:20
--     and its only table was drained at 19:22.
--
-- WHY IT BROKE. 20261129225316 lets a table that outranks the worst kept
-- Horse-only table take that table's slot, and drains the worst ranked table
-- whatever its age. On a full floor every arriving table that outranks the
-- bottom displaces it, and nothing stopped the bottom from being a table that
-- had itself arrived minutes earlier: feeders ping-pong between the popular
-- games and a low-ranked game's start is closed as soon as anything arrives.
--
-- THE RULE NOW, in fn_cash_hourly_slot_plan, the one plan every hourly door
-- reads:
--   * A Horse-only table is SETTLED once it has run 30 minutes
--     (fn_cash_hourly_table_settle(), the one place the number lives).
--   * An empty table takes a slot by rank (yields) only from a worse ranked
--     table that is settled.
--   * When the floor is over its budget, the tables that drain are the worst
--     ranked SETTLED tables first; an unsettled table drains only if every
--     settled one is already draining (the cap stays a hard cap).
--   * The rank itself (most played games first, 20261129225316) is unchanged.
-- fn_cash_hourly_table_excess and fn_cash_hourly_table_drain_candidate read the
-- plan's new `drains`; fn_cash_hourly_feeder_admissible's ranked branch
-- compares only against settled tables, as the plan's yields does.
-- A person is never gated by any of this; human tables are not ranked.
--
-- Functions only, no table DDL, no hot-table lock, no money moves. Every
-- predecessor is md5-pinned and fails closed if it drifted. Native proof:
-- scripts/ci/test-a-new-table-holds-its-slot-for-thirty-minutes-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE f record;
BEGIN
 FOR f IN SELECT * FROM (VALUES
  ('fn_cash_hourly_slot_plan()', 'dcc271d32835a0913b73544c4e0fb894'),
  ('fn_cash_hourly_table_excess(uuid)', '023a6685200f031bae553aa3945ecbe5'),
  ('fn_cash_hourly_table_drain_candidate()', 'ee25291e8e33a43302108b60a9473dd7'),
  ('fn_cash_hourly_feeder_admissible(uuid)', '99ce08fdbb49ef18354af4eee02e5307')
 ) expected(signature, digest) LOOP
  IF to_regprocedure('public.' || f.signature) IS NULL OR
     md5(pg_get_functiondef(to_regprocedure('public.' || f.signature))) IS DISTINCT FROM f.digest THEN
   RAISE EXCEPTION 'slot_settle_predecessor_changed:%', f.signature;
  END IF;
 END LOOP;
END $preimage$;

-- THE ONE PLACE THE NUMBER LIVES.
CREATE FUNCTION public.fn_cash_hourly_table_settle()
 RETURNS interval
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
 -- A NEW TABLE HOLDS ITS SLOT FOR THIRTY MINUTES (20261201152918).
 SELECT interval '30 minutes';
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_settle() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_settle() TO service_role;

-- The plan gains two columns, so it is dropped and recreated (no object
-- depends on it: pg_depend read 2026-12-01).
DROP FUNCTION public.fn_cash_hourly_slot_plan();

CREATE FUNCTION public.fn_cash_hourly_slot_plan()
 RETURNS TABLE(table_id uuid, game_id uuid, occupied boolean, n bigint, budget bigint, yields boolean, deep boolean, played bigint, last_played numeric, ordinal bigint, settled boolean, drains boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- THE MOST PLAYED GAMES GET THE TABLES (20261129225316). One row per counted
 -- Horse-only table (occupied: its rank n against the cap's budget) and one per
 -- empty cluster table that could start (yields: it ranks above a worse kept
 -- Horse-only table while the floor is not over its cap). The order: a game's
 -- first three tables before any fourth, then the game with more tables a
 -- person sat at in 7 days, then the game a person played last, then the
 -- game's own order, then age.
 --
 -- A NEW TABLE HOLDS ITS SLOT FOR THIRTY MINUTES (20261201152918). A table is
 -- settled once it has run fn_cash_hourly_table_settle(). An empty table yields
 -- only over a worse ranked SETTLED table, and the tables that drain (drains)
 -- are the worst ranked settled tables first, an unsettled one only when every
 -- settled one already drains.
 WITH census AS MATERIALIZED (
  SELECT c.table_id, c.humans, c.opened_at FROM public.fn_cash_hourly_table_census() c),
 counted AS MATERIALIZED (
  SELECT c.table_id, c.humans FROM census c
    LEFT JOIN public.cash_hourly_table_origins o USING (table_id)
   WHERE NOT (coalesce(o.human_started, false) AND c.humans > 0)),
 opening AS MATERIALIZED (
  SELECT tb.id, tb.cluster_id FROM public.tables tb
   WHERE tb.cluster_id IS NOT NULL AND tb.role = 'feeder' AND tb.lifecycle = 'opening'
     AND tb.status IN ('waiting', 'running', 'active') AND NOT coalesce(tb.is_deleted, false)
     AND tb.tournament_id IS NULL AND NOT coalesce(tb.is_spins, false)
     AND NOT EXISTS (SELECT 1 FROM public.table_seats ts WHERE ts.table_id = tb.id AND ts.left_at IS NULL)),
 pop AS MATERIALIZED (SELECT * FROM public.fn_cash_game_popularity()),
 room AS MATERIALIZED (
  SELECT r.table_cap AS cap,
         (SELECT count(*) FROM counted) AS occupied,
         (SELECT count(*) FROM opening) AS reserved,
         greatest(0, r.table_cap - (SELECT count(*) FROM counted WHERE humans > 0))::bigint AS budget
    FROM public.fn_cash_hourly_table_range() r),
 live AS MATERIALIZED (
  SELECT c.table_id, t.cluster_id AS game_id, c.humans, c.opened_at,
         row_number() OVER (PARTITION BY coalesce(t.cluster_id, c.table_id)
                            ORDER BY (c.humans > 0) DESC, c.opened_at NULLS LAST, c.table_id) AS ordinal
    FROM census c JOIN public.tables t ON t.id = c.table_id),
 ranked AS MATERIALIZED (
  SELECT l.table_id, l.game_id, l.ordinal, l.opened_at,
         l.ordinal > 3 AS deep,
         coalesce(p.human_tables_7d, 0)::bigint AS played,
         coalesce(extract(epoch FROM p.last_human_at), 0)::numeric AS last_played,
         coalesce(l.opened_at <= clock_timestamp() - public.fn_cash_hourly_table_settle(), true) AS settled
    FROM live l LEFT JOIN pop p ON p.game_id = l.game_id
   WHERE l.humans = 0 AND EXISTS (SELECT 1 FROM counted k WHERE k.table_id = l.table_id)),
 numbered AS MATERIALIZED (
  SELECT r.*, row_number() OVER (ORDER BY r.deep, r.played DESC, r.last_played DESC, r.ordinal,
                                          r.opened_at NULLS LAST, r.table_id) AS n
    FROM ranked r),
 drain_order AS MATERIALIZED (
  SELECT nb.table_id,
         row_number() OVER (ORDER BY nb.settled DESC, nb.n DESC) AS k,
         greatest(0, count(*) OVER () - (SELECT rm.budget FROM room rm)) AS over
    FROM numbered nb),
 candidates AS MATERIALIZED (
  SELECT e.table_id, e.game_id, e.is_opening, e.ordinal, e.ordinal > 3 AS deep,
         coalesce(p.human_tables_7d, 0)::bigint AS played,
         coalesce(extract(epoch FROM p.last_human_at), 0)::numeric AS last_played
    FROM (SELECT tb.id AS table_id, tb.cluster_id AS game_id,
                 EXISTS (SELECT 1 FROM opening o WHERE o.id = tb.id) AS is_opening,
                 (SELECT count(*) FROM live l WHERE l.game_id = tb.cluster_id)
                 + (SELECT count(*) FROM opening o WHERE o.cluster_id = tb.cluster_id AND o.id <> tb.id)
                 + 1 AS ordinal
            FROM public.tables tb
           WHERE tb.cluster_id IS NOT NULL AND tb.tournament_id IS NULL
             AND NOT coalesce(tb.is_spins, false) AND NOT coalesce(tb.is_template, false)
             AND NOT coalesce(tb.is_deleted, false) AND tb.status IN ('waiting', 'running')
             AND coalesce(tb.lifecycle, '') NOT IN ('closed', 'breaking')
             AND NOT EXISTS (SELECT 1 FROM census c WHERE c.table_id = tb.id)) e
    LEFT JOIN pop p ON p.game_id = e.game_id)
 SELECT nb.table_id, nb.game_id, true, nb.n, rm.budget, false,
        nb.deep, nb.played, nb.last_played, nb.ordinal, nb.settled,
        d.k <= d.over
   FROM numbered nb JOIN drain_order d USING (table_id) CROSS JOIN room rm
 UNION ALL
 SELECT cd.table_id, cd.game_id, false, NULL::bigint, rm.budget,
        rm.occupied + rm.reserved - CASE WHEN cd.is_opening THEN 1 ELSE 0 END <= rm.cap
        AND EXISTS (SELECT 1 FROM numbered nb
                     WHERE nb.settled
                       AND ROW(nb.deep, -nb.played, -nb.last_played, nb.ordinal)
                         > ROW(cd.deep, -cd.played, -cd.last_played, cd.ordinal)),
        cd.deep, cd.played, cd.last_played, cd.ordinal, NULL::boolean, false
   FROM candidates cd CROSS JOIN room rm;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_slot_plan() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_slot_plan() TO service_role;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_excess(p_table_id uuid)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- The Horse-only tables the floor drains past its budget: the least played
 -- SETTLED tables first (20261129225316, 20261201152918).
 SELECT EXISTS(SELECT 1 FROM public.fn_cash_hourly_slot_plan() p
                WHERE p.table_id = p_table_id AND p.occupied AND p.drains);
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_drain_candidate()
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
 v_candidate uuid;
BEGIN
 -- Short-circuit before running the floor census when caps are disabled or
 -- floor closure pacing is active (incident 1e532243).
 IF NOT public.fn_cash_hourly_table_enabled()
    OR EXISTS(SELECT 1 FROM public.cash_hourly_table_pacing
              WHERE scope = 'floor' AND next_close_at > clock_timestamp()) THEN
  RETURN NULL;
 END IF;
 -- THE LEAST PLAYED SETTLED TABLE GOES FIRST (20261129225316, 20261201152918):
 -- a table that opened less than fn_cash_hourly_table_settle() ago goes only
 -- when every settled table already drains.
 SELECT p.table_id INTO v_candidate
   FROM public.fn_cash_hourly_slot_plan() p
  WHERE p.occupied AND p.drains
  ORDER BY p.settled DESC, p.n DESC, p.table_id DESC
  LIMIT 1;
 RETURN v_candidate;
END;
$function$;

-- The feeder opener's ranked branch compares against the same tables the
-- plan's yields does: settled ones only. Replaced byte for byte, exactly once.
DO $feeder$
DECLARE
  s text;
  anchor constant text := $a$           WHERE pl.occupied
             AND ROW(pl.deep, -pl.played, -pl.last_played, pl.ordinal)$a$;
  repl constant text := $r$           WHERE pl.occupied AND pl.settled
             AND ROW(pl.deep, -pl.played, -pl.last_played, pl.ordinal)$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'the ranked branch of fn_cash_hourly_feeder_admissible must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $feeder$;

-- @probe-for: public.fn_cash_hourly_slot_plan
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_cash_hourly_slot_plan();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_table_settle
DO $probe$
BEGIN
  PERFORM public.fn_cash_hourly_table_settle();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_table_excess
DO $probe$
BEGIN
  PERFORM public.fn_cash_hourly_table_excess(coalesce((SELECT p.table_id FROM public.fn_cash_hourly_slot_plan() p WHERE p.occupied ORDER BY p.n DESC LIMIT 1), gen_random_uuid()));
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_table_drain_candidate
DO $probe$
BEGIN
  PERFORM public.fn_cash_hourly_table_drain_candidate();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_feeder_admissible
DO $probe$
BEGIN
  PERFORM public.fn_cash_hourly_feeder_admissible(coalesce((SELECT cg.id FROM public.cash_games cg WHERE cg.enabled ORDER BY cg.id LIMIT 1), gen_random_uuid()));
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
