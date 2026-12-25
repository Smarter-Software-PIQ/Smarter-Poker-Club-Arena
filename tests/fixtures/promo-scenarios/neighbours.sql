-- Production tables the promo functions reach, cut to the columns they read, and
-- quiet stand-ins for the owners a story does not test (sessions, declarations).
create table if not exists notifications(id uuid default gen_random_uuid(),user_id uuid,type text,title text,message text,link text,action_url text,data jsonb);
create or replace function fn_caller_session_is_live() returns boolean language sql as 'select true';
create or replace function auth.uid() returns uuid language sql as $$select nullif(current_setting('lab.me',true),'')::uuid$$;
create or replace function fn_ca_ledger_declaration_save(text[]) returns jsonb language sql as $$select '{}'::jsonb$$;
create or replace function fn_ca_ledger_declaration_restore(jsonb) returns void language sql as 'select null::void';
create or replace function fn_ca_declare_ledger(text,text,uuid,uuid,text,text[]) returns void language sql as 'select null::void';
create table if not exists clubs(id uuid primary key,promo_balance numeric default 0,updated_at timestamptz);insert into clubs values(md5('club')::uuid,1000) on conflict do nothing;
create table if not exists union_wallets(id uuid,union_id uuid,promo_wallet numeric,updated_at timestamptz);
create table if not exists chip_transactions(club_id uuid,from_user_id uuid,to_user_id uuid,amount numeric,transaction_type text,notes text,metadata jsonb,balance_after numeric);
create table if not exists union_wallet_transactions(union_id uuid,club_id uuid,wallet text,direction text,amount numeric,balance_after numeric,tx_type text,notes text);
create or replace function fn_ca_purge_horse_notifications(int) returns int language sql as 'select 0';
create table if not exists wheel_plinko_sessions(award_id uuid,user_id uuid,club_id uuid,commit_id uuid,sealed_result jsonb,released_count int,released_chips numeric,complete boolean);
create or replace function fn_platform_frozen() returns boolean language sql as 'select false';
drop table if exists tournaments,tournament_players,financial_alerts,rake_attributions,accounting_tournament_fee_sources cascade;
create table accounting_tournament_fee_sources(id uuid default gen_random_uuid(),rake_record_id uuid,tournament_id uuid,player_id uuid,club_id uuid,registration_id uuid,source_charge_ledger_id uuid,source_entitlement_id uuid,charged_at timestamptz,rake_credit numeric);
create table if not exists ca_promo_original_entry_loss_basis(lot_id uuid,grant_id uuid,charge_ledger_id uuid,amount numeric);
create table financial_alerts(id uuid default gen_random_uuid(),severity text,source text,message text,context jsonb default '{}',resolved boolean default false,resolved_at timestamptz,created_at timestamptz default now(),resolved_by uuid,resolution text);
create table rake_attributions(id uuid default gen_random_uuid(),hand_id uuid,player_id uuid,rake_amount numeric,created_at timestamptz default now(),club_id uuid);
create table if not exists rake_records(id uuid default gen_random_uuid(),tournament_id uuid,club_id uuid,rake_amount numeric,is_tournament boolean,source text,metadata jsonb,created_at timestamptz default now());
create table if not exists tournament_bounty_obligations(id uuid default gen_random_uuid(),tournament_id uuid,eliminated_user_id uuid,knocker_user_id uuid,claimants jsonb,state text default 'pending');
create table if not exists tournament_cancellation_receipts(tournament_id uuid,total_rake_before numeric,total_rake_after numeric,fees_reversed numeric,fee_reversal_ids uuid[]);
create table if not exists tournament_unregistration_receipts(tournament_id uuid,user_id uuid,fees_reversed numeric,fee_reversal_ids uuid[],fee_source_rake_record_ids uuid[]);
create table if not exists tournament_knockout_candidates(id uuid default gen_random_uuid(),tournament_id uuid,eliminated_user_id uuid,table_id uuid,seat_id uuid,seat_joined_at timestamptz,hand_id uuid,hand_number bigint,stack_before numeric,stack_after numeric,state text default 'pending');
create table if not exists tournament_obligations(id uuid default gen_random_uuid(),tournament_id uuid,kind text,place integer,user_id uuid,amount_owed numeric default 0,amount_paid numeric default 0,source text,created_at timestamptz default now(),updated_at timestamptz default now(),settled_at timestamptz,adjustment_id uuid,terminal_closed_at timestamptz);
create table if not exists tournament_payouts(id uuid default gen_random_uuid(),tournament_id uuid,user_id uuid,position integer,amount numeric default 0,source text,created_at timestamptz default now(),idempotency_key text,paid_at timestamptz default now(),terminal_closed_at timestamptz,metadata jsonb);
create table tournament_players(id uuid default gen_random_uuid(),tournament_id uuid,user_id uuid,username text,chips integer default 0,status text default 'registered',position integer,prize numeric default 0,club_id uuid,current_bounty numeric default 0,bounty_winnings numeric default 0,terminal_closed_at timestamptz);
create table if not exists tournament_refund_entitlements(id uuid default gen_random_uuid(),tournament_id uuid,user_id uuid,entitlement_kind text,charge_category text,refund_wallet_club_id uuid,gross numeric,refund_prize numeric,refund_bounty numeric,refund_fee numeric,source_ledger_id uuid,registration_id uuid,source_satellite_id uuid,source_award_place integer,source_ticket_id uuid,escrow_bucket text,evidence_kind text,created_at timestamptz);
create table if not exists tournament_refund_tranches(wallet_transaction_id uuid,idempotency_key text,tournament_id uuid,obligation_id uuid,user_id uuid,source_wallet_club_id uuid,entitlement_id uuid,credit_ledger_id uuid,amount_paid_before numeric,amount_paid_now numeric,refund_prize numeric,refund_bounty numeric,refund_fee numeric,source text,description text,created_at timestamptz,transaction_id xid8);
create table if not exists tournament_tickets(id uuid default gen_random_uuid(),club_id uuid,issued_by uuid,holder_id uuid,value numeric,note text,status text default 'issued',redemption_mode text default 'wallet_chips',source_tournament_id uuid,source_satellite_id uuid,source_refund_entitlement_id uuid,entry_prize numeric,entry_bounty numeric,entry_fee numeric);
create table tournaments(id uuid default gen_random_uuid(),name text,buy_in_amount numeric,buy_in_fee numeric,status text default 'REGISTERING',club_id uuid,started_at timestamptz,ended_at timestamptz,free_buy boolean default false,guaranteed_prize numeric default 0,prize_pool numeric default 0,parent_tournament_id uuid,tournament_type text default 'MTT',satellite_target_id uuid,restart_source_id uuid,schedule_id uuid,is_bounty boolean default false,bounty_pool numeric default 0,rebuy_cost numeric default 0,addon_cost numeric default 0,total_rake numeric default 0,is_rebuy boolean default false,add_on_available boolean default false);
create table if not exists wallet_credit_idempotency(key text,user_id uuid,amount numeric,created_at timestamptz default now());
create or replace function fn_ca_latest_committed_knockout_candidate(p_t uuid,p_u uuid) returns uuid language sql stable as 'select id from tournament_knockout_candidates where tournament_id=p_t and eliminated_user_id=p_u order by hand_number desc limit 1';
create or replace function fn_bounty_obligation_has_complete_marker(uuid) returns boolean language sql as 'select true';
create schema if not exists smarter_private; create table if not exists smarter_private.free_buy_ticket_redemptions(ticket_id uuid,tournament_id uuid,user_id uuid,registration_id uuid,charge_ledger_id uuid,entry_ledger_id uuid,ledger_id uuid,status text,returned_at timestamptz);
alter table clubs add column if not exists owner_id uuid; alter table clubs add column if not exists name text;
create table if not exists ca_money_rpc_registry(proname text primary key,status text,notes text);
-- PRODUCTION BODIES the scenario fixture had no use for until events were played.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_return_refunded_principal(p_credit_ledger_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  l public.chip_ledger%ROWTYPE;
  r record;
  paid numeric;
  total numeric := 0;
  operation text;
  v_entitlement_id uuid;
  v_kept_active numeric := 0;
  v_kept_restored numeric := 0;
  v_kept_successor numeric := 0;
  v_kept_released numeric := 0;
BEGIN
  SELECT * INTO l FROM public.chip_ledger WHERE id = p_credit_ledger_id;
  IF l.id IS NULL OR l.category NOT IN ('refund', 'tournament_refund') OR l.to_type <> 'player_wallet'
     OR l.from_type <> 'prize_liability' THEN RAISE EXCEPTION 'invalid_promo_refund_return'; END IF;
  FOR r IN SELECT s.grant_id, s.amount, g.granted_at, g.club_id FROM public.ca_promo_event_realization_slices s
    JOIN public.ca_promo_play_through_grants g ON g.id = s.grant_id
    WHERE s.ledger_id = l.id ORDER BY g.granted_at, g.id LOOP
    operation := 'event_refund:' || l.id || ':' || r.grant_id;
    IF r.club_id IS DISTINCT FROM l.club_id
       OR EXISTS (SELECT 1 FROM public.ca_promo_principal_return_receipts x
                   WHERE x.grant_id = r.grant_id AND x.operation_ref = operation) THEN
      paid := public.fn_ca_promo_return_principal(r.grant_id, 'player_wallet', 'returned', r.amount, operation);
      total := total + paid;
    END IF;
  END LOOP;
  paid := public.fn_ca_promo_return_spent_event_fee(p_credit_ledger_id);
  total := total + paid;

  SELECT tr.entitlement_id INTO v_entitlement_id
    FROM public.tournament_refund_tranches tr
   WHERE tr.credit_ledger_id = l.id
   ORDER BY tr.entitlement_id
   LIMIT 1;
  SELECT COALESCE(sum(s.amount), 0) INTO v_kept_active
    FROM public.ca_promo_event_realization_slices s
   WHERE s.ledger_id = l.id
     AND NOT EXISTS (
       SELECT 1 FROM public.ca_promo_principal_return_receipts x
        WHERE x.grant_id = s.grant_id
          AND x.operation_ref = 'event_refund:' || l.id || ':' || s.grant_id
     );
  SELECT COALESCE(sum(x.amount), 0) INTO v_kept_restored
    FROM public.ca_promo_refund_restore_receipts x
   WHERE x.credit_ledger_id = l.id;
  SELECT COALESCE(sum(CASE WHEN x.treatment = 'successor' THEN x.amount ELSE 0 END), 0),
         COALESCE(sum(CASE WHEN x.treatment = 'released' THEN x.amount ELSE 0 END), 0)
    INTO v_kept_successor, v_kept_released
    FROM public.ca_promo_refund_keep_receipts x
   WHERE x.ledger_id = l.id;

  PERFORM public.fn_ca_promo_emit_refund_notice(
    l.id, v_entitlement_id, l.to_entity_id, l.club_id, l.from_entity_id,
    'wallet', l.amount, v_kept_active + v_kept_restored + v_kept_successor, v_kept_released, total, NULL
  );
  RETURN total;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_return_spent_event_fee(p_credit_ledger_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record; paid numeric; restored numeric; total numeric := 0;
BEGIN
  FOR r IN SELECT tr.entitlement_id, fs.grant_id, sum(fs.amount) amount
    FROM public.tournament_refund_tranches tr JOIN public.tournament_refund_entitlements e ON e.id = tr.entitlement_id
    JOIN public.ca_promo_event_fee_consumption_receipts fee ON fee.charge_ledger_id = e.source_ledger_id AND fee.entitlement_id = e.id
    JOIN public.ca_promo_event_fee_consumption_slices fs ON fs.charge_ledger_id = fee.charge_ledger_id
    WHERE tr.credit_ledger_id = p_credit_ledger_id GROUP BY tr.entitlement_id, fs.grant_id ORDER BY fs.grant_id LOOP
    restored := public.fn_ca_promo_restore_refunded_entry_cost(r.grant_id, 'fee_refund', r.amount, p_credit_ledger_id, r.entitlement_id);
    IF restored IS NULL THEN
      paid := public.fn_ca_promo_return_principal(r.grant_id, 'player_wallet', 'fee_refund', r.amount,
        'fee_refund:' || p_credit_ledger_id || ':' || r.entitlement_id);
      total := total + paid;
    END IF;
  END LOOP;
  FOR r IN SELECT tr.entitlement_id, fs.grant_id, sum(fs.amount) amount
    FROM public.tournament_refund_tranches tr JOIN public.tournament_refund_entitlements e ON e.id = tr.entitlement_id
    JOIN public.ca_promo_event_fee_consumption_receipts fee ON fee.charge_ledger_id = e.source_ledger_id AND fee.entitlement_id = e.id
    JOIN public.ca_promo_original_entry_loss_basis fs ON fs.charge_ledger_id = fee.charge_ledger_id
    WHERE tr.credit_ledger_id = p_credit_ledger_id GROUP BY tr.entitlement_id, fs.grant_id ORDER BY fs.grant_id LOOP
    restored := public.fn_ca_promo_restore_refunded_entry_cost(r.grant_id, 'loss_refund', r.amount, p_credit_ledger_id, r.entitlement_id);
    IF restored IS NULL THEN
      paid := public.fn_ca_promo_return_principal(r.grant_id, 'player_wallet', 'loss_refund', r.amount,
        'loss_refund:' || p_credit_ledger_id || ':' || r.entitlement_id);
      total := total + paid;
    END IF;
  END LOOP;
  RETURN total;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_restore_refunded_entry_cost(p_grant_id uuid, p_reason text, p_amount numeric, p_credit_ledger_id uuid, p_entitlement_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  g public.ca_promo_play_through_grants%ROWTYPE;
  e public.tournament_refund_entitlements%ROWTYPE;
  prior public.ca_promo_refund_restore_receipts%ROWTYPE;
  kept public.ca_promo_refund_keep_receipts%ROWTYPE;
  operation text;
  treatment text;
  successor uuid;
  wallet_balance numeric;
  held numeric;
  remaining_after numeric;
BEGIN
  IF p_grant_id IS NULL OR p_credit_ledger_id IS NULL OR p_entitlement_id IS NULL
     OR p_reason IS NULL OR p_reason NOT IN ('fee_refund', 'loss_refund')
     OR p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount, 2)
     OR p_amount::text IN ('NaN', 'Infinity', '-Infinity') THEN
    RAISE EXCEPTION 'invalid_promo_refund_restore';
  END IF;
  operation := p_reason || ':' || p_credit_ledger_id || ':' || p_entitlement_id;

  SELECT * INTO e FROM public.tournament_refund_entitlements WHERE id = p_entitlement_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'promo_refund_restore_entitlement_missing'; END IF;

  -- Wallet before grant, the order every promo return already takes.
  SELECT m.chip_balance INTO wallet_balance FROM public.club_members m
   WHERE m.club_id = e.refund_wallet_club_id AND m.user_id = e.user_id FOR UPDATE;
  SELECT * INTO g FROM public.ca_promo_play_through_grants WHERE id = p_grant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'promo_refund_restore_original_grant_missing'; END IF;

  SELECT * INTO prior FROM public.ca_promo_refund_restore_receipts
   WHERE grant_id = p_grant_id AND operation_ref = operation;
  IF FOUND THEN
    IF prior.amount IS DISTINCT FROM p_amount OR prior.reason <> p_reason THEN
      RAISE EXCEPTION 'promo_refund_restore_retry_intent_changed' USING ERRCODE = '22023';
    END IF;
    RETURN prior.amount;
  END IF;
  SELECT * INTO kept FROM public.ca_promo_refund_keep_receipts
   WHERE grant_id = p_grant_id AND operation_ref = operation;
  IF FOUND THEN
    IF kept.amount IS DISTINCT FROM p_amount OR kept.entitlement_id <> e.id OR kept.ledger_id <> p_credit_ledger_id THEN
      RAISE EXCEPTION 'promo_refund_restore_retry_intent_changed' USING ERRCODE = '22023';
    END IF;
    RETURN kept.amount;
  END IF;

  -- A cost already paid to the fund is never also kept.
  IF EXISTS (SELECT 1 FROM public.ca_promo_principal_return_receipts r
              WHERE r.grant_id = p_grant_id AND r.operation_ref = operation) THEN
    RETURN NULL;
  END IF;

  -- Finished or released play-through: the chips are the member's own in
  -- whichever wallet the refund paid. An open grant, and one the entry itself
  -- used up, keep the lock, which only a wallet in the grant's own club can
  -- carry. Anything else ended by the promo terms and returns to its fund.
  IF g.user_id IS DISTINCT FROM e.user_id THEN RETURN NULL; END IF;
  treatment := CASE
    WHEN g.closed_at IS NOT NULL AND g.close_reason IN ('met', 'override') THEN 'released'
    WHEN g.club_id IS DISTINCT FROM e.refund_wallet_club_id THEN NULL
    WHEN g.closed_at IS NULL THEN 'restore'
    WHEN g.close_reason = 'spent' AND g.expires_at > clock_timestamp() THEN 'successor'
  END;
  IF treatment IS NULL THEN RETURN NULL; END IF;

  -- The refund named here must be the exact full credit of this entitlement.
  IF NOT EXISTS (
    SELECT 1
      FROM public.tournament_refund_tranches tr
      JOIN public.chip_ledger credit ON credit.id = tr.credit_ledger_id
     WHERE tr.entitlement_id = e.id AND tr.credit_ledger_id = p_credit_ledger_id
       AND tr.user_id = e.user_id AND tr.source_wallet_club_id = e.refund_wallet_club_id
       AND tr.tournament_id = e.tournament_id AND tr.amount_paid_now = e.gross
       AND credit.from_type = 'prize_liability' AND credit.from_entity_id = e.tournament_id
       AND credit.to_type = 'player_wallet' AND credit.to_entity_id = e.user_id
       AND credit.club_id = e.refund_wallet_club_id
       AND credit.category IN ('refund', 'tournament_refund') AND credit.amount = e.gross
  ) THEN
    RAISE EXCEPTION 'promo_refund_restore_lost_original_credit';
  END IF;
  IF (p_reason = 'fee_refund' AND p_amount > e.refund_fee)
     OR (p_reason = 'loss_refund' AND p_amount > e.refund_prize + e.refund_bounty) THEN
    RAISE EXCEPTION 'promo_refund_restore_exceeds_original_refund';
  END IF;

  IF treatment = 'released' THEN
    INSERT INTO public.ca_promo_refund_keep_receipts(
      grant_id, operation_ref, treatment, grant_close_reason, entitlement_id, ledger_id,
      holder_club_id, user_id, fee_amount, loss_amount, amount)
    VALUES (g.id, operation, 'released', g.close_reason, e.id, p_credit_ledger_id,
      e.refund_wallet_club_id, e.user_id,
      CASE p_reason WHEN 'fee_refund' THEN p_amount ELSE 0 END,
      CASE p_reason WHEN 'loss_refund' THEN p_amount ELSE 0 END, p_amount);
    RETURN p_amount;
  END IF;

  IF treatment = 'restore' AND g.remaining + p_amount > g.amount THEN
    RAISE EXCEPTION 'promo_refund_restore_exceeds_original_grant';
  END IF;

  -- The refund credit is already in this wallet, so the lock is always
  -- covered by chips the member actually holds.
  SELECT COALESCE(sum(c.amount), 0) INTO held
    FROM public.ca_promo_principal_custody c
    JOIN public.ca_promo_play_through_grants x ON x.id = c.grant_id
   WHERE c.kind = 'player_wallet' AND c.entity_id = e.user_id
     AND x.club_id = g.club_id AND x.user_id = e.user_id AND x.closed_at IS NULL;
  IF wallet_balance IS NULL OR wallet_balance < held + p_amount THEN
    RAISE EXCEPTION 'promo_refund_restore_credit_missing';
  END IF;

  IF treatment = 'successor' THEN
    successor := public.fn_ca_promo_refund_successor_grant(g.id, p_amount, operation, 'player_wallet', e.user_id);
    IF successor IS NULL THEN RETURN NULL; END IF;
    INSERT INTO public.ca_promo_refund_keep_receipts(
      grant_id, operation_ref, treatment, grant_close_reason, entitlement_id, ledger_id,
      successor_grant_id, holder_club_id, user_id, fee_amount, loss_amount, amount)
    VALUES (g.id, operation, 'successor', g.close_reason, e.id, p_credit_ledger_id,
      successor, e.refund_wallet_club_id, e.user_id,
      CASE p_reason WHEN 'fee_refund' THEN p_amount ELSE 0 END,
      CASE p_reason WHEN 'loss_refund' THEN p_amount ELSE 0 END, p_amount);
    RETURN p_amount;
  END IF;

  UPDATE public.ca_promo_play_through_grants SET remaining = remaining + p_amount
   WHERE id = g.id AND closed_at IS NULL RETURNING remaining INTO remaining_after;
  IF remaining_after IS NULL THEN RAISE EXCEPTION 'promo_refund_restore_grant_closed_underneath'; END IF;
  INSERT INTO public.ca_promo_principal_custody VALUES (g.id, 'player_wallet', e.user_id, p_amount)
    ON CONFLICT (grant_id, kind, entity_id)
    DO UPDATE SET amount = public.ca_promo_principal_custody.amount + EXCLUDED.amount;
  INSERT INTO public.ca_promo_refund_restore_receipts(
    grant_id, operation_ref, reason, entitlement_id, credit_ledger_id, charge_ledger_id,
    holder_club_id, user_id, amount, grant_remaining_after)
  VALUES (g.id, operation, p_reason, e.id, p_credit_ledger_id, e.source_ledger_id,
    e.refund_wallet_club_id, e.user_id, p_amount, remaining_after);
  RETURN p_amount;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_refund_successor_grant(p_original_grant_id uuid, p_amount numeric, p_operation_ref text, p_kind text, p_entity_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  g public.ca_promo_play_through_grants%ROWTYPE;
  granted timestamptz := clock_timestamp();
  ref text;
  successor uuid;
  moved integer;
BEGIN
  IF p_original_grant_id IS NULL OR p_entity_id IS NULL OR COALESCE(p_operation_ref, '') = ''
     OR p_kind IS NULL OR p_kind NOT IN ('player_wallet', 'ticket')
     OR p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount, 2)
     OR p_amount::text IN ('NaN', 'Infinity', '-Infinity') THEN
    RAISE EXCEPTION 'invalid_promo_refund_successor';
  END IF;
  SELECT * INTO g FROM public.ca_promo_play_through_grants WHERE id = p_original_grant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'promo_refund_successor_original_grant_missing'; END IF;
  ref := 'refund_successor:' || g.id || ':' || p_operation_ref;
  SELECT x.id INTO successor FROM public.ca_promo_play_through_grants x WHERE x.source_ref = ref;
  IF successor IS NOT NULL THEN RETURN successor; END IF;

  IF g.closed_at IS NULL OR g.close_reason IS DISTINCT FROM 'spent' OR g.expires_at <= granted
     OR p_amount > g.amount OR g.funded_from_type IS NULL OR g.funded_from_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_settings s
                     WHERE s.id AND s.enforced_from IS NOT NULL AND s.enforced_from <= granted)
     -- Every other grant door settles the member first when an open grant's
     -- target is under twice its amount. A refund never settles, so it does
     -- not write a successor beside such a grant.
     OR EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants x
                 WHERE x.club_id = g.club_id AND x.user_id = g.user_id
                   AND x.closed_at IS NULL AND x.fee_target < x.amount * 2) THEN
    RETURN NULL;
  END IF;

  -- Written exactly as fn_ca_promo_play_through_record_grant writes a grant,
  -- without reading fee history (20261118031822), under the caller's lock on
  -- the member's wallet row.
  INSERT INTO public.ca_promo_play_through_grants (
    club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
    source_ledger_id, funded_from_type, funded_from_id,
    cycle_started_at, granted_at, expires_at)
  VALUES (
    g.club_id, g.user_id, p_amount, p_amount, g.multiplier, g.source_kind, ref,
    NULL, g.funded_from_type, g.funded_from_id,
    COALESCE((SELECT min(x.cycle_started_at) FROM public.ca_promo_play_through_grants x
               WHERE x.club_id = g.club_id AND x.user_id = g.user_id AND x.closed_at IS NULL), granted),
    granted, g.expires_at)
  RETURNING id INTO successor;

  -- The grant's own seed puts its principal in the member's wallet. Name
  -- where the refund actually left it.
  UPDATE public.ca_promo_principal_custody
     SET kind = p_kind, entity_id = p_entity_id
   WHERE grant_id = successor AND amount = p_amount
     AND (kind, entity_id) IS DISTINCT FROM (p_kind, p_entity_id);
  GET DIAGNOSTICS moved = ROW_COUNT;
  IF (SELECT count(*) FROM public.ca_promo_principal_custody c
       WHERE c.grant_id = successor AND c.kind = p_kind AND c.entity_id = p_entity_id AND c.amount = p_amount) <> 1
     OR (SELECT count(*) FROM public.ca_promo_principal_custody c WHERE c.grant_id = successor) <> 1
     OR moved > 1 THEN
    RAISE EXCEPTION 'promo_refund_successor_custody_not_seeded';
  END IF;
  RETURN successor;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_refund_notice(p_ledger_id uuid, p_entitlement_id uuid, p_user_id uuid, p_club_id uuid, p_tournament_id uuid, p_refund_kind text, p_refund_amount numeric, p_promo_kept_locked numeric, p_promo_kept_unlocked numeric, p_promo_returned_to_fund numeric, p_ticket_value numeric DEFAULT NULL::numeric)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_PLAIN_WORDS_2_20261222
  v_event_name text;
  v_event_part text;
  v_title text;
  v_body text;
  v_type text;
  v_link text;
  v_ticket_amt numeric;
  v_has_profile boolean := false;
  v_notice_id uuid := gen_random_uuid();
  v_amt_txt text;
  v_locked_txt text;
  v_returned_txt text;
  v_ticket_txt text;
