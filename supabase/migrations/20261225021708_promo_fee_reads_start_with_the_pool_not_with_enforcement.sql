-- A promo's fee total is read from the day its pool opened, not from the day the
-- promo rules began.
--
-- fn_ca_promo_fee_events totals the fees one member paid inside one interval. It
-- read that member's postings from LEAST(interval start, enforced_from), and
-- enforced_from is a fixed day (2026-11-17), so each read grew with every day the
-- rules stayed on. Nearly every Horse rebuy, add-on and buy-in with an open promo
-- runs it. Read on production 2026-12-25: 7,957 postings and 39,149 pages for one
-- Horse to use 715 of them; process_tournament_rebuy averaged 35,975 pages a
-- call over 105,899 calls. Add-on breaks end with Horses unserved
-- (AddOnBreakLeftHorsesUnserved) and buy-ins pass their 3 s limit
-- (SeatOperationSlowP95).
--
-- The old rows were read only to refuse a fee whose hand has no clock. A fee is
-- posted after its hand is accepted (10,548 of 10,548 on 2026-12-25), so a posting
-- more than a day older than the interval was earned before it and cannot change
-- the answer. A missing clock inside that day still refuses.
--
-- Same answer: 40 open accounts, 9,833 fee rows, identical both ways (read on the
-- body before 20261224210848, which changed only which entry fees count).
-- Replaces one function body. It writes no row and locks no table.
-- @replaces-md5: public.fn_ca_promo_fee_events(uuid,uuid,timestamp with time zone,timestamp with time zone)=c40f7e189402509a2f1c2b549245c24d
-- @live-proof: (SELECT position('SELECT p_from - interval ''1 day'' AS posted_from' in prosrc) > 0 AND position('LEAST(p_from' in prosrc) = 0 AND position('ENTRY_FEES_COUNT_AT_START_20261224' in prosrc) > 0 AND prosecdef AND proacl::text='{postgres=X/postgres}' FROM pg_proc WHERE oid='public.fn_ca_promo_fee_events(uuid,uuid,timestamptz,timestamptz)'::regprocedure)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_events(p_club uuid, p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(earned_at timestamp with time zone, fee_credit numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH cash AS MATERIALIZED (
  -- Choose between the member's own postings and the global clock window by
  -- measuring both, at every history size. Until 20261122 a member with 16,385
  -- lifetime fees was sent to the clock window unmeasured: 271 of 558 open
  -- accounts then probed every hand the platform accepted since their first
  -- grant (1,001,547 clocks for 1,483 of their own fees) and timed out inside
  -- hand post-commit envelopes (incident 9408cfd4).
  -- A fee is posted after its hand is accepted, never before it (70,590 of
  -- 70,590 measured; the latest clock trails its posting by 0.24 s), so the
  -- member's postings are read from one day before the interval starts. An older
  -- posting was earned before the interval, whatever its clock says or lacks, so
  -- it cannot change the answer. Never start at the enforcement date: that is a
  -- fixed day, so every read grew with each day the promo rules stayed on
  -- (2026-12-25: 7,957 postings read to use 715).
  WITH posting_floor AS MATERIALIZED (
    SELECT p_from - interval '1 day' AS posted_from
  ), member_size AS MATERIALIZED (
    SELECT count(*) AS n FROM (
      SELECT 1 FROM public.rake_attributions
      WHERE player_id=p_user AND created_at>=(SELECT posted_from FROM posting_floor) LIMIT 16385
    ) probe
  ), route AS MATERIALIZED (
    SELECT CASE
      WHEN n<257 THEN false
      ELSE NOT EXISTS (
        SELECT 1 FROM public.hand_atomic_commits c WHERE c.committed_at>=p_from AND c.committed_at<p_to
        OFFSET (SELECT n FROM member_size) LIMIT 1
      ) AND NOT EXISTS (
        SELECT 1 FROM public.ca_promo_cash_hand_clocks c WHERE c.accepted_at>=p_from AND c.accepted_at<p_to
        OFFSET (SELECT n FROM member_size) LIMIT 1
      )
    END AS use_clock_window FROM member_size
  )
  SELECT COALESCE(h.accepted_at,CASE WHEN isfinite(original.committed_at) THEN original.committed_at END,a.created_at) AS earned_at,
    CASE WHEN h.hand_id IS NULL AND (original.committed_at IS NULL OR NOT isfinite(original.committed_at))
      AND a.rake_amount<>0 AND a.created_at>=(SELECT enforced_from FROM public.ca_promo_play_through_settings WHERE id)
      THEN public.fn_ca_promo_cash_fee_clock_missing(a.hand_id) ELSE a.rake_amount END AS fee_credit
  FROM public.rake_attributions a
  LEFT JOIN public.ca_promo_cash_hand_clocks h ON h.hand_id=a.hand_id
  LEFT JOIN LATERAL (
    SELECT o.committed_at FROM public.hand_atomic_commits o
    WHERE h.hand_id IS NULL AND o.hand_id=a.hand_id
    LIMIT 1
  ) original ON true
  WHERE NOT (SELECT use_clock_window FROM route) AND a.player_id=p_user AND a.club_id=p_club
    AND a.created_at>=(SELECT posted_from FROM posting_floor)
    AND (a.created_at<p_to OR h.accepted_at<p_to OR original.committed_at<p_to)
  UNION ALL
  SELECT by_clock.earned_at,by_clock.fee_credit FROM (
    -- A retained clock outranks the original commit, even if that commit is
    -- outside the interval or was pruned. Seek by the actual earned timestamp.
    SELECT clock.earned_at,a.rake_amount AS fee_credit
    FROM (
      SELECT h.hand_id,h.accepted_at AS earned_at
      FROM public.ca_promo_cash_hand_clocks h
      WHERE h.accepted_at>=p_from AND h.accepted_at<p_to
      UNION ALL
      SELECT original.hand_id,original.committed_at
      FROM public.hand_atomic_commits original
      WHERE original.committed_at>=p_from AND original.committed_at<p_to
        AND isfinite(original.committed_at)
        AND NOT EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks h
                       WHERE h.hand_id=original.hand_id)
      -- Visit adjacent B-tree keys together across the global time window.
      ORDER BY hand_id
    ) clock
    CROSS JOIN LATERAL (
      -- Probe the unique (hand_id,player_id) key for each clock in the window.
      -- Keep the parameterized lookup so a skewed player cardinality cannot
      -- pull that player's entire attribution history through both clock joins.
      SELECT r.rake_amount FROM public.rake_attributions r
      WHERE r.hand_id=clock.hand_id AND r.player_id=p_user AND r.club_id=p_club
      OFFSET 0
    ) a
    UNION ALL
    -- Without either clock the attribution timestamp is the legacy fallback.
    -- A nonzero post-enforcement fee with no clock must still refuse even
    -- when its posting shortly predates the interval, by the same one day as
    -- the member route. Retain the materialization barrier so the caller's
    -- earned-at filter cannot erase the integrity check.
    SELECT a.created_at,
      CASE WHEN a.rake_amount<>0 AND a.created_at>=s.enforced_from
           THEN public.fn_ca_promo_cash_fee_clock_missing(a.hand_id)
           ELSE a.rake_amount END
    FROM public.rake_attributions a
    CROSS JOIN (SELECT (SELECT enforced_from FROM public.ca_promo_play_through_settings WHERE id) AS enforced_from) s
    WHERE a.player_id=p_user AND a.club_id=p_club
      AND a.created_at>=p_from - interval '1 day' AND a.created_at<p_to
      AND NOT EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks h WHERE h.hand_id=a.hand_id)
      AND NOT EXISTS(SELECT 1 FROM public.hand_atomic_commits original WHERE original.hand_id=a.hand_id
                     AND isfinite(original.committed_at))
    UNION ALL
    -- The old upper bound also admitted a missing clock with a minus-infinity
    -- original before p_to even when its attribution was posted later.
    SELECT a.created_at,public.fn_ca_promo_cash_fee_clock_missing(a.hand_id)
    FROM public.hand_atomic_commits original
    JOIN public.rake_attributions a ON a.hand_id=original.hand_id
    WHERE original.committed_at='-infinity'::timestamptz AND original.committed_at<p_to
      AND a.created_at>=p_to AND a.created_at>=(SELECT enforced_from FROM public.ca_promo_play_through_settings WHERE id)
      AND a.player_id=p_user AND a.club_id=p_club AND a.rake_amount<>0
      AND NOT EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks h WHERE h.hand_id=original.hand_id)
  ) by_clock WHERE (SELECT use_clock_window FROM route)
 ), sources AS MATERIALIZED (
  SELECT s.id,s.rake_record_id,s.tournament_id,s.charged_at,s.rake_credit
   FROM public.accounting_tournament_fee_sources s
   WHERE s.club_id=p_club AND s.player_id=p_user AND s.charged_at>=p_from AND s.charged_at<p_to AND NOT EXISTS(SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts fee WHERE fee.charge_ledger_id=s.source_charge_ledger_id)
   -- ENTRY_FEES_COUNT_AT_START_20261224: before the start an entry can still be handed back.
   AND EXISTS(SELECT 1 FROM public.tournaments t WHERE t.id=s.tournament_id AND t.started_at IS NOT NULL)
 ), unregistered AS MATERIALIZED (
  SELECT u.tournament_id,u.fee_source_rake_record_ids,r.metadata
   FROM public.tournament_unregistration_receipts u
   CROSS JOIN LATERAL unnest(u.fee_reversal_ids) n(id)
   JOIN public.rake_records r ON r.id=n.id
   WHERE u.user_id=p_user AND u.fees_reversed>0
    AND u.tournament_id IN(SELECT s.tournament_id FROM sources s)
    AND r.tournament_id=u.tournament_id AND r.is_tournament AND r.rake_amount<0
    AND r.source='fn_unregister_from_tournament' AND r.metadata->>'user_id'=p_user::text
 ), cancelled AS MATERIALIZED (
  SELECT c.tournament_id,r.metadata FROM public.tournament_cancellation_receipts c
   CROSS JOIN LATERAL unnest(c.fee_reversal_ids) n(id)
   JOIN public.rake_records r ON r.id=n.id
   WHERE c.total_rake_after=0 AND c.fees_reversed=c.total_rake_before
    AND c.tournament_id IN(SELECT s.tournament_id FROM sources s)
    AND r.tournament_id=c.tournament_id AND r.is_tournament AND r.rake_amount<0
    AND r.source IN('atomic_cancel_tournament','operator_abort_tournament')
    AND r.metadata->>'user_id'=p_user::text
 )
 SELECT c.earned_at,c.fee_credit FROM cash c WHERE c.earned_at>=p_from AND c.earned_at<p_to
 UNION ALL
 SELECT s.charged_at,s.rake_credit FROM sources s
  WHERE NOT EXISTS(SELECT 1 FROM unregistered u WHERE u.tournament_id=s.tournament_id
   AND s.rake_record_id=ANY(u.fee_source_rake_record_ids)
   AND (u.metadata->>'original_rake_record_id'=s.rake_record_id::text
    OR COALESCE((u.metadata->'original_rake_record_ids') ? s.rake_record_id::text,false)))
  AND NOT EXISTS(SELECT 1 FROM cancelled c WHERE c.tournament_id=s.tournament_id
   AND (c.metadata->>'original_rake_record_id'=s.rake_record_id::text
    OR COALESCE((c.metadata->'original_rake_record_ids') ? s.rake_record_id::text,false)))
 UNION ALL SELECT paid.earned_at,paid.fee_credit FROM public.fn_ca_promo_original_entry_fee_events(p_club,p_user,p_from,p_to) paid;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_fee_events(uuid,uuid,timestamptz,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_ca_promo_fee_events
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_fee_events(
    gen_random_uuid(), gen_random_uuid(), clock_timestamp() - interval '1 hour', clock_timestamp());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
