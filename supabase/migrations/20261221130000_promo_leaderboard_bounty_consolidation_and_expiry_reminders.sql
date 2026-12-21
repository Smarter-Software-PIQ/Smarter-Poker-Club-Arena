-- 20261221130000_promo_leaderboard_bounty_consolidation_and_expiry_reminders.sql
--
-- Owner direction (2026-12-21):
--   Harden promo play-through across all remaining promo-funded paths, eliminate
--   PKO freeroll bounty grant/notification churn, add 7-day & 24-hour expiry
--   reminders for human players, and install a permanent untracked-promo-leak
--   audit function.
--
-- ROOT CAUSES ADDRESSED:
--   1. Promo-funded leaderboard payouts (fn_payout_leaderboard) debit
--      union_wallets.promo_wallet or clubs.promo_balance into leaderboard_round
--      and then credit player_wallet with from_type='leaderboard_round',
--      category='leaderboard_payout'. Because zz_ca_promo_play_through_grant only
--      watched from_type IN ('promo_wallet','union_wallet') and
--      fn_ca_promo_custody_on_ledger only watched ('table_stack','prize_liability'),
--      leaderboard payouts landed as 100% cashable with 0x play-through.
--   2. Every individual PKO freeroll knockout bounty created a separate grant row
--      and fired a separate "Promo Chips Received" notification; AI Horses also
--      inserted thousands of unread rows into public.notifications (15,255 rows
--      in 38h, 94.9% of open grants on horses).
--   3. Human players had no 7-day or 24-hour warning before 30-day promo principal
--      expiry returned unused chips to the union/club promo wallet.
--
-- ROOT-CAUSE SOURCE FIXES:
--   1. public.ca_promo_freeroll_payout_receipts (new table, RLS + service_role
--      SELECT only, zero locks on existing tables): receipts every freeroll payout
--      ledger row so multiple wallet bounties/prizes from the same freeroll
--      tournament consolidate atomically into ONE open grant per (club, user,
--      tournament), auto-updating generated fee_target (4x) and principal custody.
--   2. public.fn_ca_promo_record_leaderboard_winnings_grant(uuid, uuid, uuid):
--      hot-path safe, idempotent grant recorder wired into
--      fn_ca_promo_custody_on_ledger() for leaderboard_round -> player_wallet
--      leaderboard_payout credits (4x principal / 2x profit, 30-day expiry back
--      to the originating union_wallet or club promo_wallet).
--   3. public.fn_ca_promo_emit_notice: skips inserting public.notifications rows
--      for AI Horse profiles while preserving ca_promo_notice_milestones rows.
--   4. public.ca_promo_expiry_reminders + public.fn_ca_promo_send_expiry_reminders:
--      idempotent 7-day and 24-hour expiry warning pushes for human players with
--      remaining promo principal, invoked by fn_ca_promo_expire_principal.
--   5. public.fn_ca_promo_untracked_leak_check(timestamptz): read-only audit
--      function proving zero untracked promo-funded credits reach player wallets.
--
-- LOCK FOOTPRINT: CREATE TABLE IF NOT EXISTS (brand-new tables with no FK locks
--   on existing hot tables) + CREATE OR REPLACE FUNCTION only.
--
-- @live-proof: to_regclass('public.ca_promo_freeroll_payout_receipts') IS NOT NULL AND to_regclass('public.ca_promo_expiry_reminders') IS NOT NULL AND to_regprocedure('public.fn_ca_promo_record_leaderboard_winnings_grant(uuid,uuid,uuid)') IS NOT NULL AND to_regprocedure('public.fn_ca_promo_send_expiry_reminders(integer)') IS NOT NULL AND to_regprocedure('public.fn_ca_promo_untracked_leak_check(timestamp with time zone)') IS NOT NULL AND position('PROMO_HARDENING_20261221' IN pg_get_functiondef('public.fn_ca_promo_record_freeroll_winnings_grant(uuid,text,uuid,uuid,uuid)'::regprocedure)) > 0 AND position('PROMO_HARDENING_20261221' IN pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure)) > 0 AND position('PROMO_HARDENING_20261221' IN pg_get_functiondef('public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)'::regprocedure)) > 0 AND position('PROMO_HARDENING_20261221' IN pg_get_functiondef('public.fn_ca_promo_expire_principal(integer)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_ca_promo_record_leaderboard_winnings_grant(uuid,uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_promo_record_leaderboard_winnings_grant(uuid,uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'public.fn_ca_promo_record_leaderboard_winnings_grant(uuid,uuid,uuid)', 'EXECUTE')
-- @probe-exempt: public.fn_ca_promo_custody_on_ledger trigger function cannot be called directly; covered by plpgsql_check and native PG17 proof

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $precheck$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_record_freeroll_winnings_grant(uuid,text,uuid,uuid,uuid)'::regprocedure))
     IS DISTINCT FROM '9c0e4f9989de952481ea0b0f79654382' THEN
    RAISE EXCEPTION 'promo-hardening-20261221: fn_ca_promo_record_freeroll_winnings_grant pre-image drifted from 9c0e4f9989de952481ea0b0f79654382';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure))
     IS DISTINCT FROM 'caad24b95c2d7097d7b0e094a832dd34' THEN
    RAISE EXCEPTION 'promo-hardening-20261221: fn_ca_promo_custody_on_ledger pre-image drifted from caad24b95c2d7097d7b0e094a832dd34';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)'::regprocedure))
     IS DISTINCT FROM 'bb81dd6c82f7debb62e3062698791a78' THEN
    RAISE EXCEPTION 'promo-hardening-20261221: fn_ca_promo_emit_notice pre-image drifted from bb81dd6c82f7debb62e3062698791a78';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_expire_principal(integer)'::regprocedure))
     IS DISTINCT FROM 'ca87af6a8940268dd70f48f5d4b03271' THEN
    RAISE EXCEPTION 'promo-hardening-20261221: fn_ca_promo_expire_principal pre-image drifted from ca87af6a8940268dd70f48f5d4b03271';
  END IF;
