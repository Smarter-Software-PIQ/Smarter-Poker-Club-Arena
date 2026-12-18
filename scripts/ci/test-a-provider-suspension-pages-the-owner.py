"""A provider suspension pages the owner (outage of 2026-12-18).

Proves, on a throwaway PostgreSQL cluster (no network, no production
connection), migration 20261218164513 exactly as on disk:

  * the owner page route it patches is production's: the 2026-11-20 fixture
    pre-image is carried forward through the route patches of 20261120034809,
    20261121000757, 20261121163606, 20261215024000 (whose own pre- and
    post-image md5 pins must hold on the way) and 20261217184459;
  * the tick it replaces is the one 20261210104822 installed (md5 d2bd3db1),
    and the migration refuses any other pre-image;
  * the migration installs, its in-file probes pass and unwind, and its
    @live-proof evaluates to true;
  * through the REAL tick against a stand-in pgsql-http: a healthy engine is
    never followed by an origin read; an engine with no HTTP answer is; the
    engine step still receives the payload it always did; the shared curl
    options are restored;
  * the verdicts stay apart: engine down with the origin answering is
    'answering'; December 9 near-prober resets, a failed control read through
    dns.google, a moved delegation and a fresh engine lease are each
    'could_not_tell'; a recorded maintenance break is 'maintenance_break'; and
    none of them pages;
  * 04:50 Chicago, inside the engine watch's 04:00 to 06:00 quiet window, is
    still 'dark' (the window that held EngineUnreachable until 06:00 today);
  * both hosts dark for 180 seconds records ProviderHostsUnreachable once and
    pages the owner once with "Hosting Account Needs A Look"; later dark
    ticks add nothing; 12 hours later one reminder; a host answering resolves
    it; a single failing host or a blind prober never produces the page.
"""
import argparse
import json
import os
import pathlib
import re
import shutil
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / 'supabase' / 'migrations'
FILE = '20261218164513_a_provider_suspension_pages_the_owner.sql'
MIGRATION = MIGRATIONS / FILE
ROUTE_PREIMAGE = ROOT / 'scripts' / 'ci' / 'fixtures' / 'owner-page-route-preimage-20261120.sql'
HAND_DELAY = MIGRATIONS / '20261120034809_a_hand_delay_pages_through_the_owner_page_route.sql'
HAND_DELAY_SPLIT = MIGRATIONS / '20261121000757_the_hand_delay_alert_names_where_the_delay_comes_from.sql'
ANTIFLAP = MIGRATIONS / '20261121163606_owner_alert_antiflap_and_actionable_entity_context.sql'
SUMMARY_CAP = MIGRATIONS / '20261215024000_owner_alert_summary_never_truncates_mid_word.sql'
DOMAIN = MIGRATIONS / '20261217184459_a_lapsing_domain_or_certificate_reaches_the_owner.sql'
WATCH = MIGRATIONS / '20261210104822_the_engine_watch_keeps_both_the_dns_reading_and_the_probe_pa.sql'
PROBE_PATH = MIGRATIONS / '20261210053624_a_probe_path_reset_is_not_an_engine_outage.sql'
DNS = MIGRATIONS / '20261210052723_the_engine_watch_names_a_public_dns_failure.sql'
CRASH = MIGRATIONS / '20261203042144_an_engine_crash_reaches_the_owner_with_its_cause.sql'
RECORDER = MIGRATIONS / '20261001161127_operational_alert_redelivery_addresses_an_unaddressed_row.sql'
TICK_PRE_MD5 = 'd2bd3db14bcfeea9e9d515b4ba2b51fb'

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=pathlib.Path, default=ROOT / 'artifacts/provider-suspension-pages-the-owner')
parser.add_argument('--print-tick-md5', action='store_true',
                    help='print the md5 of the installed tick (the value the @live-proof pins) and exit')
args = parser.parse_args()
out = args.output.resolve()
out.mkdir(parents=True, exist_ok=True)


