"""A creator who is refused when closing a private game raises one agent alert, and it clears.

Runs the migration on a throwaway PostgreSQL with production's own alert recorder
(20261225162754), so "one alert" is what the store really holds. The first case is December 31
2026: 12 of the 14 presses, exactly as client_error_events kept them.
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
RECORDER = next(MIGRATIONS.glob('20261225162754_*.sql')).read_text()
MIGRATION = next(MIGRATIONS.glob('*_a_refused_private_close_is_heard.sql')).read_text()


RECORDER_MD5 = '5a4c023d75248552f7cc9d6f8a6f1090'  # production, read 2026-12-31
# The public door hands every payload that names its problem to that recorder; this watch always does.
DOOR = '''CREATE FUNCTION public.fn_record_operational_alert(p_source text, p_event_key text, p_alertname text, p_status text,
  p_severity text, p_payload jsonb) RETURNS bigint LANGUAGE sql AS $$ SELECT smarter_private.fn_record_operational_condition(
  p_source, btrim(p_payload->>'problem_key'), p_alertname, p_status, p_severity, p_payload) $$;'''


def function(name):
    return re.search(r'CREATE OR REPLACE FUNCTION ' + re.escape(name) + r'\(.*?\$function\$;', RECORDER, re.S).group(0)


SCHEMA = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA smarter_private; CREATE SCHEMA cron;
CREATE TABLE cron.job(jobid bigserial, jobname text UNIQUE, schedule text, command text, active boolean DEFAULT true);
CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS
  'INSERT INTO cron.job(jobname, schedule, command) VALUES ($1,$2,$3) ON CONFLICT (jobname) DO UPDATE SET schedule = $2, command = $3 RETURNING jobid';
CREATE TABLE tournaments(id uuid PRIMARY KEY, name text, status text, started_at timestamptz);
CREATE TABLE private_seat_first_matches(tournament_id uuid PRIMARY KEY, club_id uuid, creator_user_id uuid, format text,
  status text DEFAULT 'open', created_at timestamptz);
CREATE TABLE tournament_players(tournament_id uuid, user_id uuid, status text);
CREATE TABLE client_error_events(id bigserial, received_at timestamptz, user_id uuid, code text, message text, source text,
  context jsonb, occurrences int DEFAULT 1);
CREATE TABLE operational_alert_events(id bigserial PRIMARY KEY, source text, event_key text, alertname text, status text,
  severity text, payload jsonb, received_at timestamptz DEFAULT clock_timestamp(), last_received_at timestamptz DEFAULT clock_timestamp(),
  delivery_count bigint DEFAULT 1, investigation_status text, UNIQUE(source, event_key));
CREATE FUNCTION fn_operational_alert_severity_rank(text) RETURNS int LANGUAGE sql IMMUTABLE AS
  $$ SELECT CASE $1 WHEN 'critical' THEN 3 WHEN 'warning' THEN 2 WHEN 'info' THEN 1 ELSE 0 END $$;
CREATE TABLE smarter_private.reliability_alert_classes(id bigserial, priority int, source_pattern text, alertname_pattern text,
  severity_pattern text, incident_class text, default_severity text, escalate_immediately boolean, is_incident boolean, note text);
"""
CREATOR, FRIEND = 'ff71a965-57d3-496c-b3df-ca99ed3074ba', '11111111-1111-4111-8111-111111111111'
GUARD = 'Tournament lifecycle changes must use fn_close_managed_game'
PAGE, CALL = 'TablePage.leave_seat_refund', 'privateSeatFirstMatch.close_refused'
base = Path(tempfile.mkdtemp(prefix='pcr-', dir='/tmp'))
owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')} | {'LC_ALL': 'C'}
passed = 0


def command(args, sql=None):
    r = subprocess.run([str(a) for a in args], input=sql, text=True, capture_output=True, env=env, timeout=120)
    if r.returncode:
        raise SystemExit(r.stderr)
    return r.stdout.strip()


