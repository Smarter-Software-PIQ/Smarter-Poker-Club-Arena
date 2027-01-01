#!/usr/bin/env python3
"""THREE MONITORS STOP COUNTING WHAT IS NOT A FAULT (20261223001325), proved on a disposable PostgreSQL.

Installs the three functions exactly as production held them on 2026-12-22 (their md5 must
equal the preimages the candidate pins) over a minimal stand-in schema, shows each false
alarm on the old text, runs the candidate migration file itself, and proves for each one
that the false alarm is gone and that every real fault still counts:
  outbox    a money escalation held for the daily summary is not stuck; one that failed an
            attempt, that today's summary left behind, or that no summary took is.
  lateness  an event nobody entered is not late until its own 30 minute cancel is overdue;
            one entrant, or a player counter above zero, is late from the same bar as before.
  lightning a scheduled break and its two minute drain are not a person's wait; a wait
            outside a break, and a stop longer than 12 minutes, still are.
No production connection is made.
"""
import os, pathlib, re, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
CANDIDATE = ROOT / 'supabase/migrations/20261223001325_three_monitors_stop_counting_what_is_not_a_fault.sql'
DISCONNECT = ROOT / 'supabase/migrations/20261224222043_a_persons_own_disconnect_is_not_a_lightning_wait.sql'
FIX = ROOT / 'scripts/ci/fixtures/three-monitors'

if os.environ.get('PG_BIN'):
    PG = P(os.environ['PG_BIN'])
else:
    homes = [P('/usr/lib/postgresql/17/bin'), P('/opt/homebrew/opt/postgresql@17/bin'),
             *sorted(P('/usr/lib/postgresql').glob('*/bin'), reverse=True)]
    PG = next((p for p in homes if (p / 'initdb').is_file()), None)
    if PG is None:
        raise SystemExit('PostgreSQL server binaries unavailable; provide PG_BIN')

