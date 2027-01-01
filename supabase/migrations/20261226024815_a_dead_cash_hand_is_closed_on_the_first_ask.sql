-- @live-proof: (SELECT position('ca-hand:' IN pg_get_functiondef('smarter_private.hand_submission_dispose_refused_vacated(uuid,uuid)'::regprocedure)) > 0)
--
-- 20261226024815_a_dead_cash_hand_is_closed_on_the_first_ask.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- A DEAD CASH HAND IS CLOSED ON THE FIRST ASK (2026-12-25).
--
-- When a dealt chair no longer holds the stay it was dealt to, the settlement
-- refuses the whole cash hand and records why in ca_settlements. The resume
-- door disposed that hand only when it was two minutes old, and the table deals
-- nothing until then. Table 3517278a, hand 63349800 on December 25 UTC: refused
-- 01:36:56, disposed 01:47:07, six seated players waiting.
--
-- WHY THE TWO MINUTES WERE THERE. The refusal was matched by table and time:
-- any `exact seat generation missing` failure on the table from one minute
-- before the hand was retained to five minutes after. So a second hand retained
-- within a minute of the first one's refusal could be judged by a refusal that
-- was not its own, and the wait was what kept them apart.
--
-- THE FIX. The refusal is read by the hand's own key. The stack settlement
-- writes ca_settlements.external_ref = table || ':' || md5('ca-hand:' || table
-- || ':' || hand number [|| ':' || ref])::uuid, and that pair is unique. Measured
-- on all three refused hands of December: 62639320, 62659694 and 63349800 each
-- match exactly one failed row. With the exact refusal in hand there is nothing
-- to wait for:
--   * the refusal is committed and moved no chips;
--   * an ended stay never returns, so the hand can never be accepted;
--   * the dealer's lease generation is no longer the table's (checked below);
--   * the caller, fn_ca_resume_hand_submission, holds this hand's submission
--     lock, the table row and its seats, and every settlement of the hand takes
--     that lock first, so none is running.
--
-- Unchanged: branch A (30 minutes, every chair closed), cash only, never under
-- the freeze, one disposal at a time, every zero-effect proof, credit 0, the
-- owner, the grants and the caller. The lookup uses the unique index on
-- (settlement_type, external_ref) instead of reading the table's settlements.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE v_md5 text;
BEGIN
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p
   WHERE p.oid = 'smarter_private.hand_submission_dispose_refused_vacated(uuid,uuid)'::regprocedure;
  IF v_md5 IS DISTINCT FROM '4f55d4a3266d6c4b5d14d87fb558e187' THEN
    RAISE EXCEPTION 'REFUSED_VACATED_PREIMAGE_CHANGED: %', v_md5 USING ERRCODE = '55000';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION smarter_private.hand_submission_dispose_refused_vacated(
  p_table_id uuid,
  p_submission_id uuid
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_receipt uuid := gen_random_uuid();
  v_disposed integer := 0;
  v_hand_number bigint;
BEGIN
  -- Called only from fn_ca_resume_hand_submission, after it proved the
  -- caller's cash lease and locked the table, its seats and the lowest
  -- unfinished hand. It decides nothing on a tournament table, under the
  -- freeze, or while another disposal holds this table.
  IF p_table_id IS NULL OR p_submission_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.tables WHERE id = p_table_id AND tournament_id IS NULL)
     OR public.fn_platform_frozen()
     OR NOT pg_try_advisory_xact_lock(hashtextextended('hand:disposal:' || p_table_id::text, 0)) THEN
    RETURN 0;
  END IF;
  PERFORM public.fn_ca_share_settlement_lane_for_table(p_table_id);

  -- Branch A (original): settlement contract recorded hand_submission_failures
  -- and every chair the request names has since closed (>= 30 minutes).
  -- Branch B (Wave 12; exact and immediate since 2026-12-25): the settlement
  -- of THIS hand, named by its own ca_settlements key, was refused whole with
  -- `exact seat generation missing or replaced%`, and at least one named chair
  -- is gone or replaced. No waiting time is needed: the refusal is committed,
  -- an ended stay never returns, the lease is no longer the dealer's, and the
  -- caller holds this hand's submission lock, so no settlement of it is running
  -- or can follow.
  WITH inserted AS (
    INSERT INTO smarter_private.hand_submission_disposals
      (table_id, hand_number, submission_id, receipt_id, witness_hand_number, reason, expected)
    SELECT s.table_id, s.hand_number, s.submission_id, v_receipt, s.hand_number,
           CASE
             WHEN EXISTS (SELECT 1 FROM smarter_private.hand_submission_failures f
                           WHERE f.submission_id = s.submission_id AND f.request_hash = s.request_hash)
               THEN 'resume door: the settlement contract refused this cash hand and rolled it back, and every chair it names has since closed, so nothing of it is durable and nobody can ever apply it'
             ELSE 'resume door: cashout-before-deal rejected this cash hand whole (exact seat generation missing or replaced), zero chips moved, and the named chair is no longer seated'
           END,
           jsonb_build_object(
             'kind', CASE
               WHEN EXISTS (SELECT 1 FROM smarter_private.hand_submission_failures f
                             WHERE f.submission_id = s.submission_id AND f.request_hash = s.request_hash)
                 THEN 'refused_retained_submission_seats_closed'
               ELSE 'refused_cashout_race_seat_generation_missing'
             END,
             'door', 'fn_ca_resume_hand_submission',
             'table_id', s.table_id, 'tournament_id', NULL,
             'hand_number', s.hand_number, 'submission_id', s.submission_id,
             'retained_at', s.retained_at, 'dealer_generation', s.lease_generation,
             'request_hash', s.request_hash,
             'refusal', COALESCE(
               (SELECT f.result FROM smarter_private.hand_submission_failures f
                 WHERE f.submission_id = s.submission_id AND f.request_hash = s.request_hash
                 LIMIT 1),
               (SELECT jsonb_build_object('settlement_id', cs.id, 'state', cs.state, 'error_detail', cs.error_detail)
                  FROM public.ca_settlements cs
                 WHERE cs.settlement_type = 'hand_stacks'
                   AND cs.external_ref = s.table_id::text || ':' || md5(
                         'ca-hand:' || s.table_id::text || ':' || s.hand_number::text
                         || CASE WHEN COALESCE(s.request->>'p_ref', '') = '' THEN ''
                                 ELSE ':' || (s.request->>'p_ref') END)::uuid::text
                   AND cs.state = 'failed'
                   AND cs.error_detail LIKE 'exact seat generation missing or replaced%')
             ),
             'chairs', jsonb_array_length(s.request->'p_stacks'),
             'disposed_at', clock_timestamp(), 'credit', 0)
      FROM smarter_private.hand_submissions s
     WHERE s.table_id = p_table_id
       AND s.submission_id = p_submission_id
       AND jsonb_typeof(s.request->'p_stacks') = 'array'
       AND jsonb_array_length(s.request->'p_stacks') > 0
       AND (
         (
           s.retained_at < clock_timestamp() - interval '30 minutes'
           AND EXISTS (SELECT 1 FROM smarter_private.hand_submission_failures f
                        WHERE f.submission_id = s.submission_id AND f.request_hash = s.request_hash)
           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(s.request->'p_stacks') x
                            JOIN public.table_seats seat ON seat.id = (x->>'seat_id')::uuid
                           WHERE seat.left_at IS NULL)
         )
         OR (
           EXISTS (
             SELECT 1 FROM public.ca_settlements cs
              WHERE cs.settlement_type = 'hand_stacks'
                AND cs.external_ref = s.table_id::text || ':' || md5(
                      'ca-hand:' || s.table_id::text || ':' || s.hand_number::text
                      || CASE WHEN COALESCE(s.request->>'p_ref', '') = '' THEN ''
                              ELSE ':' || (s.request->>'p_ref') END)::uuid::text
                AND cs.state = 'failed'
                AND cs.error_detail LIKE 'exact seat generation missing or replaced%'
           )
           AND EXISTS (
             SELECT 1 FROM jsonb_array_elements(s.request->'p_stacks') x
              WHERE NOT EXISTS (
                SELECT 1 FROM public.table_seats seat
                 WHERE seat.table_id = s.table_id
                   AND seat.id = (x->>'seat_id')::uuid
                   AND seat.user_id = (x->>'user_id')::uuid
                   AND seat.joined_at = (x->>'seat_joined_at')::timestamptz
                   AND seat.left_at IS NULL
                   AND seat.stack = (x->>'stack_before')::numeric
              )
           )
         )
       )
       AND NOT EXISTS (SELECT 1 FROM public.hand_atomic_commits a
                        WHERE a.table_id = s.table_id AND a.hand_number = s.hand_number)
       AND NOT EXISTS (SELECT 1 FROM public.hand_history hh
                        WHERE hh.table_id = s.table_id AND hh.hand_number = s.hand_number)
       AND NOT EXISTS (SELECT 1 FROM smarter_private.hand_submission_disposals dd
                        WHERE dd.table_id = s.table_id AND dd.hand_number = s.hand_number)
       AND NOT EXISTS (SELECT 1 FROM smarter_private.hand_submission_handoffs h
                        WHERE h.submission_id = s.submission_id)
       AND NOT EXISTS (SELECT 1 FROM smarter_private.hand_submission_dispatch d
                        WHERE d.submission_id = s.submission_id)
       AND NOT EXISTS (SELECT 1 FROM smarter_private.f06_hand_permits p
                        WHERE p.table_id = s.table_id AND p.hand_number = s.hand_number
                          AND p.state IN ('reserved', 'accepted'))
       AND NOT EXISTS (SELECT 1 FROM public.engine_table_leases l
                        WHERE l.table_id = s.table_id AND l.lease_generation = s.lease_generation)
    ON CONFLICT DO NOTHING
    RETURNING hand_number
  )
  SELECT count(*), max(hand_number) INTO v_disposed, v_hand_number FROM inserted;

  IF v_disposed > 0 AND v_hand_number IS NOT NULL THEN
    UPDATE public.hand_state_snapshots
       SET is_complete = true, updated_at = clock_timestamp()
     WHERE table_id = p_table_id
       AND hand_number = v_hand_number
       AND NOT is_complete;
  END IF;

  RETURN v_disposed;
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.hand_submission_dispose_refused_vacated(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.hand_submission_dispose_refused_vacated
DO $probe$
DECLARE
  v_res integer;
BEGIN
  SELECT smarter_private.hand_submission_dispose_refused_vacated(NULL, NULL) INTO v_res;
  IF v_res IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'hand_submission_dispose_refused_vacated probe expected 0';
  END IF;
  -- A table that does not exist disposes nothing, whatever it is asked.
  SELECT smarter_private.hand_submission_dispose_refused_vacated(
    '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002') INTO v_res;
  IF v_res IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'hand_submission_dispose_refused_vacated probe disposed nothing real';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