def run(sql):
    return command([PG / 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-h', base, '-p', '55862', '-U', 'postgres', '-d', 'postgres'], sql)


def check(name, got, want):
    global passed
    if got != want:
        raise SystemExit(f'FAIL {name}\n  got  {got}\n  want {want}')
    passed += 1
    print(f'  ok  {name}')


def match(n, fmt, status='REGISTERING', entries=1, started='NULL'):
    tid = f'{n:08d}-0000-4000-8000-000000000000'
    run(f"INSERT INTO tournaments VALUES ('{tid}', '5 Chip Spin NLH', '{status}', {started});"
        f"INSERT INTO private_seat_first_matches VALUES ('{tid}', NULL, '{CREATOR}', '{fmt}', 'open', now() - interval '1 hour');"
        + (f"INSERT INTO tournament_players SELECT '{tid}', '{CREATOR}', 'registered' FROM generate_series(1,{entries});" if entries else ''))
    return tid


def press(tid, message, times=1, source=PAGE, who=CREATOR, refusal=None, reason=None, at="now() - interval '1 minute'"):
    ctx = {'tournamentId': tid} | ({'refusal': refusal, 'reason': reason or message} if refusal else {})
    run(f"INSERT INTO client_error_events(received_at, user_id, code, message, source, context, occurrences) "
        f"VALUES ({at}, '{who}', 'ERROR', '{message}', '{source}', '{json.dumps(ctx)}', {times})")


def watch():
    return json.loads(run('SELECT fn_ca_private_close_refused_watch()'))


def alerts(tid):
    return run(f"SELECT COALESCE(string_agg(concat_ws(' ', status, severity, payload->>'refusals', payload->>'format'), ', ' ORDER BY id), '')"
               f" FROM operational_alert_events WHERE payload->>'tournament_id' = '{tid}'")


try:
    if owner:
        shutil.chown(base, 'postgres')
    command(owner + [PG / 'initdb', '-D', base / 'data', '-A', 'trust', '-U', 'postgres'])
    command(owner + [PG / 'pg_ctl', '-D', base / 'data', '-o', f"-k {base} -p 55862 -c listen_addresses=''", '-l', base / 'log', '-w', 'start'])
    run(SCHEMA)
    run(re.search(r'CREATE TABLE IF NOT EXISTS smarter_private\.operational_alert_conditions.*?\);', RECORDER, re.S).group(0))
    run(function('smarter_private.fn_record_operational_condition'))
    check("production's recorder", run("SELECT md5(pg_get_functiondef(oid)) FROM pg_proc WHERE proname = 'fn_record_operational_condition'"), RECORDER_MD5)
    run(DOOR)
    spin = match(1, 'spin')
    for n, t in ((1, 15), (3, 14), (1, 13), (1, 12), (1, 10), (1, 8), (1, 4), (2, 3)):
        press(spin, GUARD, n, at=f"now() - interval '{t} minutes'")
    press(spin, GUARD, 1, source='TablePage.leave_table_seat_first', at="now() - interval '14 minutes'")
    check('BEFORE: 12 refused presses are stored and nothing is raised', run('SELECT (SELECT sum(occurrences) FROM client_error_events), (SELECT count(*) FROM operational_alert_events)'), '12|0')

    run(MIGRATION)
    run(MIGRATION)
    # tests/a-fix-is-proved-on-the-body-the-migrations-leave.law.test.ts gives a body to play instead: the newest, or the one before the fix.
    if os.environ.get('PLAY_BODY'):
        run(Path(os.environ['PLAY_BODY']).read_text())
    check('it installs twice, with one job and one class', run("SELECT (SELECT count(*) FROM cron.job), (SELECT count(*) FROM smarter_private.reliability_alert_classes)"), '1|1')
    check('grants', run("SELECT string_agg(has_function_privilege(r, 'public.fn_ca_private_close_refused_watch(timestamptz)', 'execute')::text, ',' ORDER BY r)"
                        " FROM unnest(ARRAY['anon','authenticated','service_role']) r"), 'false,false,true')

    watch()
    check('December 31: one warning names the 12 stored refusals', alerts(spin), 'firing warning 12 spin')
    text = run(f"SELECT payload->>'summary' FROM operational_alert_events WHERE payload->>'tournament_id' = '{spin}'")
    check('its words', text, f'The creator of 5 Chip Spin NLH (Private Spin 00000001) was refused 12 times when closing it: {GUARD}. 1 paid entry is still in it.')
    check('it is addressed to the fleet', run("SELECT DISTINCT payload->>'target_task_id' FROM operational_alert_events"), '01a09b86-5ba8-7290-8657-1041f13dd3ca')
    watch(); watch()
    check('more passes add no alert and no delivery', run('SELECT count(*), max(delivery_count) FROM operational_alert_events'), '1|1')
    press(spin, GUARD, 1, at='clock_timestamp()')
    watch()
    check('another press updates the same alert', run('SELECT count(*), max(delivery_count) FROM operational_alert_events'), '1|2')

    hu = match(2, 'heads_up', entries=2)
    press(hu, GUARD, source=CALL, refusal='error')
    press(hu, GUARD)
    watch()
    check('a Private Heads-Up is covered, and one press reported twice counts once', alerts(hu), 'firing warning 1 heads_up')

    answered = match(3, 'spin')
    press(answered, 'close_refused', source=CALL, refusal='answer')
    watch()
    check('one answered refusal is not enough', alerts(answered), '')
    press(answered, 'close_refused', source=CALL, refusal='answer')
    watch()
    check('two are', alerts(answered), 'firing warning 2 spin')

    quiet = match(4, 'heads_up')
    for reason in ('game_already_started', 'not_creator', 'platform_frozen'):
        press(quiet, reason, 5, source=CALL, refusal='answer')
        press(quiet, reason, 5)
    press(quiet, 'PLATFORM_FROZEN: the platform is on a scheduled maintenance break.', 3)
    press(quiet, 'SESSION_REVOKED: this session is signed out - sign in again', 3)
    press(quiet, 'TypeError: Load failed', 3)
    press(quiet, GUARD, 3, who=FRIEND)
    press(quiet, GUARD, 3, source='Toast.error.shown')
    watch()
    check('expected answers, a break, a lost connection and another player raise nothing', alerts(quiet), '')

    silent = {'finished': match(5, 'heads_up', 'COMPLETED'), 'cancelled': match(6, 'spin', 'CANCELLED'),
              'running': match(7, 'heads_up', 'RUNNING', started='now()'), 'empty': match(8, 'spin', entries=0)}
    for tid in silent.values():
        press(tid, GUARD, 4)
    watch()
    check('finished, cancelled, running and empty matches are silent', {k: alerts(v) for k, v in silent.items()}, dict.fromkeys(silent, ''))

    run(f"UPDATE private_seat_first_matches SET status = 'closed' WHERE tournament_id = '{spin}'")
    run(f"UPDATE tournaments SET status = 'CANCELLED' WHERE id = '{hu}'")
    run(f"UPDATE tournament_players SET status = 'refunded' WHERE tournament_id = '{answered}'")
    check('closed by the creator, cancelled with a refund, and refunded: all three clear', watch()['cleared'], 3)
    check('each alert is the same row, resolved', run("SELECT string_agg(status, ',') FROM operational_alert_events"), 'resolved,resolved,resolved')
    check('and stays quiet', [watch()['cleared'], run("SELECT count(*) FROM operational_alert_events WHERE status = 'firing'")], [0, '0'])
    print(f'PASS: {passed} checks')
finally:
    subprocess.run([str(a) for a in owner + [PG / 'pg_ctl', '-D', base / 'data', '-m', 'immediate', 'stop']], capture_output=True)
    shutil.rmtree(base, ignore_errors=True)
