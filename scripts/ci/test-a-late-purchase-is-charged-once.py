#!/usr/bin/env python3
"""Native PostgreSQL proof: a purchase asked for three times is charged once.

The engine sends a purchase again when its reply is late
(server/src/services/supabase/lateReplyAskAgain.ts, KEYED_WRITE_DOORS). That is
safe only if the database answers the copy from the receipt of the first. This
builds a throwaway cluster on a Unix socket, installs the receipt functions,
the cash buy-in door and the Horse cash rebuy door from the migrations that
define them, and drives three concurrent sessions per purchase.

The first three bodies are the ones in force on production on 2026-12-26 (md5
pinned below). The Horse door has been edited in place since its last full
definition; what this proof rests on in it, the claim before any chip moves
and the record after, is unchanged. What moves the chips is a stub that debits
a wallet slowly and would debit it again if it were ever reached twice.

Tournament rebuys, add-ons and seat moves are raced the same way, against
their production bodies, in test-rebuy-never-pauses-the-tournament.py.

Usage: PG_BIN=/usr/lib/postgresql/17/bin python3 scripts/ci/test-a-late-purchase-is-charged-once.py
"""
import hashlib
import os
import re
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/16/bin'))
U = '00000000-0000-4000-8000-{:012d}'
TABLE, CLUB = U.format(1), U.format(2)

BODIES = {
    'fn_claim_entry_purchase_receipt': ('20261027031649', 'd33a0012ccd2cfcc5dd849127aaf8fbc'),
    'fn_record_entry_purchase_receipt': ('20260908042800', 'a3f605ec417d2977dc684ffc0656a982'),
    'fn_release_entry_purchase_claim': ('20260908042800', '121d57c389c5f74809e833154ef28f12'),
    'atomic_table_buyin': ('20261224142022', '85007c9ab64280db9969cd7ad958d133'),
    'fn_horse_fund_from_treasury': ('20260911162240', '3d1d40ea26e5eaf05d40019066da4a78'),
}

STUBS = f"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
CREATE TABLE clubs(id uuid PRIMARY KEY, asset text);
CREATE TABLE tables(id uuid PRIMARY KEY, club_id uuid);
CREATE TABLE wallet(user_id uuid PRIMARY KEY, chips numeric NOT NULL);
CREATE TABLE charges(user_id uuid, amount numeric);
CREATE TABLE table_seats(table_id uuid, user_id uuid, club_id uuid, stack numeric, left_at timestamptz, joined_at timestamptz DEFAULT now());
CREATE TABLE transaction_idempotency_keys(key uuid PRIMARY KEY);
CREATE TABLE chip_ledger(idempotency_key text);
CREATE TABLE table_pending_addons(table_id uuid, user_id uuid, resolved_at timestamptz);
CREATE TABLE entry_purchase_idempotency_receipts(key_domain text, idempotency_key text, request jsonb NOT NULL,
  response jsonb, claimed_at timestamptz DEFAULT now(), completed_at timestamptz, PRIMARY KEY(key_domain, idempotency_key));
