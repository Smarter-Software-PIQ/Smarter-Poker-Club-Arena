-- 20261226144000_cutover_readiness_walks_past_late_night_bursts.sql
--
-- ============================================================================
-- THE 3 AM CUTOVER READINESS CHECK WALKS PAST LATE-NIGHT SERVER MERGE BURSTS
-- (alert 464107, CutoverReadinessAtRisk, 2026-12-26 03:00 Central)
-- ============================================================================
--
-- WHAT WENT WRONG (read from ca_cutover_readiness_runs id=47..49 and Actions
-- runs 51899874581, 51904937115, 51905832839, 51913060176, 51922547444,
-- 51928565011 on 2026-12-26):
--   1. At 03:00 Central (09:00Z), TWO builds on main were ALREADY Backup-
--      certified with `success` after the 23:45 Central schema freeze and had
--      every migration installed:
--        * d45db55b6bb (certified 06:54:26Z, 5th newest server/ commit)
--        * 07ed3414629 (certified 08:36:56Z, 7th newest server/ commit - the
--          actual O6 zero-migration-advanced freeze baseline that
--          scripts/ci/backup-freeze-baseline.py selected and certified)
--      Meanwhile da47e357ebc finished certifying at 09:16:58Z and shipped at
--      04:00 Central (run 51928565011). The 4 AM update was NOT at risk.
--   2. Yet public.fn_ca_cutover_readiness_watch (20261119234116) hardcoded
--      `c_walk constant integer := 4;` (`per_page=4`). Because 4 newer server/
--      commits merged between 02:12 and 02:34 Central (da47e357, be568aec,
--      ed3b01ec, 5d8ea2b2), the watch stopped at the 4th commit, never saw
--      d45db55b (5th) or 07ed3414 (7th), fell back to pre-freeze e04be4d5
--      (whose run 51899874581 had yielded YIELDED_OBSOLETE at 06:05Z), and
--      paged the owner with a false critical alert at 03:00 Central.
--   3. Additionally, v_candidate_cert previously took any `success` status
--      after v_freeze without requiring the NEWEST status (v_latest) to be
--      `success`, diverging from scripts/ci/select-daily-engine.py when a later
--      refusal (`failure`/`error`) supersedes an earlier `success`. And the
--      walk did not stop upon reaching v_serving.
--
-- THE ROOT FIX:
--   * Raise c_walk from 4 to 30 so the 03:00 check walks past late-night
--     server/ merge bursts to find any certified, installable candidate or
--     O6-advanced freeze baseline, stopping at the first match or v_serving.
--   * Require COALESCE(v_latest->>'state', '') = 'success' before accepting
--     v_candidate_cert, matching select-daily-engine.py's newest-status rule.
--   * Stop walking if v_sha = v_serving (nothing at or older than the serving
--     build can be selected as a new release).
--
-- Native proof: scripts/ci/test-the-three-am-cutover-readiness-check.py.
-- Law test: tests/the-three-am-check-says-whether-four-am-will-ship.law.test.ts.
--
-- @probe-exempt: public.fn_ca_cutover_readiness_watch reads GitHub and engine.smarter.poker over extensions.http, which a rolled-back probe must not invoke; its body is executed end to end by scripts/ci/test-the-three-am-cutover-readiness-check.py against a fake extensions.http
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_cutover_readiness_watch(timestamp with time zone, boolean)'::regprocedure), 'WALK PAST LATE-NIGHT BURSTS (20261226144000)') > 0 AND strpos(pg_get_functiondef('public.fn_ca_cutover_readiness_watch(timestamp with time zone, boolean)'::regprocedure), 'c_walk constant integer := 30;') > 0 AND strpos(pg_get_functiondef('public.fn_ca_cutover_readiness_watch(timestamp with time zone, boolean)'::regprocedure), 'EXIT WHEN v_sha = v_serving;') > 0 AND strpos(pg_get_functiondef('public.fn_ca_cutover_readiness_watch(timestamp with time zone, boolean)'::regprocedure), 'COALESCE(v_latest->>''state'', '''') = ''success''') > 0 AND NOT has_function_privilege('anon', 'public.fn_ca_cutover_readiness_watch(timestamp with time zone, boolean)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_cutover_readiness_watch(timestamp with time zone, boolean)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $amend$
DECLARE
  v_sig constant regprocedure := 'public.fn_ca_cutover_readiness_watch(timestamp with time zone, boolean)'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_before jsonb;
  v_after jsonb;
  v_a1 constant text := '  c_walk constant integer := 4;';
  v_w1 constant text :=
$w1$  -- WALK PAST LATE-NIGHT BURSTS (20261226144000): 4 commits was blind to
  -- certified builds (and the O6-advanced freeze baseline) when 4+ newer
  -- server/ commits merged before 03:00 Central (alert 464107, Dec 26).
  c_walk constant integer := 30;$w1$;
  v_a2 constant text :=
$a2$      CONTINUE WHEN v_sha IS NULL OR v_sha !~ '^[0-9a-f]{40}$';
      CONTINUE WHEN v_sha = v_baseline AND v_commit ? 'commit';  -- the baseline is asked last, once
      v_statuses := smarter_private.ca_cutover_http_json(format('%s/commits/%s/statuses?per_page=100', c_repo, v_sha));
      IF v_statuses IS NULL OR jsonb_typeof(v_statuses) <> 'array' THEN
        v_tried := v_tried || jsonb_build_object('sha', left(v_sha, 8), 'certificate', 'unreadable');
        CONTINUE;
      END IF;
      SELECT s INTO v_latest FROM jsonb_array_elements(v_statuses) s
       WHERE s->>'context' = c_context ORDER BY (s->>'created_at')::timestamptz DESC LIMIT 1;
      SELECT min((s->>'created_at')::timestamptz) INTO v_candidate_cert FROM jsonb_array_elements(v_statuses) s
       WHERE s->>'context' = c_context AND s->>'state' = 'success'
         AND (s->>'created_at')::timestamptz >= v_freeze AND (s->>'created_at')::timestamptz <= p_at;$a2$;
  v_w2 constant text :=
$w2$      CONTINUE WHEN v_sha IS NULL OR v_sha !~ '^[0-9a-f]{40}$';
      EXIT WHEN v_sha = v_serving;
      CONTINUE WHEN v_sha = v_baseline AND v_commit ? 'commit';  -- the baseline is asked last, once
      v_statuses := smarter_private.ca_cutover_http_json(format('%s/commits/%s/statuses?per_page=100', c_repo, v_sha));
      IF v_statuses IS NULL OR jsonb_typeof(v_statuses) <> 'array' THEN
        v_tried := v_tried || jsonb_build_object('sha', left(v_sha, 8), 'certificate', 'unreadable');
        CONTINUE;
      END IF;
      SELECT s INTO v_latest FROM jsonb_array_elements(v_statuses) s
       WHERE s->>'context' = c_context ORDER BY (s->>'created_at')::timestamptz DESC LIMIT 1;
      IF COALESCE(v_latest->>'state', '') = 'success' THEN
        SELECT min((s->>'created_at')::timestamptz) INTO v_candidate_cert FROM jsonb_array_elements(v_statuses) s
         WHERE s->>'context' = c_context AND s->>'state' = 'success'
           AND (s->>'created_at')::timestamptz >= v_freeze AND (s->>'created_at')::timestamptz <= p_at;
      ELSE
        v_candidate_cert := NULL;
      END IF;$w2$;
BEGIN
  IF strpos(v_def, 'WALK PAST LATE-NIGHT BURSTS (20261226144000)') > 0 THEN
    RAISE NOTICE 'fn_ca_cutover_readiness_watch already walks past late-night bursts';
    RETURN;
  END IF;
  SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
    INTO v_before FROM pg_proc p WHERE p.oid = v_sig;
  IF (length(v_def) - length(replace(v_def, v_a1, ''))) / length(v_a1) <> 1 THEN
    RAISE EXCEPTION 'CUTOVER_READINESS_WALK_ANCHOR_1_NOT_ONCE';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_a2, ''))) / length(v_a2) <> 1 THEN
    RAISE EXCEPTION 'CUTOVER_READINESS_WALK_ANCHOR_2_NOT_ONCE';
  END IF;
  v_def := replace(v_def, v_a1, v_w1);
  v_def := replace(v_def, v_a2, v_w2);
  EXECUTE v_def;
  SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
    INTO v_after FROM pg_proc p WHERE p.oid = v_sig;
  IF v_after IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'CUTOVER_READINESS_IDENTITY_CHANGED';
  END IF;
  IF strpos(pg_get_functiondef(v_sig), 'WALK PAST LATE-NIGHT BURSTS (20261226144000)') = 0
     OR strpos(pg_get_functiondef(v_sig), 'c_walk constant integer := 30;') = 0
     OR strpos(pg_get_functiondef(v_sig), 'EXIT WHEN v_sha = v_serving;') = 0 THEN
    RAISE EXCEPTION 'CUTOVER_READINESS_WALK_AMENDMENT_NOT_READ_BACK';
  END IF;
END
$amend$;

REVOKE ALL ON FUNCTION public.fn_ca_cutover_readiness_watch(timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_cutover_readiness_watch(timestamptz, boolean) TO service_role;

COMMIT;
