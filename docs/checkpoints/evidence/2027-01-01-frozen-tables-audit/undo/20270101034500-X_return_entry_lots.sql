CREATE OR REPLACE FUNCTION public.fn_ca_return_entry_lots(p_user uuid, p_refund uuid, p_amount bigint, p_reference text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_entry uuid := public.fn_ca_refunded_entry(p_user, p_reference);
  v_paid bigint; v_used bigint; v_before bigint; v_returned bigint; v_counted bigint; v_due bigint; v_left bigint;
  v_use record; v_take bigint;
BEGIN
  RETURN 0;
  IF v_entry IS NULL OR p_refund IS NULL OR COALESCE(p_amount, 0) <= 0
     -- The club and union Diamond Costs refund puts its own purchased Diamonds back.
     OR p_reference LIKE 'ca-commerce-refund:%' THEN
    RETURN 0;
  END IF;
  SELECT -t.amount INTO v_paid FROM public.diamond_transactions t
   WHERE t.id = v_entry AND t.user_id = p_user AND t.amount < 0;
  SELECT COALESCE(sum(u.amount), 0) INTO v_used FROM public.diamond_purchase_lot_uses u
   WHERE u.debit_id = v_entry AND u.user_id = p_user;
  IF COALESCE(v_paid, 0) <= 0 OR v_used <= 0 THEN RETURN 0; END IF;
  SELECT COALESCE(sum(r.amount), 0), COALESCE(sum(r.purchased), 0) INTO v_before, v_returned
    FROM public.diamond_entry_returns r WHERE r.entry_id = v_entry;
  v_counted := LEAST(p_amount, GREATEST(v_paid - v_before, 0));
  IF v_counted <= 0 THEN RETURN 0; END IF;
  -- A part refund returns purchased Diamonds in the share the entry was paid with. The last one returns the rest.
  v_due := LEAST(v_counted, GREATEST(div((v_before + v_counted)::numeric * v_used, v_paid)::bigint - v_returned, 0));
  INSERT INTO public.diamond_entry_returns (refund_id, entry_id, user_id, amount, purchased)
  VALUES (p_refund, v_entry, p_user, v_counted, v_due);
  v_left := v_due;
  FOR v_use IN
    SELECT u.lot_id, u.amount - u.returned AS owed
      FROM public.diamond_purchase_lot_uses u
      JOIN public.diamond_purchase_lots l ON l.id = u.lot_id
     WHERE u.debit_id = v_entry AND u.user_id = p_user AND u.amount > u.returned
     ORDER BY l.created_at DESC, l.id DESC
     FOR UPDATE OF u, l
  LOOP
    EXIT WHEN v_left <= 0;
    v_take := LEAST(v_use.owed, v_left);
    UPDATE public.diamond_purchase_lot_uses SET returned = returned + v_take
     WHERE debit_id = v_entry AND lot_id = v_use.lot_id;
    PERFORM public.fn_ca_lot_came_home(v_use.lot_id, v_take);
    v_left := v_left - v_take;
  END LOOP;
  RETURN v_due;
END
$function$;