INSERT INTO clubs VALUES('{CLUB}','chips'); INSERT INTO tables VALUES('{TABLE}','{CLUB}');
CREATE FUNCTION fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION fn_actor_can_manage_club_treasury(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION fn_assert_cash_chip_purchase_table(uuid) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
CREATE FUNCTION fn_ca_promo_assert_stake_cap(uuid,uuid,uuid) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
CREATE FUNCTION fn_ca_cash_paying_club(uuid,uuid,uuid,numeric) RETURNS uuid LANGUAGE sql AS $$ SELECT $3 $$;
CREATE FUNCTION fn_poker_diamond_buyin(uuid,uuid,integer,numeric,boolean,uuid,uuid) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
CREATE FUNCTION charge(p_user uuid, p_amount numeric) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  PERFORM pg_sleep(0.15);
  UPDATE wallet SET chips=chips-p_amount WHERE user_id=p_user;
  INSERT INTO charges VALUES(p_user,p_amount);
END $$;
CREATE FUNCTION atomic_table_buyin_before_maintenance_announcement_gate(p_u uuid,p_t uuid,p_s integer,p_a numeric,p_r boolean,p_c uuid,p_k uuid)
RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  PERFORM charge(p_u,p_a);
  INSERT INTO table_seats VALUES(p_t,p_u,p_c,p_a,NULL);
  INSERT INTO transaction_idempotency_keys VALUES(p_k);
END $$;
CREATE FUNCTION fn_horse_fund_from_treasury_before_maintenance_gate(p_t uuid,p_u uuid,p_a numeric,p_op uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$ DECLARE s numeric; BEGIN
  PERFORM charge(p_u,p_a);
  UPDATE table_seats SET stack=stack+p_a WHERE table_id=p_t AND user_id=p_u AND left_at IS NULL RETURNING stack INTO s;
  INSERT INTO chip_ledger VALUES('horse_fund:'||p_op);
  RETURN jsonb_build_object('success',true,'op_id',p_op,'table_id',p_t,'user_id',p_u,'club_id','{CLUB}',
    'treasury_club_id','{CLUB}','amount',p_a,'new_stack',s);
END $$;
"""


def definition(name):
    version, md5 = BODIES[name]
    text = next(MIG.glob(f'{version}_*.sql')).read_text()
    start = [m.start() for m in re.finditer(rf'CREATE (?:OR REPLACE )?FUNCTION (?:public\.)?{name}\s*\(', text)][-1]
    quote = re.search(r'\bAS\s+(\$\w*\$)', text[start:])
    body = start + quote.end()
    end = text.index(quote.group(1), body)
    got = hashlib.md5(text[body:end].encode()).hexdigest()
    assert got == md5, f'{name}: body {got}, expected {md5}'
    # Attributes may follow the body; every one of these states them before it.
    return text[start:end + len(quote.group(1))] + ';'


work = Path(tempfile.mkdtemp(prefix='late-purchase-'))
root = os.geteuid() == 0
if root:
    shutil.chown(work, 'postgres')
owner = ['runuser', '-u', 'postgres', '--'] if root else []


def run(*cmd):
    subprocess.run([*owner, *map(str, cmd)], check=True, capture_output=True, text=True, cwd='/')


def psql(sql, ok=True):
    p = subprocess.run([*owner, str(PG / 'psql'), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', str(work), '-U', 'postgres',
                        '-d', 'postgres'], input=sql, capture_output=True, text=True, cwd='/')
    if ok and p.returncode:
        raise SystemExit(p.stderr)
    return p


def three_at_once(sql):
    out = []
    threads = [threading.Thread(target=lambda: out.append(psql(sql, ok=False))) for _ in range(3)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    return out


def check(name, ok, detail=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))
    if not ok:
        raise SystemExit(1)


try:
    run(PG / 'initdb', '-D', work / 'data', '-U', 'postgres', '-A', 'trust', '--no-sync')
    run(PG / 'pg_ctl', '-D', work / 'data', '-w', '-l', work / 'log', '-o', f"-c listen_addresses='' -k {work} -c fsync=off", 'start')
    psql(STUBS)
    psql('SET check_function_bodies=off;' + '\n'.join(definition(n) for n in BODIES))

    N = 12
    psql(''.join(f"INSERT INTO wallet VALUES('{U.format(100 + i)}',1000);" for i in range(N)))
    for i in range(N):
        user, key = U.format(100 + i), U.format(500 + i)
        answers = three_at_once(f"SELECT atomic_table_buyin('{user}','{TABLE}',{i + 1},40,false,'{CLUB}','{key}');")
        check(f'buy-in {i + 1}: all three copies are answered as bought', all(a.returncode == 0 for a in answers),
              answers[0].stderr[-200:] if answers[0].returncode else '')
    state = psql("SELECT count(*)||'|'||sum(amount)||'|'||(SELECT count(*) FROM table_seats) FROM charges").stdout.strip()
    check(f'{N * 3} buy-in requests charged {N} players once and seated each once', state == f'{N}|{N * 40}|{N}', state)

    late = psql(f"UPDATE table_seats SET left_at=now() WHERE user_id='{U.format(100)}';"
                f"SELECT atomic_table_buyin('{U.format(100)}','{TABLE}',1,40,false,'{CLUB}','{U.format(500)}');")
    seats = psql(f"SELECT count(*) FROM table_seats WHERE user_id='{U.format(100)}' AND left_at IS NULL").stdout.strip()
    check('a copy that runs after the player has left neither charges nor seats him again',
          late.returncode == 0 and seats == '0' and psql('SELECT count(*) FROM charges').stdout.strip() == str(N))
    other = psql(f"SELECT atomic_table_buyin('{U.format(101)}','{TABLE}',2,60,false,'{CLUB}','{U.format(501)}');", ok=False)
    check('the same key with another amount is refused', 'IDEMPOTENCY_KEY_REUSED' in other.stderr)

    psql('TRUNCATE charges;')
    for i in range(1, N):
        user, op = U.format(100 + i), U.format(700 + i)
        answers = three_at_once(f"SELECT fn_horse_fund_from_treasury('{TABLE}','{user}',25,'{op}')->>'success';")
        check(f'Horse rebuy {i}: all three copies say funded', all(a.stdout.strip() == 'true' for a in answers),
              answers[0].stderr[-200:] if answers[0].returncode else '')
    state = psql("SELECT count(*)||'|'||sum(amount)||'|'||(SELECT count(*) FROM table_seats WHERE left_at IS NULL AND stack=65) FROM charges").stdout.strip()
    check(f'{(N - 1) * 3} Horse rebuy requests charged once each', state == f'{N - 1}|{(N - 1) * 25}|{N - 1}', state)

    # The proof must be able to fail: without a key the copies are three purchases.
    psql('TRUNCATE charges;')
    three_at_once(f"SELECT atomic_table_buyin('{U.format(102)}','{TABLE}',3,40,false,'{CLUB}',NULL);")
    check('control: without a key nothing joins the copies (why an unnamed request is never copied)',
          psql('SELECT count(*) FROM charges').stdout.strip() != '1')
finally:
    subprocess.run([*owner, str(PG / 'pg_ctl'), '-D', str(work / 'data'), '-m', 'immediate', 'stop'], capture_output=True, cwd='/')
    shutil.rmtree(work, ignore_errors=True)
