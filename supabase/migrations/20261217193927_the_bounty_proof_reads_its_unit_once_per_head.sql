-- 20261217193927_the_bounty_proof_reads_its_unit_once_per_head.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE BOUNTY PROOF READS ITS UNIT ONCE PER HEAD (2026-12-17, lane rebuy-helpers)
--
-- WHAT WAS WRONG
-- fn_bounty_obligation_has_complete_marker is the exact-settled proof every
-- bounty money path asks: a rebuy or re-entry in a bounty event (twice in
-- process_tournament_rebuy, once in fn_ca_settle_bounty_rebuy_generation_v1,
-- once per own knockout in fn_ca_promo_retire_busted_entry), the elimination
-- claim, the award and ledger acknowledgements, the collect and the sweep.
-- One call reads two to six indexed rows, yet costs 291 shared buffer hits and
-- 12.9 ms on a warm production connection (read-only, 2026-12-17 19:00 UTC).
--
-- The regular/PKO branch reads the event's money unit in a one-row subquery
--   CROSS JOIN (SELECT public.fn_ca_tournament_unit_cents(o.tournament_id) AS unit) u
-- inside the subquery "expected". The planner pulls both subqueries up into
-- the anti-join that checks every tournament_bounties row, so the call to
-- fn_ca_tournament_unit_cents is copied into every place u.unit and
-- expected.expected_cents are referenced: about twelve copies of it and
-- twelve of fn_ca_unit_floor_cents (EXPLAIN VERBOSE of the prepared body).
-- Both are SQL functions with a SET clause, so they are never inlined: every
-- copy is initialised and planned again on every execution, and each copy of
-- the unit function reads tournaments and clubs. The rows were never the
-- cost; the copies were. The shape has been there since the PKO half moved
-- into the proof (20260914113514, kept by 20261116044125).
--
-- WHAT THIS CHANGES
-- Two OFFSET 0 clauses in the marker, nothing else: the unit subquery and
-- "expected" stay subqueries, so the unit is read once per head and each
-- expected share is computed once per claimant. OFFSET 0 returns every row
-- unchanged; it only stops the pull-up. Prepared body, same obligation, warm
-- production connection: 303 -> 39 buffer hits, 6.0 -> 0.8 ms execution.
--
-- Two installed functions compile the marker's proof into their own text and
-- pin its definition hash (fn_tournament_has_unsettled_bounties raises
-- scoped_bounty_marker_source_changed on drift, fn_tournament_has_pending_bounty_work
-- falls back to the slow per-row marker). Both are regenerated here, in the
-- same transaction, by the exact transformation that made them
-- (20261116231027 and 20261119002007) applied to the new marker source, and
-- re-pinned to its new hash. Every other byte of the three functions, and
-- their owner, ACL, volatility, security and settings, stay as installed.
--
-- PROOF OF EQUAL RESULTS: scripts/ci/test-bounty-proof-reads-its-unit-once.py
-- (PostgreSQL 17 in CI) installs the three functions byte for byte as
-- production holds them (hashes above), then compares old and new marker,
-- finish proof and sweep gate on every fixture obligation and event, under
-- every corruption, with no row of any table changed; a failure in the middle
-- restores all three; a replay refuses.
--
-- Sizes: no table, index or row lock; only the three functions' catalog rows.
-- @live-proof: position('AS unit OFFSET 0) u' in pg_get_functiondef('public.fn_bounty_obligation_has_complete_marker(uuid)'::regprocedure))>0 AND strpos(pg_get_functiondef('public.fn_tournament_has_unsettled_bounties(uuid)'::regprocedure), md5(pg_get_functiondef('public.fn_bounty_obligation_has_complete_marker(uuid)'::regprocedure)))>0 AND strpos(pg_get_functiondef('public.fn_tournament_has_pending_bounty_work(uuid)'::regprocedure), md5(pg_get_functiondef('public.fn_bounty_obligation_has_complete_marker(uuid)'::regprocedure)))>0
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='10s';

