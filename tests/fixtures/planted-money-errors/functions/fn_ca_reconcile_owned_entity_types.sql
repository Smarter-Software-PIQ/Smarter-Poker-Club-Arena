CREATE OR REPLACE FUNCTION public.fn_ca_reconcile_owned_entity_types()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT ARRAY['player_wallet','seat_stack_exit','club_treasury','chip_circulation',
               'bomb_award_ledger_gap','frozen_wallets_pool','insurance_bank',
               'negative_balance','promo_principal_custody']::text[];
$function$
