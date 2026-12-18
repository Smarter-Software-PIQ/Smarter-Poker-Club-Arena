-- @live-proof: SELECT public.fn_ord_proof_body() = 8;
-- The second rewrites that body (a pin a later file replaces is expected), and
-- writes its proof as a whole SELECT statement with a semicolon.
BEGIN;
CREATE OR REPLACE FUNCTION public.fn_ord_proof_body() RETURNS int LANGUAGE sql AS 'SELECT 8';
COMMIT;
