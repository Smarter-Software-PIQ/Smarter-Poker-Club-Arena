-- 20261220185708_bounty_payments_and_rebuy_prompts_let_hands_save.sql
-- A hand retains and commits under FOR KEY SHARE on the event. The nested
-- obligation payer upgraded its caller's NO KEY UPDATE, blocking unrelated
-- tables until commit. The rebuy prompt also asked for that exclusive lock.
-- Neither changes the event key. Keep all writer, player, obligation and
-- terminal exclusions. Only the two tournament lock clauses change.
-- Function definitions only. No table DDL, payment, grant or data rewrite.

-- @live-proof: md5(pg_get_functiondef('public.fn_open_tournament_rebuy_decisions(uuid,uuid[])'::regprocedure))='66106352193677ebd0f569b8e7fde259' AND md5(pg_get_functiondef('public.fn_settle_tournament_obligation_before_atomic_batch_gate(uuid,text,integer,uuid,numeric,text,text,uuid)'::regprocedure))='4cb7077125398ca4f4e116a33726a56e'
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $locks$
DECLARE
  spec record;
  prior pg_catalog.pg_proc%ROWTYPE;
  body text;
  anchor text;
  revised text;
BEGIN
  FOR spec IN SELECT * FROM (VALUES
    ('public.fn_settle_tournament_obligation_before_atomic_batch_gate(uuid,text,integer,uuid,numeric,text,text,uuid)',
     '94cadb1836d8d0b67246cd4df4c47b3c', 't.id = p_tournament_id'),
    ('public.fn_open_tournament_rebuy_decisions(uuid,uuid[])',
     '1c466d152887eb9aa057b485f57d1b33', 't.id=p_tournament_id')
  ) AS specs(signature, expected, predicate)
  LOOP
    SELECT * INTO STRICT prior FROM pg_catalog.pg_proc WHERE oid = spec.signature::regprocedure;
    body := pg_get_functiondef(prior.oid);
    IF md5(body) IS DISTINCT FROM spec.expected THEN
      RAISE EXCEPTION 'unexpected preimage for %', spec.signature;
    END IF;
    anchor := E'FROM public.tournaments t\n   WHERE ' || spec.predicate || E'\n   FOR UPDATE;';
    IF length(body) - length(replace(body, anchor, '')) <> length(anchor) THEN
      RAISE EXCEPTION 'expected one tournament lock for %', spec.signature;
    END IF;
    revised := replace(body, anchor, replace(anchor, 'FOR UPDATE;', 'FOR NO KEY UPDATE;'));
    EXECUTE revised;
    IF pg_get_functiondef(prior.oid) IS DISTINCT FROM revised OR NOT EXISTS (
      SELECT FROM pg_catalog.pg_proc p WHERE p.oid = prior.oid
        AND p.proowner = prior.proowner AND p.prosecdef = prior.prosecdef
        AND p.proacl IS NOT DISTINCT FROM prior.proacl
        AND p.proconfig IS NOT DISTINCT FROM prior.proconfig
    ) THEN
      RAISE EXCEPTION 'unexpected postimage or privileges for %', spec.signature;
    END IF;
  END LOOP;
END $locks$;

-- @probe-for: public.fn_settle_tournament_obligation_before_atomic_batch_gate
DO $probe$
BEGIN
  IF public.fn_settle_tournament_obligation_before_atomic_batch_gate(
    NULL::uuid, 'bounty', NULL, NULL::uuid, 0, 'fn_collect_bounty', NULL, NULL
  )->>'refused_reason' IS DISTINCT FROM 'missing_ids' THEN
    RAISE EXCEPTION 'expected refusal for absent identity';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_open_tournament_rebuy_decisions
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_open_tournament_rebuy_decisions(NULL::uuid, ARRAY[]::uuid[]);
    RAISE EXCEPTION 'rebuy prompt accepted an empty candidate set';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'invalid rebuy-decision candidate set' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