# A short path: a Unix socket path must stay under 107 bytes.
w = P(tempfile.mkdtemp(prefix='tm-', dir='/tmp'))
env = {'PATH': f'{PG}:/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = 0

SCHEMA = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA smarter_private;
CREATE TABLE smarter_private.reliability_heartbeat (tick_at timestamptz);
CREATE TABLE smarter_private.reliability_settings (mutation_paused boolean, notify_mode text);
CREATE TABLE smarter_private.reliability_intake_rejections (at timestamptz);
CREATE TABLE smarter_private.reliability_notifications (
  id bigint PRIMARY KEY, kind text NOT NULL DEFAULT 'escalation', state text NOT NULL,
  attempts integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE smarter_private.reliability_owner_money_summaries (
  summary_date date PRIMARY KEY, created_at timestamptz NOT NULL);
INSERT INTO smarter_private.reliability_heartbeat VALUES (now());
INSERT INTO smarter_private.reliability_settings VALUES (false, 'messenger');

CREATE TABLE public.tournaments (id uuid PRIMARY KEY, start_time timestamptz, status text,
  format_contract text DEFAULT 'mtt-v2', current_players integer DEFAULT 0);
CREATE TABLE public.tournament_players (tournament_id uuid, status text);
CREATE TABLE public.hand_history (id uuid, tournament_id uuid, created_at timestamptz, started_at timestamptz,
  pot_size numeric, rake_amount numeric);
CREATE TABLE public.engine_maintenance_break_log (break_started_at timestamptz, break_ended_at timestamptz);
CREATE TABLE public.engine_maintenance_break (announced_at timestamptz, break_started_at timestamptz, break_ends_at timestamptz);
CREATE TABLE public.engine_maintenance_thaws (contract_version integer, shifted jsonb,
  freeze_started_at timestamptz, release_target_at timestamptz);
CREATE FUNCTION public.fn_ca_tournament_demand_start(uuid, timestamptz) RETURNS timestamptz
  LANGUAGE sql STABLE AS 'SELECT $2';

CREATE TABLE public.cash_lightning_prime_time (game_id uuid, label text, enabled boolean);
CREATE TABLE public.cash_lightning_experience_state (game_id uuid PRIMARY KEY, read_to timestamptz, ran_at timestamptz);
CREATE TABLE public.cash_lightning_game_minute (game_id uuid, minute timestamptz, hands integer, seats_dealt integer,
  wagered numeric, rake numeric, person_hands integer, person_rake numeric, updated_at timestamptz, PRIMARY KEY (game_id, minute));
CREATE TABLE public.cash_lightning_person_hand (hand_id uuid, player_id uuid, game_id uuid, formed_at timestamptz,
  waited_ms integer, PRIMARY KEY (hand_id, player_id));
CREATE TABLE public.cash_lightning_person_session (session_id uuid PRIMARY KEY, game_id uuid, player_id uuid,
  entered_at timestamptz, exited_at timestamptz, exit_reason text, hands integer, first_hand_at timestamptz, updated_at timestamptz);
CREATE TABLE public.lightning_hand (hand_id uuid, cluster_id uuid, formed_at timestamptz, player_count integer,
  hand_history_id uuid, voided_at timestamptz);
CREATE TABLE public.cash_cluster_events (game_id uuid, kind text, payload jsonb, at timestamptz);
CREATE TABLE public.lightning_hand_player (hand_id uuid, player_id uuid, waited_ms integer);
CREATE TABLE public.lightning_pool_session (id uuid, cluster_id uuid, player_id uuid, entered_at timestamptz,
  exited_at timestamptz, exit_reason text, hands integer);
CREATE TABLE public.profiles (id uuid, is_horse boolean);
CREATE FUNCTION public.fn_lightning_prime_time_state(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"in_window":true}'::jsonb $$;
CREATE TABLE public.raised (key text, message text);
CREATE FUNCTION public.fn_lightning_alert_raise(text, uuid, text, text, text, jsonb) RETURNS void
  LANGUAGE sql AS 'INSERT INTO public.raised VALUES ($3, $5)';
CREATE FUNCTION public.fn_cash_lightning_person_alert_close(text) RETURNS void
  LANGUAGE sql AS 'DELETE FROM public.raised WHERE key = $1';
"""


def psql(*args, text=None):
    return subprocess.run([str(PG / 'psql'), '-h', str(w), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-t', '-A',
                           '-v', 'ON_ERROR_STOP=1', *args], input=text, capture_output=True, text=True, env=env)


def install(migration):
    """The migration file itself, with room to run. Its own limit of a few seconds guards production's live tables;
    nobody waits on this database, and on 2026-12-30 a stalled machine ran it out and failed a publication."""
    text, limits = re.subn(r"(SET LOCAL statement_timeout\s*=\s*)'\d+s'", r"\1'60s'", migration.read_text())
    assert limits == 1, f'{migration.name} states {limits} statement limits, wanted one'
    return psql('-f', '-', text=text)


def sql(text):
    r = psql('-c', text)
    assert r.returncode == 0, f'{text}\n{r.stderr}'
    return r.stdout.strip()


def eq(name, got, want):
    global passed
    assert str(got) == str(want), f'{name}: got {got!r}, wanted {want!r}'
    passed += 1
    print(f'ok - {name}')


def queued(rows, summary=None):
    """Counted rows for notifications (age, attempts) and an optional summary age, all in minutes."""
    out = ["BEGIN", "DELETE FROM smarter_private.reliability_notifications",
           "DELETE FROM smarter_private.reliability_owner_money_summaries"]
    for i, (age, attempts) in enumerate(rows):
        out.append(f"INSERT INTO smarter_private.reliability_notifications (id, state, attempts, created_at) "
                   f"VALUES ({i}, 'queued', {attempts}, now() - interval '{age} minutes')")
    if summary is not None:
        out.append("INSERT INTO smarter_private.reliability_owner_money_summaries VALUES "
                   f"((clock_timestamp() AT TIME ZONE 'America/Chicago')::date, now() - interval '{summary} minutes')")
    out += ["SELECT notifications_queued FROM public.fn_reliability_controller_health()", "ROLLBACK"]
    return sql('; '.join(out))


def late(minutes_past, status='REGISTERING', entrants=0, counter=0):
    return sql(f"""BEGIN;
      INSERT INTO tournaments VALUES ('00000000-0000-4000-8000-000000000001', now() - interval '{minutes_past} minutes', '{status}', 'mtt-v2', {counter});
      INSERT INTO tournament_players SELECT '00000000-0000-4000-8000-000000000001', 'registered' FROM generate_series(1, {entrants});
      SELECT late_waiting FROM fn_tournament_launch_lateness_metrics(120, 120, 15, 2); ROLLBACK""")


G, A, B = ("'00000000-0000-4000-8000-0000000000%s'" % s for s in ('aa', 'bb', 'cc'))


def lightning(waits=(), entered=None, brk=None, live=None, away=(), who=None):
    """Raised alert text. waits: (ended minutes ago, seconds waited). brk and live: (began, ended) minutes ago.
    away: (dropped, back or None) minutes ago, for player who (A by default)."""
    q = ["BEGIN", f"INSERT INTO cash_lightning_prime_time VALUES ({G}, 'NLH', true)"]
    for i, (ago, secs) in enumerate(waits):
        q.append(f"INSERT INTO cash_lightning_person_hand VALUES (gen_random_uuid(), {A}, {G}, now() - interval '{ago} minutes', {secs * 1000})")
    if entered is not None:
        q.append(f"INSERT INTO cash_lightning_person_session VALUES (gen_random_uuid(), {G}, {B}, now() - interval '{entered} minutes', NULL, NULL, 0, NULL, now())")
    if brk:
        q.append(f"INSERT INTO engine_maintenance_break_log VALUES (now() - interval '{brk[0]} minutes', now() - interval '{brk[1]} minutes')")
    if live:
        q.append(f"INSERT INTO engine_maintenance_break VALUES (now() - interval '{live[0] + 2} minutes', now() - interval '{live[0]} minutes', now() - interval '{live[1]} minutes')")
    for gone, back in away:
        for kind, ago in (('player_disconnected', gone), ('player_reconnected', back)):
            if ago is not None:
                q.append(f"INSERT INTO cash_cluster_events SELECT {G}, '{kind}', jsonb_build_object('at', now() - interval '{ago} minutes', "
                         f"'players', jsonb_build_array(jsonb_build_object('player_id', {who or A}::uuid))), now() - interval '{ago} minutes'")
    q += ["DO $$ BEGIN PERFORM fn_cash_lightning_experience_rollup(15); END $$",
          "SELECT coalesce(string_agg(message, '|'), 'quiet') FROM raised", "ROLLBACK"]
    return sql('; '.join(q))


try:
    subprocess.run([str(PG / 'initdb'), '-D', str(w / 'd'), '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'],
                   check=True, capture_output=True, env=env)
    subprocess.run([str(PG / 'pg_ctl'), '-D', str(w / 'd'), '-o', f"-k {w} -c listen_addresses='' -c fsync=off -c synchronous_commit=off -c full_page_writes=off", '-l', str(w / 'log'), '-w', 'start'],
                   check=True, capture_output=True, env=env)
    r = psql('-f', '-', text=SCHEMA)
    assert r.returncode == 0, r.stderr
    for f in sorted(FIX.glob('*.sql')):
        r = psql('-f', str(f), '-c', 'SELECT 1') if f.read_text().rstrip().endswith(';') else psql('-f', '-', text=f.read_text() + ';')
        assert r.returncode == 0, r.stderr

    ELEVEN_FAST = [(m, 3) for m in range(8, 19)]
    after_eight = sql("SELECT (now() AT TIME ZONE 'America/Chicago')::time >= time '08:00' "
                      "AND (now() AT TIME ZONE 'America/Chicago')::time < time '23:50' "
                      "AND (now() AT TIME ZONE 'America/Chicago')::time > time '01:00'") == 't'

    # The three false alarms, on the text production ran.
    eq('before: a row held for tomorrow counted as stuck', queued([(30, 0)], summary=45), 1)
    eq('before: an event nobody entered counted as late', late(10), 1)
    assert "p95 wait" in lightning([*ELEVEN_FAST, (5, 410)], brk=(10.1, 5.1)), 'before: a break counted as a wait'

    r = install(CANDIDATE)
    assert r.returncode == 0, r.stderr
    proof = CANDIDATE.read_text().split('\n')[0].removeprefix('-- @live-proof: ')
    eq('the candidate installs and its live proof holds', sql(f'SELECT {proof}'), 't')
    assert install(CANDIDATE).returncode != 0, 'a replay must fail closed'

    eq('outbox: held for tomorrow is not stuck', queued([(30, 0)], summary=45), 0)
    eq('outbox: a failed attempt is stuck', queued([(30, 1)], summary=45), 1)
    if after_eight:
        eq("outbox: today's summary left it behind", queued([(50, 0)], summary=45), 1)
        eq('outbox: after 08:00 and no summary took it', queued([(30, 0)]), 1)
    else:
        eq('outbox: before 08:00 nothing may be sent yet', queued([(30, 0)]), 0 if sql(
            "SELECT (now() AT TIME ZONE 'America/Chicago')::time < time '08:00'") == 't' else 1)

    eq('lateness: nobody entered, inside its 30 minutes', late(10), 0)
    eq('lateness: nobody entered, still inside 34 minutes', late(33), 0)
    eq('lateness: nobody entered and the cancel is overdue', late(36), 1)
    eq('lateness: one entrant is late as before', late(5, entrants=1), 1)
    eq('lateness: the counter alone is an entrant', late(5, counter=1), 1)
    eq('lateness: not late before the bar', late(3, entrants=1), 0)
    eq('lateness: a running event with a player and no hand', late(10, 'RUNNING', entrants=2), 1)

    eq('lightning: a break and its drain are not a wait', lightning([*ELEVEN_FAST, (5, 410)], brk=(10.1, 5.1)), 'quiet')
    assert 'p95 wait' in lightning([*ELEVEN_FAST, (5, 410)]), 'a wait with no break still counts'
    assert 'p95 wait' in lightning([*ELEVEN_FAST, (5, 900)], brk=(20, 5.1)), 'a stop over 12 minutes is an outage'
    assert 'p95 wait' in lightning([*ELEVEN_FAST, (5, 500)], brk=(10.1, 5.1)), 'time beyond the break still counts'
    eq('lightning: a first hand held up by a break', lightning(entered=7, brk=(6, 0.5)), 'quiet')
    eq('lightning: a first hand held up by a break still running', lightning(entered=3, live=(3, -2)), 'quiet')
    assert 'first hand' in lightning(entered=3), 'a slow first hand still counts'
    eq('stoppage: a running break that is also logged is taken once', sql("""BEGIN;
      INSERT INTO engine_maintenance_break_log VALUES ('2026-12-22 19:00+00', '2026-12-22 19:05+00');
      INSERT INTO engine_maintenance_break VALUES ('2026-12-22 18:58+00', '2026-12-22 19:00+00', '2026-12-22 19:05+00');
      SELECT fn_cash_lightning_stoppage_ms('2026-12-22 18:50+00', '2026-12-22 19:10+00')::integer; ROLLBACK"""), 420000)
    eq('only the service role may call the helper', sql(
        "SELECT has_function_privilege('service_role', 'fn_cash_lightning_stoppage_ms(timestamptz,timestamptz)', 'EXECUTE') "
        "AND NOT has_function_privilege('anon', 'fn_cash_lightning_stoppage_ms(timestamptz,timestamptz)', 'EXECUTE')"), 't')

    # A person's own disconnect (2026-12-24, alert 463741): 137 s, of which 122 s away.
    drop = dict(waits=[*ELEVEN_FAST, (5, 137)], away=[(7.1, 5.07)])
    assert 'p95 wait' in lightning(**drop), 'before: a disconnect counted as a wait'
    r = install(DISCONNECT)
    assert r.returncode == 0, r.stderr
    eq('the disconnect migration installs and its live proof holds',
       sql('SELECT ' + DISCONNECT.read_text().split('\n')[0].removeprefix('-- @live-proof: ')), 't')
    assert install(DISCONNECT).returncode != 0, 'a replay must fail closed'
    eq("disconnect: a person's own absence is not a wait", lightning(**drop), 'quiet')
    assert 'p95 wait' in lightning([*ELEVEN_FAST, (5, 137)], away=[(7.1, 5.07)], who=B), "somebody else's absence excuses nothing"
    assert 'p95 wait' in lightning([*ELEVEN_FAST, (5, 137)], away=[(7.1, 6.5)]), 'time after they came back still counts'
    assert 'p95 wait' in lightning([*ELEVEN_FAST, (5, 137)]), 'a long wait while connected still counts'
    eq('disconnect: an absence that began before the wait', lightning([*ELEVEN_FAST, (5, 137)], away=[(9, 5.05)]), 'quiet')
    eq('disconnect: a break and a drop inside it', lightning([*ELEVEN_FAST, (5, 430)], brk=(10.1, 5.1), away=[(9, 5.05)]), 'quiet')
    eq('disconnect: a first hand held up by a drop', lightning(entered=3, away=[(2.9, None)], who=B), 'quiet')
    eq('disconnect: shared time is taken off once', sql(f"""BEGIN;
      INSERT INTO engine_maintenance_break_log VALUES ('2026-12-22 19:00+00', '2026-12-22 19:05+00');
      INSERT INTO cash_cluster_events SELECT {G}, k, jsonb_build_object('at', t, 'players', jsonb_build_array(jsonb_build_object('player_id', {A}::uuid))), t::timestamptz
        FROM (VALUES ('player_disconnected', '2026-12-22 19:03+00'), ('player_reconnected', '2026-12-22 19:07+00')) v(k, t);
      SELECT fn_cash_lightning_excused_ms({G}, {A}, '2026-12-22 18:50+00', '2026-12-22 19:10+00')::integer; ROLLBACK"""), 540000)
    eq('disconnect: only the service role may call the helper', sql(
        "SELECT has_function_privilege('service_role', 'fn_cash_lightning_excused_ms(uuid,uuid,timestamptz,timestamptz)', 'EXECUTE') "
        "AND NOT has_function_privilege('anon', 'fn_cash_lightning_excused_ms(uuid,uuid,timestamptz,timestamptz)', 'EXECUTE')"), 't')
    print(f'three monitors: {passed} named checks passed')
finally:
    subprocess.run([str(PG / 'pg_ctl'), '-D', str(w / 'd'), '-m', 'immediate', 'stop'], capture_output=True, env=env)
    shutil.rmtree(w, ignore_errors=True)
