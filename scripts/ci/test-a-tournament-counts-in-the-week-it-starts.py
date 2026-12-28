#!/usr/bin/env python3
"""A tournament counts in the week it starts: old body against new body.

Loads the production bootstrap dump (the real settlement, recognition, earned
plan, quality and P&L boundary functions) into a throwaway PostgreSQL cluster,
settles one event that started before a weekly cutoff and ended after it, and
reads both weeks, before and after the migration. Proves:
  - old: its fee, commission and result are counted in the week it ENDED;
  - new: they are counted in the week it STARTED, late entries included;
  - the two weeks together are the same amount under both, to the cent;
  - each is counted exactly once: before the changeover, after the payout was
    booked, with the book busy, and across the week the rule begins;
  - an event inside one week, and a Horse, are treated exactly as before.
The net fee plan and the inventory readers are stubbed from the fixture rows;
everything that decides or checks a week is the real function. Never touches
production.
"""
import argparse
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = next((ROOT / 'supabase/migrations').glob('*_count_in_the_week_it_starts.sql'))
BOOTSTRAP = ROOT / 'supabase/bootstrap/pokeriq-20261203.sql'
CHANGEOVER = '2027-01-04 08:00:00+00'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--pg-bin', default=os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
args = parser.parse_args()
pg = Path(args.pg_bin)
parent = os.environ.get('TMPDIR') or os.environ.get('RUNNER_TEMP') or tempfile.gettempdir()
checks = []

U, HOUSE = 'aaaa0000-0000-4000-8000-000000000001', 'aaaa0000-0000-4000-8000-000000000001'
A, B = 'aaaa0000-0000-4000-8000-00000000000a', 'aaaa0000-0000-4000-8000-00000000000b'
P1, P2, P3, AGENT = (f'bbbb0000-0000-4000-8000-00000000000{n}' for n in (1, 2, 3, 9))


def check(got, want, label):
    if got != want:
        raise AssertionError(f'{label}: got {got!r}, wanted {want!r}')
    checks.append(label)


ROLES = ''.join(f'CREATE ROLE {r};' for r in (
    'anon', 'authenticated', 'service_role', 'authenticator', 'supabase_auth_admin', 'supabase_storage_admin',
    'dashboard_user', 'pgbouncer', 'supabase_realtime_admin', 'supabase_read_only_user')) + 'CREATE ROLE supabase_admin SUPERUSER;'

