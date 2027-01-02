"""An hourly close whose answer was lost can be withdrawn: a paid close never, a late one always.

Production's own fn_cash_hourly_table_close (matched by md5) and the new withdrawal race in separate
sessions on a throwaway PostgreSQL, in both orders and then 60 times at random. In every case either
the player was paid and the receipt says closed, or the id is withdrawn and nobody has moved. Then a
close that can never finish in time: asking it again never settles the table, and one withdrawal does
as soon as the first request has ended, with Horses only and with a person who has just sat down.
Last, the engine that asked is rebuilt while the answer is missing: giving up its lease settles it too.
"""
import json
import os
from pathlib import Path
import random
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
RELEASE = re.search(r'CREATE OR REPLACE FUNCTION public\.release_table_leases_v2\(.*?\bAS (\$\w*\$).*?\1;',
                    next(MIGRATIONS.glob('20260908043100_*.sql')).read_text(), re.S).group(0)
MIGRATION = next(MIGRATIONS.glob('*_an_unanswered_hourly_close_can_be_withdrawn.sql')).read_text()
TABLE, HORSE, SEAT, LEASE = (f'{n}0000000-0000-4000-8000-000000000000' for n in '1234')

SCHEMA = f"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE tables(id uuid PRIMARY KEY, tournament_id uuid, is_spins boolean, last_human_seen_at timestamptz, status text,
  lifecycle text, current_players int, updated_at timestamptz);
