CREATE OR REPLACE FUNCTION public.fn_ca_giftable_balance(p_user_id uuid)
RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  -- DIAMOND-RULINGS 4 ("promotional balance first") read against ruling 1: purchased diamonds
  -- are the collateral of the refund and chargeback sub-ledger, so they do not leave the wallet
  -- as a gift. What a player may gift is the balance minus every unconsumed purchased lot.
  SELECT GREATEST(
    COALESCE((SELECT p.diamonds FROM public.profiles p WHERE p.id = p_user_id), 0)
      - COALESCE((SELECT sum(l.issued - l.consumed - l.refunded)
                    FROM public.diamond_purchase_lots l
                   WHERE l.user_id = p_user_id AND (l.issued - l.consumed - l.refunded) > 0), 0),
    0)::bigint;
$$;
