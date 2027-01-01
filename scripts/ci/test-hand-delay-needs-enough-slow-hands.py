"""A hand delay pages only when enough hands were slow, and no real incident goes quiet.

Loads production's own fn_ca_hand_gap_watch (matched by md5) on a throwaway PostgreSQL and replays
the 35 delay incidents its history held from December 1 to 31, 2026: the first breach of each, the
first with enough slow hands, and every breach without enough. On the old body every one of them is
critical, the 6:19 AM page of December 31 included. After the migration 32 incidents are critical
from their first breach and the page is a warning. Then one badly stalled hand, the change from
warning to critical, and the clear.
"""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
MIGRATIONS = ROOT / 'supabase/migrations'
LIVE = 'fcf6386896a96d0ad8d03f56d6812ac0'
SIG = 'public.fn_ca_hand_gap_watch(timestamp with time zone)'
source = next(MIGRATIONS.glob('20261221125000_*.sql')).read_text()
BODY = re.search(r'CREATE OR REPLACE FUNCTION public\.fn_ca_hand_gap_watch\(.*?AS \$f\$(.*?)\$f\$;', source, re.S)
MIGRATION = next(MIGRATIONS.glob('*_a_hand_delay_pages_on_enough_slow_hands.sql')).read_text()
REPLAY = [line.split() for line in (ROOT / 'scripts/ci/fixtures/hand-delay-replay-202612.txt').read_text().splitlines()
          if line and not line.startswith('#')]
QUIET = {'16', '32', '35'}  # incidents that stay warnings: 3 slow of 55, 3 of 20, 7 of 116

SCHEMA = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE ca_hand_gap_watch_history(window_end timestamptz, window_minutes int, kind text, shape text, graded boolean,
  hands int, gap_p50_ms int, owed_p50_ms int, unintended_p50_ms int, unintended_p95_ms int, unintended_p99_ms int,
  over_budget int, budget_ms int, recorded_at timestamptz DEFAULT now(), after_bust int, after_bust_over_budget int,
  after_bust_unintended_p95_ms int, after_seat_move int, after_seat_move_over_budget int,
  after_seat_move_unintended_p95_ms int, after_bust_and_seat_move_over_budget int, neither_unintended_p95_ms int,
  PRIMARY KEY(window_end, kind, shape));
CREATE TABLE financial_alerts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), severity text, source text, message text,
  context jsonb, resolved boolean DEFAULT false, resolved_at timestamptz, resolution text, created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE hand_history(id uuid, table_id uuid, tournament_id uuid, created_at timestamptz, cadence jsonb, engine_build text);
CREATE TABLE tables(id uuid, name text, tournament_id uuid);
CREATE TABLE tournaments(id uuid, name text);
CREATE TABLE operational_alert_events(source text, alertname text, status text, payload jsonb, last_received_at timestamptz);
-- The grade is proved by test-hand-gap-watch.py; here the history is given, and `graded` holds one window.
CREATE TABLE graded(kind text, shape text, hands int, p95 int, p99 int, slow int, slowest int);
CREATE FUNCTION fn_ca_hand_gap_unintended_delay(timestamptz, int) RETURNS TABLE(kind text, shape text, graded boolean,
  hands int, gap_p50_ms int, owed_p50_ms int, unintended_p50_ms int, unintended_p95_ms int, unintended_p99_ms int,
  over_budget int, budget_ms int, after_bust int, after_bust_over_budget int, after_bust_unintended_p95_ms int,
  after_seat_move int, after_seat_move_over_budget int, after_seat_move_unintended_p95_ms int,
  after_bust_and_seat_move_over_budget int, neither_unintended_p95_ms int, unintended_max_ms int, worst_hands jsonb)
  LANGUAGE sql AS 'SELECT kind, shape, true, hands, 0, 0, 0, p95, p99, slow, 250, 0,0,0,0,0,0,0,0, slowest, NULL::jsonb FROM graded';
