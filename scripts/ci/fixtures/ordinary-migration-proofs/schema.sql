-- The "production" the native regression of rehearse-ordinary-migrations.sh restores.
CREATE TABLE public.ord_proof_seats (id int PRIMARY KEY);
CREATE FUNCTION public.fn_ord_proof_live() RETURNS int LANGUAGE sql AS 'SELECT 1';