DO $fence$
DECLARE
  marker constant regprocedure := 'public.fn_bounty_obligation_has_complete_marker(uuid)'::regprocedure;
  final_proof constant regprocedure := 'public.fn_tournament_has_unsettled_bounties(uuid)'::regprocedure;
  gate constant regprocedure := 'public.fn_tournament_has_pending_bounty_work(uuid)'::regprocedure;
  -- md5(pg_get_functiondef) of the three as production holds them (2026-12-17).
  old_marker_hash constant text := '11700b51aab5116d79a8dc0078242def';
  old_final_hash constant text := '07207dda8aa94d891e1a0fca3bc4d9e6';
  old_gate_hash constant text := 'a5747073f2ac6be9882614cc67fc24c7';
  unpulled constant text := E'CROSS JOIN (SELECT public.fn_ca_tournament_unit_cents(o.tournament_id) AS unit) u\n          ) expected';
  fenced constant text := E'CROSS JOIN (SELECT public.fn_ca_tournament_unit_cents(o.tournament_id) AS unit OFFSET 0) u\n            OFFSET 0\n          ) expected';
  -- The two compilers' constants, as 20261119002007 wrote them.
  unit_call constant text := 'public.fn_ca_tournament_unit_cents(o.tournament_id)';
  row_scope constant text := E'FROM public.tournament_bounty_obligations o\n     WHERE o.id=p_obligation_id';
  gate_scope constant text := E'FROM public.tournament_bounty_obligations o\n'
    || E'     CROSS JOIN LATERAL (\n'
    || E'       SELECT public.fn_ca_tournament_unit_cents(o.tournament_id) AS unit OFFSET 0\n'
    || E'     ) tu\n'
    || E'     WHERE o.tournament_id = p_tournament_id AND o.state = ''settled''\n'
    || E'       AND o.settled_at > clock_timestamp() - interval ''10 minutes''';
  meta jsonb[];
  old_src text; new_src text; new_marker_hash text;
  old_core text; new_core text;
  old_copy text; new_copy text;
  def text; replacement text;
