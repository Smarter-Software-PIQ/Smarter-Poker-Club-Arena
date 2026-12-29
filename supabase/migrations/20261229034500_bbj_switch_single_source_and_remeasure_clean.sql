-- SINGLE SOURCE OF TRUTH FOR CLUB BBJ SWITCH + HAND-TIME SNAPSHOT + REMEASURED_CLEAN (2026-12-29).
--
-- @replaces-md5: public.fn_effective_bbj_drop(numeric,integer,boolean,uuid,uuid,text,numeric,numeric,numeric)=f44429d90f6bd89f4cfed75c6105447f
-- @replaces-md5: public.fn_rake_law_violations(interval)=2cc7eaf7c1badaa0e450673a6395f556
-- @replaces-md5: public.fn_ca_remeasure_entity(text,uuid)=a5e5db39ab33931f005497eb12fd01d3
-- @replaces-md5: public.fn_ca_escalate_reconcile_criticals(interval)=09419f2424c729220b8dbaf5475e60c5
-- @live-proof: (SELECT position('fn_club_bbj_switch_allows_drop' IN pg_get_functiondef('public.fn_effective_bbj_drop(numeric,integer,boolean,uuid,uuid,text,numeric,numeric,numeric)'::regprocedure)) > 0 AND position('fn_club_bbj_switch_allows_drop' IN pg_get_functiondef('public.fn_rake_law_violations(interval)'::regprocedure)) > 0 AND position('bbj_rake_enabled' IN pg_get_functiondef('public.fn_ca_remeasure_entity(text,uuid)'::regprocedure)) > 0 AND position('remeasured_clean' IN pg_get_functiondef('public.fn_ca_escalate_reconcile_criticals(interval)'::regprocedure)) > 0)
--
-- Hardening follow-up to 20261229013000 (PR #14984):
-- 1. Extracts public.fn_club_bbj_switch_allows_drop(p_club_id uuid) as the
--    single SQL predicate shared by fn_effective_bbj_drop and
--    fn_rake_law_violations so parallel edits can never drift out of sync.
-- 2. Teaches fn_rake_law_violations and fn_ca_remeasure_entity to honor an
--    immutable hand-time cash_rake_policy->>'bbj_rake_enabled' snapshot when
--    present (both true->false and false->true mid-hour club switch toggles),
--    falling back to fn_club_bbj_switch_allows_drop for legacy hands.
-- 3. Symmetrically guards fn_ca_remeasure_entity against retired-club bbj = 0
--    rows (matching fn_rake_law_violations' bbj_under_spec guard).
-- 4. When fn_ca_escalate_reconcile_criticals re-measures a previously critical
--    entity as clean, stamps metadata.remeasured_clean = true on any open
--    reporting-layer ca_drift_incidents row without auto-closing it.
--
-- No chips move and no ledger row changes.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_effective_bbj_drop(numeric,integer,boolean,uuid,uuid,text,numeric,numeric,numeric)'::regprocedure))
       IS DISTINCT FROM 'f44429d90f6bd89f4cfed75c6105447f' THEN
    RAISE EXCEPTION 'fn_effective_bbj_drop changed: re-read before editing'
      USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_rake_law_violations(interval)'::regprocedure))
       IS DISTINCT FROM '2cc7eaf7c1badaa0e450673a6395f556' THEN
    RAISE EXCEPTION 'fn_rake_law_violations changed: re-read before editing'
      USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_remeasure_entity(text,uuid)'::regprocedure))
       IS DISTINCT FROM 'a5e5db39ab33931f005497eb12fd01d3' THEN
    RAISE EXCEPTION 'fn_ca_remeasure_entity changed: re-read before editing'
      USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_escalate_reconcile_criticals(interval)'::regprocedure))
       IS DISTINCT FROM '09419f2424c729220b8dbaf5475e60c5' THEN
    RAISE EXCEPTION 'fn_ca_escalate_reconcile_criticals changed: re-read before editing'
      USING ERRCODE = '55000';
  END IF;
END $pre$;

-- 1. Single SQL source of truth for club-level BBJ switch eligibility.
CREATE OR REPLACE FUNCTION public.fn_club_bbj_switch_allows_drop(p_club_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_club_bbj       boolean;
  v_club_lifecycle text;
BEGIN
  IF p_club_id IS NULL THEN RETURN true; END IF;
  SELECT c.bbj_rake_enabled, c.lifecycle_status
    INTO v_club_bbj, v_club_lifecycle
    FROM public.clubs c
   WHERE c.id = p_club_id;
  -- A retired club deals nothing; retiring flips bbj_rake_enabled = false AFTER
  -- its hands were played, so its post-retirement switch never zeroes drops.
  IF v_club_bbj IS FALSE AND COALESCE(v_club_lifecycle, '') <> 'retired' THEN
    RETURN false;
  END IF;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_club_bbj_switch_allows_drop(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_bbj_switch_allows_drop(uuid) TO service_role;

-- 2. Delegate fn_effective_bbj_drop to fn_club_bbj_switch_allows_drop.
DO $patch_bbj$
DECLARE
  v_src text := pg_get_functiondef('public.fn_effective_bbj_drop(numeric,integer,boolean,uuid,uuid,text,numeric,numeric,numeric)'::regprocedure);
  v_decl_old text := E'  v_club_bbj       boolean;\n  v_club_lifecycle text;\n';
  v_body_old text := E'  -- Club-level BBJ switch (20261228154241, hardened 20261229013000): matches\n  -- fn_rake_law_violations (bbj_club_switch_ignored) and\n  -- ServerTableEngineBase.isClubBbjEnabled(). A retired club deals nothing;\n  -- retiring flips bbj_rake_enabled = false AFTER its hands were played, so\n  -- its post-retirement switch must not retroactively zero historical drops.\n  IF p_club_id IS NOT NULL THEN\n    SELECT c.bbj_rake_enabled, c.lifecycle_status\n      INTO v_club_bbj, v_club_lifecycle\n      FROM public.clubs c WHERE c.id = p_club_id;\n    IF v_club_bbj IS FALSE AND COALESCE(v_club_lifecycle, '''') <> ''retired'' THEN RETURN 0; END IF;\n  END IF;';
  v_body_new text := E'  -- Club-level BBJ switch (single source of truth, 20261229034500):\n  -- delegates to fn_club_bbj_switch_allows_drop(p_club_id), shared with\n  -- fn_rake_law_violations and fn_ca_remeasure_entity.\n  IF NOT public.fn_club_bbj_switch_allows_drop(p_club_id) THEN RETURN 0; END IF;';
BEGIN
  IF (length(v_src) - length(replace(v_src, v_decl_old, ''))) / length(v_decl_old) <> 1 THEN
    RAISE EXCEPTION 'fn_effective_bbj_drop decl block not found exactly once' USING ERRCODE = '55000';
  END IF;
  IF (length(v_src) - length(replace(v_src, v_body_old, ''))) / length(v_body_old) <> 1 THEN
    RAISE EXCEPTION 'fn_effective_bbj_drop switch block not found exactly once' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(replace(v_src, v_decl_old, ''), v_body_old, v_body_new);
END $patch_bbj$;

-- 3. Update fn_rake_law_violations to use fn_club_bbj_switch_allows_drop + hand-time cash_rake_policy snapshot.
DO $patch_viol$
DECLARE
  v_src text := pg_get_functiondef('public.fn_rake_law_violations(interval)'::regprocedure);
  v_fb_old text := '    SELECT f.*, public.fn_effective_bbj_drop(f.bb, f.dealt, true, f.club_id, f.tid, f.variant, f.sb, f.pot, f.rake) AS exp_bbj';
  v_fb_new text := E'    SELECT f.*, CASE WHEN (f.cash_rake_policy ? ''bbj_rake_enabled'') AND (f.cash_rake_policy->>''bbj_rake_enabled'')::boolean IS FALSE\n                     THEN 0::numeric\n                     ELSE public.fn_effective_bbj_drop(f.bb, f.dealt, true, CASE WHEN (f.cash_rake_policy ? ''bbj_rake_enabled'') AND (f.cash_rake_policy->>''bbj_rake_enabled'')::boolean IS TRUE THEN NULL::uuid ELSE f.club_id END, f.tid, f.variant, f.sb, f.pot, f.rake) END AS exp_bbj';
  v_sw_old text := E'    /* A RETIRED CLUB DEALS NOTHING (2026-12-28): retiring turns its switch off, after its hands. */\n    FROM h WHERE bbj_rake_enabled IS FALSE AND bbj > 0.005\n     AND NOT EXISTS (SELECT 1 FROM public.clubs rc WHERE rc.id = h.club_id AND rc.lifecycle_status = ''retired'')';
  v_sw_new text := E'    /* SINGLE SOURCE OF TRUTH (2026-12-29): prefer hand-time cash_rake_policy snapshot when present, else fn_club_bbj_switch_allows_drop. */\n    FROM h WHERE COALESCE((h.cash_rake_policy->>''bbj_rake_enabled'')::boolean, public.fn_club_bbj_switch_allows_drop(h.club_id)) IS FALSE AND bbj > 0.005';
BEGIN
  IF (length(v_src) - length(replace(v_src, v_fb_old, ''))) / length(v_fb_old) <> 1 THEN
    RAISE EXCEPTION 'fn_rake_law_violations fb line not found exactly once' USING ERRCODE = '55000';
  END IF;
  IF (length(v_src) - length(replace(v_src, v_sw_old, ''))) / length(v_sw_old) <> 1 THEN
    RAISE EXCEPTION 'fn_rake_law_violations bbj_club_switch_ignored block not found exactly once' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(replace(v_src, v_fb_old, v_fb_new), v_sw_old, v_sw_new);
END $patch_viol$;

-- 4. Update fn_ca_remeasure_entity to honor cash_rake_policy snapshot and retired-club bbj=0 symmetry.
DO $patch_rem$
DECLARE
  v_src text := pg_get_functiondef('public.fn_ca_remeasure_entity(text,uuid)'::regprocedure);
  v_fb_old text := E'               CASE WHEN f.dealt IS NOT NULL\n                    THEN public.fn_effective_bbj_drop(f.bb, f.dealt, true, f.club_id, f.tid, f.variant, f.sb, f.pot, f.rake)\n               END AS exp_bbj';
  v_fb_new text := E'               CASE WHEN f.dealt IS NULL THEN NULL::numeric\n                    WHEN (f.cash_rake_policy ? ''bbj_rake_enabled'') AND (f.cash_rake_policy->>''bbj_rake_enabled'')::boolean IS FALSE THEN 0::numeric\n                    ELSE public.fn_effective_bbj_drop(f.bb, f.dealt, true, CASE WHEN (f.cash_rake_policy ? ''bbj_rake_enabled'') AND (f.cash_rake_policy->>''bbj_rake_enabled'')::boolean IS TRUE THEN NULL::uuid ELSE f.club_id END, f.tid, f.variant, f.sb, f.pot, f.rake)\n               END AS exp_bbj';
  v_bbj_old text := '                               OR abs(fb.bbj - fb.exp_bbj) > 0.005)';
  v_bbj_new text := E'                               OR (abs(fb.bbj - fb.exp_bbj) > 0.005\n                                   AND NOT (fb.bbj = 0 AND EXISTS (SELECT 1 FROM public.clubs rc WHERE rc.id = fb.club_id AND rc.lifecycle_status = ''retired''))))';
BEGIN
  IF (length(v_src) - length(replace(v_src, v_fb_old, ''))) / length(v_fb_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_remeasure_entity exp_bbj block not found exactly once' USING ERRCODE = '55000';
  END IF;
  IF (length(v_src) - length(replace(v_src, v_bbj_old, ''))) / length(v_bbj_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_remeasure_entity bbj diff line not found exactly once' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(replace(v_src, v_fb_old, v_fb_new), v_bbj_old, v_bbj_new);
END $patch_rem$;

-- 5. Update fn_ca_escalate_reconcile_criticals to stamp remeasured_clean=true on open reporting-layer incidents.
DO $patch_esc$
DECLARE
  v_src text := pg_get_functiondef('public.fn_ca_escalate_reconcile_criticals(interval)'::regprocedure);
  v_old text := E'      -- The stored row is stale and the condition is gone. Do not file.\n      v_super := v_super + 1;';
  v_new text := E'      -- The stored row is stale and the condition is gone. Do not file.\n      -- For reporting-only open incidents, surface remeasured_clean=true without auto-closing.\n      UPDATE public.ca_drift_incidents\n         SET metadata = COALESCE(metadata, ''{}''::jsonb) || jsonb_build_object(\n               ''remeasured'', ''ok'',\n               ''remeasured_clean'', true,\n               ''remeasured_at'', now()\n             )\n       WHERE layer = ''reporting''\n         AND status = ''open''\n         AND entity_type = r.entity_type\n         AND entity_id = r.entity_id;\n      v_super := v_super + 1;';
BEGIN
  IF (length(v_src) - length(replace(v_src, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_escalate_reconcile_criticals superseded block not found exactly once' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_src, v_old, v_new);
END $patch_esc$;

-- Unconditional rolled-back self-probes for all five functions.
-- @probe-for: public.fn_club_bbj_switch_allows_drop
DO $probe$
DECLARE v_ok boolean;
BEGIN
  v_ok := public.fn_club_bbj_switch_allows_drop(NULL);
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'fn_club_bbj_switch_allows_drop(NULL) must be true, got %', v_ok;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_effective_bbj_drop
DO $probe$
DECLARE v_drop numeric;
BEGIN
  v_drop := public.fn_effective_bbj_drop(0.10, 4, true, NULL, NULL, 'nlh', 0.05, 15, 0.25);
  IF v_drop IS NULL OR v_drop < 0 THEN
    RAISE EXCEPTION 'fn_effective_bbj_drop returned invalid drop: %', v_drop;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_rake_law_violations
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_rake_law_violations(interval '10 minutes');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_remeasure_entity
DO $probe$
BEGIN
  PERFORM * FROM public.fn_ca_remeasure_entity('rake_law', '00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_escalate_reconcile_criticals
DO $probe$
BEGIN
  PERFORM * FROM public.fn_ca_escalate_reconcile_criticals(interval '1 minute');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_effective_bbj_drop(numeric,integer,boolean,uuid,uuid,text,numeric,numeric,numeric)'::regprocedure))
       IS DISTINCT FROM 'b4312e56419bcec012899cd4155be559' THEN
    RAISE EXCEPTION 'fn_effective_bbj_drop post-image md5 mismatch' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_rake_law_violations(interval)'::regprocedure))
       IS DISTINCT FROM '3c0613400a870fd77fdc015297b282ea' THEN
    RAISE EXCEPTION 'fn_rake_law_violations post-image md5 mismatch' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_remeasure_entity(text,uuid)'::regprocedure))
       IS DISTINCT FROM '4c74ee62a0e87d60dd3f9a806e1f84d5' THEN
    RAISE EXCEPTION 'fn_ca_remeasure_entity post-image md5 mismatch' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_escalate_reconcile_criticals(interval)'::regprocedure))
       IS DISTINCT FROM '719397345b58b1a10d71f2fb7eccf9a8' THEN
    RAISE EXCEPTION 'fn_ca_escalate_reconcile_criticals post-image md5 mismatch' USING ERRCODE = '55000';
  END IF;
END $post$;

COMMIT;
