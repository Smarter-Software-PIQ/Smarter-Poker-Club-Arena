-- @live-proof: position('fn_ord_proof_helper()' IN pg_get_functiondef('public.fn_ord_proof_uses_helper()'::regprocedure)) > 0 AND public.fn_ord_proof_uses_helper() = 3 AND (SELECT count(*) FROM public.ord_proof_seats) = 3
-- Depends on the file queued on main; its last conjunct reads rows a schema-only copy does not hold.
BEGIN;
CREATE FUNCTION public.fn_ord_proof_uses_helper() RETURNS int LANGUAGE sql AS 'SELECT public.fn_ord_proof_helper() + 1';
-- @probe-for: public.fn_ord_proof_uses_helper
DO $probe$ BEGIN
  IF public.fn_ord_proof_uses_helper() <> 3 THEN RAISE EXCEPTION 'probe_uses_helper_wrong'; END IF;
END $probe$;
COMMIT;