END $precheck$;

-- 1. Brand-new receipt table for consolidating multiple freeroll wallet payouts
--    (e.g., PKO bounties + final prize) from the same tournament into one open grant.
CREATE TABLE IF NOT EXISTS public.ca_promo_freeroll_payout_receipts (
  ledger_id     uuid PRIMARY KEY,
  grant_id      uuid NOT NULL,
  tournament_id uuid NOT NULL,
  club_id       uuid NOT NULL,
  user_id       uuid NOT NULL,
  amount        numeric NOT NULL CHECK (
    amount > 0
    AND amount = round(amount, 2)
    AND amount::text NOT IN ('NaN', 'Infinity', '-Infinity')
  ),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_ca_promo_freeroll_payout_receipts_lookup
  ON public.ca_promo_freeroll_payout_receipts (club_id, user_id, tournament_id, created_at DESC);

ALTER TABLE public.ca_promo_freeroll_payout_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_promo_freeroll_payout_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ca_promo_freeroll_payout_receipts TO service_role;

-- 2. Brand-new idempotency table for 7-day and 24-hour promo expiry reminders.
CREATE TABLE IF NOT EXISTS public.ca_promo_expiry_reminders (
  grant_id        uuid NOT NULL,
  window_kind     text NOT NULL CHECK (window_kind IN ('7d', '24h')),
  notification_id uuid UNIQUE,
  sent_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (grant_id, window_kind)
);

ALTER TABLE public.ca_promo_expiry_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_promo_expiry_reminders FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ca_promo_expiry_reminders TO service_role;

-- 3. Record a promo play-through grant for promo-funded leaderboard payouts.
--    Hot-path safe: reads no fee history and never calls fn_ca_promo_play_through_settle.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_leaderboard_winnings_grant(
  p_ledger_id uuid,
  p_club_id   uuid,
  p_user_id   uuid
)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221
  v_settings           public.ca_promo_play_through_settings%ROWTYPE;
  v_ledger             public.chip_ledger%ROWTYPE;
  v_now                timestamptz := clock_timestamp();
  v_grant_ref          text;
  v_gid                uuid;
  v_grant_amount       numeric := 0;
  v_batch_owner_type   text;
  v_batch_union_id     uuid;
  v_club_union_id      uuid;
  v_funded_from_type   text;
  v_funded_from_id     uuid;
  v_cycle_start        timestamptz;
BEGIN
  IF p_ledger_id IS NULL OR p_club_id IS NULL OR p_user_id IS NULL THEN
    RETURN 0;
  END IF;

  SELECT * INTO v_settings FROM public.ca_promo_play_through_settings WHERE id;
  IF NOT FOUND OR v_settings.enforced_from IS NULL OR v_now < v_settings.enforced_from THEN
    RETURN 0;
  END IF;

  SELECT * INTO v_ledger FROM public.chip_ledger WHERE id = p_ledger_id;
  IF NOT FOUND
     OR v_ledger.from_type <> 'leaderboard_round'
     OR v_ledger.to_type <> 'player_wallet'
     OR v_ledger.category <> 'leaderboard_payout'
     OR v_ledger.amount IS NULL
     OR v_ledger.amount <= 0
     OR COALESCE(v_ledger.status, 'posted') <> 'posted' THEN
    RETURN 0;
  END IF;

  v_grant_ref := 'leaderboard_win:' || v_ledger.id::text;
  IF EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g WHERE g.source_ref = v_grant_ref) THEN
    RETURN 0;
  END IF;

  v_grant_amount := trunc(GREATEST(v_ledger.amount, 0), 2);
  IF v_grant_amount <= 0 THEN
    RETURN 0;
  END IF;

  SELECT b.funding_owner_type, b.funding_union_id
    INTO v_batch_owner_type, v_batch_union_id
    FROM public.leaderboard_payout_batches b
   WHERE b.club_id = p_club_id
   ORDER BY b.settled_at DESC, b.id DESC
   LIMIT 1;

  IF v_batch_owner_type = 'union'
     AND v_batch_union_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.union_wallets uw WHERE uw.union_id = v_batch_union_id) THEN
    v_funded_from_type := 'union_wallet';
    v_funded_from_id := v_batch_union_id;
  ELSIF v_batch_owner_type = 'club'
     AND EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id) THEN
    v_funded_from_type := 'promo_wallet';
    v_funded_from_id := p_club_id;
  ELSE
    SELECT c.union_id INTO v_club_union_id FROM public.clubs c WHERE c.id = p_club_id;
    IF v_club_union_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.union_wallets uw WHERE uw.union_id = v_club_union_id) THEN
      v_funded_from_type := 'union_wallet';
      v_funded_from_id := v_club_union_id;
    ELSIF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id) THEN
      v_funded_from_type := 'promo_wallet';
      v_funded_from_id := p_club_id;
    ELSE
      RAISE EXCEPTION 'leaderboard_promo_funding_owner_missing';
    END IF;
  END IF;

  PERFORM 1 FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id
     FOR NO KEY UPDATE;

  SELECT min(g.cycle_started_at) INTO v_cycle_start
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id
     AND g.user_id = p_user_id
     AND g.closed_at IS NULL;

  INSERT INTO public.ca_promo_play_through_grants (
    club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
    source_ledger_id, funded_from_type, funded_from_id,
    cycle_started_at, granted_at, expires_at
  ) VALUES (
    p_club_id, p_user_id, v_grant_amount, v_grant_amount,
    v_settings.multiplier,
    'other_promo',
    v_grant_ref,
    v_ledger.id,
    v_funded_from_type,
    v_funded_from_id,
    LEAST(COALESCE(v_cycle_start, v_now), v_now),
    v_now,
    v_now + make_interval(days => v_settings.expiry_days)
  )
  ON CONFLICT ON CONSTRAINT ca_promo_play_through_grants_source_once DO NOTHING
  RETURNING id INTO v_gid;

  IF v_gid IS NULL THEN
    RETURN 0;
  END IF;

  RETURN v_grant_amount;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_record_leaderboard_winnings_grant(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 4. Upgrade freeroll winnings recorder to consolidate multiple wallet payouts
--    (e.g., PKO bounties + final prize) from the same freeroll tournament into
--    ONE open grant per (club, user, tournament), eliminating grant/notice churn.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_freeroll_winnings_grant(
  p_ledger_id uuid,
  p_dest_kind text,
  p_dest_id   uuid,
  p_club_id   uuid,
  p_user_id   uuid
)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219
  -- PROMO_HARDENING_20261221
  v_settings           public.ca_promo_play_through_settings%ROWTYPE;
  v_ledger             public.chip_ledger%ROWTYPE;
  v_tournament_id      uuid;
  v_t_club_id          uuid;
  v_t_union_id         uuid;
  v_t_buy_in           numeric;
  v_t_free_buy         boolean;
  v_t_type             text;
  v_now                timestamptz := clock_timestamp();
  v_grant_ref          text;
  v_gid                uuid;
  v_existing_gid       uuid;
  v_receipt_inserted   uuid;
  v_returned_principal numeric := 0;
  v_returned_profit    numeric := 0;
  v_returned_integrity numeric := 0;
  v_returned_overlap   numeric := 0;
  v_already_restricted numeric := 0;
  v_grant_amount       numeric := 0;
  v_funded_from_type   text;
  v_funded_from_id     uuid;
  v_cycle_start        timestamptz;
BEGIN
  IF p_ledger_id IS NULL OR p_club_id IS NULL OR p_user_id IS NULL
     OR p_dest_kind IS NULL OR p_dest_kind NOT IN ('player_wallet', 'event', 'ticket')
     OR p_dest_id IS NULL THEN
    RETURN 0;
  END IF;

  SELECT * INTO v_settings FROM public.ca_promo_play_through_settings WHERE id;
  IF NOT FOUND OR v_settings.enforced_from IS NULL OR v_now < v_settings.enforced_from THEN
    RETURN 0;
  END IF;

  SELECT * INTO v_ledger FROM public.chip_ledger WHERE id = p_ledger_id;
  IF NOT FOUND
     OR v_ledger.from_type <> 'prize_liability'
     OR v_ledger.amount IS NULL
     OR v_ledger.amount <= 0
     OR COALESCE(v_ledger.status, 'posted') <> 'posted' THEN
    RETURN 0;
  END IF;

  v_tournament_id := COALESCE(v_ledger.from_entity_id, v_ledger.tournament_id);
  IF v_tournament_id IS NULL THEN
    RETURN 0;
  END IF;

  SELECT t.club_id, t.union_id, t.buy_in_amount, t.free_buy, t.tournament_type
    INTO v_t_club_id, v_t_union_id, v_t_buy_in, v_t_free_buy, v_t_type
    FROM public.tournaments t
   WHERE t.id = v_tournament_id;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  IF NOT (COALESCE(v_t_buy_in, 0) <= 0
          OR COALESCE(v_t_free_buy, false) = true
          OR lower(COALESCE(v_t_type, '')) = 'freeroll') THEN
    RETURN 0;
  END IF;

  v_grant_ref := 'freeroll_win:' || v_ledger.id::text;
  IF EXISTS (SELECT 1 FROM public.ca_promo_freeroll_payout_receipts r WHERE r.ledger_id = v_ledger.id)
     OR EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g WHERE g.source_ref = v_grant_ref) THEN
    RETURN 0;
  END IF;

  SELECT COALESCE(r.principal, 0) INTO v_returned_principal
    FROM public.ca_promo_event_realization_receipts r
   WHERE r.ledger_id = v_ledger.id;
  v_returned_principal := COALESCE(v_returned_principal, 0);

  SELECT COALESCE(w.returned, 0) INTO v_returned_profit
    FROM public.ca_promo_profit_event_winnings_receipts w
   WHERE w.ledger_id = v_ledger.id;
  v_returned_profit := COALESCE(v_returned_profit, 0);

  IF p_dest_kind = 'player_wallet' THEN
    SELECT COALESCE(i.principal, 0) INTO v_returned_integrity
      FROM public.ca_promo_integrity_event_receipts i
     WHERE i.ledger_id = v_ledger.id;
  ELSE
    SELECT COALESCE(f.principal_moved, 0) INTO v_returned_integrity
      FROM public.ca_promo_integrity_funding f
     WHERE f.ledger_id = v_ledger.id;
  END IF;
  v_returned_integrity := COALESCE(v_returned_integrity, 0);

  SELECT COALESCE(sum(o.amount), 0) INTO v_returned_overlap
    FROM public.ca_promo_profit_event_integrity_overlap_returns o
   WHERE o.ledger_id = v_ledger.id;
  v_returned_overlap := COALESCE(v_returned_overlap, 0);

  v_already_restricted := GREATEST(
    v_returned_principal + v_returned_profit + v_returned_integrity - v_returned_overlap,
    0
  );
  v_grant_amount := trunc(GREATEST(v_ledger.amount - v_already_restricted, 0), 2);
  IF v_grant_amount <= 0 THEN
    RETURN 0;
  END IF;

  IF v_t_union_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.union_wallets uw WHERE uw.union_id = v_t_union_id) THEN
    v_funded_from_type := 'union_wallet';
    v_funded_from_id := v_t_union_id;
  ELSIF v_t_club_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = v_t_club_id) THEN
    v_funded_from_type := 'promo_wallet';
    v_funded_from_id := v_t_club_id;
  ELSIF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id) THEN
    v_funded_from_type := 'promo_wallet';
    v_funded_from_id := p_club_id;
  ELSE
    RAISE EXCEPTION 'freeroll_promo_funding_owner_missing';
  END IF;

  PERFORM 1 FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id
     FOR NO KEY UPDATE;

  -- Consolidate multiple player_wallet payouts (bounties + final prize) from the
  -- same freeroll into ONE open grant, keeping exact 4x/2x play-through and custody.
  IF p_dest_kind = 'player_wallet' THEN
    SELECT g.id INTO v_existing_gid
      FROM public.ca_promo_freeroll_payout_receipts r
      JOIN public.ca_promo_play_through_grants g ON g.id = r.grant_id
     WHERE r.club_id = p_club_id
       AND r.user_id = p_user_id
       AND r.tournament_id = v_tournament_id
       AND g.closed_at IS NULL
     ORDER BY g.granted_at ASC, g.id ASC
     LIMIT 1
       FOR UPDATE OF g;

    IF v_existing_gid IS NOT NULL THEN
      INSERT INTO public.ca_promo_freeroll_payout_receipts (
        ledger_id, grant_id, tournament_id, club_id, user_id, amount
      ) VALUES (
        v_ledger.id, v_existing_gid, v_tournament_id, p_club_id, p_user_id, v_grant_amount
      )
      ON CONFLICT (ledger_id) DO NOTHING
      RETURNING ledger_id INTO v_receipt_inserted;

      IF v_receipt_inserted IS NULL THEN
        RETURN 0;
      END IF;

      UPDATE public.ca_promo_play_through_grants
         SET amount = amount + v_grant_amount,
             remaining = remaining + v_grant_amount
       WHERE id = v_existing_gid
         AND closed_at IS NULL;

      INSERT INTO public.ca_promo_principal_custody (grant_id, kind, entity_id, amount)
      VALUES (v_existing_gid, 'player_wallet', p_user_id, v_grant_amount)
      ON CONFLICT (grant_id, kind, entity_id)
      DO UPDATE SET amount = public.ca_promo_principal_custody.amount + EXCLUDED.amount;

      RETURN v_grant_amount;
    END IF;
  END IF;

  SELECT min(g.cycle_started_at) INTO v_cycle_start
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id
     AND g.user_id = p_user_id
     AND g.closed_at IS NULL;

  INSERT INTO public.ca_promo_play_through_grants (
    club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
    source_ledger_id, funded_from_type, funded_from_id,
    cycle_started_at, granted_at, expires_at
  ) VALUES (
    p_club_id, p_user_id, v_grant_amount, v_grant_amount,
    v_settings.multiplier,
    'other_promo',
    v_grant_ref,
    v_ledger.id,
    v_funded_from_type,
    v_funded_from_id,
    LEAST(COALESCE(v_cycle_start, v_now), v_now),
    v_now,
    v_now + make_interval(days => v_settings.expiry_days)
  )
  ON CONFLICT ON CONSTRAINT ca_promo_play_through_grants_source_once DO NOTHING
  RETURNING id INTO v_gid;

  IF v_gid IS NULL THEN
    RETURN 0;
  END IF;

  IF p_dest_kind = 'player_wallet' THEN
    INSERT INTO public.ca_promo_freeroll_payout_receipts (
      ledger_id, grant_id, tournament_id, club_id, user_id, amount
    ) VALUES (
      v_ledger.id, v_gid, v_tournament_id, p_club_id, p_user_id, v_grant_amount
    )
    ON CONFLICT (ledger_id) DO NOTHING;
  ELSE
    UPDATE public.ca_promo_principal_custody
       SET kind = p_dest_kind,
           entity_id = p_dest_id
     WHERE grant_id = v_gid
       AND kind = 'player_wallet'
       AND entity_id = p_user_id;

    UPDATE public.ca_promo_event_realization_receipts
       SET principal = principal + v_grant_amount
     WHERE ledger_id = v_ledger.id;
  END IF;

  RETURN v_grant_amount;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_record_freeroll_winnings_grant(uuid, text, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 5. Wire promo-funded leaderboard payouts into fn_ca_promo_custody_on_ledger().
CREATE OR REPLACE FUNCTION public.fn_ca_promo_custody_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE uid uuid;dest text;dest_id uuid;debit jsonb;moved numeric:=0;
BEGIN
 IF NEW.amount<=0 OR NEW.club_id IS NULL OR COALESCE(NEW.status,'posted')<>'posted' THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp()) THEN RETURN NULL; END IF;
 IF NEW.to_type='agent_wallet' AND (NEW.from_type='promo_wallet'
  OR (NEW.from_type='union_wallet' AND NEW.from_label='union_wallets.promo_wallet'))
  AND NEW.category NOT IN('settlement','reversal','refund','correction','adjustment') THEN
  PERFORM public.fn_ca_promo_play_through_record_grant(NEW.club_id,NEW.to_entity_id,NEW.amount,
   'agent_promo','chip_ledger:'||NEW.id,NEW.id,NEW.from_type,NEW.from_entity_id,NULL);
 END IF;
 IF NEW.from_type IN('player_wallet','agent_wallet') THEN
  uid:=NEW.from_entity_id;
  -- Own-wallet and cash-table admissions run at their original balance owner,
  -- which supplies exact source balance. Never guess it from this ledger hook.
  IF NEW.to_type='prize_liability' AND NEW.category IN('tournament_buyin','tournament_rebuy','rebuy','reentry','addon') THEN dest:='event';dest_id:=NEW.to_entity_id;
  END IF;
  IF dest IS NOT NULL THEN
   PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id,uid,NEW.from_type,uid);
   -- 20261119175942: dest='event' delegates settle/state once to fn_ca_promo_fund_from_balance
   -- (and only when open-grant principal custody exists in the source wallet).
   IF dest<>'event' THEN
    PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id,uid);
   END IF;
   IF dest='event' THEN
    debit:=NULLIF(current_setting('app.ca_promo_wallet_debit',true),'')::jsonb;
    IF debit->>'user_id' IS DISTINCT FROM uid::text OR debit->>'club_id' IS DISTINCT FROM NEW.club_id::text
     OR debit->>'category' IS DISTINCT FROM NEW.category OR debit->>'tournament_id' IS DISTINCT FROM NEW.to_entity_id::text
     OR (debit->>'amount')::numeric IS DISTINCT FROM NEW.amount
     OR COALESCE(NULLIF(debit->>'operation_key',''),NULLIF(debit->>'context_token','')) IS NULL THEN
     RAISE EXCEPTION 'original_tournament_promo_balance_required'; END IF;
    moved:=public.fn_ca_promo_fund_from_balance(NEW.id,(debit->>'balance_before')::numeric,dest,dest_id);
   ELSE
    moved:=public.fn_ca_promo_move_custody(NEW.club_id,uid,NEW.from_type,uid,dest,dest_id,NEW.amount);
   END IF;
   IF dest='event' THEN
    PERFORM public.fn_ca_promo_record_event_charge(NEW.id);
    PERFORM public.fn_ca_promo_capture_entry_funding(NEW.id,moved);
   END IF;
  END IF;
 ELSIF NEW.to_type='player_wallet' AND NEW.from_type IN('table_stack','prize_liability') THEN
  uid:=NEW.to_entity_id;
  dest:=CASE NEW.from_type WHEN 'table_stack' THEN 'table_stack' ELSE 'event' END;
  -- 20261119175941: tournament prize, bounty and refund credits (dest='event')
  -- never settle promo progress inside a payout; hourly sweep and live cash-out release.
  IF NEW.category='table_cashout' THEN
   PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id,uid,'table_stack',NEW.from_entity_id);
   PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id,uid);
  END IF;
  IF dest='event' THEN
   PERFORM public.fn_ca_promo_realize_event_principal(NEW.id);
   PERFORM public.fn_ca_promo_integrity_realize_event(NEW.id);
   IF NEW.category IN('refund','tournament_refund') THEN PERFORM public.fn_ca_promo_profit_realize_event(NEW.id,NULL,'player_wallet',NEW.to_entity_id);END IF;
   -- FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219
   IF NEW.category IN('tournament_prize','bounty')
      AND public.fn_ca_promo_is_freeroll_tournament(COALESCE(NEW.from_entity_id,NEW.tournament_id)) THEN
    PERFORM public.fn_ca_promo_record_freeroll_winnings_grant(NEW.id,'player_wallet',NEW.to_entity_id,NEW.club_id,NEW.to_entity_id);
   END IF;
  ELSIF NEW.category='table_cashout' THEN
   PERFORM public.fn_ca_promo_profit_cashout(NEW.id);
   PERFORM public.fn_ca_promo_integrity_move(NEW.club_id,uid,'table_stack',NEW.from_entity_id,'player_wallet',uid,NEW.amount);
   PERFORM public.fn_ca_promo_move_custody(NEW.club_id,uid,dest,NEW.from_entity_id,'player_wallet',uid,NEW.amount);
  END IF;
 ELSIF NEW.to_type='player_wallet' AND NEW.from_type='leaderboard_round' AND NEW.category='leaderboard_payout' THEN
  -- PROMO_HARDENING_20261221
  PERFORM public.fn_ca_promo_record_leaderboard_winnings_grant(NEW.id,NEW.club_id,NEW.to_entity_id);
 END IF;
 RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_custody_on_ledger() FROM PUBLIC, anon, authenticated, service_role;

