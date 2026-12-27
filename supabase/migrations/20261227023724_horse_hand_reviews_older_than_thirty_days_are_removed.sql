-- 20261227023724_horse_hand_reviews_older_than_thirty_days_are_removed
--
-- @replaces-md5: public.sp_prune_horse_hand_reviews()=07892179373ea69b76f162af087963be
-- @live-proof: SELECT to_regprocedure('smarter_private.prune_horse_hand_reviews(integer)') IS NOT NULL AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'horse-hand-reviews-prune' AND active)
-- @probe-exempt: smarter_private.prune_horse_hand_reviews retention of settled Horse-only reviews by pg_cron, no money; played on an isolated PostgreSQL in tests/horse-hand-reviews-older-than-thirty-days-are-removed.law.test.ts
-- @probe-exempt: public.sp_prune_horse_hand_reviews loses its two unfinishable statements and keeps three plain deletes by day; the same law plays it
--
-- WHAT WAS WRONG. A Horse hand review is kept 30 days (20260826144505). The clean-up
-- ran once per engine start and first joined every disposal certificate (33.8 million)
-- to every review (4.2 million) and sorted them, to find 250. The caller allows 8
-- seconds. All seven runs of December 25 and 26 were cancelled, so nothing after that
-- statement ran either. The table went back to September 12 and held 7.9 GB. Even a
-- run that finished removed 250 rows, against about 12,000 new ones a day.
--
-- WHAT THIS CHANGES. The clean-up walks the reviews themselves, oldest first, by the
-- index on played_at, 1,500 a run, every two minutes: a million a day. It remembers
-- where it stopped, because a review whose hand has no certificate stays (a hand a
-- person played is kept) and would otherwise hold the front of the line for ever. At
-- the end it goes back 30 days and looks at those again, for certificates that came late.
-- The 250-hand erasing of raw cards goes: the hand's own disposal and the table's
-- write guard already do it for every certified hand.
--
-- WHAT DOES NOT CHANGE. The 30 days, and which review may go: the table's own guard
-- refuses any delete of a review younger than 30 days or without its certificate.
-- The per-day totals (horse_review_rollup) are not touched. Every reader of single
-- reviews looks back 30 days or less.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE smarter_private.horse_hand_review_prune_cursor (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  played_at timestamptz NOT NULL DEFAULT '-infinity'
);
ALTER TABLE smarter_private.horse_hand_review_prune_cursor ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.horse_hand_review_prune_cursor FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO smarter_private.horse_hand_review_prune_cursor DEFAULT VALUES;
COMMENT ON TABLE smarter_private.horse_hand_review_prune_cursor IS
  'Where smarter_private.prune_horse_hand_reviews stopped. One row.';

CREATE FUNCTION smarter_private.prune_horse_hand_reviews(p_limit integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, smarter_private
AS $function$
DECLARE
  v_limit integer := greatest(least(coalesce(p_limit, 0), 5000), 1);
  v_from timestamptz;
  v_to timestamptz;
  v_seen integer;
  v_deleted integer;
BEGIN
  SELECT c.played_at INTO v_from FROM smarter_private.horse_hand_review_prune_cursor c
   WHERE c.id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 0; END IF;

  -- One page by the index on played_at. Reviews of one instant stay on one page.
  SELECT count(*), max(p.played_at) INTO v_seen, v_to
    FROM (SELECT r.played_at FROM public.horse_hand_reviews r
           WHERE r.played_at > v_from AND r.played_at < now() - interval '30 days'
           ORDER BY r.played_at LIMIT v_limit) p;
  IF v_seen = 0 THEN
    UPDATE smarter_private.horse_hand_review_prune_cursor
       SET played_at = now() - interval '60 days' WHERE id;
    RETURN 0;
  END IF;

  DELETE FROM public.horse_hand_reviews r
   WHERE r.played_at > v_from AND r.played_at <= v_to
     AND r.created_at < now() - interval '30 days'
     AND smarter_private.horse_review_raw_disposable(r.hand_id, r.table_id, r.played_at);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  UPDATE smarter_private.horse_hand_review_prune_cursor SET played_at = v_to WHERE id;
  RETURN v_deleted;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.prune_horse_hand_reviews(integer)
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION smarter_private.prune_horse_hand_reviews(integer) IS
  'Removes one page of Horse hand reviews older than 30 days whose hand is certified as settled, oldest first, and remembers where it stopped. The table guard refuses anything else.';

DO $daily$
DECLARE
  v_fn constant regprocedure := 'public.sp_prune_horse_hand_reviews()'::regprocedure;
  v_acl aclitem[] := (SELECT proacl FROM pg_catalog.pg_proc WHERE oid = v_fn);
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = v_fn) <> '07892179373ea69b76f162af087963be' THEN
    RAISE EXCEPTION 'sp_prune_horse_hand_reviews is not the body this migration read' USING ERRCODE = '55000';
  END IF;
  EXECUTE $create$
CREATE OR REPLACE FUNCTION public.sp_prune_horse_hand_reviews()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '20s'
AS $body$
declare m int; k int; j int;
begin
  -- The reviews themselves: smarter_private.prune_horse_hand_reviews, by pg_cron.
  delete from horse_daily_nets where day < current_date - 180;
  get diagnostics m = row_count;
  delete from horse_daily_play where day < current_date - 180;
  get diagnostics k = row_count;
  delete from horse_tournament_daily where day < current_date - 180;
  get diagnostics j = row_count;
  return m + k + j;
end $body$
$create$;
  IF (SELECT proacl FROM pg_catalog.pg_proc WHERE oid = v_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'sp_prune_horse_hand_reviews changed who may call it' USING ERRCODE = '55000';
  END IF;
END
$daily$;
REVOKE ALL ON FUNCTION public.sp_prune_horse_hand_reviews() FROM PUBLIC, anon, authenticated;

-- periodic-work: retention is the product here: reviews are kept 30 days and old ones are removed on a clock; nothing upstream failed or is being caught up.
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'horse-hand-reviews-prune',
      '1-59/2 * * * *',
      $job$SET statement_timeout = '15s'; SET lock_timeout = '1s'; SELECT smarter_private.prune_horse_hand_reviews(1500);$job$
    );
  END IF;
END
$cron$;

COMMIT;
