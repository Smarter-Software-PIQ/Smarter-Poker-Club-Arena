"""Which refusals of an hourly table close prove that the first request did not commit.

Two sessions run production's own fn_cash_hourly_table_close (matched by md5) on a throwaway
PostgreSQL. The first request is slow and its answer is lost; the retry carries the same id.

  * A retry that is cancelled (57014) or times out on a lock (55P03) fails while it WAITS for the
    first request. No seat is out at that moment, and then the first request commits and the seat
    leaves. So neither code is proof (hourlyCloseWasUndone, server/src/services/supabase).
  * A refusal raised past that wait (23514, P0001) cannot arrive before the first request has ended,
    and if the first request committed the retry gets its receipt, never a refusal.
  * WHAT IS STILL OPEN: a first request that ARRIVES after its retry was refused still closes the
    table. The last cases show it, and that a receipt written under the same id stops it.
"""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
MIGRATIONS = ROOT / 'supabase/migrations'
LIVE = 'd0983037b6986eadffe266ba7e18aded'  # production, read 2026-12-31
SIG = 'public.fn_cash_hourly_table_close(uuid,uuid,text,uuid)'
BODY = re.search(r'CREATE OR REPLACE FUNCTION public\.fn_cash_hourly_table_close\(.*?\$function\$;',
                 next(MIGRATIONS.glob('20261129220330_*.sql')).read_text(), re.S).group(0)
PATCH = re.search(r'DO \$patch_close\$.*?\$patch_close\$;', next(MIGRATIONS.glob('20261208074650_*.sql')).read_text(), re.S).group(0)
TABLE, HORSE, SEAT, LEASE = (f'{n}0000000-0000-4000-8000-000000000000' for n in '1234')

SCHEMA = f"""
CREATE TABLE tables(id uuid PRIMARY KEY, tournament_id uuid, is_spins boolean, last_human_seen_at timestamptz, status text,
  lifecycle text, current_players int, updated_at timestamptz);
CREATE TABLE table_seats(table_id uuid, user_id uuid, seat_number int, occupancy_id uuid, left_at timestamptz);
CREATE TABLE profiles(id uuid, is_horse boolean);
CREATE TABLE table_waitlist(table_id uuid, user_id uuid, status text, hold_expires_at timestamptz);
CREATE TABLE engine_table_leases(table_id uuid, instance_id text, lease_generation uuid);
CREATE TABLE engine_leader(id boolean, instance_id text);
CREATE TABLE cash_hourly_table_pacing(scope text, enabled_instance_id text, next_open_at timestamptz DEFAULT '-infinity', next_close_at timestamptz DEFAULT '-infinity');
CREATE TABLE cash_hourly_table_starts(table_id uuid PRIMARY KEY, started_at timestamptz, next_horse_at timestamptz);
CREATE TABLE cash_hourly_table_closures(operation_id uuid PRIMARY KEY, table_id uuid NOT NULL, created_at timestamptz DEFAULT clock_timestamp(), receipt jsonb NOT NULL);
CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE FUNCTION fn_platform_frozen() RETURNS boolean LANGUAGE sql AS 'SELECT false';
CREATE FUNCTION fn_cash_hourly_table_enabled() RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE FUNCTION fn_cash_human_departure_dwell(uuid) RETURNS interval LANGUAGE sql AS $$ SELECT interval '30 minutes' $$;
CREATE FUNCTION fn_cash_hourly_table_delay(uuid) RETURNS interval LANGUAGE sql AS $$ SELECT interval '2 minutes' $$;
CREATE FUNCTION fn_cash_hourly_table_census() RETURNS TABLE(table_id uuid, occupied bigint, humans bigint) LANGUAGE sql AS 'SELECT NULL::uuid, 0::bigint, 0::bigint WHERE false';
-- Its own fixed range, so the proof never follows the wall clock hour.
CREATE FUNCTION public.fn_cash_hourly_table_range() RETURNS TABLE(low int) LANGUAGE sql AS 'SELECT 1';
CREATE FUNCTION fn_cash_hourly_table_drain_candidate() RETURNS uuid LANGUAGE sql AS $$ SELECT '{TABLE}'::uuid $$;
-- The cash-out door: as slow, or as unwilling, as the session asks it to be.
CREATE FUNCTION fn_cashout_seat_occupancy(p_user uuid, p_table uuid, p_seat int, p_occ uuid, p_mode text) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_sleep(COALESCE(NULLIF(current_setting('t.slow', true), ''), '0')::float);
  IF COALESCE(current_setting('t.refuse', true), '') <> '' THEN
    RAISE EXCEPTION 'ca_promo_unlock_is_paid_for' USING ERRCODE = current_setting('t.refuse');
  END IF;
  UPDATE table_seats SET left_at = clock_timestamp() WHERE occupancy_id = p_occ;
  RETURN jsonb_build_object('ok', true, 'occupancy_id', p_occ, 'user_id', p_user, 'seat_number', p_seat);
END $$;
"""
base = Path(tempfile.mkdtemp(prefix='hcr-', dir='/tmp'))
owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')} | {'LC_ALL': 'C'}
PSQL = [str(PG / 'psql'), '-XqAt', '-h', str(base), '-p', '55863', '-U', 'postgres', '-d', 'postgres']
passed = 0


