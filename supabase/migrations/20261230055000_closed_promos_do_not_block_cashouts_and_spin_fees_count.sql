-- Owner direction (2026-12-30):
-- 1. When a player has lost, spent, returned, or unlocked all promo principal
--    and has no restricted promo profits remaining, deposits with no promo
--    chips have zero cashout requirements. fn_ca_promo_cashout_block now
--    returns 0 fees_left once no open promo grant or restricted promo profit
--    remains, while continuing to enforce the 4x requirement whenever any
--    promo grant or restricted promo profit is still open.
-- 2. Spin & Go tournaments embed their 8% fee inside buy_in_amount
--    (tournaments.buy_in_fee = 0), so ca_promo_event_fee_consumption_receipts
--    stores gross_fee = 0 while accounting_tournament_fee_sources records the
--    actual rake_credit. fn_ca_promo_fee_events previously excluded every
--    entry present in ca_promo_event_fee_consumption_receipts even when
--    gross_fee = 0, zeroing out all Spin & Go rake toward promo play-through.
--    Only exclude from accounting_tournament_fee_sources when gross_fee > 0.
-- 3. Bump fn_ca_promo_fee_state_signature so cached fee states recompute with
--    Spin & Go fees included.
-- @replaces-md5: public.fn_ca_promo_cashout_block(uuid,uuid)=69fc89c0a9b6c1f91578cafbe79006b2
-- @replaces-md5: public.fn_ca_promo_fee_events(uuid,uuid,timestamp with time zone,timestamp with time zone)=3173590903e735ad6a287dac074f0b42
-- @replaces-md5: public.fn_ca_promo_fee_state_signature(uuid,uuid)=a80dc1e239dc21ccb6c28a9e776bed6b
-- @live-proof: position('active_promo_only_20261230' in pg_get_functiondef('public.fn_ca_promo_cashout_block(uuid,uuid)'::regprocedure)) > 0 AND position('AND fee.gross_fee > 0' in pg_get_functiondef('public.fn_ca_promo_fee_events(uuid,uuid,timestamptz,timestamptz)'::regprocedure)) > 0 AND position('active_promo_spin_fees_20261230|' in pg_get_functiondef('public.fn_ca_promo_fee_state_signature(uuid,uuid)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_cashout_block(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '69fc89c0a9b6c1f91578cafbe79006b2' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_cashout_block(uuid,uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_fee_events(uuid,uuid,timestamp with time zone,timestamp with time zone)'::regprocedure)) IS DISTINCT FROM '3173590903e735ad6a287dac074f0b42' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_fee_events(uuid,uuid,timestamptz,timestamptz)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_fee_state_signature(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'a80dc1e239dc21ccb6c28a9e776bed6b' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_fee_state_signature(uuid,uuid)';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_cashout_block(p_club_id uuid, p_user_id uuid)
 RETURNS TABLE(fees_left numeric, promo_received numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  first_credit timestamptz;
  paid numeric;
BEGIN
  -- active_promo_only_20261230: once all promo principal is closed (lost, spent,
  -- returned, or unlocked) and no restricted promo profits remain, deposits with
  -- no promo chips have zero cashout fee requirements.
  fees_left := 0;
  promo_received := 0;
  IF NOT EXISTS (
       SELECT 1 FROM public.ca_promo_play_through_grants g
        WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND g.closed_at IS NULL
     )
     AND NOT EXISTS (
       SELECT 1
         FROM public.ca_promo_profit_custody c
         JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
        WHERE c.club_id = p_club_id AND c.user_id = p_user_id
          AND c.amount > 0 AND w.unlocked_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id
          )
     ) THEN
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT COALESCE(sum(g.amount), 0), min(g.granted_at)
    INTO promo_received, first_credit
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id AND g.user_id = p_user_id;
  IF first_credit IS NOT NULL THEN
    SELECT COALESCE(sum(e.fee_credit), 0) INTO paid
      FROM public.fn_ca_promo_fee_events(p_club_id, p_user_id, first_credit, clock_timestamp()) e;
    SELECT GREATEST(promo_received * 4 - GREATEST(paid - COALESCE(sum(u.fees_spent), 0), 0), 0)
      INTO fees_left
      FROM public.ca_promo_unlock_receipts u
      JOIN public.ca_promo_play_through_grants g ON g.id = u.grant_id
     WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND u.step = 'winnings';
  END IF;
  RETURN NEXT;
END;
$function$;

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
   -- Only exclude entries whose fee consumption receipt carries a positive gross_fee
   -- (Spin & Go entries record gross_fee = 0 because the 8% fee is embedded in buy_in_amount).
   WHERE s.club_id=p_club AND s.player_id=p_user AND s.charged_at>=p_from AND s.charged_at<p_to
     AND NOT EXISTS(SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts fee WHERE fee.charge_ledger_id=s.source_charge_ledger_id AND fee.gross_fee > 0)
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

CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_signature(p_club uuid, p_user uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
SELECT md5(
   'active_promo_spin_fees_20261230|' ||
   (SELECT count(*)::text FROM public.ca_promo_unlock_receipts u JOIN public.ca_promo_play_through_grants x ON x.id = u.grant_id
     WHERE x.club_id = p_club AND x.user_id = p_user) || '|' ||
   -- A late registration can post after the last cache read while the
   -- waiting count stays zero. Read this member's receipt index alone.
   (SELECT count(*)::text || ':' || COALESCE(extract(epoch FROM max(f.earned_at))::text, '')
      FROM public.ca_promo_event_fee_consumption_receipts f
     WHERE f.club_id = p_club AND f.player_id = p_user
       AND f.earned_at > clock_timestamp() - interval '7 days') || '|' ||
   -- Entries whose event has not started: when one starts, its fee begins to count.
   (SELECT count(*)::text FROM public.ca_promo_event_fee_consumption_receipts f
      JOIN public.tournament_refund_entitlements e ON e.id = f.entitlement_id
      JOIN public.tournaments t ON t.id = e.tournament_id
     WHERE f.club_id = p_club AND f.player_id = p_user AND f.earned_at > clock_timestamp() - interval '7 days'
       AND t.started_at IS NULL AND t.status IN ('ANNOUNCED', 'REGISTERING')) || '|' ||
   COALESCE(
     (SELECT sum(c.amount)::text
        FROM public.ca_promo_profit_custody c
        JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
       WHERE c.club_id = p_club
         AND c.user_id = p_user
         AND c.amount > 0
         AND w.unlocked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)),
     '0'
   ) || '|' ||
   COALESCE(string_agg(jsonb_build_array(
     g.id, g.amount, g.fee_target, g.closed_at, g.close_reason, g.expires_at,
     w.unlocked_at, o.overridden_at, p.id, p.source_kind, p.activated_at, p.closed_at,
     CASE WHEN g.expires_at <= clock_timestamp()
          THEN EXISTS(SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0)
     END)::text,
     ';' ORDER BY p.activated_at, p.id), '')
 )
 FROM public.ca_promo_profit_fee_phases p
 JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
 JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
 LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
 WHERE g.club_id = p_club AND g.user_id = p_user
 );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_block(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_block(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_fee_events(uuid,uuid,timestamptz,timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_fee_state_signature(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_fee_state_signature(uuid,uuid) TO service_role;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_cashout_block(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'dbd38426286624e77480f596ade0ee40' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_cashout_block';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_fee_events(uuid,uuid,timestamp with time zone,timestamp with time zone)'::regprocedure)) IS DISTINCT FROM 'f251e4c7e057db4b68e7ae496ab7c107' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_fee_events';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_fee_state_signature(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'c996bd493404dc65e86ae0c188c0eb9a' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_fee_state_signature';
  END IF;
END $postimage$;

-- @probe-for: public.fn_ca_promo_cashout_block
-- @probe-for: public.fn_ca_promo_fee_events
-- @probe-for: public.fn_ca_promo_fee_state_signature
DO $probe$
DECLARE c uuid := gen_random_uuid(); u uuid := gen_random_uuid();
BEGIN
  IF (SELECT b.fees_left FROM public.fn_ca_promo_cashout_block(c,u) b) <> 0 THEN
    RAISE EXCEPTION 'unexpected promo debt on empty account';
  END IF;
  PERFORM public.fn_ca_promo_fee_events(c, u, clock_timestamp() - interval '1 hour', clock_timestamp());
  PERFORM public.fn_ca_promo_fee_state_signature(c, u);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
