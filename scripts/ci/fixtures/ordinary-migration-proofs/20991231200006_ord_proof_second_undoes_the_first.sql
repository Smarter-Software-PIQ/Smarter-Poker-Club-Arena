-- @live-proof: public.fn_ord_proof_line() = 18
-- The second moves the line to 18 (the #13646 / #13648 shape inside one pull request).
BEGIN;
CREATE OR REPLACE FUNCTION public.fn_ord_proof_line() RETURNS int LANGUAGE sql AS 'SELECT 18';
COMMIT;
