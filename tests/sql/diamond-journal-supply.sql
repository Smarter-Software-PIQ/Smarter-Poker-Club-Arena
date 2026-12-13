-- This file runs only in poker-diamond-custody.sql's guarded PG17 cluster.
-- Fixture and preimage are the real journal writer. Exercise an opening
-- balance, changes between phases and actual reward journal inserts.
CREATE SCHEMA smarter_private;
INSERT INTO ca_mint_ledger(action,asset,amount,op_id) VALUES
  ('mint','diamonds',40,'start'), ('burn','diamonds',2.5,'spent'), ('mint','chips',500,'chips');
\ir ../../supabase/migrations/20261213125848_keep_diamond_journal_supply_snapshots_transactionally_curren.sql
INSERT INTO ca_mint_ledger(action,asset,amount,op_id,created_at)
  VALUES ('mint','diamonds',7,'late','2001-01-01');
\ir ../../supabase/migrations/20261213130019_price_diamond_journal_snapshots_from_verified_baseline_and_d.sql

DO $test$
DECLARE
  audience text;
  player uuid := gen_random_uuid();
  tx uuid;
BEGIN
  FOREACH audience IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_table_privilege(audience,'smarter_private.diamond_supply_parts','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
       OR has_function_privilege(audience,'smarter_private.capture_diamond_supply_delta()','EXECUTE') THEN
      RAISE EXCEPTION 'projection accessible to %',audience;
    END IF;
  END LOOP;
  IF has_function_privilege('anon','public.fn_ca_register_diamond_journal_row(uuid)','EXECUTE')
     OR has_function_privilege('authenticated','public.fn_ca_register_diamond_journal_row(uuid)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.fn_ca_register_diamond_journal_row(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'unexpected journal caller';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='smarter_private.diamond_supply_parts'::regclass)
     OR (SELECT sum(net) FROM smarter_private.diamond_supply_parts) IS DISTINCT FROM 44.5 THEN
    RAISE EXCEPTION 'projection baseline or RLS mismatch';
  END IF;
  INSERT INTO diamond_transactions(user_id, transaction_type, amount, balance_after, reference_id)
    VALUES (player,'training_reward',5,5,'test-session') RETURNING id INTO tx;
  IF (SELECT supply_after FROM ca_mint_ledger WHERE diamond_tx_id=tx) IS DISTINCT FROM 49.5
     OR fn_ca_register_diamond_journal_row(tx) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'journal stamp or retry mismatch';
  END IF;
  BEGIN
    INSERT INTO diamond_transactions(user_id,transaction_type,amount,balance_after,reference_id)
      VALUES (player,'deduction',-4,1,'debit'), (player,'training_reward',0,1,'zero');
    IF (SELECT count(*) FROM ca_mint_ledger WHERE diamond_tx_id IS NOT NULL) <> 2
      OR (SELECT supply_after FROM ca_mint_ledger WHERE diamond_tx_id IS NOT NULL AND action='burn')
         IS DISTINCT FROM 45.5 THEN
      RAISE EXCEPTION 'debit or zero amount mismatch';
    END IF;
    RAISE EXCEPTION USING ERRCODE='P1001';
  EXCEPTION WHEN SQLSTATE 'P1001' THEN NULL;
  END;
  INSERT INTO ca_mint_ledger(action,asset,amount,op_id) VALUES ('mint','diamonds',400,'start')
    ON CONFLICT DO NOTHING;
  BEGIN
    INSERT INTO ca_mint_ledger(action,asset,amount) VALUES ('burn','diamonds',8);
    RAISE EXCEPTION USING ERRCODE='P1001';
  EXCEPTION WHEN SQLSTATE 'P1001' THEN NULL;
  END;
  -- The isolated table permits maintenance for this fixture.
  UPDATE ca_mint_ledger SET asset='diamonds', action='burn', amount=2 WHERE op_id='chips';
  UPDATE ca_mint_ledger SET action='mint', amount=4 WHERE op_id='spent';
  DELETE FROM ca_mint_ledger WHERE op_id='late';
  IF (SELECT sum(net) FROM smarter_private.diamond_supply_parts) IS DISTINCT FROM 47
     OR fn_ca_mint_supply('diamonds') IS DISTINCT FROM 47 THEN
    RAISE EXCEPTION 'register delta mismatch';
  END IF;
  IF EXISTS (SELECT FROM fixture_incidents) THEN RAISE EXCEPTION 'hidden journal failure'; END IF;
END;
$test$;
TRUNCATE ca_mint_ledger, diamond_transactions;
DO $test$ BEGIN
  IF (SELECT sum(net) FROM smarter_private.diamond_supply_parts) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'isolated reset left a stale supply';
  END IF;
END $test$;
