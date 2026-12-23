-- @live-proof: position('SELECT 7' IN pg_get_functiondef('public.fn_ord_proof_body()'::regprocedure)) > 0
-- The first of two files one pull request adds: it pins the text of the body it writes.
BEGIN;
CREATE FUNCTION public.fn_ord_proof_body() RETURNS int LANGUAGE sql AS 'SELECT 7';
COMMIT;
