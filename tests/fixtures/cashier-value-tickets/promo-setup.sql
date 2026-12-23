-- Isolated wallet journal, live session, older restrictions and gameplay adapters.
ALTER TABLE chip_transactions ADD COLUMN created_at timestamptz DEFAULT now();
CREATE TABLE agents(id uuid DEFAULT gen_random_uuid(),club_id uuid,user_id uuid,promo_wallet_balance numeric,updated_at timestamptz);
CREATE TABLE chip_ledger(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),club_id uuid,from_type text,from_entity_id uuid,to_type text,to_entity_id uuid,amount numeric,category text,status text DEFAULT 'posted',created_at timestamptz DEFAULT now());
CREATE TABLE ca_promo_play_through_settings(id boolean,enforced_from timestamptz,multiplier numeric,expiry_days int);
INSERT INTO ca_promo_play_through_settings VALUES(true,now()-interval '1 day',4,30);
CREATE TABLE ca_promo_play_through_grants(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),club_id uuid,user_id uuid,amount numeric,remaining numeric,multiplier numeric,source_kind text,source_ref text CONSTRAINT ca_promo_play_through_grants_source_once UNIQUE,source_ledger_id uuid,funded_from_type text,funded_from_id uuid,cycle_started_at timestamptz,granted_at timestamptz,expires_at timestamptz,closed_at timestamptz,close_reason text);
CREATE TABLE ca_promo_principal_custody(grant_id uuid,kind text,entity_id uuid,amount numeric,PRIMARY KEY(grant_id,kind,entity_id));
CREATE TABLE ca_promo_funding_custody_receipts(ledger_id uuid PRIMARY KEY,source_balance_before numeric,amount numeric,covered_amount numeric,destination_kind text,destination_id uuid,principal_before numeric,principal_moved numeric);
CREATE TABLE ca_promo_integrity_funding(ledger_id uuid,principal_before numeric,principal_moved numeric);
CREATE TABLE ca_promo_profit_funding_sources(ledger_id uuid,source_club_id uuid,user_id uuid,source_kind text,source_entity_id uuid,destination_kind text,destination_id uuid,destination_club_id uuid,source_balance_before numeric,amount numeric,covered_amount numeric,principal_before numeric,profit_before numeric,integrity_before numeric,overlap_before numeric,source_lots jsonb);
CREATE TABLE ca_promo_entry_fee_funding(charge_ledger_id uuid PRIMARY KEY,club_id uuid,user_id uuid,charge_amount numeric,promo_amount numeric,charged_at timestamptz);
CREATE TABLE ca_promo_event_principal_lots(grant_id uuid,tournament_id uuid,charge_ledger_id uuid,original_amount numeric);
CREATE FUNCTION fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE FUNCTION fn_club_bank_role(uuid) RETURNS text LANGUAGE sql AS $$SELECT role FROM club_members WHERE club_id=$1 AND user_id=auth.uid()$$;
CREATE FUNCTION fn_ca_agent_promo_downline_sent_7d(uuid,uuid,timestamptz) RETURNS numeric LANGUAGE sql AS 'SELECT 0';
CREATE FUNCTION fn_ca_agent_promo_daily_allowance(uuid,uuid,timestamptz) RETURNS jsonb LANGUAGE sql AS $$SELECT '{"remaining_chips":50}'::jsonb$$;
CREATE FUNCTION fn_ca_promo_play_through_settle(uuid,uuid) RETURNS void LANGUAGE sql AS 'SELECT';
CREATE FUNCTION fn_ca_promo_profit_prelock_source(uuid,uuid,text,uuid) RETURNS void LANGUAGE sql AS 'SELECT';
CREATE FUNCTION fn_ca_promo_play_through_state(uuid,uuid) RETURNS TABLE(grant_id uuid,state text) LANGUAGE sql AS $$SELECT id,'locked'::text FROM ca_promo_play_through_grants WHERE club_id=$1 AND user_id=$2$$;
CREATE FUNCTION fn_ca_promo_entry_charge_identity(uuid) RETURNS TABLE(club_id uuid,user_id uuid) LANGUAGE sql AS $$SELECT club_id,from_entity_id FROM chip_ledger WHERE id=$1$$;
CREATE FUNCTION fn_ca_promo_profit_snapshot_funding(uuid) RETURNS void LANGUAGE sql AS $$
 INSERT INTO ca_promo_profit_funding_sources SELECT l.id,l.club_id,l.from_entity_id,l.from_type,l.from_entity_id,f.destination_kind,f.destination_id,l.club_id,f.source_balance_before,l.amount,0,f.principal_before,2,3,0,'[]'::jsonb FROM chip_ledger l JOIN ca_promo_funding_custody_receipts f ON f.ledger_id=l.id WHERE l.id=$1
$$;
CREATE FUNCTION fn_ca_promo_integrity_locked_at(uuid,uuid,text,uuid) RETURNS numeric LANGUAGE sql AS 'SELECT 3';
CREATE FUNCTION fn_ca_promo_integrity_move(uuid,uuid,text,uuid,text,uuid,numeric) RETURNS numeric LANGUAGE sql AS 'SELECT $7';
CREATE FUNCTION fn_ca_promo_integrity_record_event(uuid) RETURNS void LANGUAGE sql AS 'SELECT';
CREATE FUNCTION fn_ca_promo_profit_record_event(uuid) RETURNS void LANGUAGE sql AS 'SELECT';
CREATE FUNCTION fixture_ticket_journal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE charge uuid; event uuid; moved numeric;
BEGIN
 IF TG_TABLE_NAME='agents' THEN
  INSERT INTO chip_ledger(club_id,from_type,from_entity_id,to_type,to_entity_id,amount,category)
   VALUES(NEW.club_id,'promo_wallet',NEW.user_id,'escrow',current_setting('app.ledger_counterparty_entity')::uuid,OLD.promo_wallet_balance-NEW.promo_wallet_balance,'ticket_issue');
 ELSIF NEW.chip_balance>OLD.chip_balance THEN
  INSERT INTO chip_ledger(club_id,from_type,from_entity_id,to_type,to_entity_id,amount,category)
   VALUES(NEW.club_id,'escrow',current_setting('app.ledger_counterparty_entity')::uuid,'player_wallet',NEW.user_id,NEW.chip_balance-OLD.chip_balance,'ticket_redeem');
 ELSE
  event:=split_part(current_setting('app.ca_entry_paying_club'),':',1)::uuid;
  INSERT INTO chip_ledger(club_id,from_type,from_entity_id,to_type,to_entity_id,amount,category)
   VALUES(NEW.club_id,'player_wallet',NEW.user_id,'prize_liability',event,OLD.chip_balance-NEW.chip_balance,'tournament_buyin') RETURNING id INTO charge;
  moved:=fn_ca_promo_fund_from_balance(charge,OLD.chip_balance,'event',event);
  INSERT INTO ca_promo_event_principal_lots SELECT grant_id,event,charge,amount FROM ca_promo_principal_custody WHERE kind='event' AND entity_id=event AND amount>0;
  PERFORM fn_ca_promo_capture_entry_funding(charge,moved);
 END IF;
 RETURN NULL;
END $$;
