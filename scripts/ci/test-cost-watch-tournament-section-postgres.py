#!/usr/bin/env python3
"""Native proof of the Cost Watch tournament section in a private PostgreSQL cluster.

Loads the production preimages of fn_sp_daily_metrics_snapshot and
fn_sp_daily_digest (2026-12-03 bootstrap dump), applies the two Cost Watch
migrations (20261207170249, 20261207192307) and then
*_the_cost_watch_carries_a_tournament_section.sql verbatim, and proves:
  * each anchored edit lands exactly once and a replay refuses (fail closed);
  * the day's tournament figures equal a hand count over a fixture built by
    hand: hands per bucket (Free Buy, kept paid MTT, retired-series MTT,
    satellite, Spin, SNG), hands with a person, players dealt in (the stored
    count, or the players array where it is null), hands 3+ seats short,
    events started / completed / cancelled, started with no person entered;
  * the nightly job stores them under 'tournaments';
  * the Cost Watch carries ready-to-print tournament rows with the day before
    and the same weekday last week, flags a change for the worse, says "not
    recorded" instead of inventing a number and never divides by zero;
  * a failing tournament read is stored as unavailable and nothing else breaks.

Usage: PG_BIN=/usr/lib/postgresql/17/bin python3 -B scripts/ci/test-cost-watch-tournament-section-postgres.py
(run it as a non-root user; any PostgreSQL 16 or 17 works).
"""
import json
import os
import shlex
import socket
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(os.environ.get('CA_ROOT') or Path(__file__).resolve().parents[2])
MIGRATIONS = ROOT / 'supabase/migrations'
pg_bin = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
if not (pg_bin / 'initdb').exists():
    pg_bin = Path('/usr/lib/postgresql/16/bin')


def run(args, **kwargs):
    try:
        return subprocess.run([str(a) for a in args], check=True, text=True,
                              capture_output=True, timeout=120, **kwargs).stdout
    except subprocess.CalledProcessError as error:
        print(error.stderr, flush=True)
        raise


def one(pattern):
    found = list(MIGRATIONS.glob(pattern))
    assert len(found) == 1, (pattern, found)
    return found[0]


watch_patch = one('20261207170249_the_daily_digest_carries_a_cost_watch.sql')
day_patch = one('20261207192307_the_cost_watch_day_reads_only_what_it_needs.sql')
patch = one('*_the_cost_watch_carries_a_tournament_section.sql')
dump = (ROOT / 'supabase/bootstrap/pokeriq-20261203.sql').read_text()


def preimage(signature, name):
    start = dump.index('CREATE FUNCTION public.' + signature)
    return dump[start:dump.index('\nALTER FUNCTION public.' + name, start)]