def pg_bin():
    for candidate in (os.environ.get('PG_BIN'), '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin',
                      '/opt/homebrew/opt/postgresql@17/bin', '/opt/homebrew/opt/postgresql@16/bin'):
        if candidate and (pathlib.Path(candidate) / 'initdb').exists():
            return pathlib.Path(candidate)
    raise SystemExit('UNKNOWN: no PostgreSQL binaries found (set PG_BIN); nothing was proved')


pg = pg_bin()
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
env['LC_ALL'] = 'C'
as_owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
cluster = pathlib.Path(tempfile.mkdtemp(prefix='provider-dark-'))
sock = cluster / 'socket'
sock.mkdir(mode=0o700)
if as_owner:
    shutil.chown(cluster, 'postgres')
    shutil.chown(sock, 'postgres')
PORT = '55871'
results = {'checks': [], 'production_mutations': False}
OWNER = '47965354-0e56-43ef-931c-ddaab82af765'
TITLE = 'Hosting Account Needs A Look'


def command(argv, sql=None):
    r = subprocess.run(list(map(str, argv)), input=sql, text=True, capture_output=True, env=env, timeout=300)
    if r.returncode:
        raise RuntimeError(r.stderr)
    return r.stdout.strip()


def run(sql):
    return command([pg / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', sock, '-p', PORT,
                    '-U', 'postgres', '-d', 'postgres'], sql)


def install(path):
    """One migration file exactly as on disk, through psql -f; never raises."""
    return subprocess.run([str(pg / 'psql'), '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-h', str(sock), '-p', PORT,
                           '-U', 'postgres', '-d', 'postgres', '-f', str(path)],
                          text=True, capture_output=True, env=env, timeout=300)


def check(name, passed, detail=None):
    results['checks'].append({'name': name, 'passed': bool(passed), 'detail': detail})
    if not passed:
        raise AssertionError(f'{name}: {detail}')


def function_text(path, name):
    """One CREATE OR REPLACE FUNCTION statement, bounded by its own terminator."""
    text = path.read_text()
    start = text.index(f'CREATE OR REPLACE FUNCTION {name}(')
    end = text.index('$function$;', start) + len('$function$;')
    return text[start:end]


def do_block(path, tag, nth=0):
    """The nth DO block of a migration that uses the given dollar tag."""
    blocks = re.findall(r'^DO \$' + tag + r'\$.*?^\$' + tag + r'\$;|^DO \$' + tag + r'\$.*?END \$' + tag + r'\$;',
                        path.read_text(), flags=re.S | re.M)
    return blocks[nth]


SCHEMA = f"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA smarter_private; CREATE SCHEMA extensions;
CREATE TABLE public.notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, type text,
  title text, message text, link text, data jsonb DEFAULT '{{}}'::jsonb, created_at timestamptz DEFAULT now());
CREATE TABLE public.ca_incident_recipients(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid,
  scope text, active boolean, senior boolean);
INSERT INTO public.ca_incident_recipients(user_id, scope, active, senior) VALUES ('{OWNER}', 'platform', true, true);
CREATE FUNCTION public.fn_raise_notification(p_user_id uuid, p_type text, p_title text, p_message text,
  p_link text DEFAULT NULL, p_data jsonb DEFAULT '{{}}'::jsonb) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.notifications(user_id, type, title, message, link, data)
  VALUES (p_user_id, p_type, p_title, p_message, p_link, COALESCE(p_data, '{{}}'::jsonb)) $$;
CREATE TABLE public.financial_alerts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), severity text, source text,
  message text, context jsonb, created_at timestamptz DEFAULT now());
CREATE TABLE public.engine_table_leases(table_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), instance_id text,
  heartbeat_at timestamptz);
CREATE TABLE public.engine_maintenance_break(id integer PRIMARY KEY, break_started_at timestamptz, break_ends_at timestamptz);
CREATE TABLE public.engine_maintenance_break_log(break_started_at timestamptz PRIMARY KEY, break_ended_at timestamptz);
CREATE TABLE smarter_private.ca_engine_crash_watch_state(watch_key text PRIMARY KEY, instance_id text,
  path_rtt_ref_ms numeric, path_rtt_ref_since timestamptz, path_rtt_sampled_at timestamptz);
