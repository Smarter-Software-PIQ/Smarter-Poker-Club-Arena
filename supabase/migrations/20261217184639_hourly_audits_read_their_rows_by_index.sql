-- 20261217184639_hourly_audits_read_their_rows_by_index
-- @live-proof: ((SELECT count(*) = 5 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('idx_tournament_payouts_paid_positive', 'idx_rake_records_satellite_seat_by_satellite', 'idx_tables_union_game_live', 'idx_tables_private_union_visible', 'idx_tournaments_private_union_visible') AND i.indisvalid AND i.indisready AND i.indislive) AND to_regclass('public.idx_tournament_payouts_paid_money') IS NULL AND to_regclass('public.idx_user_daily_challenges_daily_streak') IS NULL AND (SELECT pg_catalog.pg_get_functiondef('public.fn_satellite_conservation_audit(integer)'::regprocedure) LIKE '%ANY (ARRAY(SELECT sats.id::text FROM sats))%'))
--
-- THE HOURLY AUDITS READ THEIR ROWS BY INDEX (2026-12-17, Lane E of the 2XL swarm)
--
-- Incident: "Unintended Delay Between Hands" after the 2026-12-13 move from
-- Supabase 4XL (64 GB RAM) to 2XL (32 GB). The working set no longer fits in
-- memory, so every page an hourly audit touches that is not cached is a disk
-- read that competes with hand commits. Measured today (EXPLAIN ANALYZE,
-- BUFFERS, one rolled-back transaction per check) inside
-- fn_ca_conservation_sweep (cron :19, 62 s and 2.2 GB of reads per run):
--
--   fn_union_governance_check         21.6 s  197,861 blocks read
--     three branches walk every union table / tournament ever made:
--     idx_tables_union_id (945,797 rows filtered away) twice and
--     idx_tournaments_union_id (839,757 rows) once, to count live union
--     games and private rows that still carry a union_id (both 0).
--   fn_satellite_conservation_audit   16.7 s (45 s cold) 8,039 blocks read
--     casts metadata->>'satellite_id' on every seat award ever written
--     (15,382 rake_records, 7,940 random heap pages) to find the day's.
--   fn_ca_payout_rows_without_money    4.3 s  51,246 blocks read
--     idx_tournament_payouts_paid_money can no longer be used: its predicate
--     says user_id IS NOT NULL, user_id is a NOT NULL column, and PostgreSQL
--     17 drops that qual from the query before it proves a partial index, so
--     no query can match the predicate (idx_scan 0 since 2026-12-13 and in the
--     snapshot epoch before it). The 3-day window became a parallel
--     sequential scan of tournament_payouts (422 MB).
--
-- Changes (indexes only change how rows are found, never which):
--   * idx_tournament_payouts_paid_positive (paid_at) WHERE amount > 0, the
--     same row set as the broken index (user_id is NOT NULL), and the broken
--     index is dropped (0 scans; it can only cost writes).
--   * idx_rake_records_satellite_seat_by_satellite on the seat award's
--     satellite_id text, and fn_satellite_conservation_audit reads the day's
--     satellites through it. Identity: fn_award_satellite_seat writes
--     satellite_id with jsonb_build_object from a uuid, so the stored text is
--     the canonical uuid text; 0 of 15,382 rows differ, and over 60 days of
--     satellites (1,282) the old and new reads return the same 10,419 rows
--     (EXCEPT both ways = 0). Its per-satellite correlated sum over
--     chip_ledger (an idempotency_key LIKE) becomes one grouped pass over the
--     same legs; the LIKE's '_' matched any one character, so the regex says
--     '.' there. Old and new bodies, run side by side over 60 days in one
--     rolled-back transaction, return the same 1,282 satellite balances in
--     every column (pool sum 1,047,226.90, 11,316 funded seats; EXCEPT ALL
--     both ways = 0).
--   * idx_tables_union_game_live, idx_tables_private_union_visible and
--     idx_tournaments_private_union_visible: partial indexes whose predicates
--     are the governance check's own WHERE clauses, so the check counts
--     exactly the same rows from indexes that hold only those rows (today: a
--     few live union tables and none of the private ones).
--   * idx_user_daily_challenges_daily_streak is dropped: its predicate
--     requires assigned_date ~ '^\d{4}-\d{2}-\d{2}$', no function and no
--     client query carries that clause, and it has 0 scans in every snapshot
--     epoch; it only cost a write per completed challenge.
--
-- The four other big zero-scan indexes were examined and KEPT: they back
-- union-close proofs and are pinned by preimage guards (see 20261212204344).
--
-- Hardening: tests/hourly-audits-read-their-rows-by-index.law.test.ts and
-- tests/a-partial-index-never-names-a-not-null-column.law.test.ts.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_payouts_paid_positive
  ON public.tournament_payouts (paid_at)
  WHERE amount > 0;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_rake_records_satellite_seat_by_satellite
  ON public.rake_records ((metadata ->> 'satellite_id'))
  WHERE source = 'fn_award_satellite_seat';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_union_game_live
  ON public.tables (id)
  WHERE union_id IS NOT NULL AND COALESCE(is_private, false) = false
    AND COALESCE(is_deleted, false) = false AND status NOT IN ('closed', 'deleted');

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_private_union_visible
  ON public.tables (id)
  WHERE COALESCE(is_private, false) AND union_id IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournaments_private_union_visible
  ON public.tournaments (id)
  WHERE COALESCE(is_private, false) AND union_id IS NOT NULL;