BEGIN
  IF p_ledger_id IS NULL OR p_user_id IS NULL OR p_club_id IS NULL OR p_tournament_id IS NULL
     OR p_refund_kind IS NULL OR p_refund_kind NOT IN ('wallet', 'ticket')
     OR p_refund_amount IS NULL OR p_refund_amount <= 0 OR p_refund_amount <> round(p_refund_amount, 2)
     OR p_promo_kept_locked IS NULL OR p_promo_kept_locked < 0 OR p_promo_kept_locked <> round(p_promo_kept_locked, 2)
     OR p_promo_kept_unlocked IS NULL OR p_promo_kept_unlocked < 0 OR p_promo_kept_unlocked <> round(p_promo_kept_unlocked, 2)
     OR p_promo_returned_to_fund IS NULL OR p_promo_returned_to_fund < 0 OR p_promo_returned_to_fund <> round(p_promo_returned_to_fund, 2)
     OR p_refund_amount::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_promo_kept_locked::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_promo_kept_unlocked::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_promo_returned_to_fund::text IN ('NaN', 'Infinity', '-Infinity')
     OR (p_ticket_value IS NOT NULL AND (p_ticket_value < 0 OR p_ticket_value <> round(p_ticket_value, 2) OR p_ticket_value::text IN ('NaN', 'Infinity', '-Infinity'))) THEN
    RAISE EXCEPTION 'invalid_promo_refund_notice';
  END IF;
  IF p_promo_kept_locked + p_promo_kept_unlocked + p_promo_returned_to_fund > p_refund_amount THEN
    RAISE EXCEPTION 'promo_refund_notice_exceeds_refund';
  END IF;

  IF to_regclass('public.notifications') IS NOT NULL AND to_regclass('public.profiles') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS(SELECT 1 FROM public.profiles WHERE id = $1)' INTO v_has_profile USING p_user_id;
  END IF;
  IF NOT COALESCE(v_has_profile, false) THEN
    v_notice_id := NULL;
  END IF;

  INSERT INTO public.ca_promo_refund_notices (
    ledger_id, entitlement_id, user_id, club_id, tournament_id, refund_kind,
    refund_amount, promo_kept_locked, promo_kept_unlocked, promo_returned_to_fund, notification_id
  ) VALUES (
    p_ledger_id, p_entitlement_id, p_user_id, p_club_id, p_tournament_id, p_refund_kind,
    p_refund_amount, p_promo_kept_locked, p_promo_kept_unlocked, p_promo_returned_to_fund, v_notice_id
  ) ON CONFLICT (ledger_id) DO NOTHING;

  IF NOT FOUND OR v_notice_id IS NULL THEN
    RETURN false;
  END IF;

  IF to_regclass('public.tournaments') IS NOT NULL THEN
    EXECUTE 'SELECT nullif(btrim(t.name), '''') FROM public.tournaments t WHERE t.id = $1'
       INTO v_event_name USING p_tournament_id;
  END IF;
  v_event_part := CASE WHEN v_event_name IS NOT NULL THEN ' To ' || v_event_name ELSE '' END;
  v_amt_txt := regexp_replace(trim(to_char(p_refund_amount, 'FM999999999999990.00')), '\.00$', '');
  v_locked_txt := regexp_replace(trim(to_char(p_promo_kept_locked, 'FM999999999999990.00')), '\.00$', '');
  v_returned_txt := regexp_replace(trim(to_char(p_promo_returned_to_fund, 'FM999999999999990.00')), '\.00$', '');

  IF p_refund_kind = 'wallet' THEN
    v_title := 'Tournament Entry Refunded';
    IF p_promo_kept_locked > 0 AND p_promo_returned_to_fund = 0 THEN
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part
        || ' Was Refunded. ' || v_locked_txt || ' Of It Is Promo Chips, And You Still Need To Pay The Same Fees To Cash Them Out.';
    ELSIF p_promo_kept_locked > 0 AND p_promo_returned_to_fund > 0 THEN
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part
        || ' Was Refunded. ' || v_locked_txt || ' Of It Is Promo Chips, And You Still Need To Pay The Same Fees To Cash Them Out. '
        || v_returned_txt || ' Came From A Promo That Ended And Went Back To The Promo Fund.';
    ELSIF p_promo_returned_to_fund > 0 THEN
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part
        || ' Was Refunded. ' || v_returned_txt || ' Came From A Promo That Ended And Went Back To The Promo Fund.';
    ELSE
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part || ' Was Refunded To Your Wallet.';
    END IF;
  ELSE
    v_title := 'Tournament Ticket Refunded';
    v_ticket_amt := COALESCE(p_ticket_value, greatest(0, p_refund_amount - p_promo_returned_to_fund));
    v_ticket_txt := regexp_replace(trim(to_char(v_ticket_amt, 'FM999999999999990.00')), '\.00$', '');
    IF p_promo_kept_locked > 0 AND p_promo_returned_to_fund = 0 THEN
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part
        || ' Was Refunded As A Tournament Ticket. ' || v_locked_txt
        || ' Of It Is Promo Chips, And You Still Need To Pay The Same Fees To Cash Them Out.';
    ELSIF p_promo_kept_locked > 0 AND p_promo_returned_to_fund > 0 THEN
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part
        || ' Was Refunded As A ' || v_ticket_txt || ' Tournament Ticket. ' || v_locked_txt
        || ' Of It Is Promo Chips, And You Still Need To Pay The Same Fees To Cash Them Out. '
        || v_returned_txt || ' Came From A Promo That Ended And Went Back To The Promo Fund.';
    ELSIF p_promo_returned_to_fund > 0 AND v_ticket_amt = 0 THEN
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part
        || ' Was Refunded. All ' || v_returned_txt || ' Came From A Promo That Ended And Went Back To The Promo Fund.';
    ELSIF p_promo_returned_to_fund > 0 THEN
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part
        || ' Was Refunded As A ' || v_ticket_txt || ' Tournament Ticket. '
        || v_returned_txt || ' Came From A Promo That Ended And Went Back To The Promo Fund.';
    ELSE
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part || ' Was Refunded As A Tournament Ticket.';
    END IF;
  END IF;

  v_type := CASE
    WHEN p_promo_kept_locked > 0 OR p_promo_returned_to_fund > 0 THEN 'promo_play_through'
    ELSE 'tournament_cash'
  END;
  v_link := '/hub/club-arena/wallet?club=' || p_club_id::text;

  EXECUTE
    'INSERT INTO public.notifications(id, user_id, type, title, message, link, action_url, data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)'
    USING v_notice_id, p_user_id, v_type, v_title, v_body, v_link, v_link,
      jsonb_build_object(
        'event', 'tournament_entry_refunded',
        'club_id', p_club_id,
        'tournament_id', p_tournament_id,
        'ledger_id', p_ledger_id,
        'entitlement_id', p_entitlement_id,
        'refund_kind', p_refund_kind,
        'refund_amount', p_refund_amount,
        'promo_kept_locked', p_promo_kept_locked,
        'promo_kept_unlocked', p_promo_kept_unlocked,
        'promo_returned_to_fund', p_promo_returned_to_fund
      );
  RETURN true;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_retire_busted_entry(p_tournament uuid, p_user uuid, p_candidate uuid, p_operation text)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'smarter_private', 'pg_temp'
AS $function$
DECLARE c public.tournament_knockout_candidates%ROWTYPE;p public.tournament_players%ROWTYPE;
 prior public.ca_promo_event_entry_loss_receipts%ROWTYPE;lot record;total numeric;prior_charges uuid[];
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp()) THEN RETURN 0; END IF;
 SELECT * INTO prior FROM public.ca_promo_event_entry_loss_receipts WHERE candidate_id=p_candidate;
 IF FOUND THEN
  IF prior.tournament_id<>p_tournament OR prior.user_id<>p_user OR prior.operation_ref IS DISTINCT FROM p_operation THEN RAISE EXCEPTION 'promo_bust_loss_retry_intent_changed'; END IF;
  RETURN prior.principal;
 END IF;
 SELECT * INTO c FROM public.tournament_knockout_candidates WHERE id=p_candidate FOR UPDATE;
 SELECT * INTO p FROM public.tournament_players WHERE tournament_id=p_tournament AND user_id=p_user FOR UPDATE;
 IF c.id IS NULL OR p.id IS NULL OR c.tournament_id IS DISTINCT FROM p_tournament OR c.eliminated_user_id IS DISTINCT FROM p_user
  OR c.state IS NULL OR c.state NOT IN('pending','eliminated') OR c.stack_after IS DISTINCT FROM 0 OR p.status NOT IN('playing','eliminated') OR p.chips>0 OR COALESCE(p.prize,0)>0
  OR public.fn_ca_latest_committed_knockout_candidate(p_tournament,p_user) IS DISTINCT FROM p_candidate
  OR NULLIF(btrim(p_operation),'') IS NULL THEN RAISE EXCEPTION 'promo_entry_definitive_loss_proof_missing'; END IF;
 IF EXISTS(SELECT 1 FROM public.tournament_obligations o WHERE o.tournament_id=p_tournament AND o.user_id=p_user AND o.terminal_closed_at IS NULL AND o.amount_owed>o.amount_paid)
  OR EXISTS(SELECT 1 FROM public.tournament_payouts owed WHERE owed.tournament_id=p_tournament AND owed.user_id=p_user AND owed.terminal_closed_at IS NULL AND owed.amount>0 AND owed.paid_at IS NULL)
  OR EXISTS(SELECT 1 FROM public.tournament_bounty_obligations b WHERE b.tournament_id=p_tournament
   AND NOT(COALESCE(b.state='settled',false) AND COALESCE(public.fn_bounty_obligation_has_complete_marker(b.id),false))
   AND (b.knocker_user_id=p_user OR b.claimants @> jsonb_build_array(jsonb_build_object('user_id',p_user))
    OR b.knocker_user_id IS NULL AND b.claimants IS NULL OR b.claimants IS NOT NULL AND jsonb_typeof(b.claimants)<>'array'
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(b.claimants)='array' THEN b.claimants ELSE '[]'::jsonb END) item WHERE jsonb_typeof(item)<>'object' OR COALESCE(item->>'user_id','')!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))) THEN
  RETURN 0;
 END IF;
 -- Match existing funding order: original wallet before original grant rows.
 PERFORM 1 FROM public.club_members WHERE club_id=p.club_id AND user_id=p_user FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'promo_bust_original_wallet_missing'; END IF;
 PERFORM g.id FROM public.ca_promo_play_through_grants g WHERE g.club_id=p.club_id AND g.user_id=p_user AND g.closed_at IS NULL
  AND EXISTS(SELECT 1 FROM public.ca_promo_event_principal_lots x WHERE x.grant_id=g.id AND x.tournament_id=p_tournament AND x.remaining>0)
  ORDER BY g.granted_at,g.id FOR UPDATE;
 SELECT COALESCE(sum(x.remaining),0) INTO total FROM public.ca_promo_event_principal_lots x JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id
  WHERE x.tournament_id=p_tournament AND g.club_id=p.club_id AND g.user_id=p_user AND g.closed_at IS NULL;
 SELECT COALESCE(array_agg(DISTINCT old.charge),'{}'::uuid[]) INTO prior_charges FROM (
  SELECT x.charge_ledger_id charge FROM public.ca_promo_event_principal_lots x JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id WHERE x.tournament_id=p_tournament AND g.club_id=p.club_id AND g.user_id=p_user
  UNION SELECT fee.charge_ledger_id FROM public.ca_promo_event_fee_consumption_receipts fee JOIN public.tournament_refund_entitlements e ON e.id=fee.entitlement_id WHERE e.tournament_id=p_tournament AND fee.club_id=p.club_id AND fee.player_id=p_user
 ) old WHERE old.charge IS NOT NULL;
 INSERT INTO public.ca_promo_event_entry_loss_receipts VALUES(c.id,p.id,p_tournament,p.club_id,p_user,c.table_id,c.hand_id,c.hand_number,c.seat_id,c.seat_joined_at,p_operation,total,prior_charges,clock_timestamp());
 FOR lot IN SELECT x.id,x.grant_id,x.charge_ledger_id,x.remaining FROM public.ca_promo_event_principal_lots x JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id
  WHERE x.tournament_id=p_tournament AND x.remaining>0 AND g.club_id=p.club_id AND g.user_id=p_user AND g.closed_at IS NULL
  ORDER BY g.granted_at,g.id,x.id FOR UPDATE OF x,g LOOP
  UPDATE public.ca_promo_principal_custody SET amount=amount-lot.remaining WHERE grant_id=lot.grant_id AND kind='event' AND entity_id=p_tournament AND amount>=lot.remaining;
  IF NOT FOUND THEN RAISE EXCEPTION 'promo_bust_original_event_principal_missing'; END IF;
  INSERT INTO public.ca_promo_event_entry_loss_slices VALUES(c.id,lot.id,lot.grant_id,lot.charge_ledger_id,lot.remaining);
  UPDATE public.ca_promo_event_principal_lots SET remaining=0 WHERE id=lot.id;
  UPDATE public.ca_promo_play_through_grants SET remaining=remaining-lot.remaining,
   closed_at=CASE WHEN remaining=lot.remaining THEN clock_timestamp() ELSE NULL END,
   close_reason=CASE WHEN remaining=lot.remaining THEN 'spent' ELSE NULL END WHERE id=lot.grant_id;
 END LOOP;
 INSERT INTO public.ca_promo_free_buy_exhaustions(registration_id,candidate_id) SELECT d.registration_id,c.id FROM smarter_private.free_buy_ticket_redemptions d
  WHERE d.registration_id=p.id AND d.user_id=p_user AND d.tournament_id=p_tournament AND d.returned_at IS NULL
  ON CONFLICT(registration_id) DO NOTHING;
 RETURN total;
END $function$;
