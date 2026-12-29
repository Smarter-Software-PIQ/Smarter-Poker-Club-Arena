-- A RETIRED CLUB'S POST-RETIREMENT SWITCH DOES NOT ZERO fn_effective_bbj_drop (2026-12-29).
--
-- @replaces-md5: public.fn_effective_bbj_drop(numeric,integer,boolean,uuid,uuid,text,numeric,numeric,numeric)=27131cefec213a46569d60e3296f7625
-- @replaces-md5: public.fn_rake_law_violations(interval)=2a7a8fc1b88ecc9416dde2e67ef181f6
-- @live-proof: (SELECT position('lifecycle_status' IN pg_get_functiondef('public.fn_effective_bbj_drop(numeric,integer,boolean,uuid,uuid,text,numeric,numeric,numeric)'::regprocedure)) > 0 AND position('A RETIRED CLUB DEALS NOTHING (under_spec' IN pg_get_functiondef('public.fn_rake_law_violations(interval)'::regprocedure)) > 0)
--
-- Root cause of CRITICAL reporting_mismatch drift 0.06 chips (incident
-- 99cd9df0-67bd-4517-bcb3-0cad85546e74, alert 55b3a943-9f13-4e7a-a936-6d27fe9eabb8):
-- 1. 20261228145655 guarded fn_rake_law_violations' bbj_club_switch_ignored
--    branch against retired clubs because retiring a club (e.g. Cert RH
--    certification fixtures) flips clubs.bbj_rake_enabled = false AFTER its
--    hands were played.
-- 2. 45 minutes later, 20261228154241 added clubs.bbj_rake_enabled enforcement
--    to public.fn_effective_bbj_drop WITHOUT excluding lifecycle_status = 'retired'.
-- 3. When Cert RH 04306263 (259f734d-31a8-4c3c-a136-d835558af808) legally
--    collected 0.06 BBJ at 2026-12-29 00:32:27 UTC while active and retired at
--    00:35:08 UTC, fn_rake_law_violations and fn_ca_remeasure_entity called
--    fn_effective_bbj_drop, received exp_bbj = 0, and filed a false-positive
--    critical bbj_over_spec drift of 0.06 chips.
--
-- Permanent fix:
-- 1. public.fn_effective_bbj_drop only zeroes the drop for clubs with
--    bbj_rake_enabled IS FALSE when COALESCE(lifecycle_status, '') <> 'retired'.
--    Active/non-retired clubs with bbj_rake_enabled = false still return 0.
-- 2. public.fn_rake_law_violations' bbj_under_spec branch symmetrically ignores
--    bbj = 0 on retired clubs so a club that genuinely had BBJ off before
--    retiring cannot trigger a false bbj_under_spec either.
-- 3. Closes false-positive drift incident 99cd9df0-67bd-4517-bcb3-0cad85546e74
--    and alert 55b3a943-9f13-4e7a-a936-6d27fe9eabb8 on live proof.
--
-- No chips move and no ledger row changes.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_effective_bbj_drop(numeric,integer,boolean,uuid,uuid,text,numeric,numeric,numeric)'::regprocedure))
       IS DISTINCT FROM '27131cefec213a46569d60e3296f7625' THEN
    RAISE EXCEPTION 'fn_effective_bbj_drop changed: re-read before editing'
      USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_rake_law_violations(interval)'::regprocedure))
       IS DISTINCT FROM '2a7a8fc1b88ecc9416dde2e67ef181f6' THEN
    RAISE EXCEPTION 'fn_rake_law_violations changed: re-read before editing'
      USING ERRCODE = '55000';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_effective_bbj_drop(p_bb numeric, p_players_dealt integer, p_saw_flop boolean, p_club_id uuid, p_table_id uuid DEFAULT NULL::uuid, p_variant text DEFAULT 'nlh'::text, p_sb numeric DEFAULT NULL::numeric, p_pot numeric DEFAULT NULL::numeric, p_rake numeric DEFAULT NULL::numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  r         public.ca_rake_rules%ROWTYPE;
  v_fee_bb  numeric;
  v_fee     numeric;
  v_tblpct  numeric := 100;
  v_club_bbj       boolean;
  v_club_lifecycle text;
  v_over    numeric;
BEGIN
  SELECT * INTO r FROM public.ca_rake_rules WHERE id = 1;

  IF lower(COALESCE(p_variant, 'nlh')) = ANY (r.bbj_ineligible_variants) THEN RETURN 0; END IF;
  IF NOT COALESCE(p_saw_flop, false) THEN RETURN 0; END IF;
  IF COALESCE(p_players_dealt, 0) < r.bbj_min_players_dealt THEN RETURN 0; END IF;

  -- Club-level BBJ switch (20261228154241, hardened 20261229013000): matches
  -- fn_rake_law_violations (bbj_club_switch_ignored) and
  -- ServerTableEngineBase.isClubBbjEnabled(). A retired club deals nothing;
  -- retiring flips bbj_rake_enabled = false AFTER its hands were played, so
  -- its post-retirement switch must not retroactively zero historical drops.
  IF p_club_id IS NOT NULL THEN
    SELECT c.bbj_rake_enabled, c.lifecycle_status
      INTO v_club_bbj, v_club_lifecycle
      FROM public.clubs c WHERE c.id = p_club_id;
    IF v_club_bbj IS FALSE AND COALESCE(v_club_lifecycle, '') <> 'retired' THEN RETURN 0; END IF;
  END IF;

  IF p_table_id IS NOT NULL THEN
    SELECT COALESCE(t.bbj_percent, 100) INTO v_tblpct FROM public.tables t WHERE t.id = p_table_id;
    IF NOT COALESCE(v_tblpct, 100) > 0 THEN RETURN 0; END IF;
  END IF;

  SELECT p.bbj_fee_bb INTO v_fee_bb FROM public.fn_rake_stake_price(p_bb, p_sb) p;
  IF v_fee_bb IS NULL THEN
    SELECT t.bbj_fee_bb INTO v_fee_bb FROM public.fn_rake_tier_price(p_bb) t;
  END IF;
  v_fee := round(p_bb * COALESCE(v_fee_bb, 0), 2);

  IF p_pot IS NOT NULL AND p_rake IS NOT NULL AND p_rake + v_fee > p_pot THEN
    v_over := round(p_rake + v_fee - p_pot, 2);
    v_fee := CASE WHEN v_over <= v_fee THEN round(v_fee - v_over, 2) ELSE 0 END;
  END IF;
  RETURN v_fee;
END;
$function$;

DO $patch$
DECLARE
  v_src text := pg_get_functiondef('public.fn_rake_law_violations(interval)'::regprocedure);
  v_old text := '    FROM fb WHERE bbj < exp_bbj - 0.005';
  v_new text := '    /* A RETIRED CLUB DEALS NOTHING (under_spec, 2026-12-29): if a club had BBJ off before retiring, its 0 drop is not under_spec. */
    FROM fb WHERE bbj < exp_bbj - 0.005
     AND NOT (bbj = 0 AND EXISTS (SELECT 1 FROM public.clubs rc WHERE rc.id = fb.club_id AND rc.lifecycle_status = ''retired''))';
BEGIN
  IF (length(v_src) - length(replace(v_src, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'fn_rake_law_violations bbj_under_spec line was not found exactly once'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_src, v_old, v_new);
END
$patch$;

-- Unconditional rolled-back self-probes for both updated functions.
-- @probe-for: public.fn_effective_bbj_drop
DO $probe$
DECLARE
  v_drop numeric;
  v_cert_drop numeric;
BEGIN
  v_drop := public.fn_effective_bbj_drop(0.10, 4, true, NULL, NULL, 'nlh', 0.05, 15, 0.25);
  IF v_drop IS NULL OR v_drop < 0 THEN
    RAISE EXCEPTION 'fn_effective_bbj_drop probe returned invalid drop: %', v_drop;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.clubs
     WHERE id = '259f734d-31a8-4c3c-a136-d835558af808'
       AND lifecycle_status = 'retired'
       AND bbj_rake_enabled IS FALSE
  ) THEN
    v_cert_drop := public.fn_effective_bbj_drop(
      0.10, 4, true,
      '259f734d-31a8-4c3c-a136-d835558af808'::uuid,
      'a0522fac-c559-4a95-91bd-a64b8446a9ee'::uuid,
      'nlh', 0.05, 15, 0.25
    );
    IF v_cert_drop <> 0.06 THEN
      RAISE EXCEPTION 'fn_effective_bbj_drop retired Cert RH 04306263 expected 0.06, got %', v_cert_drop;
    END IF;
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

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_effective_bbj_drop(numeric,integer,boolean,uuid,uuid,text,numeric,numeric,numeric)'::regprocedure))
       IS DISTINCT FROM 'f44429d90f6bd89f4cfed75c6105447f' THEN
    RAISE EXCEPTION 'fn_effective_bbj_drop post-image md5 mismatch'
      USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_rake_law_violations(interval)'::regprocedure))
       IS DISTINCT FROM '2cc7eaf7c1badaa0e450673a6395f556' THEN
    RAISE EXCEPTION 'fn_rake_law_violations post-image md5 mismatch'
      USING ERRCODE = '55000';
  END IF;
END $post$;

DO $close$
DECLARE
  v jsonb;
  v_n integer;
  v_ref constant text := 'migration 20261229013000';
BEGIN
  -- Empty rehearsal DB has no live drift incident rows.
  IF NOT EXISTS (SELECT 1 FROM public.ca_drift_incidents WHERE id = '99cd9df0-67bd-4517-bcb3-0cad85546e74') THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.clubs
     WHERE id = '259f734d-31a8-4c3c-a136-d835558af808'
       AND name = 'Cert RH 04306263'
       AND lifecycle_status = 'retired'
       AND retired_at > '2026-12-29 00:32:27.328326+00'::timestamptz
  ) THEN
    RAISE EXCEPTION 'Cert RH 04306263 is not verified retired after hand d90b1f23';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.ca_drift_incidents
     WHERE id = '99cd9df0-67bd-4517-bcb3-0cad85546e74'
       AND status <> 'resolved'
  ) THEN
    v := public.fn_ca_incident_action(
      '99cd9df0-67bd-4517-bcb3-0cad85546e74',
      'resolve',
      'The 0.06 BBJ drop was legal while Cert RH 04306263 was active at 00:32:27 UTC; retiring the club at 00:35:08 UTC flipped bbj_rake_enabled = false.',
      NULL,
      '20261228154241 added clubs.bbj_rake_enabled to fn_effective_bbj_drop without excluding lifecycle_status = ''retired''.',
      v_ref
    );
    IF v->>'ok' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'incident 99cd9df0 did not close: %', v;
    END IF;
  END IF;

  UPDATE public.financial_alerts
     SET resolved = true,
         resolved_at = now(),
         resolution = 'Closed with incident 99cd9df0-67bd-4517-bcb3-0cad85546e74: retired club post-retirement switch no longer zeroes fn_effective_bbj_drop. ' || v_ref
   WHERE id = '55b3a943-9f13-4e7a-a936-6d27fe9eabb8'
     AND resolved_at IS NULL;

  SELECT count(*) INTO v_n
    FROM public.financial_alerts
   WHERE id = '55b3a943-9f13-4e7a-a936-6d27fe9eabb8'
     AND resolved_at IS NULL;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'alert 55b3a943 is still open';
  END IF;
END $close$;

COMMIT;