INSERT INTO smarter_private.ca_engine_crash_watch_state(watch_key) VALUES ('live'), ('drill');

-- A stand-in for pgsql-http: answers come from a table, options live in one.
CREATE TYPE extensions.http_header AS (field text, value text);
CREATE TYPE extensions.http_request AS (method text, uri text, headers extensions.http_header[],
  content_type text, content text);
CREATE TABLE extensions.stub_answers(method text, uri_prefix text, status integer, content text, error text,
  PRIMARY KEY (method, uri_prefix));
CREATE TABLE extensions.stub_curlopts(curlopt text PRIMARY KEY, value text);
CREATE TABLE extensions.stub_calls(id bigserial PRIMARY KEY, method text, uri text, opts jsonb);
CREATE FUNCTION extensions.http_header(text, text) RETURNS extensions.http_header LANGUAGE sql AS $$ SELECT ($1, $2)::extensions.http_header $$;
CREATE FUNCTION extensions.http_list_curlopt() RETURNS TABLE(curlopt text, value text) LANGUAGE sql AS $$ SELECT curlopt, value FROM extensions.stub_curlopts $$;
CREATE FUNCTION extensions.http_set_curlopt(text, text) RETURNS boolean LANGUAGE sql AS $$
  INSERT INTO extensions.stub_curlopts VALUES ($1, $2) ON CONFLICT (curlopt) DO UPDATE SET value = EXCLUDED.value RETURNING true $$;
CREATE FUNCTION extensions.http_reset_curlopt() RETURNS boolean LANGUAGE sql AS $$ DELETE FROM extensions.stub_curlopts; SELECT true $$;
CREATE FUNCTION extensions.http(r extensions.http_request, OUT status integer, OUT content text) LANGUAGE plpgsql AS $$
DECLARE a extensions.stub_answers;
BEGIN
  SELECT * INTO a FROM extensions.stub_answers s WHERE s.method = r.method AND r.uri LIKE s.uri_prefix || '%'
   ORDER BY length(s.uri_prefix) DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'stub: no answer for % %', r.method, r.uri; END IF;
  IF a.error IS NOT NULL THEN RAISE EXCEPTION '%', a.error; END IF;
  INSERT INTO extensions.stub_calls(method, uri, opts)
  VALUES (r.method, r.uri, (SELECT coalesce(jsonb_object_agg(curlopt, value), '{{}}'::jsonb) FROM extensions.stub_curlopts));
  status := a.status; content := a.content;
END $$;

-- The engine step is not changed by this migration; a recorder stands in.
CREATE TABLE public.stub_engine_step_calls(id bigserial PRIMARY KEY, p_key text, p_probe jsonb);
CREATE FUNCTION public.fn_ca_engine_crash_watch_step(p_key text, p_probe jsonb, p_now timestamptz DEFAULT clock_timestamp())
RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.stub_engine_step_calls(p_key, p_probe) VALUES (p_key, p_probe);
  RETURN jsonb_build_object('ok', p_probe->>'http_status' = '200');
