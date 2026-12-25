#!/usr/bin/env python3
"""Native PG qualification of value-ticket selection and atomic escrow use.
The unchanged gameplay/admission and journal-writer closures are explicit fixture
boundaries; provider financial qualification and live readback remain required.
"""
import os,json,re,subprocess,tempfile,shutil
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
root=Path(__file__).resolve().parents[2]
binpath=Path(os.environ.get('PG_BIN','/opt/homebrew/opt/postgresql@17/bin'))
if not (binpath/'initdb').exists():
 candidate=shutil.which('initdb')
 if not candidate: raise RuntimeError('PostgreSQL initdb is required')
 binpath=Path(candidate).parent
base=Path(tempfile.mkdtemp(prefix='value-ticket-',dir=os.environ['TMPDIR']))
data=base/'data';sock=base/'socket';sock.mkdir();log=base/'postgres.log'
port='56477'
def command(name,*args,**kw):
 result=subprocess.run([str(binpath/name),*args],text=True,capture_output=True,**kw)
 if result.returncode:raise RuntimeError(result.stderr+'\n'+result.stdout+(log.read_text() if name=='pg_ctl' and log.exists() else ''))
 return result
def sql(text):return command('psql','-X','-qAt','-h',str(sock),'-p',port,'-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1',input="SET test.actor='80000000-0000-4000-8000-000000000003';\n"+text).stdout.strip()
def check(statement):
 result=sql(statement)
 if result!='t':raise AssertionError(result)
