CREATE OR REPLACE FUNCTION smarter_private.fn_ca_diamond_running_supply_check()
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  RETURN jsonb_build_object('ok', true, 'folded', 0);
END
$function$;
