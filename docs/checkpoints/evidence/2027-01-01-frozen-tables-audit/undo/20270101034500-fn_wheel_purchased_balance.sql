CREATE OR REPLACE FUNCTION public.fn_wheel_purchased_balance(p_user uuid)
RETURNS bigint LANGUAGE sql STABLE SET search_path=public AS $purchased$
 SELECT coalesce(sum(issued-consumed-refunded),0)::bigint FROM public.diamond_purchase_lots
 WHERE user_id=p_user AND frozen_at IS NULL AND issued-consumed-refunded>0
$purchased$;
