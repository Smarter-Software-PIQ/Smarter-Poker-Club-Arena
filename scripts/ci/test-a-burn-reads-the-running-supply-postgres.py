"""Execute migration 20261231120927 on disposable PostgreSQL.

A Diamond burn added up every Diamond movement ever made to fill one column, so
retiring a day's expired Lifetime VIP Diamonds ran out of time. Production's body
(checked by md5) runs first and must read the whole register, so the proof cannot
pass where the fault could not happen. Afterwards a burn reads none of those rows,
and every answer, balance, journal row and register row is the same as before.
"""
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
MIGRATIONS = ROOT / 'supabase/migrations'
FIXTURES = ROOT / 'scripts/ci/fixtures/burn-running-supply'
MIGRATION = next(MIGRATIONS.glob('20261231120927_*.sql')).read_text()
PREDECESSOR = (FIXTURES / 'predecessor.sql').read_text()
CAPTURE = next(MIGRATIONS.glob('20261213125848_*.sql')).read_text()
SIGNATURE = 'public.fn_ca_burn(text,text,uuid,numeric,text,text,text)'
# A burn now tells the packs a player bought (20270101073551). The real function, as the newest migration leaves it.
CLIP = [found for text in (f.read_text() for f in sorted(MIGRATIONS.glob('2027*.sql')))
        for found in re.findall(r'CREATE (?:OR REPLACE )?FUNCTION public\.fn_ca_clip_purchase_lots\(.*?\$function\$;', text, re.S)][-1]
MOVEMENTS = 20000

cluster = Path(tempfile.mkdtemp(prefix='bs-'))
socket = cluster / 's'
socket.mkdir()
owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
if owner:
    shutil.chown(cluster, 'postgres')
    shutil.chown(socket, 'postgres')
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
env['LC_ALL'] = 'C'
started = False


def run(args, sql=None, check=True):
    done = subprocess.run([str(x) for x in args], input=sql, text=True,
                          capture_output=True, timeout=60, env=env)
    if check and done.returncode:
        raise AssertionError(done.stderr)
    return done


def psql(sql, check=True):
    return run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket,
                '-U', 'postgres', '-d', 'postgres'], sql, check)


def burn(amount, op, asset='diamonds', source='player', who='ann'):
    return (f"public.fn_ca_burn('{asset}','{source}',md5('{who}')::uuid,{amount},"
            f"'Expired Lifetime VIP Monthly Diamonds','{op}','promotional')")


def observe():
    """Everything a set of burns answers and leaves behind, then undone."""
    return psql(f"""BEGIN; SET LOCAL ROLE service_role;
      SELECT {burn(30, 'one')} - 'ledger_id'; SELECT {burn(12, 'two')};
      SELECT {burn(12, 'two')}; SELECT {burn(999999, 'too-much')};
      SELECT {burn(5, 'nobody', who='nobody')}; SELECT {burn(7, 'house', source='house', who='x').replace("md5('x')::uuid", 'NULL')};
      SELECT {burn(40, 'club', asset='chips', source='club', who='club')} - 'ledger_id';
      RESET ROLE;
      SELECT op_id,action,asset,holder_type,holder_id,holder_label,amount,balance_before,balance_after,
             supply_after,reason,diamond_tx_id IS NOT NULL,chip_ledger_id IS NOT NULL
        FROM ca_mint_ledger WHERE op_id NOT LIKE 'seed%' ORDER BY op_id;
      SELECT user_id,type,transaction_type,amount,balance_after,source,issuance_class,reference_id
        FROM diamond_transactions ORDER BY reference_id;
      SELECT diamonds FROM profiles ORDER BY id; SELECT balance FROM ca_diamond_house;
      SELECT chip_treasury FROM clubs; ROLLBACK;""").stdout


def register_rows_read():
    """Rows of the Mint register one Diamond burn reads."""
    return int(psql(f"BEGIN; SELECT {burn(30, 'one')} \\g /dev/null\n"
                    "SELECT seq_tup_read + coalesce(idx_tup_fetch, 0) FROM pg_stat_xact_user_tables"
                    " WHERE relname = 'ca_mint_ledger'; ROLLBACK;").stdout)


def need(ok, what):
    if not ok:
        raise AssertionError(what)


