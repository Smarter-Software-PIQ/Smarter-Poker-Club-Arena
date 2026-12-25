CREATE TRIGGER zz_freeze_guard BEFORE INSERT OR DELETE OR UPDATE ON public.club_members
  FOR EACH ROW EXECUTE FUNCTION public.fn_refuse_while_frozen('chip_balance');
-- A browser-callable money door in production's shape: SECURITY DEFINER, owned by postgres.
CREATE FUNCTION public.fn_move_chips(p_user uuid, p_delta numeric) RETURNS numeric LANGUAGE sql SECURITY DEFINER
  SET search_path TO 'public' AS
  $f$ UPDATE public.club_members SET chip_balance = chip_balance + p_delta WHERE user_id = p_user RETURNING chip_balance $f$;
GRANT EXECUTE ON FUNCTION public.fn_platform_frozen(), public.fn_freeze_bypass_active() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_move_chips(uuid, numeric) TO authenticated, service_role;

-- The original-inventory proof list pins fn_platform_frozen's definition md5
-- (production: one pair among 69 in smarter_private.original_inventory_proof_sources_match).
-- This stand-in pins the same md5 once, so the migration's pin move is exercised.
CREATE FUNCTION smarter_private.original_inventory_proof_sources_match() RETURNS boolean LANGUAGE sql STABLE AS $f$
  SELECT bool_and(md5(pg_get_functiondef(to_regprocedure(x.sig))) IS NOT DISTINCT FROM x.body_md5)
    FROM (VALUES ('public.fn_platform_frozen()', 'ec683805e052fceeae74789e82dce4cc')) x(sig, body_md5) $f$;
CREATE FUNCTION smarter_private.original_inventory_basis_generation() RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT CASE WHEN smarter_private.original_inventory_proof_sources_match()
    THEN 'original-inventory-245-v1:' || md5(pg_get_functiondef('smarter_private.original_inventory_proof_sources_match()'::regprocedure)) END $f$;
