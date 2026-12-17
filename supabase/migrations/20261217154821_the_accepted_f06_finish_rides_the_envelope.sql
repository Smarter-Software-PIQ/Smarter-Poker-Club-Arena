-- 20261217154821_the_accepted_f06_finish_rides_the_envelope.sql
--
-- THE ACCEPTED F06 FINISH RIDES THE ENVELOPE (2026-12-17, hand-boundary round
-- trips lane).
--
-- WHAT WAS WRONG. A tournament hand's settlement barrier sent, one after the
-- other, fn_ca_process_hand_post_commit_obligations and then
-- fn_f06_finish_hand(..., 'accepted', hand_id). The envelope's own transaction
-- already moves the hand's permit to 'accepted' (trigger zzzz_f06_accepted_hand
-- on hand_atomic_commits.post_commit_completed_at), so the second call only
-- read that permit back and re-proved the lease, and it cost one full
-- engine-to-database round trip (production 2026-12-17: about 116 ms at the
-- edge for 9 ms in the database) on every tournament hand, in series, before
-- the next hand could be dealt.
--
-- WHAT THIS ADDS. One new function, nothing else: no table, trigger, grant on
-- an existing object, row or existing function body changes.
--
--   fn_ca_process_hand_post_commit_obligations_with_f06_receipt(p_hand_id,
--     p_tournament_id, p_lease_generation, p_permit_id)
--
--   1. calls fn_ca_process_hand_post_commit_obligations(p_hand_id) unchanged
--      and returns its answer unchanged;
--   2. only when that answer is ok, reads (no lock, no write) the permit
--      p_permit_id of p_tournament_id and, when it is 'accepted' with this
--      hand as evidence, adds it as f06_finish in exactly the shape
--      fn_f06_finish_hand returns (to_jsonb(permit) + ok, lifecycle and
--      hand_number as text), plus lease_current: whether the writer
--      generation p_lease_generation holds the tournament's protocol-2 lease
--      with a heartbeat inside 30 seconds (f06_authority's own test, read
--      without its lock), and lease_generation_checked.
--
-- The engine accepts the finish from this receipt only when every field
-- fn_f06_finish_hand's answer is checked for matches and lease_current is
-- true; on anything less it sends fn_f06_finish_hand exactly as before. No lock
-- is added to the envelope's transaction (the read takes none), so its lock
-- order is unchanged, and the envelope's own answer, retries, refusals and
-- receipts are byte for byte what they were.
--
BEGIN;

CREATE FUNCTION public.fn_ca_process_hand_post_commit_obligations_with_f06_receipt(
  p_hand_id uuid,
  p_tournament_id uuid,
  p_lease_generation uuid,
  p_permit_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  v_answer jsonb;
  h smarter_private.f06_hand_permits;
  v_lease_current boolean;
BEGIN
  v_answer := public.fn_ca_process_hand_post_commit_obligations(p_hand_id);
  IF v_answer IS NULL OR (v_answer->>'ok') IS DISTINCT FROM 'true'
     OR p_tournament_id IS NULL OR p_lease_generation IS NULL OR p_permit_id IS NULL THEN
    RETURN v_answer;
  END IF;
  SELECT * INTO h FROM smarter_private.f06_hand_permits
   WHERE permit_id = p_permit_id AND tournament_id = p_tournament_id;
  IF NOT FOUND OR h.state IS DISTINCT FROM 'accepted' OR h.evidence_id IS DISTINCT FROM p_hand_id THEN
    RETURN v_answer;
  END IF;
  v_lease_current := EXISTS (
    SELECT 1 FROM public.engine_tournament_leases l
     WHERE l.tournament_id = p_tournament_id
       AND l.protocol_version = 2
       AND l.lease_generation = p_lease_generation
       AND l.heartbeat_at >= clock_timestamp() - interval '30 seconds');
  RETURN v_answer || jsonb_build_object(
    'f06_finish',
    to_jsonb(h) || jsonb_build_object(
      'ok', true,
      'lifecycle', h.lifecycle::text,
      'hand_number', h.hand_number::text,
      'lease_current', v_lease_current,
      'lease_generation_checked', p_lease_generation));
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_process_hand_post_commit_obligations_with_f06_receipt(uuid, uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_ca_process_hand_post_commit_obligations_with_f06_receipt(uuid, uuid, uuid, uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_process_hand_post_commit_obligations_with_f06_receipt(uuid, uuid, uuid, uuid) TO service_role;

COMMENT ON FUNCTION public.fn_ca_process_hand_post_commit_obligations_with_f06_receipt(uuid, uuid, uuid, uuid) IS
  'The post-commit envelope unchanged, plus the hand''s accepted F06 permit read back in the same transaction (no lock, no write) so the engine''s accepted finish needs no second round trip. 2026-12-17.';

COMMIT;