try:
 command('initdb','-D',str(data),'-A','trust','--no-locale','-U','postgres')
 command('pg_ctl','-D',str(data),'-l',str(log),'-o',f'-k {sock} -p {port} -c listen_addresses=','-w','start')
 fixture=root/'tests/fixtures/cashier-value-tickets'
 sql((fixture/'bootstrap.sql').read_text())
 owners=json.loads((fixture/'owners.json').read_text())
 sql('\n'.join(row['definition'].rstrip()+';' for row in owners))
 sql((fixture/'issuer.sql').read_text())
 migration=next((root/'supabase/migrations').glob('*_cashier_tickets_match_any_equal_entry_value.sql'))
 sql(migration.read_text())
 C='80000000-0000-4000-8000-000000000001';I='80000000-0000-4000-8000-000000000002';H='80000000-0000-4000-8000-000000000003'
 A='80000000-0000-4000-8000-000000000004';B='80000000-0000-4000-8000-000000000005';W='80000000-0000-4000-8000-000000000006'
 actor=lambda who:f"SELECT set_config('test.actor','{who}',false);"
 sql(f"INSERT INTO profiles VALUES('{I}',false),('{H}',true);INSERT INTO club_members VALUES('{C}','{I}',100,'owner','active',NULL,now()),('{C}','{H}',0,'member','active',NULL,now());INSERT INTO tournaments(id,club_id,buy_in_amount,buy_in_fee,bounty_amount,is_bounty) VALUES('{A}','{C}',22.5,2.5,0,false),('{B}','{C}',22.5,2.5,10,true),('{W}','{C}',36,4,0,false);")
 ticket=json.loads(sql(actor(I)+f"SELECT fn_issue_tournament_ticket_phase2_core_20260831('{C}','{H}',25,NULL,'value-25');").splitlines()[-1])['ticket_id']
 check(f"SELECT chip_balance=75 FROM club_members WHERE user_id='{I}';")
 for event in (A,B):check(f"SELECT (fn_ca_find_cashier_entry_ticket_for('{event}','{H}')->>'ticket_id')='{ticket}';")
 check(f"SELECT fn_ca_find_cashier_entry_ticket_for('{W}','{H}')->>'ticket_id' IS NULL;")
 check(f"SELECT fn_ca_use_cashier_entry_ticket('{W}','{ticket}','{H}')->>'reason'='ticket_entry_contract_mismatch';")
 sql(actor(H)+f"UPDATE tournaments SET status='COMPLETED' WHERE id='{A}';")
 check(f"SELECT fn_register_for_tournament_with_ticket_before_terminal_gate('{A}','{ticket}')->>'reason'='registration_closed';")
 check(f"SELECT status='issued' FROM tournament_tickets WHERE id='{ticket}';")
 check(f"SELECT chip_balance=0 FROM club_members WHERE user_id='{H}';")
 sql(actor(H)+f"SELECT fn_register_for_tournament_with_ticket_before_terminal_gate('{B}','{ticket}');")
 check(f"SELECT status='redeemed' FROM tournament_tickets WHERE id='{ticket}';")
 check(f"SELECT chip_balance=0 FROM club_members WHERE user_id='{H}';")
 check('SELECT count(*)=1 AND sum(charge)=25 AND sum(prize)=12.5 AND sum(bounty)=10 AND sum(rake)=2.5 FROM entry_receipts;')
 check(f"SELECT fn_register_for_tournament_with_ticket_before_terminal_gate('{B}','{ticket}')->>'replayed'='true';")
 check(f"SELECT fn_register_for_tournament_with_ticket_before_terminal_gate('{A}','{ticket}')->>'reason'='ticket_already_used';")
 check("SELECT count(*)=1 FROM chip_transactions WHERE transaction_type='tournament_ticket_redeem';")
 check("SELECT NOT has_function_privilege('authenticated','fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid)','EXECUTE') AND has_function_privilege('service_role','fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid)','EXECUTE');")
 # A fresh value ticket can race for two distinct eligible events; its row
 # lock must permit exactly one purchase, regardless of which event wins.
 sql(f"UPDATE tournaments SET status='REGISTERING' WHERE id='{A}'; DELETE FROM tournament_players; DELETE FROM entry_receipts;")
 ticket2=json.loads(sql(actor(I)+f"SELECT fn_issue_tournament_ticket_phase2_core_20260831('{C}','{H}',25,NULL,'race-25');").splitlines()[-1])['ticket_id']
 with ThreadPoolExecutor(max_workers=2) as pool:
  outcomes=list(pool.map(lambda event:json.loads(sql(f"SELECT fn_register_for_tournament_with_ticket_before_terminal_gate('{event}','{ticket2}');")),(A,B)))
 assert sum(r.get('ok') is True for r in outcomes)==1,outcomes
 check('SELECT count(*)=1 AND sum(charge)=25 FROM entry_receipts;')
 check(f"SELECT chip_balance=0 FROM club_members WHERE user_id='{H}';")
 check(f"SELECT count(*)=1 FROM chip_transactions WHERE metadata->>'ticket_id'='{ticket2}' AND transaction_type='tournament_ticket_redeem';")
 # Price and asset checks precede all wallet movement.
 ticket3=json.loads(sql(actor(I)+f"SELECT fn_issue_tournament_ticket_phase2_core_20260831('{C}','{H}',25,NULL,'guards-25');").splitlines()[-1])['ticket_id']
 check(f"SELECT fn_ca_use_cashier_entry_ticket('{A}','{ticket3}','{I}')->>'reason'='ticket_not_owned';")
 check(f"SET test.frozen='true'; SELECT fn_ca_use_cashier_entry_ticket('{A}','{ticket3}','{H}')->>'reason'='platform_frozen';")
 sql(f"UPDATE tournaments SET asset='diamonds' WHERE id='{A}';")
 check(f"SELECT fn_ca_use_cashier_entry_ticket('{A}','{ticket3}','{H}')->>'reason'='not_a_cashier_entry_ticket';")
 sql(f"UPDATE tournaments SET asset='chips',club_id='80000000-0000-4000-8000-000000000099' WHERE id='{A}';")
 check(f"SELECT fn_ca_use_cashier_entry_ticket('{A}','{ticket3}','{H}')->>'reason'='ticket_source_club_unavailable';")
 check(f"SELECT status='issued' FROM tournament_tickets WHERE id='{ticket3}';")
 check(f"SELECT chip_balance=0 FROM club_members WHERE user_id='{H}';")
 print('PASS: native value matching, accounting split, rollback, duplicate and concurrent redemption, ownership, freeze, currency, club and private ACL')
 # Actual promo sender, batch, admission, grant and funding owners. The adapter
 # supplies a holder with cash, earlier principal, integrity and profit holds.
 sql((fixture/'promo-setup.sql').read_text())
 sql((fixture/'promo-owners.sql').read_text())
 sql(f"""
 DELETE FROM tournament_players;
 UPDATE tournaments SET club_id='{C}' WHERE id='{A}';
 UPDATE club_members SET chip_balance=110 WHERE user_id='{H}';
 INSERT INTO agents(club_id,user_id,promo_wallet_balance) VALUES('{C}','{I}',150);
 CREATE TRIGGER seed AFTER INSERT ON ca_promo_play_through_grants FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_seed_custody();
 CREATE TRIGGER integrity_original_funding AFTER INSERT ON ca_promo_funding_custody_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_on_funding();
 CREATE TRIGGER zzz_profit_original_funding AFTER INSERT ON ca_promo_funding_custody_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_on_funding();
 CREATE TRIGGER promo_issue AFTER UPDATE OF promo_wallet_balance ON agents FOR EACH ROW EXECUTE FUNCTION fixture_ticket_journal();
 CREATE TRIGGER promo_entry AFTER UPDATE OF chip_balance ON club_members FOR EACH ROW EXECUTE FUNCTION fixture_ticket_journal();
 SELECT fn_ca_promo_play_through_record_grant('{C}','{H}',5,'agent_promo','older');
 """)
 def issue(role,key=None):
  items=json.dumps([dict(user_id=H,amount=25,idempotency_key=key or 'promo-'+role)])
  return json.loads(sql(actor(I)+f"UPDATE club_members SET role='{role}' WHERE user_id='{I}'; SELECT fn_cashier_promo_ticket_batch('{C}','{items}','{W}')").splitlines()[-1])['results'][0]
 promo_migration=next((root/'supabase/migrations').glob('*_promo_tickets_fund_their_exact_tournament_buy_in.sql'))
 # Reproduce the original cash-first error in a transaction before installing.
 baseline=sql(rf"""BEGIN;
 SET test.actor='{I}';
 SELECT fn_cashier_promo_ticket_send('{C}','{H}',25,'before') AS issued \gset
 SET test.actor='{H}';
 SELECT fn_ca_use_cashier_entry_ticket('{B}',(:'issued'::jsonb->>'ticket_id')::uuid,'{H}');
 SELECT promo_amount FROM ca_promo_entry_fee_funding;
 ROLLBACK;""")
 assert baseline.splitlines()[-1]=='0',baseline
 # Same club, sender, holder and price, but guards-25 already bought a cash ticket.
 prior=issue('owner','guards-25')
 assert prior['success'] and prior['replayed'] and prior['ticket_id']==ticket3 and prior['source']=='player_wallet',prior
 sql(promo_migration.read_text())
 collision=issue('owner','guards-25')
 assert collision['success'] is False and collision['error']=='That Retry Key Belongs To A Different Ticket',collision
 check("SELECT promo_wallet_balance=150 FROM agents")
 check(f"SELECT count(*)=1 AND bool_and(metadata->>'ticket_id'='{ticket3}') FROM chip_transactions WHERE metadata->>'idempotency_key'='guards-25'")
 check("SELECT NOT EXISTS(SELECT 1 FROM chip_ledger WHERE category='ticket_issue')")
 assert issue('admin')['success'] is False
 for role in ('owner','co_owner','super_agent','agent','sub_agent'):
  issued=issue(role)
  assert issued['success'] and issued['source']=='promo_wallet',issued
  assert issue(role)['replayed']
  if role=='owner':promo=issued['ticket_id']
  if role=='agent':second=issued['ticket_id']
 # Corrupt only a fixture escrow. Require the exact refusal and check all
 # admission effects inside the transaction before restoring the original leg.
 check(f"""BEGIN;
 UPDATE chip_ledger SET amount=24.99 WHERE category='ticket_issue' AND to_entity_id='{promo}';
 DO $case$
 BEGIN
  PERFORM fn_ca_use_cashier_entry_ticket('{B}','{promo}','{H}');
  RAISE EXCEPTION 'Mismatched escrow was accepted';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'promo_ticket_issue_ledger_mismatch' THEN RAISE; END IF;
 END $case$;
 SELECT (SELECT status='issued' FROM tournament_tickets WHERE id='{promo}')
  AND (SELECT chip_balance=110 FROM club_members WHERE user_id='{H}')
  AND NOT EXISTS(SELECT 1 FROM chip_transactions WHERE transaction_type='tournament_ticket_redeem' AND metadata->>'ticket_id'='{promo}')
  AND NOT EXISTS(SELECT 1 FROM chip_ledger WHERE category='ticket_redeem' AND from_entity_id='{promo}')
  AND NOT EXISTS(SELECT 1 FROM ca_promo_play_through_grants WHERE source_ref='promo_ticket_redeem:{promo}')
  AND NOT EXISTS(SELECT 1 FROM tournament_players)
  AND NOT EXISTS(SELECT 1 FROM ca_promo_entry_fee_funding);
 ROLLBACK;""")
 print('PASS: cash ticket key cannot confirm promo issuance, mismatched escrow cannot fund entry')
 check("SELECT promo_wallet_balance=25 FROM agents")
 check("SELECT count(*)=5 FROM chip_transactions WHERE metadata->>'promo_chip_play'='true'")
 check(f"SELECT fn_ca_find_cashier_entry_ticket_for('{W}','{H}')->>'ticket_id' IS NULL")
 # The earlier cash ticket retains precedence. Use its original cancellation state as a fixture.
 sql(f"UPDATE tournament_tickets SET status='cancelled' WHERE id='{ticket3}'")
 check(f"SELECT fn_ca_find_cashier_entry_ticket_for('{A}','{H}')->>'promo_chip_buy_in'='true'")
 sql(f"UPDATE tournaments SET status='COMPLETED' WHERE id='{A}'")
 check(f"SELECT fn_ca_use_cashier_entry_ticket('{A}','{promo}','{H}')->>'reason'='registration_closed'")
 check("SELECT count(*)=1 FROM ca_promo_play_through_grants")
 check(f"SELECT status='issued' FROM tournament_tickets WHERE id='{promo}'")
 check(f"SELECT fn_ca_use_cashier_entry_ticket('{B}','{promo}','{H}')->>'ok'='true'")
 check(f"SELECT fn_ca_use_cashier_entry_ticket('{B}','{promo}','{H}')->>'replayed'='true'")
 check(f"SELECT chip_balance=110 FROM club_members WHERE user_id='{H}'")
 check("SELECT count(*)=1 AND sum(promo_amount)=25 AND sum(charge_amount)=25 FROM ca_promo_entry_fee_funding")
 check(f"SELECT c.amount=25 AND g.funded_from_id='{I}' FROM ca_promo_principal_custody c JOIN ca_promo_play_through_grants g ON c.grant_id=g.id WHERE g.source_ref='promo_ticket_redeem:{promo}' AND c.kind='event' AND c.entity_id='{B}'")
 check("SELECT sum(amount)=5 FROM ca_promo_principal_custody WHERE kind='player_wallet'")
 check(f"SELECT count(*)=1 FROM chip_transactions WHERE metadata->>'promo_chip_buy_in'='true' AND metadata->>'target_tournament_id'='{B}'")
 check(f"SELECT fn_ca_use_cashier_entry_ticket('{B}','{promo}','{H}')->>'promo_chip_buy_in'='true'")
 check("SELECT count(*)=1 FROM wallet_transactions WHERE description='Promo Chip Buy-In'")
 # An existing balance of 5 principal + 3 integrity + 2 profit has no clean chips.
 # This new ticket must leave all three intact. Only reset fixture balance between cases.
 sql(f"""UPDATE tournaments SET status='REGISTERING' WHERE id='{A}';
 DROP TRIGGER promo_entry ON club_members;
 UPDATE club_members SET chip_balance=10 WHERE user_id='{H}';
 CREATE TRIGGER promo_entry AFTER UPDATE OF chip_balance ON club_members FOR EACH ROW EXECUTE FUNCTION fixture_ticket_journal();""")
 check(f"SELECT fn_ca_use_cashier_entry_ticket('{A}','{second}','{H}')->>'promo_chip_buy_in'='true'")
 check("SELECT count(*)=2 AND sum(promo_amount)=50 FROM ca_promo_entry_fee_funding")
 check("SELECT sum(principal_moved)=0 FROM ca_promo_integrity_funding")
 check("SELECT sum(amount)=5 FROM ca_promo_principal_custody WHERE kind='player_wallet'")
 check(f"SELECT chip_balance=10 FROM club_members WHERE user_id='{H}'")
 print('PASS: five promo wallet roles, refusal, replay, exact tournament principal and fee, existing cash untouched')
finally:
 if (data/'postmaster.pid').exists():command('pg_ctl','-D',str(data),'-m','immediate','-w','stop')
 shutil.rmtree(base)
