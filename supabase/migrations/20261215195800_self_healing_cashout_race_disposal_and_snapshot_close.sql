-- @live-proof: SELECT position('exact seat generation missing or replaced%' IN pg_get_functiondef('smarter_private.hand_submission_dispose_refused_vacated(uuid,uuid)'::regprocedure)) > 0 AND position('UPDATE public.hand_state_snapshots' IN pg_get_functiondef('public.fn_ca_dispose_superseded_hand_submissions(uuid,uuid,text,integer)'::regprocedure)) > 0;
--
-- Wave 12: Self-healing resume-door disposal for cashout-before-deal seat-generation
-- rejections and stale hand_state_snapshots closeout.
--
-- Root cause (2026-12-15 PLO5 freezes on f80ea913 & 1b4a33bc):
--   When a cash player cashed out 178-383 ms before the engine dealt the next
--   hand, the hand was dealt with a deleted seat_id and rejected whole by
--   fn_ca_commit_hand_settlement (`ca_settlements.state = 'failed'`,
--   `error_detail = 'exact seat generation missing or replaced ...'`).
--   Zero chips moved, zero commits/history existed, and the dead hand could
--   never apply, yet `hand_submission_dispose_refused_vacated` only disposed
--   when EVERY chair at the table had vacated - leaving the remaining 5 seated
--   players frozen for hours.
--
-- Fix:
--   1. Extend `smarter_private.hand_submission_dispose_refused_vacated` to also
--      auto-dispose a cash submission after 2 minutes when `ca_settlements`
--      recorded a failed `hand_stacks` write with `exact seat generation missing
--      or replaced%`, at least one named chair is no longer seated at its exact
--      before-state, and every zero-durable-effect proof holds (no commit, no
--      history, no handoff, no dispatch, no permit, original lease gone).
--   2. Close orphaned `is_complete = false` rows in `public.hand_state_snapshots`
--      when dead hands are disposed in both `hand_submission_dispose_refused_vacated`
--      and `fn_ca_dispose_superseded_hand_submissions`.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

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
  -- Branch B (Wave 12): cashout-before-deal race recorded a failed hand_stacks
  -- settlement (`exact seat generation missing or replaced%`), at least one
  -- named chair is gone or replaced, and >= 2 minutes have elapsed with zero
  -- durable commits/history/handoffs/permits and the original lease expired.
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
                 WHERE cs.table_id = s.table_id
                   AND cs.settlement_type = 'hand_stacks'
                   AND cs.state = 'failed'
                   AND cs.error_detail LIKE 'exact seat generation missing or replaced%'
                   AND cs.created_at >= s.retained_at - interval '1 minute'
                   AND cs.created_at <= s.retained_at + interval '5 minutes'
                 ORDER BY cs.created_at DESC
                 LIMIT 1)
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
           s.retained_at < clock_timestamp() - interval '2 minutes'
           AND EXISTS (
             SELECT 1 FROM public.ca_settlements cs
              WHERE cs.table_id = s.table_id
                AND cs.settlement_type = 'hand_stacks'
                AND cs.state = 'failed'
                AND cs.error_detail LIKE 'exact seat generation missing or replaced%'
                AND cs.created_at >= s.retained_at - interval '1 minute'
                AND cs.created_at <= s.retained_at + interval '5 minutes'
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

CREATE OR REPLACE FUNCTION public.fn_ca_dispose_superseded_hand_submissions(
  p_table_id uuid,
  p_receipt_id uuid,
  p_reason text,
  p_limit integer DEFAULT 2000
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  v_actor text := current_setting('app.smarter_data_actor', true);
  v_tour uuid;
  v_witness bigint;
  v_witness_at timestamptz;
  v_prior integer;
  v_batch jsonb := '[]'::jsonb;
  v_blocked jsonb := '[]'::jsonb;
  v_bases jsonb := '[]'::jsonb;
  v_disposed integer := 0;
  v_candidates integer := 0;
  v_min bigint;
  v_max bigint;
  v_disposed_hands bigint[] := ARRAY[]::bigint[];
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     OR v_actor IS NULL OR v_actor NOT IN ('service', 'tournament-manager', 'table-manager') THEN
    RAISE EXCEPTION 'HAND_DISPOSAL_SERVICE_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_table_id IS NULL OR p_receipt_id IS NULL OR length(btrim(COALESCE(p_reason, ''))) < 40 THEN
    RAISE EXCEPTION 'HAND_DISPOSAL_IDENTITY_REQUIRED' USING ERRCODE = '22023';
  END IF;
  IF public.fn_platform_frozen() THEN
    RAISE EXCEPTION 'PLATFORM_FROZEN: hand submission disposal refused' USING ERRCODE = '55000';
  END IF;

  SELECT count(*) INTO v_prior
    FROM smarter_private.hand_submission_disposals
   WHERE table_id = p_table_id AND receipt_id = p_receipt_id;
  IF v_prior > 0 THEN
    RETURN jsonb_build_object('ok', true, 'replayed', true, 'receipt_id', p_receipt_id,
      'table_id', p_table_id, 'disposed', v_prior, 'credit', 0);
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtextextended('hand:disposal:' || p_table_id::text, 0)) THEN
    RAISE EXCEPTION 'HAND_DISPOSAL_TABLE_BUSY' USING ERRCODE = '55P03';
  END IF;
  SELECT tournament_id INTO v_tour FROM public.tables WHERE id = p_table_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'HAND_DISPOSAL_TABLE_MISSING' USING ERRCODE = '55000'; END IF;
  PERFORM public.fn_ca_share_settlement_lane_for_table(p_table_id);

  SELECT a.hand_number, a.committed_at INTO v_witness, v_witness_at
    FROM public.hand_atomic_commits a
   WHERE a.table_id = p_table_id
   ORDER BY a.hand_number DESC LIMIT 1;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'submission_id', sub.submission_id,
    'hand_number', sub.hand_number,
    'retained_at', sub.retained_at,
    'lease_generation', sub.lease_generation,
    'request_hash', sub.request_hash,
    'basis', sub.basis,
    'blocked', sub.blocked
  )), '[]'::jsonb)
  INTO v_batch
  FROM (
    SELECT s.submission_id, s.hand_number, s.retained_at, s.lease_generation, s.request_hash,
           CASE
             WHEN v_witness IS NOT NULL AND s.hand_number < v_witness THEN 'superseded_by_later_commit'
             WHEN EXISTS (SELECT 1 FROM smarter_private.f06_hand_permits p
                           WHERE p.table_id = s.table_id AND p.hand_number = s.hand_number
                             AND p.state = 'accepted' AND p.evidence_id IS NOT NULL)
               THEN 'settled_under_accepted_permit'
             WHEN EXISTS (
                   SELECT 1 FROM jsonb_array_elements(s.request->'p_stacks') x
                    WHERE NOT EXISTS (
                      SELECT 1 FROM public.table_seats seat
                       WHERE seat.table_id = s.table_id AND seat.id = (x->>'seat_id')::uuid
                         AND seat.user_id = (x->>'user_id')::uuid
                         AND seat.joined_at = (x->>'seat_joined_at')::timestamptz
                         AND seat.left_at IS NULL
                         AND seat.stack = (x->>'stack_before')::numeric))
               THEN 'request_can_never_apply'
             ELSE NULL
           END AS basis,
           CASE
             WHEN EXISTS (SELECT 1 FROM public.hand_history hh
                           WHERE hh.table_id = s.table_id AND hh.hand_number = s.hand_number)
               THEN 'hand_history_exists'
             WHEN EXISTS (SELECT 1 FROM smarter_private.hand_submission_handoffs h
                           WHERE h.submission_id = s.submission_id)
               THEN 'successor_claim_spent'
             WHEN EXISTS (SELECT 1 FROM smarter_private.hand_submission_dispatch d
                           WHERE d.submission_id = s.submission_id)
               THEN 'handoff_dispatch_open'
             WHEN EXISTS (SELECT 1 FROM smarter_private.f06_hand_permits p
                           WHERE p.table_id = s.table_id AND p.hand_number = s.hand_number
                             AND p.state = 'reserved')
               THEN 'f06_permit_unresolved'
             WHEN (CASE WHEN v_tour IS NULL
                        THEN EXISTS (SELECT 1 FROM public.engine_table_leases l
                                      WHERE l.table_id = s.table_id AND l.lease_generation = s.lease_generation)
                        ELSE EXISTS (SELECT 1 FROM public.engine_tournament_leases l
                                      WHERE l.tournament_id = v_tour AND l.lease_generation = s.lease_generation)
                   END)
               THEN 'dealer_generation_still_leased'
             WHEN s.retained_at >= clock_timestamp() - interval '30 minutes'
               THEN 'retained_too_recently'
             ELSE NULL
           END AS blocked
      FROM smarter_private.hand_submissions s
     WHERE s.table_id = p_table_id
       AND NOT EXISTS (SELECT 1 FROM public.hand_atomic_commits a
                        WHERE a.table_id = s.table_id AND a.hand_number = s.hand_number)
       AND NOT EXISTS (SELECT 1 FROM smarter_private.hand_submission_disposals dd
                        WHERE dd.table_id = s.table_id AND dd.hand_number = s.hand_number)
     ORDER BY s.hand_number
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 2000), 20000))
  ) sub;

  SELECT count(*), min((b->>'hand_number')::bigint), max((b->>'hand_number')::bigint)
    INTO v_candidates, v_min, v_max
    FROM jsonb_array_elements(v_batch) b;
  IF v_candidates = 0 THEN
    RETURN jsonb_build_object('ok', true, 'receipt_id', p_receipt_id, 'table_id', p_table_id,
      'witness_hand_number', v_witness, 'candidates', 0, 'disposed', 0, 'blocked', '[]'::jsonb, 'credit', 0);
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('reason', COALESCE(b.blocked, 'still_applicable_leave_to_handoff'), 'hands', b.n)), '[]'::jsonb)
    INTO v_blocked
    FROM (
      SELECT elem->>'blocked' AS blocked, count(*) AS n
        FROM jsonb_array_elements(v_batch) elem
       WHERE elem->>'blocked' IS NOT NULL OR elem->>'basis' IS NULL
       GROUP BY elem->>'blocked'
    ) b;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('basis', b.basis, 'hands', b.n)), '[]'::jsonb)
    INTO v_bases
    FROM (
      SELECT elem->>'basis' AS basis, count(*) AS n
        FROM jsonb_array_elements(v_batch) elem
       WHERE elem->>'blocked' IS NULL AND elem->>'basis' IS NOT NULL
       GROUP BY elem->>'basis'
    ) b;

  WITH disposed AS (
    INSERT INTO smarter_private.hand_submission_disposals
      (table_id, hand_number, submission_id, receipt_id, witness_hand_number, reason, expected)
    SELECT p_table_id,
           (elem->>'hand_number')::bigint,
           (elem->>'submission_id')::uuid,
           p_receipt_id,
           CASE WHEN elem->>'basis' = 'superseded_by_later_commit' THEN v_witness ELSE (elem->>'hand_number')::bigint END,
           p_reason,
           jsonb_build_object(
             'kind', elem->>'basis',
             'table_id', p_table_id, 'tournament_id', v_tour,
             'hand_number', (elem->>'hand_number')::bigint,
             'submission_id', (elem->>'submission_id')::uuid,
             'retained_at', (elem->>'retained_at')::timestamptz,
             'dealer_generation', (elem->>'lease_generation')::uuid,
             'request_hash', elem->>'request_hash',
             'witness_hand_number', v_witness, 'witness_committed_at', v_witness_at,
             'disposed_at', clock_timestamp(), 'actor', v_actor)
      FROM jsonb_array_elements(v_batch) elem
     WHERE elem->>'blocked' IS NULL AND elem->>'basis' IS NOT NULL
    RETURNING submission_id, hand_number, expected
  ), queued AS (
    INSERT INTO smarter_private.superseded_action_retention_due(submission_id, due_at, next_at)
    SELECT submission_id, due_at, due_at FROM (
      SELECT submission_id, smarter_private.superseded_action_retention_due_at(expected) AS due_at FROM disposed
    ) own_new_receipts WHERE due_at IS NOT NULL
    ON CONFLICT DO NOTHING
  )
  SELECT count(*), COALESCE(array_agg(hand_number), ARRAY[]::bigint[])
    INTO v_disposed, v_disposed_hands
    FROM disposed;

  IF v_disposed > 0 AND array_length(v_disposed_hands, 1) > 0 THEN
    UPDATE public.hand_state_snapshots
       SET is_complete = true, updated_at = clock_timestamp()
     WHERE table_id = p_table_id
       AND hand_number = ANY(v_disposed_hands)
       AND NOT is_complete;
  END IF;

  IF public.fn_platform_frozen() THEN
    RAISE EXCEPTION 'PLATFORM_FROZEN: hand submission disposal refused' USING ERRCODE = '55000';
  END IF;

  PERFORM smarter_private.compact_superseded_horse_actions(
    ARRAY(
      SELECT submission_id
        FROM smarter_private.hand_submission_disposals
       WHERE table_id = p_table_id AND receipt_id = p_receipt_id
       ORDER BY submission_id
       LIMIT 5
    )
  );
  RETURN jsonb_build_object('ok', true, 'receipt_id', p_receipt_id, 'table_id', p_table_id,
    'tournament_id', v_tour, 'witness_hand_number', v_witness, 'witness_committed_at', v_witness_at,
    'candidates', v_candidates, 'disposed', v_disposed, 'bases', v_bases, 'first_hand', v_min, 'last_hand', v_max,
    'blocked', v_blocked, 'credit', 0);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_dispose_superseded_hand_submissions(uuid, uuid, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_dispose_superseded_hand_submissions(uuid, uuid, text, integer)
  TO service_role;

-- @probe-for: smarter_private.hand_submission_dispose_refused_vacated
DO $probe$
DECLARE
  v_res integer;
BEGIN
  SELECT smarter_private.hand_submission_dispose_refused_vacated(NULL, NULL) INTO v_res;
  IF v_res IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'hand_submission_dispose_refused_vacated probe expected 0';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_dispose_superseded_hand_submissions
DO $probe$
DECLARE
  v_refused boolean := false;
BEGIN
  BEGIN
    PERFORM public.fn_ca_dispose_superseded_hand_submissions(NULL, NULL, NULL, 1);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'fn_ca_dispose_superseded_hand_submissions probe expected 42501';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