def command(args, sql=None):
    r = subprocess.run([str(a) for a in args], input=sql, text=True, capture_output=True, env=env, timeout=60)
    if r.returncode:
        raise SystemExit(r.stderr)
    return r.stdout.strip()


def run(sql):
    return command(PSQL + ['-v', 'ON_ERROR_STOP=1'], sql)


def check(name, got, want):
    global passed
    if got != want:
        raise SystemExit(f'FAIL {name}\n  got  {got}\n  want {want}')
    passed += 1
    print(f'  ok  {name}')


class Request:
    """One engine request in its own session."""

    def __init__(self, op, settings=''):
        call = f"{settings} \\set VERBOSITY sqlstate\nSELECT fn_cash_hourly_table_close('{TABLE}', '{op}', 'e', '{LEASE}');"
        self.p = subprocess.Popen(PSQL + ['-v', 'ON_ERROR_STOP=1'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True, env=env)
        self.p.stdin.write(call.replace(' \\set', '\n\\set', 1))
        self.p.stdin.close()

    def running(self):
        return self.p.poll() is None

    def answer(self):
        """The SQLSTATE of a refusal, or whether it closed the table."""
        self.p.wait(30)
        out, err = self.p.stdout.read().strip(), self.p.stderr.read()
        code = re.search(r'ERROR:\s+(\w{5})', err)
        return code.group(1) if code else json.loads(out.splitlines()[-1])['closed']


def fresh():
    run(f"""TRUNCATE tables, table_seats, profiles, table_waitlist, engine_table_leases, engine_leader, cash_hourly_table_pacing, cash_hourly_table_closures;
      INSERT INTO tables(id, status, lifecycle, current_players) VALUES ('{TABLE}', 'running', 'live', 1);
      INSERT INTO profiles VALUES ('{HORSE}', true);
      INSERT INTO table_seats VALUES ('{TABLE}', '{HORSE}', 1, '{SEAT}', NULL);
      INSERT INTO engine_table_leases VALUES ('{TABLE}', 'e', '{LEASE}'); INSERT INTO engine_leader VALUES (true, 'e');
      INSERT INTO cash_hourly_table_pacing(scope, enabled_instance_id) VALUES ('floor', 'e');""")


def seats_out():
    return int(run('SELECT count(*) FROM table_seats WHERE left_at IS NOT NULL'))


def in_progress(op):
    """Wait until the first request holds the operation lock."""
    for _ in range(100):
        if run(f"SELECT NOT pg_try_advisory_xact_lock(hashtextextended('cash_hourly_operation:{op}', 0))") == 't':
            return
        time.sleep(0.05)
    raise SystemExit('the first request never started')


try:
    if owner:
        shutil.chown(base, 'postgres')
    command(owner + [PG / 'initdb', '-D', base / 'data', '-A', 'trust', '-U', 'postgres'])
    command(owner + [PG / 'pg_ctl', '-D', base / 'data', '-o', f"-k {base} -p 55863 -c listen_addresses=''", '-l', base / 'log', '-w', 'start'])
    run(SCHEMA)
    run(BODY)
    run(PATCH)
    check("production's body", run(f"SELECT md5(pg_get_functiondef('{SIG}'::regprocedure))"), LIVE)

    # What the body can raise before it has waited for the first request and read its receipt.
    body = run(f"SELECT prosrc FROM pg_proc WHERE oid = '{SIG}'::regprocedure")
    lock = body.index("pg_advisory_xact_lock(hashtextextended('cash_hourly_operation:'")
    check('before the lock it raises only for a caller who is not the engine, or a missing id',
          re.findall(r"RAISE EXCEPTION '([^']+)'", body[:lock]), ['Engine authority required', 'cash_hourly_operation_required'])
    check('and it reads the receipt right after it', body.index('cash_hourly_table_closures', lock) < body.index('RAISE EXCEPTION', lock), True)

    op = '50000000-0000-4000-8000-00000000000'
    for n, (code, setting) in enumerate({'57014': "SET statement_timeout = '400ms';", '55P03': "SET lock_timeout = '400ms';"}.items()):
        fresh()
        first = Request(op + str(n), "SET t.slow = '2.5';")
        in_progress(op + str(n))
        check(f'{code}: the retry is refused while the first request still runs',
              (Request(op + str(n), setting).answer(), first.running(), seats_out()), (code, True, 0))
        check(f'{code}: then the first request commits and the player has left', (first.answer(), seats_out()), (True, 1))
        check(f'{code}: the next retry gets the receipt', Request(op + str(n)).answer(), True)

    for n, code in enumerate(('23514', 'P0001')):
        fresh()
        first = Request(op + str(5 + n), f"SET t.slow = '1.5'; SET t.refuse = '{code}';")
        in_progress(op + str(5 + n))
        retry = Request(op + str(5 + n), f"SET t.refuse = '{code}';")
        answer = retry.answer()
        check(f'{code}: the retry is refused only after the first request has ended', (answer, first.p.wait(1) is not None, seats_out()), (code, True, 0))
        fresh()
        first = Request(op + str(7 + n), "SET t.slow = '1.5';")
        in_progress(op + str(7 + n))
        check(f'{code}: if the first request commits, the retry gets the receipt and not this refusal',
              (Request(op + str(7 + n), f"SET t.refuse = '{code}';").answer(), first.answer(), seats_out()), (True, True, 1))

    fresh()
    late = '60000000-0000-4000-8000-000000000000'
    check('STILL OPEN: the retry is refused', Request(late, "SET t.refuse = '23514';").answer(), '23514')
    check('STILL OPEN: the first request arrives afterwards and closes the table', (Request(late).answer(), seats_out()), (True, 1))
    fresh()
    run(f"""INSERT INTO cash_hourly_table_closures(operation_id, table_id, receipt)
            VALUES ('{late}', '{TABLE}', '{{"closed": false, "reason": "operation_withdrawn"}}')""")
    check('a receipt that withdraws the id stops it, on the body as it is', (Request(late).answer(), seats_out()), (False, 0))
    print(f'PASS: {passed} checks')
finally:
    subprocess.run([str(a) for a in owner + [PG / 'pg_ctl', '-D', base / 'data', '-m', 'immediate', 'stop']], capture_output=True)
    shutil.rmtree(base, ignore_errors=True)
