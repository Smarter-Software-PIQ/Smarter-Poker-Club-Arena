-- 20261211040315_cashier_receipts_find_exact_ledger_rows
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-11 04:03:15 UTC.
--
-- A confirmed receipt must open its exact ledger row even when that row falls
-- outside the first history page. A receipt UUID narrows the existing book
-- inside the feed, before its cursor limit. Club and role predicates, security
-- metadata, invoice/name search and every transfer writer stay unchanged.
-- @replaces-md5: public.fn_cashier_history_feed(uuid,text,text,timestamptz,timestamptz,uuid,text,timestamptz,uuid,integer)=35bbd530c2b26b74443b56ecbc8d064b
-- @live-proof: md5(pg_get_functiondef('public.fn_cashier_history_feed(uuid,text,text,timestamptz,timestamptz,uuid,text,timestamptz,uuid,integer)'::regprocedure)) = 'adea0558500a795f878bac7548183a54'

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';
SET LOCAL transaction_timeout = '8s';

DO $migration$
DECLARE
  v_sig regprocedure := 'public.fn_cashier_history_feed(uuid,text,text,timestamptz,timestamptz,uuid,text,timestamptz,uuid,integer)'::regprocedure;
  v_definition text;
  v_metadata jsonb;
  v_matcher text := $old$    IF v_search ~* '^CA-[0-9]{4}-[0-9]+$' THEN$old$;
  v_exact text := $new$    IF v_search ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      -- A receipt UUID can only narrow the already-authorized club book.
      v_ids := ARRAY[v_search::uuid];
      v_filter := v_filter || ' AND ct.id = ANY ($9)';
      v_rest := v_rest || ' AND ct.id = ANY ($9)';
    ELSIF v_search ~* '^CA-[0-9]{4}-[0-9]+$' THEN$new$;
BEGIN
  SELECT pg_get_functiondef(oid), to_jsonb(p) - 'prosrc'
    INTO STRICT v_definition, v_metadata FROM pg_proc p WHERE oid = v_sig;
  IF md5(v_definition) <> '35bbd530c2b26b74443b56ecbc8d064b' THEN
    RAISE EXCEPTION 'cashier history feed preimage changed: %', md5(v_definition);
  END IF;
  IF (length(v_definition) - length(replace(v_definition, v_matcher, ''))) <> length(v_matcher) THEN
    RAISE EXCEPTION 'cashier history invoice matcher anchor changed';
  END IF;
  EXECUTE replace(v_definition, v_matcher, v_exact);
  IF (SELECT to_jsonb(p) - 'prosrc' FROM pg_proc p WHERE oid = v_sig) IS DISTINCT FROM v_metadata THEN
    RAISE EXCEPTION 'cashier history feed metadata changed';
  END IF;
END
$migration$;

-- @probe-for: public.fn_cashier_history_feed
DO $probe$
BEGIN
  -- A UUID alone never grants access to a club book.
  IF EXISTS (SELECT 1 FROM public.fn_cashier_history_feed(
    gen_random_uuid(), 'mine', 'all', NULL, NULL, NULL, gen_random_uuid()::text, NULL, NULL, 1
  )) THEN
    RAISE EXCEPTION 'cashier exact history search exposed a row without authorization';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