with tempfile.TemporaryDirectory(prefix='cost-watch-tournaments-', dir=os.environ.get('TMPDIR')) as scratch:
    scratch = Path(scratch)
    data = scratch / 'pg'
    run([pg_bin / 'initdb', '-D', data, '-A', 'trust', '-U', 'postgres', '--no-locale'])
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    options = shlex.join(['-F', '-h', '127.0.0.1', '-p', str(port), '-c', 'unix_socket_directories=',
                          '-c', 'timezone=UTC'])
    started = False

    def sql(statement, expect_error=None):
        args = [pg_bin / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1',
                '-p', str(port), '-U', 'postgres', '-d', 'postgres']
        if expect_error is None:
            return run(args, input=statement).strip()
        done = subprocess.run([str(a) for a in args], input=statement, text=True, capture_output=True, timeout=120)
        assert done.returncode != 0 and expect_error in done.stderr, (expect_error, done.stderr)
        return done.stderr

    try:
        run([pg_bin / 'pg_ctl', '-D', data, '-l', scratch / 'pg.log', '-o', options, '-w', 'start'])
        started = True
        results = []
        sql('''CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
        CREATE TABLE public.sp_daily_metrics(day date PRIMARY KEY, metrics jsonb, attention jsonb,
          computed_at timestamptz, compute_ms integer);
        CREATE TABLE public.sp_daily_digest_runs(day date PRIMARY KEY, status text, sent_at timestamptz);
        CREATE TABLE public.hand_history(id bigserial PRIMARY KEY, table_id uuid, tournament_id uuid,
          created_at timestamptz, has_human boolean, players jsonb, horse_exploit_dealt_count smallint,
          hand_number integer);
        CREATE TABLE public.tables(id uuid PRIMARY KEY, tournament_id uuid);
        CREATE TABLE public.tournament_schedules(id uuid PRIMARY KEY, active boolean);
        CREATE TABLE public.tournaments(id uuid PRIMARY KEY, start_time timestamptz, status text,
          satellite_target_id uuid, tournament_type text, free_buy boolean, schedule_id uuid,
          table_size integer, started_at timestamptz, ended_at timestamptz);
        CREATE TABLE public.profiles(id uuid PRIMARY KEY, is_horse boolean);
        CREATE TABLE public.tournament_players(tournament_id uuid, user_id uuid, PRIMARY KEY (tournament_id, user_id));
        CREATE FUNCTION public.fn_cash_hourly_table_range(p_at timestamptz DEFAULT clock_timestamp())
          RETURNS TABLE(local_hour integer, target_min integer, table_cap integer) LANGUAGE sql STABLE AS $$
          SELECT h, 1, 4 FROM (SELECT extract(hour FROM p_at AT TIME ZONE 'America/Chicago')::integer h) x $$;
        CREATE FUNCTION public.fn_sp_daily_metrics_compute(p_day date) RETURNS jsonb LANGUAGE sql AS $$
          SELECT jsonb_build_object('play', jsonb_build_object('hands', 0, 'hands_with_human', 0,
            'hands_cash', 0, 'hands_tournament', 0), 'capacity', jsonb_build_object('db_size_gb', 1.0)) $$;
        CREATE FUNCTION public.fn_sp_digest_attention(date, jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
        CREATE FUNCTION public.fn_sp_dispatch_attention(date, jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT $2 $$;''')
        sql(preimage('fn_sp_daily_metrics_snapshot(p_day date DEFAULT NULL::date)', 'fn_sp_daily_metrics_snapshot'))
        sql(preimage('fn_sp_daily_digest(p_day date DEFAULT NULL::date, p_dispatch boolean DEFAULT true)', 'fn_sp_daily_digest'))
        sql(watch_patch.read_text())
        sql(day_patch.read_text())
        results.append('the two Cost Watch migrations production holds install first')

        y = sql("SELECT (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 1")
        ids = {k: f'{n}{n}{n}{n}{n}{n}{n}{n}-0000-4000-8000-000000000000' for k, n in
               zip(['fb', 'kept', 'retired', 'sat', 'spin', 'sng', 'carry', 'cancel', 'sched_on', 'sched_off', 'person', 'horse'],
                   ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c'])}
        at = lambda hhmm: f"('{y} {hhmm}'::timestamp AT TIME ZONE 'America/Chicago')"
        before = f"(('{y}'::date - 1)::timestamp AT TIME ZONE 'America/Chicago' + interval '22 hours')"
        sql(f'''
        INSERT INTO tournament_schedules VALUES ('{ids['sched_on']}', true), ('{ids['sched_off']}', false);
        INSERT INTO profiles VALUES ('{ids['person']}', false), ('{ids['horse']}', true);
        INSERT INTO tournaments(id, start_time, status, satellite_target_id, tournament_type, free_buy, schedule_id, table_size, started_at, ended_at) VALUES
          ('{ids['fb']}',      {at('10:00')}, 'COMPLETED', NULL, 'MTT', true,  '{ids['sched_on']}',  9, {at('10:00')}, {at('14:00')}),
          ('{ids['kept']}',    {at('11:00')}, 'COMPLETED', NULL, 'MTT', false, '{ids['sched_on']}',  9, {at('11:00')}, {at('15:00')}),
          ('{ids['retired']}', {at('12:00')}, 'RUNNING',   NULL, 'MTT', false, '{ids['sched_off']}', 9, {at('12:00')}, NULL),
          ('{ids['sat']}',     {at('13:00')}, 'COMPLETED', gen_random_uuid(), 'MTT', false, '{ids['sched_off']}', 9, {at('13:00')}, {at('13:30')}),
          ('{ids['spin']}',    {at('14:00')}, 'COMPLETED', NULL, 'SPIN', false, NULL, 3, {at('14:00')}, {at('14:20')}),
          ('{ids['sng']}',     {at('15:00')}, 'CANCELLED', gen_random_uuid(), 'SNG', false, NULL, 6, NULL, {at('15:05')}),
          ('{ids['carry']}',   {before},      'COMPLETED', NULL, 'MTT', false, NULL, 9, {before}, {at('01:00')}),
          ('{ids['cancel']}',  {at('16:00')}, 'CANCELLED', NULL, 'MTT', false, '{ids['sched_on']}', 9, NULL, {at('16:01')});
        -- A person entered the Free Buy; only a horse entered the kept MTT; nobody entered the others.
        INSERT INTO tournament_players VALUES ('{ids['fb']}', '{ids['person']}'), ('{ids['fb']}', '{ids['horse']}'),
          ('{ids['kept']}', '{ids['horse']}');
        -- Free Buy: 4 hands of 9 with a person, 6 hands of 5 (4 short) with nobody.
        INSERT INTO hand_history(table_id, tournament_id, created_at, has_human, horse_exploit_dealt_count)
          SELECT gen_random_uuid(), '{ids['fb']}', {at('10:01')} + n * interval '1 minute', n <= 4, CASE WHEN n <= 4 THEN 9 ELSE 5 END
            FROM generate_series(1, 10) n;
        -- Kept MTT: 3 hands of 8 (1 short); 1 hand whose stored count is missing and whose players array holds 6 (3 short).
        INSERT INTO hand_history(table_id, tournament_id, created_at, has_human, horse_exploit_dealt_count)
          SELECT gen_random_uuid(), '{ids['kept']}', {at('11:01')} + n * interval '1 minute', false, 8 FROM generate_series(1, 3) n;
        INSERT INTO hand_history(table_id, tournament_id, created_at, has_human, horse_exploit_dealt_count, players)
          VALUES (gen_random_uuid(), '{ids['kept']}', {at('11:30')}, false, NULL, '[{{}},{{}},{{}},{{}},{{}},{{}}]');
        INSERT INTO hand_history(table_id, tournament_id, created_at, has_human, horse_exploit_dealt_count)
          SELECT gen_random_uuid(), '{ids['retired']}', {at('12:01')} + n * interval '1 minute', false, 9 FROM generate_series(1, 3) n;
        INSERT INTO hand_history(table_id, tournament_id, created_at, has_human, horse_exploit_dealt_count)
          SELECT gen_random_uuid(), '{ids['sat']}', {at('13:01')} + n * interval '1 minute', false, 6 FROM generate_series(1, 2) n;
        INSERT INTO hand_history(table_id, tournament_id, created_at, has_human, horse_exploit_dealt_count)
          SELECT gen_random_uuid(), '{ids['spin']}', {at('14:01')} + n * interval '1 minute', false, 3 FROM generate_series(1, 5) n;
        -- An event that started the day before: 2 hands today count (kept bucket), its start does not.
        INSERT INTO hand_history(table_id, tournament_id, created_at, has_human, horse_exploit_dealt_count)
          SELECT gen_random_uuid(), '{ids['carry']}', {at('00:10')} + n * interval '1 minute', true, 9 FROM generate_series(1, 2) n;
        -- Its hands the day before are not today's.
        INSERT INTO hand_history(table_id, tournament_id, created_at, has_human, horse_exploit_dealt_count)
          VALUES (gen_random_uuid(), '{ids['carry']}', {before} + interval '5 minutes', true, 9);
        -- A cash hand is not a tournament hand.
        INSERT INTO hand_history(table_id, tournament_id, created_at, has_human, horse_exploit_dealt_count)
          VALUES (gen_random_uuid(), NULL, {at('09:00')}, true, 6);''')

        sql(patch.read_text())
        results.append('the migration installs once with both anchors matching, and its own probe passes')
        sql(patch.read_text(), expect_error='TOURNAMENT_WATCH_SNAPSHOT_ALREADY')
        assert sql("SELECT count(*) FROM regexp_matches(pg_get_functiondef('public.fn_sp_daily_metrics_snapshot(date)'::regprocedure), 'fn_sp_digest_tournament_snapshot', 'g')") == '1'
        assert sql("SELECT count(*) FROM regexp_matches(pg_get_functiondef('public.fn_sp_digest_cost_watch(date)'::regprocedure), 'fn_sp_digest_tournament_watch', 'g')") == '1'
        assert sql("SELECT count(*) FROM regexp_matches(pg_get_functiondef('public.fn_sp_daily_metrics_snapshot(date)'::regprocedure), 'fn_sp_digest_cost_snapshot', 'g')") == '1'
        results.append('a replay refuses and each anchored line exists exactly once')
        for fn in ['fn_sp_digest_tournament_day(date)', 'fn_sp_digest_tournament_snapshot(date)',
                   'fn_sp_digest_tournament_watch(date)', 'fn_sp_digest_pct_change(numeric,numeric)']:
            assert sql(f"SELECT has_function_privilege('anon','public.{fn}','execute')::text||has_function_privilege('authenticated','public.{fn}','execute')::text||has_function_privilege('service_role','public.{fn}','execute')::text") == 'falsefalsetrue', fn
        results.append('only the service role may call the new functions')

        day = json.loads(sql(f"SELECT public.fn_sp_digest_tournament_day('{y}')"))
        b = day['buckets']
        assert list(b) == ['sng', 'spin', 'free_buy', 'kept_mtt', 'satellite', 'retired_series'] or set(b) == {
            'free_buy', 'kept_mtt', 'retired_series', 'satellite', 'spin', 'sng'}, b
        assert b['free_buy'] == {'hands': 10, 'hands_person': 4, 'dealt_in': 66, 'short3': 6, 'started': 1,
                                 'completed': 1, 'cancelled': 0, 'no_person_entered': 0}, b['free_buy']
        # kept: own 4 hands (3x8 + 1x6 from players) + carry 2 hands (2x9, person); cancel event counted cancelled.
        assert b['kept_mtt'] == {'hands': 6, 'hands_person': 2, 'dealt_in': 48, 'short3': 1, 'started': 1,
                                 'completed': 2, 'cancelled': 1, 'no_person_entered': 1}, b['kept_mtt']
        assert b['retired_series'] == {'hands': 3, 'hands_person': 0, 'dealt_in': 27, 'short3': 0, 'started': 1,
                                       'completed': 0, 'cancelled': 0, 'no_person_entered': 1}, b['retired_series']
        assert b['satellite'] == {'hands': 2, 'hands_person': 0, 'dealt_in': 12, 'short3': 2, 'started': 1,
                                  'completed': 1, 'cancelled': 0, 'no_person_entered': 1}, b['satellite']
        assert b['spin'] == {'hands': 5, 'hands_person': 0, 'dealt_in': 15, 'short3': 0, 'started': 1,
                             'completed': 1, 'cancelled': 0, 'no_person_entered': 1}, b['spin']
        assert b['sng'] == {'hands': 0, 'hands_person': 0, 'dealt_in': 0, 'short3': 0, 'started': 0,
                            'completed': 0, 'cancelled': 1, 'no_person_entered': 0}, b['sng']
        assert day['hands'] == 26 and day['hands_person'] == 6 and day['no_person_entered'] == 4, day
        results.append('every bucket figure equals the hand count of the fixture (SNG and Spin by type first, then Free Buy, satellite, retired schedule, kept)')

        sql(f"SELECT public.fn_sp_daily_metrics_snapshot('{y}');")
        row = json.loads(sql(f"SELECT metrics FROM sp_daily_metrics WHERE day='{y}'"))
        assert row['tournaments'] == day and 'cost' in row, row
        results.append('the nightly job stores the tournament figures beside the cost figures')

        watch = json.loads(sql(f"SELECT public.fn_sp_digest_cost_watch('{y}')"))
        labels = [r['label'] for r in watch['rows']]
        assert labels[-9:] == ['Largest Change For The Worse', 'Tournament Hands With A Person At The Table',
                               'Tournaments: Free Buy', 'Tournaments: Kept Paid MTT', 'Tournaments: Retired Series MTT',
                               'Tournaments: Satellite', 'Tournaments: Spin', 'Tournaments: Sit And Go',
                               'Tournaments Started With No Person Entered'], labels
        rows = {r['label']: r for r in watch['rows']}
        assert rows['Tournament Hands With A Person At The Table']['value'] == '23.1%', rows
        assert rows['Tournament Hands With A Person At The Table']['note'] == (
            '6 of 26 tournament hands; 20 with no person; day before not recorded; same day last week not recorded')
        fb = rows['Tournaments: Free Buy']
        assert fb['value'] == '10 Hands' and fb['worse'] is False, fb
        assert fb['note'] == ('a person at the table in 40.0%; 6.6 dealt in per hand; 3+ seats short in 60.0%; '
                              'events started 1, completed 1, cancelled 0, with no person entered 0; '
                              'day before not recorded; same day last week not recorded'), fb['note']
        sng = rows['Tournaments: Sit And Go']
        assert sng['value'] == '0 Hands' and sng['note'].startswith('events started 0, completed 0, cancelled 1'), sng
        none = rows['Tournaments Started With No Person Entered']
        assert none['value'] == '4' and none['note'].startswith('Kept Paid MTT 1, Retired Series MTT 1, Satellite 1, Spin 1;'), none
        results.append('the Cost Watch prints a tournament row per bucket after its own rows, with nothing invented for missing days')

        # Comparison days: the day before had fewer no-person Free Buy hands and fuller tables;
        # the same weekday last week equals the day.
        prev = json.loads(json.dumps(day))
        prev['buckets']['free_buy'].update({'hands': 8, 'hands_person': 4, 'dealt_in': 72, 'short3': 0})
        prev['hands'], prev['hands_person'], prev['no_person_entered'] = 24, 12, 2
        sql(f"""INSERT INTO sp_daily_metrics(day, metrics) VALUES
          ('{y}'::date - 1, jsonb_build_object('tournaments', '{json.dumps(prev)}'::jsonb)),
          ('{y}'::date - 7, jsonb_build_object('tournaments', '{json.dumps(day)}'::jsonb));""")
        rows = {r['label']: r for r in json.loads(sql(f"SELECT public.fn_sp_digest_tournament_watch('{y}')"))}
        share = rows['Tournament Hands With A Person At The Table']
        assert share['note'] == ('6 of 26 tournament hands; 20 with no person; day before 50.0% of 24; '
                                 'same day last week 23.1% of 26') and share['worse'] is True, share
        fb = rows['Tournaments: Free Buy']
        assert fb['note'].endswith('day before 8 hands (up 25%), 9.0 dealt in, 3+ short 0.0%; '
                                   'same day last week 10 hands (no change), 6.6 dealt in, 3+ short 60.0%'), fb['note']
        assert fb['worse'] is True, fb
        assert rows['Tournaments: Spin']['worse'] is False and rows['Tournaments: Spin']['note'].endswith(
            'day before 5 hands (no change), 3.0 dealt in, 3+ short 0.0%; same day last week 5 hands (no change), 3.0 dealt in, 3+ short 0.0%')
        assert rows['Tournaments: Sit And Go']['note'].endswith('day before 0 hands (no change); same day last week 0 hands (no change)')
        none = rows['Tournaments Started With No Person Entered']
        assert none['note'].endswith('day before 2 (up 100%); same day last week 4 (no change)') and none['worse'] is True, none
        results.append('each row compares with the day before and the same weekday last week and flags only a change for the worse')

        sql(f"UPDATE sp_daily_metrics SET metrics = jsonb_build_object('tournaments', '{json.dumps(day)}'::jsonb) WHERE day = '{y}'::date - 1;")
        assert not any(r['worse'] for r in json.loads(sql(f"SELECT public.fn_sp_digest_tournament_watch('{y}')")))
        results.append('a day equal to both comparison days flags nothing')

        empty = json.loads(sql(f"SELECT public.fn_sp_digest_tournament_day('{y}'::date - 30)"))
        assert empty['hands'] == 0 and all(v['hands'] == 0 for v in empty['buckets'].values()), empty
        sql(f"INSERT INTO sp_daily_metrics(day, metrics) VALUES ('{y}'::date - 30, jsonb_build_object('tournaments', '{json.dumps(empty)}'::jsonb));")
        rows = {r['label']: r for r in json.loads(sql(f"SELECT public.fn_sp_digest_tournament_watch('{y}'::date - 30)"))}
        assert rows['Tournament Hands With A Person At The Table']['value'] == 'No Hands', rows
        assert rows['Tournaments: Free Buy']['value'] == '0 Hands', rows
        sql(f"INSERT INTO sp_daily_metrics(day, metrics) VALUES ('{y}'::date - 20, '{{}}'::jsonb);")
        bare = json.loads(sql(f"SELECT public.fn_sp_digest_tournament_watch('{y}'::date - 20)"))
        assert bare == [{'label': 'Tournament Figures', 'value': 'Not Recorded Yet',
                         'note': 'stored by the nightly snapshot from the first night after it was added', 'worse': False}], bare
        results.append('a day with no hands or no stored figures says so; nothing divides by zero')

        sql('ALTER TABLE public.tournament_schedules RENAME TO tournament_schedules_gone;')
        broken = json.loads(sql(f"SELECT public.fn_sp_digest_tournament_snapshot('{y}')"))
        assert 'unavailable' in broken and 'tournament_schedules' in broken['unavailable'], broken
        sql(f"SELECT public.fn_sp_daily_metrics_snapshot('{y}');")
        row = json.loads(sql(f"SELECT metrics FROM sp_daily_metrics WHERE day='{y}'"))
        assert 'unavailable' in row['tournaments'] and 'cost' in row and 'play' in row, row
        rows = json.loads(sql(f"SELECT public.fn_sp_digest_tournament_watch('{y}')"))
        assert len(rows) == 1 and rows[0]['value'] == 'Unavailable' and rows[0]['worse'] is True, rows
        watch = json.loads(sql(f"SELECT public.fn_sp_digest_cost_watch('{y}')"))
        assert watch['rows'][-1]['label'] == 'Tournament Figures' and watch['rows'][0]['label'] == 'Total Hands', watch
        results.append('a failing tournament read is stored as unavailable; the nightly row and the rest of the Cost Watch are unaffected')

        print(json.dumps({'status': 'passed', 'checks': results, 'check_count': len(results),
                          'postgres': run([pg_bin / 'postgres', '--version']).strip()}))
    finally:
        if started:
            run([pg_bin / 'pg_ctl', '-D', data, '-m', 'immediate', '-w', 'stop'])