STUBS = """
CREATE OR REPLACE FUNCTION public.fn_union_week_start(p_at timestamptz DEFAULT now()) RETURNS timestamptz LANGUAGE sql STABLE
 SET search_path TO 'pg_catalog' AS $$ SELECT c.at + floor(extract(epoch FROM p_at - c.at) / 604800) * interval '604800 seconds'
   FROM (SELECT '@CUT@'::timestamptz AS at) c $$;
CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE OR REPLACE FUNCTION public.fn_award_vip_credit(p_user_id uuid, p_credit numeric, p_source_type text, p_source_id uuid, p_reason text) RETURNS bigint LANGUAGE sql AS $$ SELECT NULL::bigint $$;
CREATE OR REPLACE FUNCTION public.fn_accounting_tournament_fee_net_plan(p_tournament_id uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('status','proven','union_id',min(s.union_id::text),'net_fee',sum(s.rake_credit),'payable',true,
    'active_source_ids',jsonb_agg(s.id ORDER BY s.id),'refunded_source_ids','[]'::jsonb,
    'source_fingerprint',(SELECT md5(COALESCE(string_agg(public.fn_accounting_tournament_fee_fingerprint(q),':' ORDER BY q.id),''))
      FROM public.rake_records q WHERE q.tournament_id=p_tournament_id AND q.is_tournament))
   FROM public.accounting_tournament_fee_sources s WHERE s.tournament_id=p_tournament_id $$;
CREATE OR REPLACE FUNCTION public.fn_union_pnl_projection_ready(p_projection text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE OR REPLACE FUNCTION public.fn_union_pnl_first_inventory_operation(p_source text, p_row_id uuid, p_projected boolean) RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'INSERT'::text $$;
CREATE OR REPLACE FUNCTION public.fn_union_pnl_tournament_entry_club_of(p_asset text, p_amount numeric, p_funding_club_id uuid, p_ledger_id uuid, p_entitlement_id uuid, p_registration_snapshot jsonb)
 RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT p_funding_club_id $$;
CREATE OR REPLACE FUNCTION public.fn_union_pnl_satellite_seat_owner(p_registration_id uuid, p_tournament_id uuid) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '@B@'::uuid $$;
-- What was open at a boundary, from the fixture's own start and end times.
CREATE OR REPLACE FUNCTION public.fn_union_pnl_inventory_as_of_admitted(p_at timestamptz) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT * FROM public.tournaments x WHERE x.created_at < p_at AND (x.ended_at IS NULL OR x.ended_at >= p_at))
  SELECT jsonb_build_object('status','observed','population',jsonb_build_object('tables','[]'::jsonb,'table_seats','[]'::jsonb,
    'tournaments',COALESCE((SELECT jsonb_agg(jsonb_build_object('row',jsonb_build_object('id',id,'union_id',union_id))) FROM t),'[]'::jsonb),
    'tournament_players',COALESCE((SELECT jsonb_agg(jsonb_build_object('row',jsonb_build_object('id',p.id,'user_id',p.user_id,'tournament_id',p.tournament_id)))
      FROM public.tournament_players p JOIN t ON t.id=p.tournament_id WHERE p.registered_at < p_at),'[]'::jsonb))) $$;
"""

BASE = f"""
SET session_replication_role = replica;
INSERT INTO public.ca_chip_store_coverage(store,treatment) VALUES('prize_liability','counted'),('union_wallet','counted') ON CONFLICT DO NOTHING;
INSERT INTO auth.users(id) SELECT unnest(ARRAY['{P1}','{P2}','{P3}','{AGENT}','2d1cd6c3-5700-4af9-a271-d4863fdab20d']::uuid[]) ON CONFLICT DO NOTHING;
INSERT INTO public.clubs(id,name,is_union,union_id) VALUES('{HOUSE}','House',true,'{U}'),('{A}','A',false,'{U}'),('{B}','B',false,'{U}') ON CONFLICT DO NOTHING;
INSERT INTO public.unions(id,name,owner_id,slug) VALUES('{U}','U','{AGENT}','week-it-starts');
INSERT INTO public.union_wallets(union_id,rake_wallet) VALUES('{U}',0);
INSERT INTO public.club_wallets(club_id) VALUES('{HOUSE}') ON CONFLICT DO NOTHING;
INSERT INTO public.accounting_tournament_fee_cutover(singleton,starts_at) VALUES(true,'2026-01-01') ON CONFLICT DO NOTHING;
INSERT INTO public.accounting_cash_accrual_cutover(singleton,starts_at) VALUES(true,'2026-01-01') ON CONFLICT DO NOTHING;
INSERT INTO public.accounting_agreement_history(id,entity_type,entity_key,event_type,club_id,observed_at,after_terms) OVERRIDING SYSTEM VALUE
 SELECT 900+n,'union_clubs','uc'||n,'baseline',c::uuid,'2026-01-02',
  jsonb_build_object('id','uc'||n,'club_id',c,'union_id','{U}','club_commission_rate','0.9')
  FROM (VALUES(1,'{A}'),(2,'{B}')) v(n,c);
SET session_replication_role = origin;
"""