-- The two unusable indexes are dropped CONCURRENTLY, outside the transaction:
-- a plain DROP INDEX takes ACCESS EXCLUSIVE on tournament_payouts and
-- user_daily_challenges (scripts/ci/migration-table-size-and-lock-guard.mjs).
DROP INDEX CONCURRENTLY IF EXISTS public.idx_tournament_payouts_paid_money;

DROP INDEX CONCURRENTLY IF EXISTS public.idx_user_daily_challenges_daily_streak;

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $verify$
DECLARE v_name text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['idx_tournament_payouts_paid_positive', 'idx_rake_records_satellite_seat_by_satellite', 'idx_tables_union_game_live', 'idx_tables_private_union_visible', 'idx_tournaments_private_union_visible'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
                    WHERE c.relname = v_name AND c.relnamespace = 'public'::regnamespace
                      AND i.indisvalid AND i.indisready) THEN
      RAISE EXCEPTION 'index % is missing or invalid', v_name;
    END IF;
  END LOOP;
END
$verify$;

CREATE OR REPLACE FUNCTION public.fn_satellite_conservation_audit(p_hours integer DEFAULT 24)
 RETURNS TABLE(satellite_id uuid, satellite_name text, pool numeric, ticket_cost numeric, awardable integer, seats_funded integer, cash_paid numeric, unpaid_winners integer, excess_disbursed numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
WITH sat_base AS (
  SELECT s.id, s.name, s.prize_pool, s.satellite_seats, s.satellite_target_id
    FROM tournaments s
   WHERE s.satellite_target_id IS NOT NULL
     AND s.status = 'COMPLETED'
     AND s.ended_at > now() - make_interval(hours => GREATEST(COALESCE(p_hours,24),1))
),
-- THE SEAT LEGS ARE SUMMED ONCE, BY SATELLITE (2026-12-17). This was a
-- correlated sum over chip_ledger per satellite with an idempotency_key LIKE;
-- the same legs (prize_liability -> seat, tournament_buyin, key
-- 'tourney:<satellite>:seat:<anything>:pool<any one char>transfer', which is
-- exactly what that LIKE matched: its '_' matches any one character) are now
-- summed in one pass over idx_chip_ledger_satellite_pool_from.
seat_pool AS (
  SELECT l.from_entity_id AS sid, sum(l.amount) AS amt
    FROM chip_ledger l
   WHERE l.from_type = 'prize_liability'
     AND l.category = 'tournament_buyin'
     AND l.from_entity_id = ANY (ARRAY(SELECT b.id FROM sat_base b))
     AND l.idempotency_key ~ ('^tourney:' || l.from_entity_id::text || ':seat:.*:pool.transfer$')
   GROUP BY l.from_entity_id
),
sats AS (
  SELECT s.id, s.name,
         -- The collected pool. With an escrow row that is exact: what left it
         -- as prize plus what is still in it. Before escrow (Lane G,
         -- 2026-09-02): what is left in prize_pool plus every seat already
         -- paid out of it.
         COALESCE(
           (SELECT round(COALESCE(e.prize_out, 0) + COALESCE(e.prize_balance, 0), 2)
              FROM tournament_escrow e WHERE e.tournament_id = s.id),
           round(s.prize_pool::numeric + COALESCE(sp.amt, 0), 2)
         ) pool,
         COALESCE(s.satellite_seats, 0) g,
         round(COALESCE(t.buy_in_amount,0) + COALESCE(t.buy_in_fee,0), 2) ticket
    FROM sat_base s
    LEFT JOIN seat_pool sp ON sp.sid = s.id
    LEFT JOIN tournaments t ON t.id = s.satellite_target_id
),
fin AS (
  SELECT tp.tournament_id, count(*) n
    FROM tournament_players tp JOIN sats ON sats.id = tp.tournament_id
   WHERE tp.position IS NOT NULL GROUP BY 1
),
seatrows AS (
  -- a seat taken directly in the target event
  SELECT (r.metadata->>'satellite_id')::uuid sid, (r.metadata->>'user_id')::uuid uid
    FROM rake_records r
   WHERE r.source = 'fn_award_satellite_seat'
     -- READ BY ITS SATELLITE, NOT BY ITS SOURCE (2026-12-17). The cast of
     -- every seat award ever written (15,382 rows, 7,940 uncached heap pages,
     -- 45 s on the 2XL disk) was compared with the day's satellites. The
     -- writer, fn_award_satellite_seat, stores satellite_id with
     -- jsonb_build_object from a uuid, so the text is always the canonical
     -- uuid text (0 of 15,382 rows differ): the same rows, found through
     -- idx_rake_records_satellite_seat_by_satellite.
     AND r.metadata->>'satellite_id' = ANY (ARRAY(SELECT sats.id::text FROM sats))
  UNION
  -- a target-scoped ticket is the same seat, held rather than taken;
  -- a cancelled ticket comes back as cash and is counted there
  SELECT k.source_satellite_id, k.holder_id
    FROM tournament_tickets k
   WHERE k.source_satellite_id IN (SELECT id FROM sats)
     AND k.status IN ('issued', 'redeemed')
  UNION
  -- the payout journal names its source: this is the seat as the authority
  -- that paid it recorded it
  -- A CASH DELIVERY IS NOT A SEAT (2026-09-10): a capped winner paid in
  -- cash writes the same satellite_ticket payout row as a held ticket; the
  -- award row says which it was, and only seat/ticket is a funded seat.
  SELECT p.tournament_id, p.user_id
    FROM tournament_payouts p
    JOIN tournament_satellite_awards a
      ON a.payout_id = p.id
     AND a.delivery_kind IN ('seat', 'ticket')
   WHERE p.tournament_id IN (SELECT id FROM sats)
     AND p.source IN ('satellite_seat', 'satellite_ticket')
),
cash AS (
  SELECT wt.related_entity_id sid, wt.user_id uid, sum(wt.amount) amt
    FROM wallet_transactions wt
   WHERE wt.related_entity_id IN (SELECT id FROM sats)
     AND wt.category = 'prize' AND wt.type = 'credit'
   GROUP BY 1, 2
),
ack AS (
  SELECT b.tournament_id sid, sum(b.amount) amt
    FROM tournament_conservation_baseline b
   WHERE b.tournament_id IN (SELECT id FROM sats) GROUP BY 1
),
calc AS (
  SELECT s.id, s.name, s.pool, s.ticket,
         LEAST(GREATEST(s.g, CASE WHEN s.ticket > 0 THEN floor(s.pool / s.ticket)::int ELSE 0 END),
               COALESCE(f.n, 0)) awardable,
         COALESCE((SELECT count(*) FROM seatrows sr WHERE sr.sid = s.id), 0)::int seats_funded,
         COALESCE((SELECT sum(c.amt) FROM cash c WHERE c.sid = s.id), 0) cash_paid,
         COALESCE((SELECT a.amt FROM ack a WHERE a.sid = s.id), 0) acknowledged
    FROM sats s LEFT JOIN fin f ON f.tournament_id = s.id
),
bal AS (
  SELECT c.*,
         round(c.cash_paid + c.seats_funded * c.ticket - (c.pool + c.acknowledged), 2) excess,
         round(c.pool + c.acknowledged - (c.cash_paid + c.seats_funded * c.ticket), 2) undisbursed
    FROM calc c
),
unpaid AS (
  SELECT b.id sid, count(*) n
    FROM bal b
    JOIN tournament_players tp ON tp.tournament_id = b.id
   WHERE tp.position IS NOT NULL AND tp.position <= b.awardable
     AND NOT EXISTS (SELECT 1 FROM seatrows sr WHERE sr.sid = b.id AND sr.uid = tp.user_id)
     AND COALESCE((SELECT ca.amt FROM cash ca WHERE ca.sid = b.id AND ca.uid = tp.user_id), 0) = 0
   GROUP BY 1
)
SELECT b.id, b.name, b.pool, b.ticket, b.awardable, b.seats_funded, b.cash_paid,
       COALESCE(u.n, 0)::int, GREATEST(b.excess, 0)
  FROM bal b LEFT JOIN unpaid u ON u.sid = b.id
 WHERE (b.excess > 0.005 OR b.undisbursed > 0.005)
   AND NOT EXISTS (
     SELECT 1 FROM tournament_satellite_settlements h
      WHERE h.tournament_id = b.id
        AND h.pool = round((SELECT COALESCE(sum(p.amount), 0) FROM tournament_payouts p
                             WHERE p.tournament_id = b.id), 2)
        AND (SELECT count(*) FROM tournament_payouts p WHERE p.tournament_id = b.id)
            = h.ticket_award_count + CASE WHEN h.remainder > 0 THEN 1 ELSE 0 END
        AND (SELECT count(*) FROM tournament_satellite_awards a WHERE a.tournament_id = b.id)
            = h.ticket_award_count
        AND COALESCE((SELECT e.prize_balance FROM tournament_escrow e
                       WHERE e.tournament_id = b.id), 0) = 0);
$function$;

-- Grants restated exactly as production holds them (postgres, service_role).
REVOKE ALL ON FUNCTION public.fn_satellite_conservation_audit(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_satellite_conservation_audit(integer) TO service_role;

COMMIT;
