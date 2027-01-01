CREATE OR REPLACE FUNCTION public.fn_wheel_purchased_available(p_user uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT COALESCE(SUM(l.issued - l.consumed - l.refunded), 0)::integer
    FROM public.diamond_purchase_lots l
   WHERE l.user_id = p_user AND l.frozen_at IS NULL
     AND (l.issued - l.consumed - l.refunded) > 0;
$function$;