try:
    run([*owner, PG / 'initdb', '-D', cluster / 'd', '-A', 'trust', '-U', 'postgres', '--no-sync'])
    run([*owner, PG / 'pg_ctl', '-D', cluster / 'd', '-w', '-o',
         f"-k {socket} -c listen_addresses='' -c fsync=off", '-l', cluster / 'log', 'start'])
    started = True
    psql((FIXTURES / 'schema.sql').read_text())
    psql(CLIP)
    psql(CAPTURE)
    # Movements made before and after the opening row, as production has.
    psql(f"""INSERT INTO ca_mint_ledger(op_id,action,asset,amount)
      SELECT 'seed'||g, CASE WHEN g%4=0 THEN 'burn' ELSE 'mint' END, CASE WHEN g%5=0 THEN 'chips' ELSE 'diamonds' END, g%90+1
        FROM generate_series(1,{MOVEMENTS}) g;
      DELETE FROM smarter_private.diamond_supply_parts;
      INSERT INTO smarter_private.diamond_supply_parts VALUES (0, fn_ca_mint_supply('diamonds'));
      INSERT INTO ca_mint_ledger(op_id,action,asset,amount) VALUES ('seed-late','mint','diamonds',17);
      ANALYZE ca_mint_ledger;""")
    psql(PREDECESSOR + f"REVOKE ALL ON FUNCTION {SIGNATURE} FROM PUBLIC, anon, authenticated;"
         f"GRANT EXECUTE ON FUNCTION {SIGNATURE} TO service_role;")

    before_rows = register_rows_read()
    need(before_rows >= MOVEMENTS, f'the old body read only {before_rows} rows; the fault is not here')
    before = observe()
    need('that_would_take_the_balance_below_zero' in before and '"replayed": true' in before
         and 'player_not_found' in before, 'the comparison does not reach the refusals')

    # Without the trigger that keeps the running total, the install is refused whole.
    psql('ALTER TABLE ca_mint_ledger DISABLE TRIGGER ca_diamond_supply_delta')
    refused = psql(MIGRATION, check=False)
    need(refused.returncode and 'DIAMOND_SUPPLY_CAPTURE_CHANGED' in refused.stderr, 'a stopped total was accepted')
    psql('ALTER TABLE ca_mint_ledger ENABLE TRIGGER ca_diamond_supply_delta')
    need(register_rows_read() == before_rows, 'a refused install changed the function')

    psql(MIGRATION)
    need(psql("SELECT count(*) FROM ca_mint_ledger WHERE op_id LIKE 'probe%'").stdout == '0\n', 'the install proof stayed')
    proofs = [line.split('@live-proof:', 1)[1] for line in MIGRATION.splitlines() if '@live-proof:' in line]
    # The new body, the supply capture it relies on and leaves alone, and who may call it.
    need(len(proofs) == 3, 'live proofs missing')
    for proof in proofs:
        need(psql(f'SELECT {proof}').stdout == 't\n',
             'live proof failed: ' + psql(f"SELECT md5(pg_get_functiondef('{SIGNATURE}'::regprocedure))").stdout)
    # tests/a-fix-is-proved-on-the-body-the-migrations-leave.law.test.ts gives a body to play instead: the newest, or the one before the fix.
    if os.environ.get('PLAY_BODY'):
        psql(Path(os.environ['PLAY_BODY']).read_text())
    after_rows = register_rows_read()
    need(after_rows <= 2, f'a Diamond burn still read {after_rows} register rows')
    need(observe() == before, 'an answer, balance or recorded row changed')
    psql(f"SELECT {burn(30, 'kept')}")
    need(psql("SELECT supply_after = fn_ca_mint_supply('diamonds') AND fn_ca_mint_supply('diamonds') ="
              " (SELECT sum(net) FROM smarter_private.diamond_supply_parts) FROM ca_mint_ledger"
              " WHERE op_id = 'kept'").stdout == 't\n', 'the running total left the register')
    # Without the opening row the register itself is still added up.
    psql("BEGIN; DELETE FROM smarter_private.diamond_supply_parts WHERE writer_pid = 0;"
         f"SELECT {burn(1, 'early')}; DO $$ BEGIN IF (SELECT supply_after FROM ca_mint_ledger WHERE op_id='early')"
         " IS DISTINCT FROM fn_ca_mint_supply('diamonds') THEN RAISE EXCEPTION 'fallback'; END IF; END $$; ROLLBACK;")
    print(f'PASS: a Diamond burn read {before_rows} register rows before and {after_rows} after; every answer is the same')
finally:
    if started:
        run([*owner, PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', 'stop'], check=False)
    shutil.rmtree(cluster, ignore_errors=True)