def event(tid, start, end, entries, *, credits=(), seat=None, status='COMPLETING', horse=False):
    """One event: entries (player, club, charged_at, buy-in, fee), credits (player, club, at, amount)."""
    out = ['SET session_replication_role = replica;',
           f"INSERT INTO public.tournaments(id,name,club_id,union_id,status,buy_in_amount,buy_in_fee,start_time,started_at,ended_at,created_at,ban_chat,max_players)"
           f" VALUES('{tid}','E','{HOUSE}','{U}','{status}',10,1,{start},{start},{end},{start}-interval '1 hour',false,9);",
           f"INSERT INTO public.tournament_escrow(tournament_id,opened_from,gross_in,fee_entries_in,fee_balance) VALUES('{tid}','test',{sum(e[4] for e in entries)},{sum(e[4] for e in entries)},{sum(e[4] for e in entries)});"]
    for i, (player, club, at, buyin, fee) in enumerate(entries):
        k = f"('{tid[:-4]}'||lpad('{i + 10}',4,'0'))::uuid"
        n = 901 if club == A else 902
        out.append(f"""
INSERT INTO public.profiles(id,is_horse) VALUES('{player}',{str(horse).lower()}) ON CONFLICT DO NOTHING;
INSERT INTO public.tournament_players(id,tournament_id,user_id,registered_at) VALUES({k},'{tid}','{player}',{at});
INSERT INTO public.union_pnl_transaction_frames(transaction_id,observed_at,book_start) VALUES((hashtext('{tid}e{i}')::bigint+5000000000)::text::xid8,{at},public.fn_union_week_start({at}));
INSERT INTO public.tournament_participant_funding_receipts(id,transaction_id,observed_at,registration_id,tournament_id,user_id,operation,purchase_key,asset,amount,entitlement_id,ledger_id,wallet_transaction_id,funding_club_id,registration_snapshot,tournament_snapshot)
 VALUES({k},(hashtext('{tid}e{i}')::bigint+5000000000)::text::xid8,{at},{k},'{tid}','{player}','entry','{tid}e{i}','chips',{buyin + fee},{k},{k},{k},'{club}','{{}}','{{}}');
INSERT INTO public.rake_records(id,tournament_id,is_tournament,rake_amount,club_id,created_at,source) VALUES({k},'{tid}',true,{fee},'{HOUSE}',{at},'test');
INSERT INTO public.accounting_tournament_fee_batches(rake_record_id,tournament_id,source_fingerprint,rake_amount,status,source_manifest) VALUES({k},'{tid}','x',{fee},'captured','{{}}');
INSERT INTO public.accounting_tournament_fee_sources(id,rake_record_id,tournament_id,player_id,club_id,union_id,coordinator_union_id,game_type,registration_id,source_charge_ledger_id,source_entitlement_id,charged_at,rake_credit,contract)
 VALUES({k},{k},'{tid}','{player}','{club}','{U}','{U}','mtt',{k},{k},{k},{at},{fee},
  jsonb_build_object('club_id','{club}','player_id','{player}','union_id','{U}','coordinator_union_id','{U}','rake_credit',{fee}::numeric,'terms_at',{at},
   'is_union_house',false,'union_agreement',jsonb_build_object('history_id',{n},'observed_at','2026-01-02'::timestamptz,
     'terms',(SELECT after_terms FROM public.accounting_agreement_history WHERE id={n})),
   'tiers',jsonb_build_array(jsonb_build_object('user_id','{AGENT}','agent_id','{AGENT}','amount',round({fee}*0.1,2),'rate',0.1,'depth',1))));""")
    for i, (player, club, at, amount) in enumerate(credits):
        out.append(f"""
INSERT INTO public.union_pnl_transaction_frames(transaction_id,observed_at,book_start) VALUES((hashtext('{tid}c{i}')::bigint+5000000000)::text::xid8,{at},public.fn_union_week_start({at}));
INSERT INTO public.tournament_accounting_credit_receipts(id,transaction_id,observed_at,idempotency_key,tournament_id,user_id,asset,amount,ledger_id,wallet_transaction_id,credited_club_id,ledger_snapshot,wallet_snapshot,tournament_snapshot,entry_receipt_ids)
 VALUES(gen_random_uuid(),(hashtext('{tid}c{i}')::bigint+5000000000)::text::xid8,{at},'{tid}c{i}','{tid}','{player}','chips',{amount},gen_random_uuid(),gen_random_uuid(),'{club}','{{}}','{{}}','{{}}',ARRAY['{tid}'::uuid]);""")
    if seat:
        target, player, at, amount = seat
        out.append(f"""
INSERT INTO public.chip_ledger(id,from_type,from_entity_id,to_type,to_entity_id,category,amount,status,row_hash,created_at,metadata)
 VALUES(gen_random_uuid(),'prize_liability','{tid}','prize_liability','{target}','tournament_buyin',{amount},'posted','h',{at},
  jsonb_build_object('kind','satellite_seat_pool_transfer','registration_id',gen_random_uuid(),'user_id','{player}'));""")
    out.append('SET session_replication_role = origin;')
    return '\n'.join(out)


