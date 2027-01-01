CREATE OR REPLACE FUNCTION smarter_private.ca_promo_sweep_error_is_heard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_failing boolean := NEW.last_error IS NOT NULL;
BEGIN
  IF NOT v_failing AND EXISTS (SELECT 1 FROM public.ca_promo_profit_sweep_state s WHERE s.last_error IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  PERFORM public.fn_record_operational_alert(
    'promo-unlock-sweep', 'promo-unlock-sweep-failing', 'PromoUnlockSweepFailing',
    CASE WHEN v_failing THEN 'firing' ELSE 'resolved' END, 'warning',
    jsonb_build_object(
      'problem_key', 'promo-unlock-sweep-failing',
      'summary', CASE WHEN v_failing
        THEN 'The promo sweep cannot settle an account. The same refusal stops that player cashing out or entering a game.'
        ELSE 'The promo sweep settles every account again.' END,
      'club_id', NEW.club_id, 'user_id', NEW.user_id, 'error', left(NEW.last_error, 300),
      'read', 'SELECT * FROM public.ca_promo_profit_sweep_state WHERE last_error IS NOT NULL',
      'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- The alert store being unavailable never stops the sweep; last_error keeps the record.
  RAISE WARNING 'promo sweep alert not recorded: %', SQLERRM;
  RETURN NULL;
END $function$;
