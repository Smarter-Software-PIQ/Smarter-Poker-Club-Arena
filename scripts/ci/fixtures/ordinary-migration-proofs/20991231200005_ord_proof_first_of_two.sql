-- @live-proof: public.fn_ord_proof_line() = 5
-- The first of two files one pull request adds: it sets the line to 5.
BEGIN;
CREATE FUNCTION public.fn_ord_proof_line() RETURNS int LANGUAGE sql AS 'SELECT 5';
COMMIT;
