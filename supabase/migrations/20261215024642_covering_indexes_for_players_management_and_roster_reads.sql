-- @live-proof: (SELECT count(*) = 4 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('idx_ca_club_rake_daily_user_cover', 'idx_ca_club_member_tournament_fee_daily_cover', 'idx_member_record_daily_facts_club_user_cover', 'idx_tables_club_cash_night_parked') AND i.indisvalid AND i.indisready AND i.indislive)
-- 20261215024642_covering_indexes_for_players_management_and_roster_reads.sql
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-15 02:46:42 UTC.
--
-- ROOT-CAUSE COVERING & PARTIAL INDEXES FOR PLAYERS MANAGEMENT & LOBBY READS:
--   1. idx_ca_club_rake_daily_user_cover (ca_club_rake_daily_user, ~4 MB table):
--      Covers (club_id, day, user_id) INCLUDE (rake_cents) so
--      ca_club_member_fee_totals performs an Index-Only Scan instead of 600
--      random heap reads (790 ms -> ~2 ms).
--   2. idx_ca_club_member_tournament_fee_daily_cover (ca_club_member_tournament_fee_daily, ~7 MB table):
--      Covers (club_id, day, user_id) INCLUDE (fees) so ca_club_member_fee_totals
--      performs an Index-Only Scan instead of 665 random heap reads (775 ms -> ~2 ms).
--   3. idx_member_record_daily_facts_club_user_cover (member_record_daily_facts, ~63 MB table):
--      Covers (club_id, user_id) INCLUDE (accounting_cutoff, hands, net, is_mtt, played_on)
--      so ca_club_roster_rows hands aggregation and ca_club_members_cash_window
--      perform Index-Only Scans with zero sort and zero heap fetches instead of
--      5,083 random disk reads (2,636 ms -> <15 ms).
--   4. idx_tables_club_cash_night_parked (tables, partial index):
--      Covers StableHandExecutor.unparkTables
--      (club_id = ANY($1) AND tournament_id IS NULL AND settings->>'night_parked' = 'true'),
--      eliminating 3,656+ calls scanning 7,416+ closed tables per club (427 ms mean,
--      7.5 s max, 1.55M ms total DB time).

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_club_rake_daily_user_cover
  ON public.ca_club_rake_daily_user (club_id, day, user_id)
  INCLUDE (rake_cents);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_club_member_tournament_fee_daily_cover
  ON public.ca_club_member_tournament_fee_daily (club_id, day, user_id)
  INCLUDE (fees);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_member_record_daily_facts_club_user_cover
  ON public.member_record_daily_facts (club_id, user_id)
  INCLUDE (accounting_cutoff, hands, net, is_mtt, played_on);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_club_cash_night_parked
  ON public.tables (club_id)
  WHERE (tournament_id IS NULL AND (settings ->> 'night_parked') = 'true');

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $index_is_valid$
DECLARE
  v_valid_count integer;
BEGIN
  SELECT count(*)
    INTO v_valid_count
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname IN (
       'idx_ca_club_rake_daily_user_cover',
       'idx_ca_club_member_tournament_fee_daily_cover',
       'idx_member_record_daily_facts_club_user_cover',
       'idx_tables_club_cash_night_parked'
     )
     AND i.indisvalid
     AND i.indisready
     AND i.indislive;

  IF v_valid_count IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'players_management covering indexes missing or invalid (valid_count=%)', v_valid_count;
  END IF;
END $index_is_valid$;

COMMIT;
