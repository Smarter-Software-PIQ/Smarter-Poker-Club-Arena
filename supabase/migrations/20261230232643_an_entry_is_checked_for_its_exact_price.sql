-- The check asked whether a seat had any entry payment at all. A seat charged a
-- cent short, charged twice, or refunded and still seated had one, and passed.
-- Each paid seat's charges less its refunds must now equal the price of the
-- event. All 17,000 paid seats of the seven days to 2026-12-30 do.
-- @replaces-md5: public.fn_uncollected_entry_check(integer)=700a9d9660eeac07181e30553e3e23a2
-- @live-proof: position('wrong_price' in pg_get_functiondef('public.fn_uncollected_entry_check(integer)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
CREATE OR REPLACE FUNCTION public.fn_uncollected_entry_check(p_since_hours integer DEFAULT 24)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  /* 48h ceiling: double what the engine asks for (hourly, 24h). */
  v_hours   integer := LEAST(GREATEST(COALESCE(p_since_hours, 24), 1), 48);
  v_since   timestamptz;

  /* THE DAY THE EVIDENCE STARTS. log_wallet_transaction was wired into the
     tournament register path on 2026-08-19; the first `tournament_buyin` row
     in wallet_transactions is 2026-08-19 and there are none before it. An
     absent debit dated earlier than this proves the LOGGER was absent, not
     the payment - 22,981 perfectly healthy seats sit behind that date. The
     48-hour cap already makes this unreachable. It is asserted rather than
     assumed because caps get raised by people who did not read the comment. */
  c_evidence_start constant timestamptz := timestamptz '2026-08-19 00:00:00+00';

  /* ONE BUFFER, USED BY BOTH EVIDENCE CTEs, so they cannot drift apart. It
     absorbs clock skew and the edge of the window and nothing else: the wallet
     debit and the satellite award are each written in the SAME TRANSACTION as
     the seat they pay for, so neither can legitimately fall outside it.

     The awards CTE looked back a MONTH when this function first shipped, on
     the mistaken reasoning that a seat might be awarded long before its target
     event runs - which confuses the target's START with the seat's CREATION.
     rake_records has no index on `source`, so that clause walked the created_at
     index discarding 644,620 rows to find 23: 231,267 shared buffers for the
     whole check against 90,202 with this. Measured and corrected 2026-09-02.
     Verified on all 23 awards: rake_records.created_at equals
     tournament_players.registered_at exactly, worst gap 0.000000 seconds. */
  c_evidence_buffer constant interval := interval '6 hours';

  v_seats   bigint  := 0;
  v_bad     bigint  := 0;
  v_events  bigint  := 0;
  v_chips   numeric := 0;
  v_alerts  integer := 0;
  v_worst   jsonb   := '[]'::jsonb;
  v_wrong   bigint  := 0;
  v_wrong_chips numeric := 0;
  v_wrong_worst jsonb := '[]'::jsonb;
BEGIN
  v_since := now() - make_interval(hours => v_hours);

  IF v_since < c_evidence_start THEN
    RETURN jsonb_build_object(
      'ok', false,
      'reason', 'window_predates_the_evidence',
      'detail', 'wallet_transactions has only carried tournament_buyin since '
                || c_evidence_start::text || '; an absent debit before that date '
                || 'means the logger did not exist, not that nobody paid',
      'since_hours', v_hours);
  END IF;

  WITH seats AS (
    SELECT tp.tournament_id, tp.user_id,
           COALESCE(tp.is_satellite_qualifier, false) AS sat_flag,
           tp.source_satellite_id,
           t.name,
           round(COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0), 2) AS charge,
           /* A LATER DAY IS day_number OR parent_tournament_id, AND NOTHING
              ELSE. This used to also read the union flag, which is set from
              schedule.union_id and means UNION event, not multi-day - 815 live
              rows carry it. is_multi_day and total_days paint the lobby badge;
              these two are what a Day 2 would actually BE. */
           (COALESCE(t.day_number, 1) > 1 OR t.parent_tournament_id IS NOT NULL) AS later_day
      FROM public.tournament_players tp
      JOIN public.tournaments t ON t.id = tp.tournament_id
     WHERE tp.registered_at >= v_since
       -- EXEMPTION 4: a freeroll owes no entry.
       AND COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0) > 0
  ),
  -- EXEMPTION 1: the ordinary door, human or horse. Written in the same
  -- transaction as the seat; the buffer only absorbs the edge of the window.
  funded AS (
    SELECT DISTINCT w.related_entity_id AS tournament_id, w.user_id
      FROM public.wallet_transactions w
     WHERE w.related_entity_id IS NOT NULL
       AND w.category = 'tournament_buyin'
       AND w.type = 'debit'
       AND w.created_at >= v_since - c_evidence_buffer
  ),
  -- EXEMPTION 2: the seat IS the prize. The rake row is the durable witness
  -- that fn_award_satellite_seat ran; the two roster columns are the witness
  -- on the seat itself, and either one alone is enough. All three are kept
  -- because each has a birthday: is_satellite_qualifier has only been written
  -- since 2026-08-27 and source_satellite_id since 2026-08-30, while a
  -- zero-fee target writes no rake row at all.
  --
  -- SAME BUFFER AS `funded`, AND FOR THE SAME REASON. The award cannot fall
  -- outside the seat's own window because it is the statement that creates
  -- the seat.
  awards AS (
    SELECT DISTINCT r.tournament_id, (r.metadata->>'user_id')::uuid AS user_id
      FROM public.rake_records r
     WHERE r.source = 'fn_award_satellite_seat'
       AND r.created_at >= v_since - c_evidence_buffer
       AND r.metadata ? 'user_id'
  ),
  -- EXEMPTION 5 (2026-10-09): a Diamond entry is paid into the Diamond
  -- book. A platform Diamond event never writes wallet_transactions, so all
  -- 1,072 Diamond seats of the last 48 hours read as unpaid here (546 in one
  -- 24-hour pass); every one of them holds its entry leg in
  -- poker_diamond_tournament_ledger, written in the same transaction as the
  -- seat. Same buffer as the other two witnesses.
  diamond_paid AS (
    SELECT DISTINCT l.tournament_id, l.user_id
      FROM public.poker_diamond_tournament_ledger l
     WHERE l.kind IN ('entry','rebuy','reentry','addon')
       AND l.created_at >= v_since - c_evidence_buffer
  ),
  bad AS (
    SELECT s.*
      FROM seats s
      LEFT JOIN funded f ON f.tournament_id = s.tournament_id AND f.user_id = s.user_id
      LEFT JOIN awards a ON a.tournament_id = s.tournament_id AND a.user_id = s.user_id
      LEFT JOIN diamond_paid d ON d.tournament_id = s.tournament_id AND d.user_id = s.user_id
     WHERE f.user_id IS NULL
       AND a.user_id IS NULL
       AND d.user_id IS NULL
       AND NOT s.sat_flag
       AND s.source_satellite_id IS NULL
       /* EXEMPTION 3: a day past the first is bought by surviving day one.
          UNREACHABLE BY CONSTRUCTION as of 20260902052302, which made
          trg_tournaments_refuse_unbuilt_multi_day refuse day_number and
          parent_tournament_id along with the five other multi-day columns. It
          is kept because it is the CORRECT rule for the day Day 2 is built,
          and deleting it would leave whoever builds it needing to remember.
          Delete this note in that commit; the exemption becomes live. */
       AND NOT s.later_day
  )
  SELECT (SELECT count(*) FROM seats),
         (SELECT count(*) FROM bad),
         (SELECT count(DISTINCT tournament_id) FROM bad),
         (SELECT COALESCE(round(sum(charge), 2), 0) FROM bad),
         (SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) FROM (
            SELECT jsonb_build_object('tournament_id', tournament_id, 'name', max(name),
                                      'seats', count(*), 'chips', round(sum(charge), 2)) AS x
              FROM bad GROUP BY tournament_id
             ORDER BY sum(charge) DESC LIMIT 10) y)
    INTO v_seats, v_bad, v_events, v_chips, v_worst;

  /* THE PRICE, NOT ONLY A PAYMENT (2026-12-30). Charges less refunds, per seat
     of an event that was not cancelled. A refund no larger than the seat's own
     rebuys and add-ons is theirs, not the entry's. */
  WITH paid AS (
    SELECT w.related_entity_id AS tournament_id, w.user_id,
           sum(w.amount) FILTER (WHERE w.type = 'debit' AND w.category = 'tournament_buyin') AS entry,
           COALESCE(sum(w.amount) FILTER (WHERE w.type = 'debit' AND w.category IN ('rebuy','addon')), 0) AS extras,
           COALESCE(sum(w.amount) FILTER (WHERE w.type = 'credit' AND w.category = 'refund'), 0) AS refunded
      FROM public.wallet_transactions w
     WHERE w.related_entity_id IS NOT NULL
       AND w.category IN ('tournament_buyin','rebuy','addon','refund')
       AND w.created_at >= v_since - c_evidence_buffer
     GROUP BY 1, 2
  ), wrong_price AS (
    SELECT tp.tournament_id, t.name, p.entry - p.refunded AS net,
           round(COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0), 2) AS price
      FROM public.tournament_players tp
      JOIN public.tournaments t ON t.id = tp.tournament_id
      JOIN paid p ON p.tournament_id = tp.tournament_id AND p.user_id = tp.user_id
     WHERE tp.registered_at >= v_since
       AND COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0) > 0
       AND upper(COALESCE(t.status, '')) NOT IN ('CANCELLED','CANCELED')
       AND NOT COALESCE(tp.is_satellite_qualifier, false) AND tp.source_satellite_id IS NULL
       AND p.entry IS NOT NULL
       AND p.entry - p.refunded <> round(COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0), 2)
       AND NOT (p.refunded > 0 AND p.refunded <= p.extras
                AND p.entry = round(COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0), 2))
  )
  SELECT count(*), COALESCE(sum(abs(net - price)), 0),
         COALESCE((SELECT jsonb_agg(y) FROM (SELECT jsonb_build_object('tournament_id', tournament_id,
           'name', max(name), 'seats', count(*), 'price', max(price), 'difference', sum(net - price)) AS y
           FROM wrong_price GROUP BY tournament_id ORDER BY sum(abs(net - price)) DESC LIMIT 10) z), '[]'::jsonb)
    INTO v_wrong, v_wrong_chips, v_wrong_worst
    FROM wrong_price;

  IF v_wrong > 0 THEN
    PERFORM public.fn_raise_server_financial_alert(
      'critical', 'fn_uncollected_entry_check',
      format('%s seat(s) in the last %sh paid something other than the price of their event, after refunds: %s chips of difference',
             v_wrong, v_hours, v_wrong_chips),
      jsonb_build_object('kind', 'entry_at_the_wrong_price', 'seats', v_wrong, 'chips', v_wrong_chips,
        'since_hours', v_hours, 'worst', v_wrong_worst, 'detail', 'no money was moved by this check'),
      'entry_at_the_wrong_price');
    v_alerts := v_alerts + 1;
  END IF;

  /* One OPEN alert for the condition, not one per seat. On the two days this
     actually happened a per-seat alert would have filed 464 rows and buried
     itself, which is the failure the dedupe key exists to stop. */
  IF v_bad > 0 THEN
    PERFORM public.fn_raise_server_financial_alert(
      'critical', 'fn_uncollected_entry_check',
      format('%s seat(s) across %s event(s) in the last %sh hold a place in a paid tournament with no auditable record that the entry was paid: %s chips of entry',
             v_bad, v_events, v_hours, v_chips),
      jsonb_build_object('kind', 'uncollected_entry', 'seats', v_bad,
        'events', v_events, 'chips', v_chips, 'since_hours', v_hours,
        'seats_checked', v_seats, 'worst', v_worst,
        'exempt', 'wallet debit, satellite seat award, day-2 advancement, freeroll',
        'detail', 'no money was moved by this check',
        'known_blind_spot', 'atomic_tournament_register debits club_members.chip_balance '
          || 'directly and writes no chip_transactions and no wallet_transactions row, so a '
          || 'seat it created would appear here despite the player having paid. It has had no '
          || 'caller since 2026-08-15 (the registration door that replaced it logs every debit) and it sits on '
          || 'the fn_union_law_check watch list, so retiring it belongs to that workstream.'),
      'uncollected_entry');
    v_alerts := v_alerts + 1;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'since_hours', v_hours,
    'seats_checked', v_seats,
    'uncollected_entries', v_bad,
    'events', v_events,
    'chips', v_chips,
    'worst', v_worst,
    -- NOT "alerts_raised": the dedupe path returns an existing row's id, so a
    -- standing condition reports itself every pass without a new row being
    -- written. This counts CONDITIONS.
    'wrong_price_entries', v_wrong,
    'wrong_price_chips', v_wrong_chips,
    'conditions_alerted', v_alerts);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_uncollected_entry_check(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_uncollected_entry_check(integer) TO service_role;
-- @probe-for: public.fn_uncollected_entry_check
DO $probe$
BEGIN
  PERFORM public.fn_uncollected_entry_check(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