"""

base = Path(tempfile.mkdtemp(prefix='hgv-', dir='/tmp'))
owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')} | {'LC_ALL': 'C'}
checks = 0


def command(args, sql=None):
    r = subprocess.run([str(a) for a in args], input=sql, text=True, capture_output=True, env=env, timeout=120)
    if r.returncode:
        raise SystemExit(r.stderr)
    return r.stdout.strip()


def run(sql):
    return command([PG / 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-h', base, '-p', '55861', '-U', 'postgres', '-d', 'postgres'], sql)


def check(name, got, want):
    global checks
    if got != want:
        raise SystemExit(f'FAIL {name}\n  got  {got}\n  want {want}')
    checks += 1


def windows(end, kind, shape, hands, slow, p95, slowest=('NULL',) * 3, budget=250):
    """Three 5-minute windows ending at `end`, oldest first."""
    rows = [f"(timestamptz '{end}' - interval '{10 - 5 * i} minutes', 5, '{kind}', '{shape}', true, {h}, {o}, {p}, {m}, {budget})"
            for i, (h, o, p, m) in enumerate(zip(hands, slow, p95, slowest))]
    run('INSERT INTO ca_hand_gap_watch_history(window_end, window_minutes, kind, shape, graded, hands, over_budget,'
        ' unintended_p95_ms, unintended_p99_ms, budget_ms) VALUES ' + ','.join(rows))


def watch(at):
    return json.loads(run(f"SELECT fn_ca_hand_gap_watch(timestamptz '{at}' + interval '4 minutes')"))


def alerts():
    return run("SELECT COALESCE(string_agg(severity || ':' || CASE WHEN resolved THEN 'closed' ELSE 'open' END, ' '"
               " ORDER BY created_at), '') FROM financial_alerts")


def replay():
    out = []
    for incident, when, kind, shape, hands, slow, p95, slowest, verdict in REPLAY:
        run('TRUNCATE ca_hand_gap_watch_history, financial_alerts')
        end = f'2026-{when}:00+00'
        windows(end, {'c': 'cash', 't': 'tournament'}[kind], shape, *[list(map(int, v.split(','))) for v in (hands, slow, p95, slowest) if v != '-'])
        check(f'{when} {shape}: one alert opens', watch(end)['opened'], 1)
        out.append((incident, when, kind, shape, slow, hands, run('SELECT severity FROM financial_alerts'), verdict))
    return out


try:
    if owner:
        shutil.chown(base, 'postgres')
    command(owner + [PG / 'initdb', '-D', base / 'data', '-A', 'trust', '-U', 'postgres'])
    command(owner + [PG / 'pg_ctl', '-D', base / 'data', '-o', f"-k {base} -p 55861 -c listen_addresses=''", '-l', base / 'log', '-w', 'start'])
    run(SCHEMA)
    run(BODY.group(0).replace('$f$', '$function$'))
    check("production's body", run(f"SELECT md5(pg_get_functiondef('{SIG}'::regprocedure))"), LIVE)

    before = replay()
    check('the fixture holds all 35 incidents', {r[0] for r in before}, {str(i) for i in range(1, 36)})
    check('OLD: every breach is critical, the 6:19 AM page included', {r[6] for r in before}, {'critical'})
    print(f'old body: {len(before)} breaches replayed, {len(before)} critical')

    run('TRUNCATE ca_hand_gap_watch_history, financial_alerts')
    run(MIGRATION)
    check('the probe leaves nothing', run('SELECT (SELECT count(*) FROM financial_alerts) + (SELECT count(*) FROM ca_hand_gap_watch_history)'), '0')
    check('grants', run(f"SELECT has_function_privilege('service_role','{SIG}','execute'), has_function_privilege('authenticated','{SIG}','execute'),"
                        f" has_function_privilege('anon','{SIG}','execute')"), 't|f|f')

    # tests/a-fix-is-proved-on-the-body-the-migrations-leave.law.test.ts gives a body to play instead: the newest, or the one before the fix.
    if os.environ.get('PLAY_BODY'):
        run(Path(os.environ['PLAY_BODY']).read_text())
    after = replay()
    for r in after:
        print(f"  incident {r[0]:>2}  {r[1]}Z  {r[2]} {r[3]:<22} slow {r[4]:<11} of {r[5]:<11} -> {r[6]}")
        check(f'{r[1]} {r[3]}', r[6], {'C': 'critical', 'W': 'warning'}[r[7]])
    loud = {r[0] for r in after if r[6] == 'critical'}
    check('NEW: every incident with a proven delay is still critical', {str(i) for i in range(1, 36)} - loud, QUIET)
    print(f'new body: {len(loud)} of 35 incidents critical; warnings only: {sorted(QUIET, key=int)}')

    first = {}
    for r in after:
        first.setdefault(r[0], set()).add((r[1], r[6]))
    late = {i for i, seen in first.items() if i not in QUIET and (min(w for w, _ in seen), 'critical') not in seen}
    check('no page comes later than it did', late, set())

    # One badly stalled hand is never a warning, in whichever of the three windows it was.
    small = ([37, 40, 39], [2, 3, 2], [503, 2529, 254])
    for i in range(3):
        for column, ms, want in (('unintended_max_ms', 7999, 'warning'), ('unintended_max_ms', 8000, 'critical'), ('unintended_p99_ms', 8000, 'critical')):
            run('TRUNCATE ca_hand_gap_watch_history, financial_alerts')
            windows('2026-12-31 12:15+00', 'cash', 'fold', *small)
            run(f"UPDATE ca_hand_gap_watch_history SET {column} = {ms} WHERE window_end = timestamptz '2026-12-31 12:15+00' - interval '{10 - 5 * i} minutes'")
            watch('2026-12-31 12:15+00')
            check(f'{ms} ms in window {i + 1} ({column})', run("SELECT severity || ' ' || (context->>'slowest_hand_ms_15m') FROM financial_alerts"), f'{want} {ms}')
    run('TRUNCATE ca_hand_gap_watch_history, financial_alerts')
    run("INSERT INTO graded VALUES ('tournament', 'fold', 600, 260, 900, 31, 42000)")
    watch('2026-12-31 12:15+00')
    check('a big shape hides one stalled hand from its p99, so its slowest hand is kept',
          run('SELECT unintended_p99_ms, unintended_max_ms FROM ca_hand_gap_watch_history'), '900|42000')
    run('TRUNCATE graded')

    # One open alert at a time, from warning to critical to clear.
    run('TRUNCATE ca_hand_gap_watch_history, financial_alerts')
    T = '2026-12-31 12:15+00'
    windows(T, 'cash', 'fold', [37, 40, 39], [2, 3, 2], [503, 2529, 254])
    watch(T)
    check('the 6:19 AM page is a warning', alerts(), 'warning:open')
    check('it carries what a reader needs', run("SELECT concat_ws(' ', context->>'slow_hands_15m', context->>'hands_15m',"
          " context->>'slow_hands_needed', context->>'budget_ms') FROM financial_alerts"), '7 116 9 250')
    watch(T)
    check('a second pass opens nothing', alerts(), 'warning:open')
    run("UPDATE ca_hand_gap_watch_history SET unintended_max_ms = 3171")
    watch(T)
    check('a slowest hand of 3.2 s changes nothing', alerts(), 'warning:open')
    row = "INSERT INTO ca_hand_gap_watch_history(window_end, window_minutes, kind, shape, graded, hands, over_budget, unintended_p95_ms, budget_ms) VALUES ('%s', 5, 'cash', 'fold', true, %d, %d, %d, 250)"
    run(row % ('2026-12-31 12:20+00', 40, 9, 2600))
    watch('2026-12-31 12:20+00')
    check('a delay that grows closes the warning and opens one critical', alerts(), 'warning:closed critical:open')
    run(row % ('2026-12-31 12:25+00', 40, 3, 2600))
    run(row % ('2026-12-31 12:30+00', 40, 3, 300))
    watch('2026-12-31 12:25+00')
    watch('2026-12-31 12:30+00')
    check('a critical alert is not lowered or doubled', alerts(), 'warning:closed critical:open')
    run(row % ('2026-12-31 12:35+00', 40, 0, 8))
    watch('2026-12-31 12:35+00')
    check('it clears when the p95 is back within 250 ms', alerts(), 'warning:closed critical:closed')
    print(f'PASS: {checks} checks')
finally:
    subprocess.run([str(a) for a in owner + [PG / 'pg_ctl', '-D', base / 'data', '-m', 'immediate', 'stop']], capture_output=True)
    shutil.rmtree(base, ignore_errors=True)