END $$;
"""

HEALTH = json.dumps({'uptime': 500, 'instanceId': 'proof-1'})
E_HEALTH = 'https://engine.smarter.poker/health'
E_ORIGIN = 'https://ca-static.smarter.poker/build-info.json'
E_DNS = 'https://dns.google/resolve'
TIMEOUT = 'Connection timed out after 5001 milliseconds'
REFUSED = 'Failed to connect to ca-static.smarter.poker port 443: Connection refused'
RESET = 'OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to engine.smarter.poker:443'
NS_OK = json.dumps({'Answer': [{'type': 2, 'data': 'ns1.vercel-dns.com.'}, {'type': 2, 'data': 'ns2.vercel-dns.com.'},
                               {'type': 1, 'data': '5.161.252.33'}]})
NS_PARKED = json.dumps({'Answer': [{'type': 2, 'data': 'dns1.registrar-servers.com.'}]})


def q(value):
    return 'NULL' if value is None else "'" + str(value).replace("'", "''") + "'"


def answer(method, prefix, status=None, content=None, error=None):
    run(f"INSERT INTO extensions.stub_answers VALUES ({q(method)}, {q(prefix)}, {q(status)}, {q(content)}, {q(error)}) "
        "ON CONFLICT (method, uri_prefix) DO UPDATE SET status = EXCLUDED.status, content = EXCLUDED.content, error = EXCLUDED.error")


def world(engine=None, origin=None, dns='ok'):
    """engine/origin: None answers 200; a string is the curl error; an int is an HTTP status."""
    for prefix, state, body in ((E_HEALTH, engine, HEALTH), (E_ORIGIN, origin, '{"sha":"proof"}')):
        if state is None:
            answer('GET', prefix, 200, body)
        elif isinstance(state, int):
            answer('GET', prefix, state, 'upstream')
        else:
            answer('GET', prefix, error=state)
    answer('OPTIONS', E_HEALTH, 204, '')
    if dns == 'ok':
        answer('GET', E_DNS, 200, NS_OK)
    elif dns == 'parked':
        answer('GET', E_DNS, 200, NS_PARKED)
    else:
        answer('GET', E_DNS, error='Connection timed out after 1500 milliseconds')


def tick():
    run('TRUNCATE extensions.stub_calls, public.stub_engine_step_calls')
    return json.loads(run('SELECT public.fn_ca_engine_crash_watch_tick()'))


def state(key='live'):
    return json.loads(run(f"SELECT to_jsonb(s) FROM smarter_private.ca_provider_hosts_watch_state s WHERE watch_key = '{key}'"))


def pages():
    return int(run(f"SELECT count(*) FROM public.notifications WHERE user_id = '{OWNER}' AND title = '{TITLE}'"))


def firing():
    return int(run("SELECT count(*) FROM public.operational_alert_events WHERE source = 'provider-hosts-watch' "
                   "AND alertname = 'ProviderHostsUnreachable' AND status = 'firing'"))


def reset_state():
    run("UPDATE smarter_private.ca_provider_hosts_watch_state SET dark_since = NULL, dark_samples = 0, "
        "unknown_streak = 0, declared_at = NULL, alert_event_key = NULL, last_emit_at = NULL, emits = 0")


try:
    command(as_owner + [pg / 'initdb', '-D', cluster / 'data', '-A', 'trust', '-U', 'postgres'])
    command(as_owner + [pg / 'pg_ctl', '-D', cluster / 'data', '-o', f"-k {sock} -p {PORT} -c listen_addresses=''",
                        '-l', cluster / 'log', '-w', 'start'])
    results['server_version'] = run('SHOW server_version')
    run(SCHEMA)

    # 1. The owner page route, carried forward from the production fixture.
    run(ROUTE_PREIMAGE.read_text())
    run('ALTER TABLE public.operational_alert_events ADD COLUMN last_received_at timestamptz, '
        'ADD COLUMN delivery_count integer NOT NULL DEFAULT 1')
    run(function_text(RECORDER, 'public.fn_record_operational_alert'))
    pre = run("SELECT md5(pg_get_functiondef('public.fn_ca_owner_page_kind(text,text,text)'::regprocedure)) || ','"
              " || md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure))")
    check('route fixture is byte-equal to the 2026-11-20 production pre-image',
          pre == '0b2e47d5b999a429faa4ad1346c90f52,587e68783be087a0a059d674377a7cc9', pre)
    run("ALTER TABLE public.ca_owner_page_state DROP CONSTRAINT ca_owner_page_state_kind_check; "
        "ALTER TABLE public.ca_owner_page_state ADD CONSTRAINT ca_owner_page_state_kind_check CHECK (kind IN "
        "('dealing', 'restarts', 'money', 'releases', 'daily_window', 'migrations', 'cutover_readiness', 'hand_delay')); "
        "INSERT INTO public.ca_owner_page_state (kind) VALUES ('hand_delay')")
    run(do_block(HAND_DELAY, 'patch'))
    run(do_block(HAND_DELAY_SPLIT, 'patch'))
    run(ANTIFLAP.read_text())
    run(SUMMARY_CAP.read_text())  # refuses unless the chain so far is production's c25df0b5, and reads back 88c7c880
    mid = run("SELECT md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure))")
    check('the rebuilt route is production\'s 2026-12-15 post-image', mid == '88c7c880b6f4650af24056891f2ec732', mid)
    run(DOMAIN.read_text())
    check('20261217184459 installed on the rebuilt route',
          run("SELECT public.fn_ca_owner_page_kind('alertmanager', 'DomainRegistrationExpiresWithin7Days', 'critical')")
          == 'domain_renewal')

    # 2. The watch this migration extends.
    run('SET check_function_bodies = off; ' + function_text(CRASH, 'public.fn_ca_engine_quiet_reason'))
    run('SET check_function_bodies = off; ' + function_text(PROBE_PATH, 'smarter_private.ca_engine_probe_reset_near_prober'))
    run('SET check_function_bodies = off; ' + function_text(DNS, 'smarter_private.ca_engine_public_dns_reading'))
    run('SET check_function_bodies = off; ' + function_text(WATCH, 'public.fn_ca_engine_crash_watch_tick'))
    tick_pre = run("SELECT md5(pg_get_functiondef('public.fn_ca_engine_crash_watch_tick()'::regprocedure))")
    check('the tick pre-image is the post-image 20261210104822 recorded', tick_pre == TICK_PRE_MD5, tick_pre)

    # 3. A drifted tick is refused, and nothing of the migration stays.
    run("ALTER FUNCTION public.fn_ca_engine_crash_watch_tick() SET statement_timeout TO '13s'")
    refused = install(MIGRATION)
    check('a tick that is not the recorded pre-image is refused', refused.returncode != 0
          and 'ENGINE_WATCH_PREIMAGE_CHANGED' in refused.stderr, refused.stderr[-400:])
    check('the refusal left nothing behind',
          run("SELECT to_regclass('smarter_private.ca_provider_hosts_watch_state') IS NULL") == 't')
    run("ALTER FUNCTION public.fn_ca_engine_crash_watch_tick() SET statement_timeout TO '12s'")
    check('the tick is the pre-image again',
          run("SELECT md5(pg_get_functiondef('public.fn_ca_engine_crash_watch_tick()'::regprocedure))") == TICK_PRE_MD5)

    # 4. Install, exactly as on disk.
    before = run("SELECT (SELECT count(*) FROM public.notifications) || ',' || "
                 "(SELECT count(*) FROM public.operational_alert_events)")
    installed = install(MIGRATION)
    check('the migration installs and its probes pass', installed.returncode == 0, installed.stderr[-1500:])
    tick_post = run("SELECT md5(pg_get_functiondef('public.fn_ca_engine_crash_watch_tick()'::regprocedure))")
    if args.print_tick_md5:
        print(tick_post)
        raise SystemExit(0)
    after = run("SELECT (SELECT count(*) FROM public.notifications) || ',' || "
                "(SELECT count(*) FROM public.operational_alert_events)")
    check('the in-file probes unwound: no notification and no alert row survived', before == after, (before, after))
    check('the probes left both watch rows clean',
          run("SELECT count(*) FROM smarter_private.ca_provider_hosts_watch_state WHERE dark_since IS NULL "
              "AND declared_at IS NULL AND emits = 0") == '2')
    check('the probes left no event', run('SELECT count(*) FROM smarter_private.ca_provider_hosts_events') == '0')
    proof = re.search(r'^-- @live-proof: (.*)$', MIGRATION.read_text(), flags=re.M).group(1)
    check('the @live-proof evaluates to true', run(f'SELECT {proof}') == 't', tick_post)
    run("INSERT INTO smarter_private.ca_provider_hosts_events(watch_key, kind, at, dark_since, dark_samples) "
        "VALUES ('drill', 'declared', now(), now(), 8)")
    for verb in ("UPDATE smarter_private.ca_provider_hosts_events SET dark_samples = 9",
                 "DELETE FROM smarter_private.ca_provider_hosts_events"):
        try:
            run(verb)
            check(f'append-only: {verb.split()[0]} is refused', False)
        except RuntimeError as exc:
            check(f'append-only: {verb.split()[0]} is refused', 'append-only' in str(exc), str(exc)[-200:])

    # 5. The real tick against the stand-in http.
    world()
    r = tick()
    calls = run("SELECT string_agg(method || ' ' || uri, ' | ' ORDER BY id) FROM extensions.stub_calls")
    check('a healthy engine is not followed by an origin read', E_ORIGIN not in calls and E_HEALTH in calls, calls)
    check('a healthy tick is answering', r['provider_hosts']['verdict'] == 'answering' and r['ok'] is True, r)
    check('the shared curl options are restored after a healthy tick',
          run('SELECT count(*) FROM extensions.stub_curlopts') == '0')
    step = json.loads(run('SELECT p_probe FROM public.stub_engine_step_calls'))
    check('the engine step still receives its payload', step['http_status'] == 200 and 'elapsed_ms' in step
          and step['health']['instanceId'] == 'proof-1', step)

    world(engine=TIMEOUT)  # the engine is down, the origin answers
    r = tick()
    calls = run("SELECT string_agg(method || ' ' || uri || ' ' || opts::text, ' | ' ORDER BY id) FROM extensions.stub_calls")
    check('an engine with no HTTP answer is followed by an origin read, bounded at 2 s connect and 1.5 s total',
          E_ORIGIN in calls and '"CURLOPT_CONNECTTIMEOUT": "2"' in calls and '"CURLOPT_TIMEOUT_MS": "1500"' in calls, calls)
    check('engine down with the origin answering is answering, not the provider',
          r['provider_hosts']['verdict'] == 'answering' and state()['dark_since'] is None, r)
    step = json.loads(run('SELECT p_probe FROM public.stub_engine_step_calls'))
    check('the engine step is told the engine failed, with the DNS reading',
          step.get('http_status') is None and step['error'] == TIMEOUT and step['dns']['delegation'] == 'expected', step)
    check('the shared curl options are restored after a failing tick',
          run('SELECT count(*) FROM extensions.stub_curlopts') == '0')

    world(engine=502, origin=REFUSED)  # Caddy answers for a dead engine process
    r = tick()
    check('an HTTP error status from the engine host is an answer', r['provider_hosts']['verdict'] == 'answering', r)

    world(engine=TIMEOUT, origin=REFUSED)
    r = tick()
    s = state()
    check('both dark at connection level with the control read intact is dark, one sample',
          r['provider_hosts']['verdict'] == 'dark' and s['dark_samples'] == 1 and s['declared_at'] is None
          and r['provider_hosts']['observed']['origin']['kind'] == 'connection', r)
    check('one dark sample pages nobody', pages() == 0 and firing() == 0)

    # 6. A blind prober, four ways, never counts and never pages.
    reset_state()
    blind = {
        'near-prober resets on both reads': dict(engine=RESET, origin=RESET),
        'the control read through dns.google failed': dict(engine=TIMEOUT, origin=REFUSED, dns='down'),
        'the delegation moved (the domain, not the provider)': dict(engine=TIMEOUT, origin=REFUSED, dns='parked'),
        'the origin connected and then stalled': dict(
            engine=TIMEOUT, origin='Operation timed out after 1500 milliseconds with 0 bytes received'),
    }
    for name, w in blind.items():
        world(**w)
        r = tick()
        check(f'could not tell: {name}', r['provider_hosts']['verdict'] == 'could_not_tell'
              and r['provider_hosts']['observed'].get('reason'), r)
    world(engine=TIMEOUT, origin=REFUSED)
    run("INSERT INTO public.engine_table_leases(instance_id, heartbeat_at) VALUES ('proof-1', clock_timestamp())")
    r = tick()
    check('could not tell: an engine lease was written in the last 30 seconds',
          r['provider_hosts']['verdict'] == 'could_not_tell'
          and 'lease' in r['provider_hosts']['observed']['reason'], r)
    run('TRUNCATE public.engine_table_leases')
    check('two undecided ticks in a row ended the undeclared stretch', state()['dark_since'] is None)
    # Backdated past the threshold, a blind prober still declares nothing.
    run("UPDATE smarter_private.ca_provider_hosts_watch_state SET dark_since = clock_timestamp() - interval '10 minutes', "
        "dark_samples = 40 WHERE watch_key = 'live'")
    world(engine=RESET, origin=RESET)
    r = tick()
    check('a blind prober past the threshold produces no alert and no page',
          r['provider_hosts']['verdict'] == 'could_not_tell' and firing() == 0 and pages() == 0, r)

    # 7. A recorded maintenance break holds the verdict without counting.
    reset_state()
    run("INSERT INTO public.engine_maintenance_break VALUES (1, clock_timestamp() - interval '1 minute', "
        "clock_timestamp() + interval '4 minutes')")
    world(engine=TIMEOUT, origin=REFUSED)
    r = tick()
    check('a recorded maintenance break is its own verdict and counts nothing',
          r['provider_hosts']['verdict'] == 'maintenance_break' and state()['dark_samples'] == 0, r)
    run('TRUNCATE public.engine_maintenance_break')
    # 04:50 Chicago is inside the engine watch's 04:00 to 06:00 quiet window.
    dark_probe = json.dumps({'engine': {'error': TIMEOUT, 'elapsed_ms': 5001},
                             'origin': {'error': REFUSED, 'elapsed_ms': 70}, 'dns': {'delegation': 'expected'}})
    at = "timestamptz '2026-12-18 04:50:42 America/Chicago'"
    check('the engine watch is quiet at 04:50 Chicago',
          run(f"SELECT public.fn_ca_engine_quiet_reason({at})") == 'the daily 4 to 6 AM Chicago maintenance window')
    r = json.loads(run(f"SELECT public.fn_ca_provider_hosts_watch_step('live', {q(dark_probe)}::jsonb, {at})"))
    check('the provider verdict at 04:50 Chicago is dark, not quiet', r['verdict'] == 'dark', r)

    # 8. Today, replayed on the live key at 15-second ticks from 04:50:42.
    reset_state()
    for i in range(0, 12):
        r = json.loads(run(f"SELECT public.fn_ca_provider_hosts_watch_step('live', {q(dark_probe)}::jsonb, "
                           f"{at} + interval '{i * 15} seconds')"))
    check('165 seconds of both hosts dark declares nothing', 'declared' not in r and firing() == 0 and pages() == 0, r)
    r = json.loads(run(f"SELECT public.fn_ca_provider_hosts_watch_step('live', {q(dark_probe)}::jsonb, "
                       f"{at} + interval '180 seconds')"))
    check('180 seconds of both hosts dark records ProviderHostsUnreachable', 'declared' in r and firing() == 1, r)
    check('the owner is paged once', pages() == 1, pages())
    note = json.loads(run(f"SELECT to_jsonb(n) FROM public.notifications n WHERE title = '{TITLE}'"))
    check('the page says what to check, in Central time',
          'Every server at the hosting provider stopped answering at once' in note['message']
          and 'since 4:50 AM Central on Dec 18' in note['message']
          and "Check the provider's invoices and status page first" in note['message']
          and 'Recovery is automatic after payment' in note['message']
          and note['data']['kind'] == 'hosting_account', note)
    check('the page carries no em dash and no dollar sign',
          '\u2014' not in note['message'] and '$' not in note['message'] and '$' not in note['title'])
    for i in range(13, 60):
        r = json.loads(run(f"SELECT public.fn_ca_provider_hosts_watch_step('live', {q(dark_probe)}::jsonb, "
                           f"{at} + interval '{i * 15} seconds')"))
    check('twelve more minutes of dark ticks add no alert and no page', firing() == 1 and pages() == 1)
    # An undecided tick inside a declared episode does not close it.
    blind_probe = json.dumps({'engine': {'error': RESET, 'elapsed_ms': 80}, 'origin': {'error': RESET, 'elapsed_ms': 80},
                              'dns': {'delegation': 'unknown'}})
    for i in (60, 61, 62):
        r = json.loads(run(f"SELECT public.fn_ca_provider_hosts_watch_step('live', {q(blind_probe)}::jsonb, "
                           f"{at} + interval '{i * 15} seconds')"))
    check('undecided ticks do not close a declared episode', state()['declared_at'] is not None
          and r['verdict'] == 'could_not_tell')

    # 9. Twelve hours on: one reminder row, which the route turns into one reminder page.
    run("UPDATE public.ca_owner_page_state SET last_firing_at = last_firing_at - interval '12 hours 2 minutes', "
        "last_paged_at = last_paged_at - interval '12 hours 2 minutes' WHERE kind = 'hosting_account'")
    r = json.loads(run(f"SELECT public.fn_ca_provider_hosts_watch_step('live', {q(dark_probe)}::jsonb, "
                       f"{at} + interval '12 hours 5 minutes')"))
    check('after 12 hours of dark the watch records one reminder', 'reminder' in r and firing() == 2, r)
    check('and the owner gets one reminder page', pages() == 2, pages())
    r = json.loads(run(f"SELECT public.fn_ca_provider_hosts_watch_step('live', {q(dark_probe)}::jsonb, "
                       f"{at} + interval '12 hours 6 minutes')"))
    check('the next tick adds nothing', firing() == 2 and pages() == 2, r)

    # 10. Either host answering resolves it; through the real tick.
    world(engine=TIMEOUT)  # the origin is back first
    r = tick()
    check('an answering host ends the episode', 'recovered' in r['provider_hosts']
          and state()['declared_at'] is None and state()['dark_since'] is None, r)
    check('the alert is resolved once',
          run("SELECT count(*) FROM public.operational_alert_events WHERE source = 'provider-hosts-watch' "
              "AND status = 'resolved' AND payload->>'resolves' LIKE 'provider-dark:live:%'") == '1')
    check('a resolve pages nobody', pages() == 2)
    kinds = run("SELECT string_agg(kind, ',' ORDER BY id) FROM smarter_private.ca_provider_hosts_events WHERE watch_key = 'live'")
    check('the record holds declared, reminder, recovered', kinds == 'declared,reminder,recovered', kinds)

    # 11. End to end through the tick: a backdated stretch, then one dark tick.
    run("UPDATE public.ca_owner_page_state SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, "
        "pages_in_window = 0 WHERE kind = 'hosting_account'")
    world(engine=TIMEOUT, origin=REFUSED)
    tick()
    run("UPDATE smarter_private.ca_provider_hosts_watch_state SET dark_since = clock_timestamp() - interval '181 seconds', "
        "dark_samples = 12 WHERE watch_key = 'live'")
    r = tick()
    check('the real tick declares and pages once past the threshold',
          'declared' in r['provider_hosts'] and pages() == 3, r)
    r = tick()
    check('and the tick after it adds nothing', pages() == 3 and 'declared' not in r['provider_hosts'], r)
    # The engine watch's own alert never maps to this page.
    check('EngineUnreachable alone never maps to the provider page',
          run("SELECT public.fn_ca_owner_page_kind('engine-crash-alarm', 'EngineUnreachable', 'critical') IS NULL") == 't')
    # A failing provider step cannot undo the engine step.
    run("ALTER TABLE smarter_private.ca_provider_hosts_watch_state RENAME TO ca_provider_hosts_watch_state_gone")
    r = tick()
    check('a failing provider step is a recorded error and the engine step still ran',
          'error' in r['provider_hosts'] and run('SELECT count(*) FROM public.stub_engine_step_calls') == '1', r)
    run("ALTER TABLE smarter_private.ca_provider_hosts_watch_state_gone RENAME TO ca_provider_hosts_watch_state")

    results['tick_post_md5'] = tick_post
    results['passed'] = True
    print(f"PASS: {len(results['checks'])} checks on {pg}")
finally:
    try:
        command(as_owner + [pg / 'pg_ctl', '-D', cluster / 'data', '-m', 'immediate', 'stop'])
    except Exception:  # noqa: BLE001 - the cluster may never have started
        pass
    shutil.rmtree(cluster, ignore_errors=True)
    (out / 'results.json').write_text(json.dumps(results, indent=2))