-- 6. Silence unread AI Horse push notifications in fn_ca_promo_emit_notice while
--    preserving exact accounting milestone rows and all human notifications.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_notice(p_grant uuid, p_milestone text, p_principal numeric, p_progress numeric, p_target numeric)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE g public.ca_promo_play_through_grants%ROWTYPE;n uuid:=gen_random_uuid();title text;body text;
BEGIN
 -- PROMO_HARDENING_20261221
 SELECT * INTO STRICT g FROM public.ca_promo_play_through_grants WHERE id=p_grant;
 -- Orphan grant history and AI Horse accounts preserve the accounting milestone
 -- without writing unread rows into public.notifications.
 IF NOT EXISTS(
   SELECT 1 FROM public.profiles p
    WHERE p.id=g.user_id
      AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false)=false
 ) THEN n:=NULL; END IF;
 IF p_milestone='received' THEN
  title:='Promo Chips Received';
  body:=trim(to_char(p_principal,'FM999999999999990.00'))||' Promo Chips Received. Earn '||trim(to_char(p_target,'FM999999999999990.00'))||' In Fees To Unlock The Remaining Promo Principal.';
 ELSIF p_milestone='unlocked' THEN
  IF g.closed_at IS NULL OR g.close_reason<>'met' THEN RAISE EXCEPTION 'promo_unlock_notice_requires_completed_grant'; END IF;
  title:='Promo Play Through Completed';
  body:=trim(to_char(p_principal,'FM999999999999990.00'))||' Remaining Promo Chips Are Now Unlocked.';
 ELSE
  IF p_milestone NOT IN('half','near') OR g.closed_at IS NOT NULL THEN RETURN false; END IF;
  -- Optional progress snapshots never wait across original money owners.
  -- A busy snapshot is observed by a later actual fee, without a repair task.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-promo-progress-notice:'||p_grant::text,0)) THEN RETURN false; END IF;
  -- A jump to ninety gets one useful push, and a later refund cannot create
  -- an out-of-order fifty-percent message after the near-completion receipt.
  IF p_milestone='half' AND EXISTS(SELECT 1 FROM public.ca_promo_notice_milestones WHERE grant_id=p_grant AND milestone='near') THEN RETURN false; END IF;
  title:=CASE p_milestone WHEN 'near' THEN 'Original Promo Principal Almost Unlocked' ELSE 'Original Promo Principal Halfway' END;
  body:=trim(to_char(LEAST(p_progress,p_target),'FM999999999999990.00'))||' Of '||trim(to_char(p_target,'FM999999999999990.00'))||' In Fees Earned. The Remaining Promo Principal Unlocks When The Full Requirement Is Met.';
 END IF;
 INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,notification_id,principal_amount,fee_progress,fee_target)
 VALUES(g.id,p_milestone,n,p_principal,p_progress,p_target) ON CONFLICT(grant_id,milestone) DO NOTHING;
 IF NOT FOUND OR n IS NULL THEN RETURN false; END IF;
 INSERT INTO public.notifications(id,user_id,type,title,message,link,action_url,data)
 VALUES(n,g.user_id,'promo_play_through',title,body,'/hub/club-arena/wallet?club='||g.club_id::text,'/hub/club-arena/wallet?club='||g.club_id::text,
  jsonb_build_object('club_id',g.club_id,'grant_id',g.id,'milestone',p_milestone,'principal',p_principal,
   'fee_progress',p_progress,'fee_target',p_target));
 RETURN true;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_emit_notice(uuid, text, numeric, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;

-- 7. 7-day and 24-hour promo expiry reminders for human players.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_expiry_reminders(p_limit integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221
  v_now         timestamptz := clock_timestamp();
  v_sent        integer := 0;
  v_limit       integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 100);
  v_notif_id    uuid;
  v_title       text;
  v_body        text;
  r             record;
BEGIN
  FOR r IN
    SELECT g.id AS grant_id,
           g.club_id,
           g.user_id,
           g.remaining,
           g.fee_target,
           g.expires_at,
           CASE
             WHEN g.expires_at <= v_now + interval '24 hours' THEN '24h'
             ELSE '7d'
           END AS window_kind
      FROM public.ca_promo_play_through_grants g
      JOIN public.profiles p ON p.id = g.user_id
     WHERE g.closed_at IS NULL
       AND g.remaining > 0
       AND g.expires_at > v_now
       AND g.expires_at <= v_now + interval '7 days'
       AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) = false
       AND NOT EXISTS (
         SELECT 1
           FROM public.ca_promo_expiry_reminders rem
          WHERE rem.grant_id = g.id
            AND rem.window_kind = CASE
              WHEN g.expires_at <= v_now + interval '24 hours' THEN '24h'
              ELSE '7d'
            END
       )
     ORDER BY g.expires_at ASC, g.id ASC
     LIMIT v_limit
  LOOP
    v_notif_id := gen_random_uuid();
    INSERT INTO public.ca_promo_expiry_reminders (grant_id, window_kind, notification_id)
    VALUES (r.grant_id, r.window_kind, v_notif_id)
    ON CONFLICT (grant_id, window_kind) DO NOTHING;

    IF FOUND THEN
      IF r.window_kind = '24h' THEN
        v_title := 'Promo Chips Expiring Within 24 Hours';
        v_body := trim(to_char(r.remaining, 'FM999999999999990.00'))
          || ' Remaining Promo Chips Expire Within 24 Hours. Complete Your Play-Through Fees To Unlock Them Before Expiry.';
      ELSE
        v_title := 'Promo Chips Expiring Within 7 Days';
        v_body := trim(to_char(r.remaining, 'FM999999999999990.00'))
          || ' Remaining Promo Chips Expire Within 7 Days. Complete Your Play-Through Fees To Unlock Them Before Expiry.';
      END IF;

      INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
      VALUES (
        v_notif_id,
        r.user_id,
        'promo_play_through',
        v_title,
        v_body,
        '/hub/club-arena/wallet?club=' || r.club_id::text,
        '/hub/club-arena/wallet?club=' || r.club_id::text,
        jsonb_build_object(
          'club_id', r.club_id,
          'grant_id', r.grant_id,
          'milestone', 'expiry_' || r.window_kind,
          'principal', r.remaining,
          'fee_target', r.fee_target,
          'expires_at', r.expires_at
        )
      );
      v_sent := v_sent + 1;
    END IF;
  END LOOP;

  RETURN v_sent;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_send_expiry_reminders(integer) FROM PUBLIC, anon, authenticated, service_role;

