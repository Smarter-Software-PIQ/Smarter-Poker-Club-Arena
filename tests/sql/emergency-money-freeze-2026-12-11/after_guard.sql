CREATE TRIGGER zz_freeze_guard BEFORE INSERT OR DELETE OR UPDATE ON public.club_members
  FOR EACH ROW EXECUTE FUNCTION public.fn_refuse_while_frozen('chip_balance');
-- A browser-callable money door in production's shape: SECURITY DEFINER, owned by postgres.
CREATE FUNCTION public.fn_move_chips(p_user uuid, p_delta numeric) RETURNS numeric LANGUAGE sql SECURITY DEFINER
  SET search_path TO 'public' AS
  $f$ UPDATE public.club_members SET chip_balance = chip_balance + p_delta WHERE user_id = p_user RETURNING chip_balance $f$;
GRANT EXECUTE ON FUNCTION public.fn_platform_frozen(), public.fn_freeze_bypass_active() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_move_chips(uuid, numeric) TO authenticated, service_role;