BEGIN
  IF md5(pg_get_functiondef(marker)) IS DISTINCT FROM old_marker_hash
     OR md5(pg_get_functiondef(final_proof)) IS DISTINCT FROM old_final_hash
     OR md5(pg_get_functiondef(gate)) IS DISTINCT FROM old_gate_hash THEN
    RAISE EXCEPTION 'bounty_proof_fence_preimage_changed' USING ERRCODE='55000';
  END IF;
  SELECT array_agg(to_jsonb(p)-'prosrc' ORDER BY p.oid) INTO meta
    FROM pg_proc p WHERE p.oid IN (marker, final_proof, gate);

  -- 1. The marker: the two fences, and nothing else.
  SELECT prosrc INTO old_src FROM pg_proc WHERE oid=marker;
  IF (length(old_src)-length(replace(old_src,unpulled,'')))/length(unpulled)<>1
     OR strpos(old_src,'OFFSET 0')>0 THEN
    RAISE EXCEPTION 'bounty_proof_fence_shape_changed' USING ERRCODE='55000';
  END IF;
  EXECUTE replace(pg_get_functiondef(marker), unpulled, fenced);
  SELECT prosrc INTO new_src FROM pg_proc WHERE oid=marker;
  IF new_src IS DISTINCT FROM replace(old_src, unpulled, fenced) THEN
    RAISE EXCEPTION 'bounty_proof_fence_postimage_changed' USING ERRCODE='55000';
  END IF;
  new_marker_hash := md5(pg_get_functiondef(marker));

  -- 2. The proof both compilers take from the marker: the body between
  -- "SELECT COALESCE((" and "),false);" (20261116231027, 20261119002007).
  IF (length(new_src)-length(replace(new_src,'SELECT COALESCE((','')))/length('SELECT COALESCE((')<>1
     OR (length(new_src)-length(replace(new_src,row_scope,'')))/length(row_scope)<>1
     OR (length(new_src)-length(replace(new_src,'p_obligation_id','')))/length('p_obligation_id')<>1
     OR right(btrim(new_src,E' \n\r\t'),length('),false);'))<>'),false);'
     OR strpos(new_src,'$')>0 THEN
    RAISE EXCEPTION 'bounty_proof_fence_shape_changed' USING ERRCODE='55000';
  END IF;
  old_core := substr(old_src,strpos(old_src,'SELECT COALESCE((')+length('SELECT COALESCE(('));
  old_core := left(btrim(old_core,E' \n\r\t'),length(btrim(old_core,E' \n\r\t'))-length('),false);'));
  new_core := substr(new_src,strpos(new_src,'SELECT COALESCE((')+length('SELECT COALESCE(('));
  new_core := left(btrim(new_core,E' \n\r\t'),length(btrim(new_core,E' \n\r\t'))-length('),false);'));
  IF strpos(new_core,'--')>0
     OR (length(new_core)-length(replace(new_core,unit_call,'')))/length(unit_call)<>3
     OR new_core IS DISTINCT FROM replace(old_core, unpulled, fenced) THEN
    RAISE EXCEPTION 'bounty_proof_fence_shape_changed' USING ERRCODE='55000';
  END IF;

  -- 3. The finish proof: the whole settled field of the event (20261116231027).
  old_copy := replace(old_core,'o.id=p_obligation_id','o.tournament_id=p_tournament_id AND o.state=''settled''');
  new_copy := replace(new_core,'o.id=p_obligation_id','o.tournament_id=p_tournament_id AND o.state=''settled''');
  def := pg_get_functiondef(final_proof);
  IF (length(def)-length(replace(def,old_copy,'')))/length(old_copy)<>1
     OR (length(def)-length(replace(def,old_marker_hash,'')))/length(old_marker_hash)<>1 THEN
    RAISE EXCEPTION 'bounty_proof_fence_final_copy_changed' USING ERRCODE='55000';
  END IF;
  replacement := replace(replace(def, old_copy, new_copy), old_marker_hash, new_marker_hash);
  EXECUTE replacement;
  IF pg_get_functiondef(final_proof) IS DISTINCT FROM replacement THEN
    RAISE EXCEPTION 'bounty_proof_fence_final_postimage_changed' USING ERRCODE='55000';
  END IF;

  -- 4. The sweep gate: settled in the last ten minutes, unit read once per
  -- obligation (20261119002007).
  old_copy := replace(replace(old_core, unit_call, 'tu.unit'), row_scope, gate_scope);
  new_copy := replace(replace(new_core, unit_call, 'tu.unit'), row_scope, gate_scope);
  def := pg_get_functiondef(gate);
  IF (length(def)-length(replace(def,old_copy,'')))/length(old_copy)<>1
     OR (length(def)-length(replace(def,old_marker_hash,'')))/length(old_marker_hash)<>1 THEN
    RAISE EXCEPTION 'bounty_proof_fence_gate_copy_changed' USING ERRCODE='55000';
  END IF;
  replacement := replace(replace(def, old_copy, new_copy), old_marker_hash, new_marker_hash);
  EXECUTE replacement;
  IF pg_get_functiondef(gate) IS DISTINCT FROM replacement THEN
    RAISE EXCEPTION 'bounty_proof_fence_gate_postimage_changed' USING ERRCODE='55000';
  END IF;

  -- 5. Owner, ACL, volatility, security and settings of all three unchanged;
  -- no copy of the old hash or of the unfenced proof is left anywhere.
  IF (SELECT array_agg(to_jsonb(p)-'prosrc' ORDER BY p.oid) FROM pg_proc p
       WHERE p.oid IN (marker, final_proof, gate)) IS DISTINCT FROM meta THEN
    RAISE EXCEPTION 'bounty_proof_fence_authority_moved' USING ERRCODE='55000';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p
              WHERE strpos(p.prosrc, old_marker_hash)>0 OR strpos(p.prosrc, unpulled)>0
                 OR strpos(p.prosrc, E'(SELECT tu.unit AS unit) u\n          ) expected')>0) THEN
    RAISE EXCEPTION 'bounty_proof_fence_stale_copy_left' USING ERRCODE='55000';
  END IF;
END $fence$;

-- CREATE OR REPLACE keeps the grants (checked above); restated so the file
-- says who may call these SECURITY DEFINER functions.
REVOKE ALL ON FUNCTION public.fn_bounty_obligation_has_complete_marker(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_bounty_obligation_has_complete_marker(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_tournament_has_unsettled_bounties(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_tournament_has_unsettled_bounties(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_tournament_has_pending_bounty_work(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_tournament_has_pending_bounty_work(uuid) TO service_role;

COMMIT;