scratch = Path(tempfile.mkdtemp(prefix='week-it-starts-', dir=parent))
os.chmod(scratch, 0o755)


def run(tool, *arguments, source=None, check_rc=True):
    result = subprocess.run([str(pg / tool), *arguments], input=source, text=True, capture_output=True, timeout=600)
    if check_rc and result.returncode:
        raise RuntimeError(result.stdout[-2000:] + result.stderr[-4000:])
    return result


with socket.socket() as reserve:
    reserve.bind(('127.0.0.1', 0))
    port = str(reserve.getsockname()[1])
run('initdb', '-D', str(scratch / 'data'), '-A', 'trust', '--no-locale', '-E', 'UTF8', '-U', 'postgres')
run('pg_ctl', '-D', str(scratch / 'data'), '-l', str(scratch / 'log'), '-w', '-o',
    f"-h 127.0.0.1 -p {port} -c unix_socket_directories='' -c fsync=off", 'start')
try:
    def sql(db, source, check_rc=True):
        return run('psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1' if check_rc else 'ON_ERROR_STOP=0', '-h', '127.0.0.1',
                   '-p', port, '-d', db, '-U', 'postgres', source=source, check_rc=check_rc)

    def value(db, source):
        return sql(db, source).stdout.strip()

    sql('postgres', ROLES + 'CREATE DATABASE old_body;')
    # Extensions this machine lacks (PostGIS, pgvector, pg_cron) refuse their own
    # objects; none of them is read here, and the pins below prove the bodies.
    run('psql', '-X', '-q', '-h', '127.0.0.1', '-p', port, '-d', 'old_body', '-U', 'postgres', '-f', str(BOOTSTRAP), check_rc=False)
    disable = value('old_body', "SELECT string_agg(format('ALTER EVENT TRIGGER %I DISABLE;',evtname),'') FROM pg_event_trigger")
    sql('old_body', disable)
    text = MIGRATION.read_text()
    # The migration refuses to install once its changeover has passed; this copy runs forever.
    text = text.replace("clock_timestamp() >= '2027-01-04 07:00:00+00'", "clock_timestamp() >= '2999-01-01'")
    pins = dict(re.findall(r"wis_subst\('([^']+)',\s*'([0-9a-f]{32})'", text))
    check(len(pins), 12, 'the migration pins twelve functions')
    psm = 'smarter_private.original_inventory_proof_sources_match()'
    for sig, md5 in pins.items():
        if sig != psm:
            check(value('old_body', f"SELECT md5(pg_get_functiondef('{sig}'::regprocedure))"), md5, f'preimage is production: {sig}')
    # Later migrations moved the proof-source list since the dump; bring it to the
    # pinned production body, then make its own check pass on this partial copy.
    psm_body = (ROOT / 'supabase/migrations/20261226150948_cash_manifest_vacated_seat_refusal_and_proof_pin.sql').read_text()
    psm_body = re.search(r'CREATE OR REPLACE FUNCTION smarter_private\.original_inventory_proof_sources_match\(\).*?\$function\$;', psm_body, re.S).group(0)
    sql('old_body', psm_body)
    check(value('old_body', f"SELECT md5(pg_get_functiondef('{psm}'::regprocedure))"), pins[psm], f'preimage is production: {psm}')
    text = text.replace("IF smarter_private.original_inventory_proof_sources_match() IS DISTINCT FROM true THEN", 'IF false THEN')
    cut = value('old_body', "SELECT date_trunc('second', now()) - interval '1 hour'")
    sql('postgres', 'CREATE DATABASE new_body TEMPLATE old_body;')
    sql('new_body', text)
    checks.append('the migration installs on the production bodies and reaches its pinned postimages')
    check('PREIMAGE_CHANGED' in sql('new_body', text.replace('CREATE FUNCTION public.', 'CREATE OR REPLACE FUNCTION public.')
          .replace('CREATE FUNCTION smarter_private.', 'CREATE OR REPLACE FUNCTION smarter_private.'), check_rc=False).stderr, True, 'a replay refuses')
    check(value('new_body', "SELECT count(*) FROM pg_proc p WHERE p.proname IN ('fn_accounting_tournament_start_week_instant','fn_accounting_tournament_charged_before_settled','tournament_fee_earned_instant','closed_week_events_running')"
                " AND (has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('authenticated',p.oid,'EXECUTE'))"), '0', 'no player can call the helpers')
    check(value('new_body', f"SELECT (to_regprocedure('{psm}') IS NOT NULL AND pg_get_functiondef('{psm}'::regprocedure) LIKE '%'||md5(pg_get_functiondef('public.fn_union_pnl_boundary(uuid,timestamptz)'::regprocedure))||'%')::text"), 'true',
          'the proof-source list names the new boundary body')

    stubs = STUBS.replace('@CUT@', cut).replace('@B@', B)
    c, now = f"'{cut}'::timestamptz", 'now()'
    T1 = 'cccc0000-0000-4000-8000-000000010000'   # starts 45 min before the cutoff, ends now, one entry after the cutoff
    T2 = 'cccc0000-0000-4000-8000-000000020000'   # inside the new week
    before, after = f"{c}-interval '45 minutes'", f"{c}+interval '10 minutes'"
    straddler = event(T1, before, after.replace('10', '30'), [(P1, A, before, 10, 1), (P2, B, before, 10, 1), (P3, B, after, 10, 1)],
                      credits=[(P1, A, after.replace('10', '30'), 20)], seat=(T2, P2, after.replace('10', '30'), 7))
    ordinary = event(T2, after, after.replace('10', '40'), [(P1, A, after, 20, 2), (P2, B, after, 20, 2)],
                     credits=[(P2, B, after.replace('10', '40'), 47)])

    def settle(db, tid):
        got = value(db, f"SELECT public.fn_settle_tournament_rake('{tid}','test')->>'ok'")
        if got != 'true':
            raise AssertionError(f'{db} did not settle {tid}: {got}')
        sql(db, f"SET session_replication_role=replica; UPDATE public.tournaments SET status='COMPLETED' WHERE id='{tid}';")

    W1, W2 = f"{c}-interval '7 days'", f"{c}+interval '7 days'"

    def fees(db):
        """(closed week, open week) as each weekly reader sees them; None if a proof refuses."""
        rows = []
        for a, b in ((W1, c), (c, W2)):
            rows.append({
                'sources': value(db, f"SELECT COALESCE(sum(rake_credit),0)::numeric(12,2) FROM public.accounting_payable_earning_sources WHERE earned_at>={a} AND earned_at<{b}"),
                'commission': value(db, f"SELECT COALESCE(sum(amount),0)::numeric(12,2) FROM public.agent_commissions WHERE created_at>={a} AND created_at<{b}"),
                'union_bank': value(db, f"SELECT COALESCE(sum(amount),0)::numeric(12,2) FROM public.union_wallet_transactions WHERE union_id='{U}' AND created_at>={a} AND created_at<{b}"),
                'plan_window': value(db, f"SELECT COALESCE((w.value->>'source_sum')::numeric,0)::numeric(12,2)||'='||COALESCE((w.value->>'bank_sum')::numeric,0)::numeric(12,2) FROM public.fn_accounting_union_earned_plan_window('{U}',{a},{b}) w"),
                'plan_sets': value(db, f"SELECT (public.fn_accounting_union_earned_plan_sets('{U}',{a},{b})->>'period_rake')::numeric(12,2)"),
                'plan_v3': value(db, f"SELECT (public.fn_accounting_union_earned_plan_v3('{U}',{a},{b})->>'period_rake')::numeric(12,2)"),
                'quality': value(db, f"SELECT public.fn_accounting_tournament_week_quality('{A}',{a},{b})->>'status'"),
            })
        return rows

    def result(db, boundaries):
        """Player result of each week: flows plus closing holding less opening holding, per club."""
        weeks = []
        for a, b in zip(boundaries, boundaries[1:]):
            weeks.append(value(db, f"""
WITH open_at AS (SELECT public.fn_union_pnl_boundary('{U}',{a}) j), close_at AS (SELECT public.fn_union_pnl_boundary('{U}',{b}) j),
 m AS (
  SELECT (x->>'club_id')::uuid club, -(x->>'amount')::numeric amt FROM open_at, jsonb_array_elements(j->'holdings') x
  UNION ALL SELECT (x->>'club_id')::uuid, (x->>'amount')::numeric FROM close_at, jsonb_array_elements(j->'holdings') x
  UNION ALL SELECT r.funding_club_id,-r.amount FROM public.tournament_participant_funding_receipts r WHERE r.observed_at>={a} AND r.observed_at<{b}
  UNION ALL SELECT r.credited_club_id,r.amount FROM public.tournament_accounting_credit_receipts r WHERE r.observed_at>={a} AND r.observed_at<{b})
 SELECT (SELECT string_agg(j->>'status',',') FROM (SELECT j FROM open_at UNION ALL SELECT j FROM close_at) s)||' '
  ||COALESCE(sum(amt) FILTER(WHERE club='{A}'),0)::numeric(12,2)||' '||COALESCE(sum(amt) FILTER(WHERE club='{B}'),0)::numeric(12,2) FROM m"""))
        return weeks

    def fresh(name, source='new_body', live=True):
        sql('postgres', f'CREATE DATABASE {name} TEMPLATE {source};')
        sql(name, stubs + BASE)
        if live and source == 'new_body':
            # The rule's first cutoff becomes this test's cutoff, in the installed bodies.
            sql(name, f"""DO $$ DECLARE f text; BEGIN FOR f IN SELECT pg_get_functiondef(oid) FROM pg_proc WHERE prokind='f' AND prosrc LIKE '%{CHANGEOVER}%' LOOP
 EXECUTE replace(f,'{CHANGEOVER}','{cut}'); END LOOP; END $$;""")
        return name

    def drop(name):
        sql('postgres', f'DROP DATABASE {name};')

    # 1. One straddler and one ordinary event, old body and new body.
    seen, results = {}, {}
    for source in ('old_body', 'new_body'):
        db = fresh('one_' + source, source)
        sql(db, straddler + ordinary)
        settle(db, T1)
        settle(db, T2)
        seen[source], results[source] = fees(db), result(db, [W1, c, W2])
        check(value(db, f"SELECT rake_wallet::numeric(12,2) FROM public.union_wallets WHERE union_id='{U}'"), '7.00', f'{source}: the union wallet holds both fees once')
        check(value(db, f"SELECT count(*)||' '||count(DISTINCT source_id) FROM public.accounting_payable_earning_sources"), '5 5', f'{source}: every fee is earned exactly once')
        check(value(db, f"SELECT (settled_at>{c})::text FROM public.tournament_rake_settlements WHERE tournament_id='{T1}'"), 'true', f'{source}: the settlement keeps the real time')
        if source == 'new_body':
            check(value(db, f"SELECT (notes LIKE '%counted in the week it started; banked%')::text FROM public.union_wallet_transactions WHERE created_at<{c}"), 'true', 'the receipt says when it was banked')
            check(value(db, "SELECT count(*) FROM public.union_wallet_transactions t JOIN public.accounting_tournament_fee_recognitions r ON r.union_wallet_transaction_id=t.id AND r.recognized_at=t.created_at"), '2', 'receipt and recognition carry one instant')
            check(value(db, "SELECT count(*) FROM smarter_private.weekly_payout_source_changes") != '0', True, 'the closed week is told its sources changed')
        drop(db)

    def week(fee, commission):
        return {'sources': fee, 'commission': commission, 'union_bank': fee, 'plan_window': f'{fee}={fee}', 'plan_sets': fee, 'plan_v3': fee, 'quality': 'ready'}
    check(seen['old_body'], [week('0.00', '0.00'), week('7.00', '0.70')], 'old body: the straddler is counted in the week it ENDED')
    check(seen['new_body'], [week('3.00', '0.30'), week('4.00', '0.40')], 'new body: the straddler is counted in the week it STARTED, late entry included')
    check(results['old_body'], ['ready,ready 0.00 0.00', 'ready,ready -13.00 3.00'], 'old body: its result is in the week it ended')
    check(results['new_body'], ['ready,ready 9.00 -15.00', 'ready,ready -22.00 18.00'], 'new body: its whole result is in the week it started')
    total = lambda weeks, i: sum(round(float(w.split()[i]) * 100) for w in weeks)
    for i in (1, 2):
        check(total(results['old_body'], i), total(results['new_body'], i), 'two weeks add up to the same result under both bodies')

    # 2. Before the changeover the new body answers exactly like the old one.
    db = fresh('not_yet', live=False)
    sql(db, straddler + ordinary)
    settle(db, T1)
    settle(db, T2)
    check(fees(db), seen['old_body'], 'before the changeover: fees exactly as the old body')
    check(result(db, [W1, c, W2]), results['old_body'], 'before the changeover: results exactly as the old body')
    drop(db)

    # 3. The payout is booked, or the book is busy: counted once, when it ends, fee and result together.
    db = fresh('booked')
    sql(db, straddler + ordinary)
    sql(db, f"SET session_replication_role=replica; INSERT INTO public.union_rakeback_log(union_id,period_start,period_end) VALUES('{U}',{W1},{c});")
    settle(db, T1)
    settle(db, T2)
    check(fees(db), seen['old_body'], 'after the payout is booked: the fee is counted when it ended')
    check(result(db, [W1, c, W2]), results['old_body'], 'after the payout is booked: the result stays with its fee')
    drop(db)
    db = fresh('busy')
    sql(db, straddler + ordinary)
    key = f"hashtextextended('union-accounting:{U}:'||extract(epoch FROM public.fn_union_week_start({c}-interval '1 day'))::text||':'||extract(epoch FROM {c})::text,0)"
    holder = subprocess.Popen([str(pg / 'psql'), '-X', '-q', '-h', '127.0.0.1', '-p', port, '-d', db, '-U', 'postgres'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    holder.stdin.write(f"BEGIN; SELECT pg_advisory_xact_lock({key}); SELECT 'held';\n")
    holder.stdin.flush()
    while 'held' not in holder.stdout.readline():
        pass
    settle(db, T1)
    holder.communicate('ROLLBACK;\n')
    check(fees(db)[0]['sources'] + ' ' + fees(db)[1]['sources'], '0.00 3.00', 'a book busy throughout: the event is not refused, it is counted when it ended')
    drop(db)

    # 4. The closed week waits for its running event; an unfinished event is refused, not guessed.
    db = fresh('running')
    sql(db, event(T1, before, 'NULL', [(P1, A, before, 10, 1)], status='RUNNING'))
    sql(db, "SET session_replication_role=replica; INSERT INTO public.daemon_state(daemon,high_water_mark) VALUES('rakeback_settler',now()) ON CONFLICT (daemon) DO UPDATE SET high_water_mark=now();")
    check(value(db, f"SELECT smarter_private.weekly_closed_week_cash_settled({c})::text"), 'false', 'preparation waits for an event that started in the closed week')
    check(value(db, f"SELECT j->>'status'||' '||(j#>>'{{issues,0,reason}}') FROM public.fn_union_pnl_boundary('{U}',{c}) j"), 'blocked event_started_before_boundary_not_finished', 'an unfinished event blocks the boundary')
    running = f"SELECT smarter_private.closed_week_events_running({c},true)::text||' '||smarter_private.closed_week_events_running({c},false)::text"
    check(value(db, running), 'true true', 'an event holding a fee holds preparation and the P&L')
    sql(db, event(T2, before, 'NULL', [], status='RUNNING') + f"SET session_replication_role=replica; DELETE FROM public.accounting_tournament_fee_sources; ")
    check(value(db, running), 'false true', 'an event without a fee never holds the payout, only the P&L')
    drop(db)
    db = fresh('finished')
    sql(db, event(T1, before, 'NULL', [(P1, A, before, 10, 1)], status='RUNNING'))
    sql(db, "SET session_replication_role=replica; INSERT INTO public.daemon_state(daemon,high_water_mark) VALUES('rakeback_settler',now()) ON CONFLICT (daemon) DO UPDATE SET high_water_mark=now();")
    sql(db, f"SET session_replication_role=replica; UPDATE public.tournaments SET status='COMPLETING',ended_at=now() WHERE id='{T1}';")
    settle(db, T1)
    check(value(db, f"SELECT smarter_private.weekly_closed_week_cash_settled({c})::text"), 'true', 'and goes on once it is settled')
    drop(db)

    # 5. A Horse is counted exactly like a person.
    db = fresh('horses')
    sql(db, straddler.replace("is_horse) VALUES", 'is_horse) VALUES').replace(',false) ON CONFLICT', ',true) ON CONFLICT') + ordinary)
    settle(db, T1)
    settle(db, T2)
    check(value(db, "SELECT count(*) FROM public.profiles WHERE is_horse"), '3', 'the straddler is played by Horses')
    check(fees(db), seen['new_body'], 'Horses: the same fees in the same weeks')
    check(result(db, [W1, c, W2]), results['new_body'], 'Horses: the same results in the same weeks')

    drop(db)

    # 6. The rake ledger checkpoint never loses a receipt dated in the closed week.
    totals = f"SELECT total_credits::numeric(12,2) FROM public.fn_union_rake_ledger_totals('{U}')"
    hour_back = value('old_body', "SELECT pg_get_functiondef('public.fn_union_rake_ledger_totals(uuid)'::regprocedure)")
    for name, body, want in (('folded', '', '7.00'), ('folded_old', hour_back + ';', '4.00')):
        db = fresh(name)
        sql(db, straddler + ordinary + body)
        settle(db, T2)
        value(db, totals)
        settle(db, T1)
        check(value(db, totals), want, f'ledger totals {"hold every receipt" if not body else "folded one hour back would lose the receipt"}')
        if not body:
            check(value(db, f"SELECT (public.fn_union_rake_ledger_checkpoint_verify('{U}')->>'drift')::numeric::int"), '0', 'the checkpoint does not drift')
            sql(db, "UPDATE public.union_rake_ledger_checkpoint SET as_of=now()-interval '1 hour',credits=credits+7;")
            check(value(db, f"SELECT (public.fn_union_rake_ledger_checkpoint_verify('{U}')->>'drift')::numeric::int"), '0', 'the hour-old checkpoint in place at install raises no false drift')
        drop(db)
finally:
    run('pg_ctl', '-D', str(scratch / 'data'), '-m', 'immediate', 'stop', check_rc=False)
    shutil.rmtree(scratch, ignore_errors=True)

print(f'{len(checks)} checks passed')
for label in checks:
    print('  ok ' + label)
