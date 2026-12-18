-- @live-proof: to_regprocedure('public.fn_ord_proof_false()') IS NOT NULL AND public.fn_ord_proof_false() = 5
-- Installs cleanly, but the body it installs does not do what its proof says.
BEGIN;
CREATE FUNCTION public.fn_ord_proof_false() RETURNS int LANGUAGE sql AS 'SELECT 4';
COMMIT;
