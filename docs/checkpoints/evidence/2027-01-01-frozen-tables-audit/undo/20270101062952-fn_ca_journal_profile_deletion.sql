CREATE OR REPLACE FUNCTION public.fn_ca_journal_profile_deletion()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_reason text := NULLIF(current_setting('app.ledger_maintenance', true), '');
  v_archived integer := 0;
  v_baseline timestamptz;
  v_attributed numeric := 0;
  v_burn numeric;
BEGIN
  BEGIN
    INSERT INTO public.ca_profile_deletions
      (profile_id, username, is_horse, diamonds, diamond_balance, profile_created_at)
    VALUES
      (OLD.id, OLD.username, OLD.is_horse, OLD.diamonds, OLD.diamond_balance, OLD.created_at);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'ca_profile_deletions could not record deletion of % (%): %',
      OLD.id, OLD.username, SQLERRM;
  END;

  -- (a) Keep the history. This runs BEFORE the ON DELETE CASCADE fires, so
  --     the rows are still there to copy.
  BEGIN
    INSERT INTO public.ca_diamond_journal_archive
      (id, user_id, type, amount, balance_after, description, reference_id, created_at,
       transaction_type, source, metadata, counterparty, issuance_class,
       deleted_profile_id, deletion_reason)
    SELECT t.id, t.user_id, t.type, t.amount, t.balance_after, t.description,
           t.reference_id, t.created_at, t.transaction_type, t.source, t.metadata,
           t.counterparty, t.issuance_class, OLD.id, v_reason
      FROM public.diamond_transactions t
     WHERE t.user_id = OLD.id
    ON CONFLICT (id) DO NOTHING;
    GET DIAGNOSTICS v_archived = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'ca_diamond_journal_archive could not preserve the journal of % (%): %',
      OLD.id, OLD.username, SQLERRM;
  END;

  -- (b) A balance that leaves with the account has left supply, and so has
  --     anything the register still attributes to the holder. Burning
  --     GREATEST of the two is never less than the balance this trigger
  --     burned before 2026-09-05, so the healthy case is unchanged; it also
  --     retires a seed the harness zeroed outside the journal, which is how
  --     18 certification accounts stranded 500 each in the register.
  BEGIN
    SELECT min(created_at) INTO v_baseline
      FROM public.ca_mint_ledger WHERE asset = 'diamonds' AND origin = 'baseline';
    SELECT COALESCE(SUM(CASE WHEN action = 'mint' THEN amount ELSE -amount END), 0)
      INTO v_attributed
      FROM public.ca_mint_ledger
     WHERE asset = 'diamonds' AND holder_type = 'player' AND holder_id = OLD.id
       AND (v_baseline IS NULL OR created_at >= v_baseline);
  EXCEPTION WHEN OTHERS THEN
    v_attributed := 0;
  END;

  v_burn := GREATEST(COALESCE(OLD.diamonds, 0), COALESCE(v_attributed, 0));

  IF v_burn > 0 THEN
    BEGIN
      INSERT INTO public.ca_mint_ledger
        (op_id, action, asset, holder_type, holder_id, holder_label, amount,
         balance_before, balance_after, supply_after, reason, performed_by)
      VALUES
        ('deletion:' || OLD.id::text, 'burn', 'diamonds', 'player', OLD.id, OLD.username,
         v_burn, COALESCE(OLD.diamonds, 0), 0,
         COALESCE(public.fn_ca_mint_supply('diamonds'), 0) - v_burn,
         'profile deleted (retirement recorded by trigger, docs/DIAMOND-ACCOUNTING-STANDARD.md DR5): '
           || 'balance ' || COALESCE(OLD.diamonds, 0)::text
           || ', registered attribution ' || COALESCE(v_attributed, 0)::text
           || ', retired ' || v_burn::text,
         NULL)
      ON CONFLICT (op_id) DO NOTHING;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'ca_mint_ledger could not record the retirement burn of % (% diamonds): %',
        OLD.id, v_burn, SQLERRM;
    END;
  END IF;

  -- The DR5 incident still fires on a real balance leaving with the account.
  IF COALESCE(OLD.diamonds, 0) > 0 THEN
    BEGIN
      PERFORM public.fn_ca_diamond_incident(
        'DR5:deleted_with_balance', 'warning', OLD.id, OLD.diamonds, 'profiles DELETE',
        jsonb_build_object('is_horse', OLD.is_horse, 'username', OLD.username,
                           'journal_rows_archived', v_archived,
                           'registered_attribution', v_attributed,
                           'retired', v_burn,
                           'ledger_maintenance', v_reason));
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  RETURN OLD;
END;
$function$;
