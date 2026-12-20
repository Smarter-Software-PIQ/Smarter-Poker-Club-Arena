-- @live-proof: to_regprocedure('public.fn_ord_proof_broken()') IS NOT NULL
BEGIN;
CREATE FUNCTION public.fn_ord_proof_broken() RETURNS int LANGUAGE sql AS 'SELECT 0';
-- @probe-for: public.fn_ord_proof_broken
DO $probe$ BEGIN
  IF public.fn_ord_proof_broken() <> 1 THEN RAISE EXCEPTION 'probe_ord_proof_broken_returns_%', public.fn_ord_proof_broken(); END IF;
END $probe$;
COMMIT;
