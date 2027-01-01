CREATE OR REPLACE FUNCTION public.fn_rake_spec_checksum()
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT md5(public.fn_rake_spec_canonical());
$function$
