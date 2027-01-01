CREATE OR REPLACE FUNCTION public.fn_ca_my_diamond_spin_funding_preview(
  p_entry_diamonds bigint
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_entry bigint := GREATEST(COALESCE(p_entry_diamonds, 0), 0);
  v_total bigint := 0;
  v_purchased bigint := 0;
  v_free bigint := 0;
  v_purchased_used bigint := 0;
  v_free_used bigint := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(p.diamonds, 0)::bigint INTO v_total
    FROM public.profiles p
   WHERE p.id = v_uid;
  v_total := COALESCE(v_total, 0);

  SELECT COALESCE(sum(GREATEST(l.issued - l.consumed - l.refunded - l.arena_reserved, 0)), 0)::bigint
    INTO v_purchased
    FROM public.diamond_purchase_lots l
   WHERE l.user_id = v_uid
     AND l.frozen_at IS NULL
     AND (l.issued - l.consumed - l.refunded - l.arena_reserved) > 0;
  v_purchased := LEAST(COALESCE(v_purchased, 0), v_total);
  v_free := GREATEST(v_total - v_purchased, 0);

  v_purchased_used := LEAST(v_entry, v_purchased);
  v_free_used := GREATEST(v_entry - v_purchased_used, 0);

  RETURN jsonb_build_object(
    'total_diamonds', v_total,
    'purchased_diamonds', v_purchased,
    'free_diamonds', v_free,
    'entry_diamonds', v_entry,
    'purchased_used', v_purchased_used,
    'free_used', v_free_used,
    'payout_unrestricted', (v_entry > 0 AND v_purchased_used > v_free_used)
  );
END;
$function$;