-- 8. Wire 7d/24h expiry reminders into existing 15-minute promo expiry sweep.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_expire_principal(p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;n integer:=0;amount_returned numeric:=0;reminders_sent integer:=0;scope_club uuid;grants uuid[];
BEGIN
 -- PROMO_HARDENING_20261221
 IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
 IF p_limit IS NULL OR p_limit<1 OR p_limit>100 THEN RAISE EXCEPTION 'invalid_promo_expiry_batch'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp()) THEN
  RETURN jsonb_build_object('enabled',false,'wallets',0,'returned',0,'reminders',0);
 END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('promo-principal-product-expiry',0)) THEN
  RETURN jsonb_build_object('enabled',true,'already_running',true);
 END IF;
 IF public.fn_platform_frozen() THEN RETURN jsonb_build_object('enabled',true,'frozen',true); END IF;
 reminders_sent:=public.fn_ca_promo_send_expiry_reminders(p_limit);
 SELECT g.club_id INTO scope_club FROM public.ca_promo_play_through_grants g
  WHERE g.closed_at IS NULL AND g.expires_at<=clock_timestamp()
   AND EXISTS(SELECT 1 FROM public.ca_promo_principal_custody c WHERE c.grant_id=g.id AND c.amount>0 AND c.kind IN('player_wallet','agent_wallet'))
  ORDER BY g.expires_at,g.id LIMIT 1;
 IF scope_club IS NULL THEN RETURN jsonb_build_object('enabled',true,'wallets',0,'returned',0,'reminders',reminders_sent); END IF;
 -- One club per bounded transaction keeps the existing financial lock order.
 IF NOT pg_try_advisory_xact_lock(hashtextextended('agent-agreement:'||scope_club::text,0))
  OR NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||scope_club::text,0)) THEN
  RAISE EXCEPTION 'promo_cashier_lane_busy' USING ERRCODE='55P03';
 END IF;
 SELECT array_agg(id) INTO grants FROM(
  SELECT g.id FROM public.ca_promo_play_through_grants g WHERE g.club_id=scope_club
   AND g.closed_at IS NULL AND g.expires_at<=clock_timestamp()
   AND EXISTS(SELECT 1 FROM public.ca_promo_principal_custody c WHERE c.grant_id=g.id AND c.amount>0 AND c.kind IN('player_wallet','agent_wallet'))
   ORDER BY g.expires_at,g.id LIMIT p_limit
 ) selected;
 PERFORM public.fn_ca_promo_lock_grant_funds(COALESCE(grants,ARRAY[]::uuid[]));
 FOR r IN SELECT g.id,g.club_id,g.user_id,g.remaining,c.kind FROM public.ca_promo_play_through_grants g
  JOIN public.ca_promo_principal_custody c ON c.grant_id=g.id
  WHERE g.id=ANY(grants) AND g.closed_at IS NULL AND g.expires_at<=clock_timestamp()
   AND c.amount>0 AND c.kind IN('player_wallet','agent_wallet')
  ORDER BY g.user_id,g.granted_at,g.id,c.kind LOOP
  PERFORM public.fn_ca_promo_play_through_settle(r.club_id,r.user_id);
  amount_returned:=amount_returned+public.fn_ca_promo_return_principal(r.id,r.kind,'expired',NULL,
   'expiry:'||r.kind||':'||r.remaining::text);
  n:=n+1;
 END LOOP;
 RETURN jsonb_build_object('enabled',true,'wallets',n,'returned',amount_returned,'reminders',reminders_sent);
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_expire_principal(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_expire_principal(integer) TO service_role;

-- 9. Read-only untracked promo leak watchdog function (service_role / engine).
CREATE OR REPLACE FUNCTION public.fn_ca_promo_untracked_leak_check(
  p_since timestamptz DEFAULT (clock_timestamp() - interval '24 hours')
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221
  v_since      timestamptz := COALESCE(p_since, clock_timestamp() - interval '24 hours');
  v_leaks      jsonb := '[]'::jsonb;
  v_leak_count integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;

  WITH candidate_credits AS (
    SELECT l.id AS ledger_id,
           l.created_at,
           l.club_id,
           l.to_entity_id AS user_id,
           l.from_type,
           l.category,
           l.amount,
           CASE
             WHEN l.from_type = 'leaderboard_round' AND l.category = 'leaderboard_payout' THEN 'leaderboard_payout'
             WHEN l.from_type = 'prize_liability' AND l.category IN ('tournament_prize', 'bounty')
                  AND public.fn_ca_promo_is_freeroll_tournament(COALESCE(l.from_entity_id, l.tournament_id))
               THEN 'freeroll_winnings'
             WHEN l.from_type = 'promo_wallet'
                  OR (l.from_type = 'union_wallet' AND l.from_label = 'union_wallets.promo_wallet')
               THEN 'direct_promo_wallet'
             ELSE NULL
           END AS leak_source
      FROM public.chip_ledger l
     WHERE l.created_at >= v_since
       AND l.to_type = 'player_wallet'
       AND l.amount > 0
       AND COALESCE(l.status, 'posted') = 'posted'
       AND l.category NOT IN ('settlement', 'reversal', 'refund', 'tournament_refund', 'correction', 'adjustment')
  ),
  untracked AS (
    SELECT c.ledger_id, c.created_at, c.club_id, c.user_id, c.from_type, c.category, c.amount, c.leak_source
      FROM candidate_credits c
     WHERE c.leak_source IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_play_through_grants g WHERE g.source_ledger_id = c.ledger_id
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_freeroll_payout_receipts r WHERE r.ledger_id = c.ledger_id
       )
       AND NOT (
         c.leak_source = 'freeroll_winnings'
         AND (
           COALESCE((SELECT r.principal FROM public.ca_promo_event_realization_receipts r WHERE r.ledger_id = c.ledger_id), 0)
           + COALESCE((SELECT w.returned FROM public.ca_promo_profit_event_winnings_receipts w WHERE w.ledger_id = c.ledger_id), 0)
           + COALESCE((SELECT i.principal FROM public.ca_promo_integrity_event_receipts i WHERE i.ledger_id = c.ledger_id), 0)
           - COALESCE((SELECT sum(o.amount) FROM public.ca_promo_profit_event_integrity_overlap_returns o WHERE o.ledger_id = c.ledger_id), 0)
         ) >= c.amount
       )
     ORDER BY c.created_at DESC, c.ledger_id DESC
     LIMIT 50
  )
  SELECT count(*)::integer,
         COALESCE(jsonb_agg(to_jsonb(u)), '[]'::jsonb)
    INTO v_leak_count, v_leaks
    FROM untracked u;

  RETURN jsonb_build_object(
    'ok', (v_leak_count = 0),
    'since', v_since,
    'leak_count', v_leak_count,
    'leaks', v_leaks
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_untracked_leak_check(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_untracked_leak_check(timestamptz) TO service_role;

DO $exempt_check$
BEGIN
  IF to_regclass('public.ca_check_sweep_exemptions') IS NOT NULL THEN
    INSERT INTO public.ca_check_sweep_exemptions (proname, reason) VALUES
      ('fn_ca_promo_untracked_leak_check', 'On-demand and CI promo leak audit function; run by verification harness and operator audits rather than fn_ca_conservation_sweep.')
    ON CONFLICT (proname) DO NOTHING;
  END IF;
END $exempt_check$;

-- @probe-for: public.fn_ca_promo_record_leaderboard_winnings_grant
DO $probe$
DECLARE v_amt numeric;
BEGIN
  v_amt := public.fn_ca_promo_record_leaderboard_winnings_grant(
    gen_random_uuid(), gen_random_uuid(), gen_random_uuid()
  );
  IF v_amt IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'fn_ca_promo_record_leaderboard_winnings_grant probe unexpected: %', v_amt;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_record_freeroll_winnings_grant
DO $probe$
DECLARE v_amt numeric;
BEGIN
  v_amt := public.fn_ca_promo_record_freeroll_winnings_grant(
    gen_random_uuid(), 'player_wallet', gen_random_uuid(), gen_random_uuid(), gen_random_uuid()
  );
  IF v_amt IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'fn_ca_promo_record_freeroll_winnings_grant probe unexpected: %', v_amt;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_emit_notice
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_emit_notice(gen_random_uuid(), 'received', 10, 0, 40);
  EXCEPTION WHEN no_data_found THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_send_expiry_reminders
DO $probe$
DECLARE v_sent integer;
BEGIN
  v_sent := public.fn_ca_promo_send_expiry_reminders(1);
  IF v_sent IS NULL OR v_sent < 0 THEN
    RAISE EXCEPTION 'fn_ca_promo_send_expiry_reminders probe unexpected: %', v_sent;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_expire_principal
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_expire_principal(1);
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_untracked_leak_check
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_untracked_leak_check(clock_timestamp());
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_promo_record_freeroll_winnings_grant(uuid,text,uuid,uuid,uuid)', '8e85a0cb6b129e0d74520f8fcbc5a107'),
    ('public.fn_ca_promo_custody_on_ledger()', 'ca42fc356790149c0d08cf59cbeac86e'),
    ('public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)', '9b17def62f1979ca168ba41b522a1ff5'),
    ('public.fn_ca_promo_expire_principal(integer)', '5472d18f0abbd5b3c8abccda965df427')
  ) AS t(sig, expected) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'promo-hardening-20261221: post-image drift on % (got %, expected %)',
        r.sig, md5(pg_get_functiondef(r.sig::regprocedure)), r.expected;
    END IF;
  END LOOP;
END $postimage$;

DO $postcheck$
BEGIN
  IF position('PROMO_HARDENING_20261221' IN pg_get_functiondef('public.fn_ca_promo_record_leaderboard_winnings_grant(uuid,uuid,uuid)'::regprocedure)) = 0
     OR position('PROMO_HARDENING_20261221' IN pg_get_functiondef('public.fn_ca_promo_record_freeroll_winnings_grant(uuid,text,uuid,uuid,uuid)'::regprocedure)) = 0
     OR position('PROMO_HARDENING_20261221' IN pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure)) = 0
     OR position('PROMO_HARDENING_20261221' IN pg_get_functiondef('public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)'::regprocedure)) = 0
     OR position('PROMO_HARDENING_20261221' IN pg_get_functiondef('public.fn_ca_promo_send_expiry_reminders(integer)'::regprocedure)) = 0
     OR position('PROMO_HARDENING_20261221' IN pg_get_functiondef('public.fn_ca_promo_expire_principal(integer)'::regprocedure)) = 0
     OR position('PROMO_HARDENING_20261221' IN pg_get_functiondef('public.fn_ca_promo_untracked_leak_check(timestamp with time zone)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'promo-hardening-20261221: post-check marker missing';
  END IF;
END $postcheck$;

COMMIT;
