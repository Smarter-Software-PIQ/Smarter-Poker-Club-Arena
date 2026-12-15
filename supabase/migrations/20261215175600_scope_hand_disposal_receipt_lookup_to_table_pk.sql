-- @live-proof: SELECT position('WHERE table_id = p_table_id AND receipt_id = p_receipt_id' IN pg_get_functiondef('public.fn_ca_dispose_superseded_hand_submissions(uuid,uuid,text,integer)'::regprocedure)) > 0 AND pg_get_viewdef('public.tournament_players_public'::regclass, true) NOT ILIKE '%UNION%';
--
-- Wave 10: Scope both `receipt_id` lookups inside
-- `public.fn_ca_dispose_superseded_hand_submissions` to `table_id = p_table_id`
-- and replace the dynamic `_hand_disposal_batch` temp table with a pure jsonb
-- batch so `plpgsql_check` verifies every query statically with zero catalog
-- churn.
--
-- Root cause:
--   `smarter_private.hand_submission_disposals` is 47 GB (43M rows) with
--   PRIMARY KEY (table_id, hand_number). After dropping the unused 1.7 GB
--   standalone `hand_submission_disposals_receipt_idx`, the two `WHERE
--   receipt_id = p_receipt_id` lookups inside
--   `fn_ca_dispose_superseded_hand_submissions` fell back to full 47 GB
--   sequential scans and hit statement_timeout, preventing operators from
--   disposing dead retained cash hands (`request_can_never_apply`).
--   Because every call already scopes to a single `p_table_id`, adding
--   `table_id = p_table_id` uses `hand_submission_disposals_pkey` in <5 ms
--   without re-adding a 1.7 GB global index.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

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

  -- The same lane every settlement of this table takes, and never queued: a
  -- disposal that has to wait for a live hand is a disposal that should not run.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('hand:disposal:' || p_table_id::text, 0)) THEN
    RAISE EXCEPTION 'HAND_DISPOSAL_TABLE_BUSY' USING ERRCODE = '55P03';
  END IF;
  SELECT tournament_id INTO v_tour FROM public.tables WHERE id = p_table_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'HAND_DISPOSAL_TABLE_MISSING' USING ERRCODE = '55000'; END IF;
  PERFORM public.fn_ca_share_settlement_lane_for_table(p_table_id);

  -- THE WITNESS: the newest hand this table committed. Everything below it that
  -- never committed was dealt past, and its before-stacks were consumed.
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
    RETURNING submission_id, expected
  ), queued AS (
    INSERT INTO smarter_private.superseded_action_retention_due(submission_id, due_at, next_at)
    SELECT submission_id, due_at, due_at FROM (
      SELECT submission_id, smarter_private.superseded_action_retention_due_at(expected) AS due_at FROM disposed
    ) own_new_receipts WHERE due_at IS NOT NULL
    ON CONFLICT DO NOTHING
  )
  SELECT count(*) INTO v_disposed FROM disposed;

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

-- Restore PostgREST foreign-key relationship inference between
-- `public.tournament_players_public` and `public.profiles` (`fk_tournament_players_user_id_profiles`).
-- Migration 20261215034900 rewrote this view using top-level `UNION ALL`, which
-- prevents PostgREST from tracing view columns back to base table `tournament_players`
-- and breaks every Tournament Details / Freeroll standings embed with PGRST200.
-- Keeping a single `FROM public.tournament_players tp` preserves FK inference while
-- keeping `(SELECT auth.uid())` as an InitPlan and `fn_ca_can_read_tournament_roster` STABLE.
CREATE OR REPLACE VIEW public.tournament_players_public
WITH (security_invoker = false)
AS
SELECT
  tp.id,
  tp.tournament_id,
  tp.user_id,
  CASE
    WHEN closed.id IS NULL THEN tp.username
    WHEN EXISTS (
      SELECT 1
      FROM public.profiles reader
      WHERE reader.id = (SELECT auth.uid())
        AND reader.role = ANY (ARRAY['admin'::text, 'superadmin'::text, 'god'::text])
    ) THEN tp.username
    ELSE closed.label
  END AS username,
  tp.chips,
  tp.status,
  tp."position",
  tp.prize,
  tp.rebuys,
  tp.add_on,
  tp.registered_at,
  tp.eliminated_at,
  tp.bounties_collected,
  tp.bounty_winnings,
  tp.mystery_bounty_value,
  tp.current_bounty,
  tp.table_id,
  tp.seat_number,
  tp.chip_count,
  tp.club_id,
  tp.is_satellite_qualifier,
  tp.rebuy_prompt_until,
  tp.push_15m_sent,
  tp.push_2m_sent,
  tp.source_satellite_id,
  tp.elimination_sequence,
  tp.terminal_closed_at
FROM public.tournament_players tp
LEFT JOIN public.ca_closed_player_labels closed ON closed.id = tp.user_id
WHERE (
  tp.user_id = (SELECT auth.uid())
  OR EXISTS (
    SELECT 1
    FROM public.tournaments auth_t
    WHERE auth_t.id = tp.tournament_id
      AND public.fn_ca_can_read_tournament_roster(auth_t.id)
  )
);

REVOKE ALL ON public.tournament_players_public FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.tournament_players_public TO anon, authenticated, service_role;

COMMIT;