CREATE TABLE table_seats(table_id uuid, user_id uuid, seat_number int, occupancy_id uuid, left_at timestamptz);
CREATE TABLE profiles(id uuid, is_horse boolean);
CREATE TABLE table_waitlist(table_id uuid, user_id uuid, status text, hold_expires_at timestamptz);
CREATE TABLE engine_table_leases(table_id uuid, instance_id text, lease_generation uuid, protocol_version int DEFAULT 2);
CREATE TABLE engine_leader(id boolean, instance_id text);
CREATE TABLE cash_hourly_table_pacing(scope text, enabled_instance_id text, next_open_at timestamptz DEFAULT '-infinity', next_close_at timestamptz DEFAULT '-infinity');
CREATE TABLE cash_hourly_table_starts(table_id uuid PRIMARY KEY, started_at timestamptz, next_horse_at timestamptz);
CREATE TABLE cash_hourly_table_closures(operation_id uuid PRIMARY KEY, table_id uuid NOT NULL, created_at timestamptz DEFAULT clock_timestamp(), receipt jsonb NOT NULL);
CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS $$ SELECT COALESCE(current_setting('t.browser', true), '') = '' $$;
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
base = Path(tempfile.mkdtemp(prefix='hcw-', dir='/tmp'))
owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')} | {'LC_ALL': 'C'}
PSQL = [str(PG / 'psql'), '-XqAt', '-h', str(base), '-p', '55864', '-U', 'postgres', '-d', 'postgres']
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

    def __init__(self, sql, settings='', after=''):
        self.p = subprocess.Popen(PSQL + ['-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate'], stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
        self.p.stdin.write(f'{settings}\n{sql};\n{after}\n')
        self.p.stdin.close()

    def running(self):
        return self.p.poll() is None

    def answer(self):
        """The SQLSTATE of a refusal, or the receipt's closed and reason."""
        self.p.wait(30)
        out, err = self.p.stdout.read().strip(), self.p.stderr.read()
        code = re.search(r'ERROR:\s+(\w{5})', err)
        if code:
            return code.group(1)
        receipt = json.loads(next(line for line in out.splitlines() if line.startswith('{')))
        return 'closed' if receipt['closed'] else receipt['reason']


def close(op, settings='', after=''):
    return Request(f"SELECT fn_cash_hourly_table_close('{TABLE}', '{op}', 'e', '{LEASE}')", settings, after)


def withdraw(op, settings='', after='', table=TABLE):
    return Request(f"SELECT fn_cash_hourly_table_withdraw('{table}', '{op}')", settings, after)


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
    command(owner + [PG / 'pg_ctl', '-D', base / 'data', '-o', f"-k {base} -p 55864 -c listen_addresses=''", '-l', base / 'log', '-w', 'start'])
    run(SCHEMA)
    run(BODY)
    run(PATCH)
    check("production's body", run(f"SELECT md5(pg_get_functiondef('{SIG}'::regprocedure))"), LIVE)

    run("GRANT EXECUTE ON FUNCTION fn_cash_hourly_table_close(uuid,uuid,text,uuid) TO service_role; REVOKE ALL ON FUNCTION fn_cash_hourly_table_close(uuid,uuid,text,uuid) FROM PUBLIC")

    def op(n):
        return f'70000000-0000-4000-8000-{n:012d}'

    def moved():
        """Seats out, and what the id's one receipt says."""
        return seats_out(), run("SELECT COALESCE(string_agg(receipt->>'closed', ','), '') FROM cash_hourly_table_closures")

    fresh()
    check('BEFORE: a late first request closes the table after its retry was refused',
          (close(op(0), "SET t.refuse = '23514';").answer(), close(op(0)).answer(), seats_out()), ('23514', 'closed', 1))

    run(MIGRATION)
    run(MIGRATION)
    check('it installs twice and leaves the close function as it was', run(f"SELECT md5(pg_get_functiondef('{SIG}'::regprocedure))"), LIVE)
    acl = "SELECT string_agg(a::text, ',' ORDER BY a::text) FROM pg_proc, unnest(proacl) a WHERE proname = '%s'"
    check('it has exactly the grants of the close', run(acl % 'fn_cash_hourly_table_withdraw'), run(acl % 'fn_cash_hourly_table_close'))
    check('a browser is refused', withdraw(op(1), "SET t.browser = 'yes';").answer(), '42501')

    # tests/a-fix-is-proved-on-the-body-the-migrations-leave.law.test.ts gives a body to play instead: the newest, or a broken one.
    if os.environ.get('PLAY_BODY'):
        run(Path(os.environ['PLAY_BODY']).read_text())

    fresh()
    first = close(op(2), "SET t.slow = '2';")
    in_progress(op(2))
    settled = withdraw(op(2))
    time.sleep(0.5)
    check('the close is first: the withdrawal waits for it', (first.running(), settled.running(), seats_out()), (True, True, 0))
    check('and returns its receipt, so a paid close is never withdrawn', (settled.answer(), first.answer(), moved()), ('closed', 'closed', (1, 'true')))
    check('asked again it says the same', (withdraw(op(2)).answer(), moved()), ('closed', (1, 'true')))

    fresh()
    first = close(op(3), "SET t.slow = '1'; SET t.refuse = '23514';")
    in_progress(op(3))
    check('the close is first and is refused: the id is withdrawn and nobody has moved',
          (withdraw(op(3)).answer(), first.answer(), moved()), ('operation_withdrawn', '23514', (0, 'false')))

    fresh()
    first = withdraw(op(4), 'BEGIN;', 'SELECT pg_sleep(1.5); COMMIT;')
    in_progress(op(4))
    late = close(op(4))
    time.sleep(0.4)
    check('the withdrawal is first: a close that arrives meanwhile waits', late.running(), True)
    check('and moves nobody', (first.answer(), late.answer(), moved()), ('operation_withdrawn', 'operation_withdrawn', (0, 'false')))
    check('nor does one that arrives long after, however often', ([close(op(4)).answer() for _ in range(3)], moved()), (['operation_withdrawn'] * 3, (0, 'false')))
    check('the table can still be closed later, under a new id', (close(op(5)).answer(), seats_out()), ('closed', 1))

    fresh()
    first = withdraw(op(6), 'BEGIN;', 'SELECT pg_sleep(1); ROLLBACK;')
    in_progress(op(6))
    check('a withdrawal that rolls back withdraws nothing: the close goes through',
          (close(op(6)).answer(), withdraw(op(6)).answer(), moved()), ('closed', 'closed', (1, 'true')))
    check('an id belongs to one table', withdraw(op(6), table=HORSE).answer(), 'P0001')

    random.seed(20261231)
    tally = {'closed': 0, 'operation_withdrawn': 0}
    for n in range(60):
        fresh()
        requests = [close(op(100 + n), f'SELECT pg_sleep({random.random() * 0.03:.3f}); SET t.slow = {random.random() * 0.02:.3f};'),
                    withdraw(op(100 + n), f'SELECT pg_sleep({random.random() * 0.05:.3f});'),
                    withdraw(op(100 + n), f'SELECT pg_sleep({random.random() * 0.05:.3f});')]
        random.shuffle(requests)
        answers = {r.answer() for r in requests}
        if len(answers) != 1 or moved() != {'closed': (1, 'true'), 'operation_withdrawn': (0, 'false')}[next(iter(answers))]:
            raise SystemExit(f'FAIL race {n}: {answers} {moved()}')
        tally[next(iter(answers))] += 1
    check(f'60 random races: all three requests agree every time, and the seat with them ({tally})', min(tally.values()) > 0, True)

    # The close is too slow to ever finish inside its time limit.
    limit = "SET statement_timeout = '1500ms';"
    slow = limit + "SET t.slow = '60';"

    def sit_a_person_down():
        run(f"INSERT INTO profiles VALUES ('{LEASE}', false); INSERT INTO table_seats VALUES ('{TABLE}', '{LEASE}', 2, '{LEASE}', NULL)")

    fresh()
    first = close(op(7), slow)
    check('BEFORE, Horses only: asking the close again never settles it',
          ([close(op(7), slow).answer() for _ in range(4)], first.answer(), moved()), (['57014'] * 4, '57014', (0, '')))
    for n, who in enumerate(('Horses only', 'a person sits down while it is in doubt')):
        fresh()
        first = close(op(8 + n), slow)
        in_progress(op(8 + n))
        if n:
            sit_a_person_down()
        started = time.monotonic()
        answer = withdraw(op(8 + n)).answer()
        took = time.monotonic() - started
        check(f'AFTER, {who}: one withdrawal settles it once the first request has used up its limit',
              (answer, first.answer(), took < 3, moved()), ('operation_withdrawn', '57014', True, (0, 'false')))
        print(f'      settled in {took:.1f} s; the first request may run for 1.5 s here and 8 s on production')
    # An engine rebuilt while in doubt forgets the id. GameServer first gives up the old lease, and
    # admits the new engine only once that is confirmed.
    run(RELEASE)
    check("production's lease release", run("SELECT md5(pg_get_functiondef('public.release_table_leases_v2(text,jsonb)'::regprocedure))"), 'a08340dd1708cd37530e8b66e3c2a1d9')
    give_up = f"""SELECT release_table_leases_v2('e', '[{{"table_id":"{TABLE}","lease_generation":"{LEASE}"}}]')"""
    fresh()
    first = close(op(10), "SET t.slow = '1.5';")
    in_progress(op(10))
    time.sleep(0.3)
    started = time.monotonic()
    check('a rebuild waits for a close that is still running, and then loads the seats it paid',
          (run(give_up), time.monotonic() - started > 0.7, seats_out(), first.answer()), ('1', True, 1, 'closed'))
    fresh()
    run(give_up)
    check('and a close that arrives after it is refused and moves nobody', (close(op(11)).answer(), moved()), ('42501', (0, '')))
    print(f'PASS: {passed} checks')
finally:
    subprocess.run([str(a) for a in owner + [PG / 'pg_ctl', '-D', base / 'data', '-m', 'immediate', 'stop']], capture_output=True)
    shutil.rmtree(base, ignore_errors=True)
