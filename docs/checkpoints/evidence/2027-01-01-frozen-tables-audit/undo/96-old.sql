CREATE OR REPLACE FUNCTION public.orb1_buyin_transaction(p_club_id uuid DEFAULT NULL::uuid, p_user_id uuid DEFAULT NULL::uuid, p_table_id uuid DEFAULT NULL::uuid, p_amount numeric DEFAULT 0, p_type text DEFAULT 'buyin'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  -- Walkthrough Round 2 (2026-04-29): this RPC was a phantom that silently
  -- returned success. Caller /api/club-arena/buyin.js has zero clients (the
  -- canonical sit-flow goes direct to atomic_table_buyin from the browser).
  -- Hard-fail so any regression that re-routes traffic here surfaces loudly
  -- as an error instead of silently swallowing a buy-in.
  RAISE EXCEPTION 'orb1_buyin_transaction is deprecated - use atomic_table_buyin (sit) or fn_atomic_buyin (Diamonds to chips)';
END;
$function$;
