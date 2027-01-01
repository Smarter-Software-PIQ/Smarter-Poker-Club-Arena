CREATE OR REPLACE FUNCTION public.fn_diamond_restricted_chips(p_chips numeric, p_purchased bigint, p_reward bigint)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  -- The reward share of the prize, rounded up to the cent. Without proof of a purchase it is the whole prize.
  SELECT round(CASE WHEN COALESCE(p_purchased, 0) <= 0 OR COALESCE(p_reward, 0) < 0 THEN p_chips
              ELSE LEAST(p_chips, div(ceil(p_chips * 100) * COALESCE(p_reward, 0) ,
                                      p_purchased + COALESCE(p_reward, 0)) / 100) END, 2);
$function$;