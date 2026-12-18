-- @live-proof: to_regprocedure('public.fn_ord_proof_helper()') IS NOT NULL
-- Main holds this and production has not installed it: the queue installs it first.
BEGIN;
CREATE FUNCTION public.fn_ord_proof_helper() RETURNS int LANGUAGE sql AS 'SELECT 2';
COMMIT;
