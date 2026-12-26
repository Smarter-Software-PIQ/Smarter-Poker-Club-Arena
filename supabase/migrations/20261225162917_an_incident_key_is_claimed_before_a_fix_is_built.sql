-- AN INCIDENT KEY IS CLAIMED BEFORE A FIX IS BUILT.
--
-- On 2026-12-24 several sessions built the same fix for one stuck migration,
-- and two merges left laws that contradicted each other. A claim already
-- existed (20261118191706) but only for a Reliability Controller incident id,
-- and a stuck migration, a red check or a duplicated law has no such id: the
-- sessions had nothing they could claim.
--
-- smarter_private.fn_claim_incident_key(key, session, branch, pull request)
-- claims a short name, such as migration-20261224043000-stuck, in the same
-- table and with the same eight-hour life. It answers claimed true, or
-- claimed false with who holds it, their branch and their pull request. An
-- abandoned claim ends by itself. smarter_private.fn_release_incident_key gives
-- it back. The pull request then says Incident: <key>, and the Ownership map
-- check refuses the later of two open pull requests with the same key.
--
-- @live-proof: to_regprocedure('smarter_private.fn_claim_incident_key(text,text,text,text,interval)') IS NOT NULL
-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'smarter_private' AND table_name = 'reliability_incident_claims' AND column_name = 'incident_key')
BEGIN;
SET LOCAL lock_timeout = '4s';

ALTER TABLE smarter_private.reliability_incident_claims
  ADD COLUMN IF NOT EXISTS incident_key text;

CREATE OR REPLACE FUNCTION smarter_private.fn_claim_incident_key(
  p_incident_key text, p_agent_session text, p_branch text DEFAULT NULL,
  p_pull_request text DEFAULT NULL, p_ttl interval DEFAULT interval '4 hours')
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  c_lifetime constant interval := interval '8 hours';
  v_key text := lower(btrim(p_incident_key));
  v_session text := nullif(btrim(p_agent_session), '');
  v_branch text := nullif(btrim(p_branch), '');
  v_pr text := nullif(btrim(p_pull_request), '');
  v_now timestamptz := clock_timestamp();
  v_id uuid;
  v_moved boolean;
  k smarter_private.reliability_incident_claims;
  v_claimed boolean := true;
  v_reason text := 'claimed';
BEGIN
  IF v_key IS NULL OR v_key !~ '^[a-z0-9][a-z0-9-]{4,118}[a-z0-9]$' THEN
    RAISE EXCEPTION 'incident_key_invalid: use 6 to 120 lower-case letters, digits and hyphens' USING ERRCODE = '22023';
  END IF;
  IF v_session IS NULL THEN
    RAISE EXCEPTION 'incident_claim_identity_missing' USING ERRCODE = '22023';
  END IF;
  IF p_ttl IS NULL OR p_ttl <= interval '0' OR p_ttl > interval '24 hours' THEN
    RAISE EXCEPTION 'incident_claim_ttl_out_of_range' USING ERRCODE = '22023';
  END IF;
  -- An incident id goes through the door that also reads merges and recurrences.
  IF pg_input_is_valid(v_key, 'uuid') THEN
    RETURN smarter_private.fn_claim_reliability_incident(v_key::uuid, v_session, v_branch, v_pr, p_ttl);
  END IF;
  v_id := md5('incident-key:' || v_key)::uuid;

  INSERT INTO smarter_private.reliability_incident_claims AS c
         (incident_id, incident_key, agent_session, branch, pull_request, claimed_at, progress_at, expires_at)
  VALUES (v_id, v_key, v_session, v_branch, v_pr, v_now, v_now, v_now + least(p_ttl, c_lifetime))
  ON CONFLICT (incident_id) DO NOTHING RETURNING c.* INTO k;
  IF NOT FOUND THEN
    SELECT * INTO STRICT k FROM smarter_private.reliability_incident_claims WHERE incident_id = v_id FOR UPDATE;
    v_moved := (v_branch IS NOT NULL AND v_branch IS DISTINCT FROM k.branch)
            OR (v_pr IS NOT NULL AND v_pr IS DISTINCT FROM k.pull_request);
    IF k.agent_session = v_session AND (v_moved OR v_now < k.progress_at + c_lifetime) THEN
      -- The holder renews. Only a new branch or pull request restarts the eight hours.
      UPDATE smarter_private.reliability_incident_claims
         SET branch = coalesce(v_branch, k.branch), pull_request = coalesce(v_pr, k.pull_request),
             claimed_at = CASE WHEN k.expires_at > v_now THEN k.claimed_at ELSE v_now END,
             progress_at = CASE WHEN v_moved THEN v_now ELSE k.progress_at END,
             expires_at = CASE WHEN v_moved THEN v_now + least(p_ttl, c_lifetime)
                               ELSE least(v_now + p_ttl, k.progress_at + c_lifetime) END
       WHERE incident_id = v_id RETURNING * INTO k;
      v_reason := 'renewed';
    ELSIF k.expires_at > v_now AND v_now < k.progress_at + c_lifetime THEN
      v_claimed := false;
      v_reason := 'held_by_another_session';
    ELSE
      UPDATE smarter_private.reliability_incident_claims
         SET agent_session = v_session, branch = v_branch, pull_request = v_pr, pr_merged_at = NULL,
             claimed_at = v_now, progress_at = v_now, expires_at = v_now + least(p_ttl, c_lifetime)
       WHERE incident_id = v_id;
      RETURN jsonb_build_object('claimed', true, 'reason', 'taken_over_after_expiry', 'incident_key', v_key,
        'owner', v_session, 'branch', v_branch, 'pull_request', v_pr,
        'expires_at', v_now + least(p_ttl, c_lifetime),
        -- Read the earlier work before starting: it may be nearly done.
        'previous', jsonb_build_object('owner', k.agent_session, 'branch', k.branch,
          'pull_request', k.pull_request, 'expired_at', k.expires_at));
    END IF;
  END IF;
  RETURN jsonb_build_object('claimed', v_claimed, 'reason', v_reason, 'incident_key', v_key,
    'owner', k.agent_session, 'branch', k.branch, 'pull_request', k.pull_request,
    'claimed_at', k.claimed_at, 'expires_at', k.expires_at);
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_claim_incident_key(text, text, text, text, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_claim_incident_key(text, text, text, text, interval) TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.fn_release_incident_key(p_incident_key text, p_agent_session text)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
  WITH gone AS (
    DELETE FROM smarter_private.reliability_incident_claims
     WHERE incident_key = lower(btrim(p_incident_key)) AND agent_session = btrim(p_agent_session)
     RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM gone);
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_release_incident_key(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_release_incident_key(text, text) TO service_role;
-- Runs the body installed above once and undoes it.
-- @probe-for: smarter_private.fn_claim_incident_key
DO $probe$
BEGIN
  IF (smarter_private.fn_claim_incident_key('probe-20261225', 'one', '', '', interval '1 hour')->>'claimed')::boolean IS NOT TRUE
     OR (smarter_private.fn_claim_incident_key('probe-20261225', 'two', '', '', interval '1 hour')->>'claimed')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'incident-key-20261225: a held key was claimed twice';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
