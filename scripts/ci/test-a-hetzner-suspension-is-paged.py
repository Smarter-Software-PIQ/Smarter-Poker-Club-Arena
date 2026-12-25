#!/usr/bin/env python3
"""Native proof for 20261218173638_a_hetzner_suspension_is_paged_in_two_minutes.

Runs the exact migration file against a throwaway PostgreSQL 17 cluster (never
production) with the minimal production shapes it reads and writes, the
production bodies of the owner page route (fixture read 2026-12-18), and the
real ops-Mac watcher (operations/ops-mac/hetzner_network_watch.py) driven by a
stand-in hcloud that prints what Hetzner printed on 2026-12-18, writing
through psql exactly as db.sh does. Then it replays the incident minute by
minute and every other outcome:

  RED before: an outside EngineUnreachable has no owner page kind, and no
              function reads Hetzner's blocked flag.
  1. no reading yet: nothing for 10 minutes after install, then one
     HetznerNetworkWatchSilent warning that pages nobody;
  2. the watcher's own failure (hcloud refusing) is ok=false and resolves
     nothing; a readable clear list ends the silence;
  3. 04:50:53 Chicago, inside the 4 to 6 AM quiet window: the engine probe
     fails; before Hetzner's flag is read the watch holds (a planned break);
     the first reading with blocked=true raises ONE critical
     HetznerPublicIpBlocked that pages the owner with the exact instruction;
     the next minute's tick raises EngineUnreachableFromOutside naming the
     block, which pages the owner too, at 2 minutes, inside the quiet window;
  4. repeated and unreadable readings change nothing;
  5. a clear list resolves the block page, a healthy probe the engine page;
  6. an outage with nothing blocked pages at 2 minutes outside a quiet window
     and says it is not a suspension; inside a quiet window it waits for 15;
     a prober-side failure and a stale crash watch page nothing; an
     unknown Hetzner state is said to be unknown;
  7. anon and authenticated cannot call either function.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / 'supabase/migrations/20261218173638_a_hetzner_suspension_is_paged_in_two_minutes.sql'
ROUTE = ROOT / 'scripts/ci/fixtures/hetzner-network-watch/owner-page-route.live-20261218.sql'
WATCHER = ROOT / 'operations/ops-mac/hetzner_network_watch.py'
OWNER = '11111111-1111-1111-1111-111111111111'


def pg_bin(name):
    for candidate in (os.environ.get('PG_BIN'), '/usr/lib/postgresql/17/bin', '/opt/homebrew/opt/postgresql@17/bin'):
        if candidate and Path(candidate, name).exists():
            return str(Path(candidate, name))
    found = shutil.which(name)
    if not found:
        raise SystemExit(f'{name} (PostgreSQL 17) is required')
    return found


SCHEMA = f"""
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA smarter_private;
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, jobname text UNIQUE, schedule text, command text, active boolean DEFAULT true);
CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS
  $$ INSERT INTO cron.job(jobname, schedule, command) VALUES (n, s, c) RETURNING jobid $$;
CREATE FUNCTION cron.unschedule(n text) RETURNS boolean LANGUAGE sql AS
  $$ DELETE FROM cron.job WHERE jobname = n RETURNING true $$;
CREATE TABLE public.operational_alert_events (
  id bigserial PRIMARY KEY, source text NOT NULL, event_key text NOT NULL, alertname text NOT NULL,
  status text NOT NULL CHECK (status IN ('firing', 'resolved', 'info')), severity text NOT NULL,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(), last_received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivery_count bigint NOT NULL DEFAULT 1, investigation_status text NOT NULL DEFAULT 'new',
  investigation jsonb NOT NULL DEFAULT '{{}}'::jsonb, UNIQUE (source, event_key));
CREATE TABLE public.ca_owner_page_state (kind text PRIMARY KEY, last_firing_at timestamptz, last_paged_at timestamptz,
  held_since_page integer NOT NULL DEFAULT 0, pages_sent bigint NOT NULL DEFAULT 0,
  window_started_at timestamptz, pages_in_window integer NOT NULL DEFAULT 0,
  CONSTRAINT ca_owner_page_state_kind_check CHECK (kind IN ('dealing', 'restarts', 'money', 'releases', 'daily_window',
    'migrations', 'cutover_readiness', 'hand_delay', 'domain_renewal', 'certificate_expiry')));
INSERT INTO public.ca_owner_page_state (kind) VALUES ('dealing'), ('restarts'), ('money'), ('releases'), ('daily_window'),
  ('migrations'), ('cutover_readiness'), ('hand_delay'), ('domain_renewal'), ('certificate_expiry');
CREATE TABLE public.ca_incident_recipients (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), scope text NOT NULL DEFAULT 'platform',
  scope_id uuid, user_id uuid NOT NULL, min_severity text NOT NULL DEFAULT 'warning', senior boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now());
INSERT INTO public.ca_incident_recipients (user_id, senior) VALUES ('{OWNER}', true);
CREATE TABLE public.notifications (id bigserial PRIMARY KEY, user_id uuid, type text, title text, message text, link text,
  data jsonb, created_at timestamptz NOT NULL DEFAULT now());
CREATE FUNCTION public.fn_raise_notification(p_user_id uuid, p_type text, p_title text, p_message text, p_link text, p_data jsonb)
RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO public.notifications (user_id, type, title, message, link, data, created_at)
  VALUES (p_user_id, p_type, p_title, p_message, p_link, p_data, clock_timestamp()) RETURNING id $$;
CREATE TABLE smarter_private.ca_engine_crash_watch_state (watch_key text PRIMARY KEY, last_run_at timestamptz,
  last_ok_at timestamptz, down_since timestamptz, down_failures integer NOT NULL DEFAULT 0, down_http_status integer,
  down_error text, down_near_prober boolean);
-- No 'live' row before install: the pre-merge rehearsal installs on a
-- schema-only copy, and the migration's own probe must hold there too
-- (it failed there once: run 50377258496, "probe": "stale").
CREATE FUNCTION public.fn_ca_stall_watch_confirms_people_stuck() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE TABLE public.test_quiet (reason text);
INSERT INTO public.test_quiet VALUES (NULL);
CREATE FUNCTION public.fn_ca_engine_quiet_reason(p_at timestamptz) RETURNS text LANGUAGE sql AS
  $$ SELECT reason FROM public.test_quiet $$;
"""


def main():
    os.environ.setdefault('LC_ALL', 'C')
    os.environ.setdefault('LANG', 'C')
    scratch = Path(tempfile.mkdtemp(prefix='hetzner-watch-', dir=os.environ.get('TMPDIR') or os.environ.get('RUNNER_TEMP')))
    data = scratch / 'data'
    sock = Path(tempfile.mkdtemp(prefix='pgs', dir=os.environ.get('PG_SOCKET_ROOT') or '/tmp'))
    subprocess.run([pg_bin('initdb'), '-D', str(data), '-U', 'postgres', '-A', 'trust'], check=True, capture_output=True)
    port = str(55000 + os.getpid() % 5000)
    subprocess.run([pg_bin('pg_ctl'), '-D', str(data), '-o', f"-k {sock} -p {port} -c listen_addresses='' -c TimeZone=UTC",
                    '-l', str(scratch / 'log'), '-w', 'start'], check=True, capture_output=True)
    psql = [pg_bin('psql'), '-h', str(sock), '-p', port, '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-t', '-A',
            '-v', 'ON_ERROR_STOP=1']
    try:
        def sql(text, expect_error=False):
            r = subprocess.run(psql + ['-c', text], capture_output=True, text=True)
            if expect_error:
                assert r.returncode != 0, text
                return r.stderr
            assert r.returncode == 0, f'{text}\n{r.stderr}'
            return r.stdout.strip()

        def run_file(path):
            r = subprocess.run(psql + ['-f', str(path)], capture_output=True, text=True)
            assert r.returncode == 0, f'{path.name}: {r.stderr}'

        sql(SCHEMA)
        run_file(ROUTE)
        sql("CREATE TRIGGER zz_a_real_alert_reaches_the_owner AFTER INSERT ON public.operational_alert_events "
            "FOR EACH ROW WHEN (NEW.status = 'firing') EXECUTE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()")

        # RED before: the outside probe's own alert reaches no owner page, and
        # nothing reads Hetzner's flag.
        assert sql("SELECT public.fn_ca_owner_page_kind('engine-crash-alarm', 'EngineUnreachable', 'critical') IS NULL") == 't'
        assert sql("SELECT public.fn_ca_owner_page_kind('hetzner-network-watch', 'HetznerPublicIpBlocked', 'critical') IS NULL") == 't'
        assert sql("SELECT to_regprocedure('public.fn_ca_hetzner_network_report(jsonb,timestamptz)') IS NULL") == 't'

        run_file(MIGRATION)
        proof = re.search(r'^-- @live-proof: (.+)$', MIGRATION.read_text(), re.M).group(1)
        assert sql(f'SELECT {proof}') == 't', 'the live proof must hold after install'
        assert sql("SELECT count(*) FROM public.operational_alert_events") == '0', 'the probe must unwind'
        assert sql("SELECT count(*) FROM public.notifications") == '0', 'the probe must unwind its page'
        assert sql("SELECT count(*) FROM smarter_private.ca_engine_crash_watch_state") == '0', 'the probe must unwind its row'
        sql("INSERT INTO smarter_private.ca_engine_crash_watch_state (watch_key, last_run_at, last_ok_at) "
            "VALUES ('live', now(), now()), ('drill', now(), now())")

        def tick(at):
            return json.loads(sql(f"SELECT public.fn_ca_hetzner_network_watch('{at}'::timestamptz)"))

        def report(reading, at):
            return json.loads(sql(f"SELECT public.fn_ca_hetzner_network_report($r${json.dumps(reading)}$r$::jsonb, '{at}'::timestamptz)"))

        def alerts(name, status='firing'):
            return sql(f"SELECT coalesce(string_agg(severity || '|' || (payload->>'summary'), E'\\n' ORDER BY id), '') "
                       f"FROM public.operational_alert_events WHERE source = 'hetzner-network-watch' AND alertname = '{name}' AND status = '{status}'")

        def pages(title):
            return sql(f"SELECT coalesce(string_agg(message, E'\\n' ORDER BY id), '') FROM public.notifications "
                       f"WHERE user_id = '{OWNER}' AND title = '{title}'")

        def probe(at, down_since=None, failures=0, error=None, near=False):
            sql("UPDATE smarter_private.ca_engine_crash_watch_state SET last_run_at = '%s', down_since = %s, down_failures = %d, "
                "down_error = %s, down_near_prober = %s WHERE watch_key = 'live'"
                % (at, f"'{down_since}'" if down_since else 'NULL', failures,
                   f"'{error}'" if error else 'NULL', 'true' if near else 'false'))

        installed = sql("SELECT installed_at FROM smarter_private.ca_hetzner_network_state")
        base = f"'{installed}'::timestamptz"

        def at(minutes):
            return sql(f"SELECT ({base} + interval '{minutes} minutes')::text")

        # 1. Ten minutes of grace after install, then one silent warning that pages nobody.
        probe(at(5))
        assert 'silent_raised' not in tick(at(5))
        probe(at(11))
        assert 'silent_raised' in tick(at(11))
        assert alerts('HetznerNetworkWatchSilent').startswith('warning|The Hetzner network watch has delivered no readable server list since it was installed')
        assert sql("SELECT count(*) FROM public.notifications") == '0', 'a silent watch is not an owner page'
        assert 'silent_raised' not in tick(at(12)), 'one warning per silence'

        # 2. The real watcher, through a stand-in hcloud and psql exactly as db.sh runs it.
        bindir = scratch / 'bin'
        bindir.mkdir()
        hcloud_out = scratch / 'hcloud.json'
        hcloud = bindir / 'hcloud'
        hcloud.write_text('#!/bin/sh\n'
                          'case "$*" in "--context smarter-poker server list -o json") ;; *) echo "unexpected: $*" >&2; exit 64;; esac\n'
                          f'if [ -f "{scratch}/hcloud.fail" ]; then cat "{scratch}/hcloud.fail" >&2; exit 1; fi\n'
                          f'cat "{hcloud_out}"\n')
        db = bindir / 'db.sh'
        # db.sh is `direct-db.py -X -At "$@"` against production; here the same psql flags against this cluster.
        db.write_text('#!/bin/sh\nexec ' + ' '.join(f"'{a}'" for a in psql[:9]) + ' -X -At "$@"\n')
        for f in (hcloud, db):
            f.chmod(0o755)
        log = scratch / 'watch.log'
        env = {**os.environ, 'HCLOUD_BIN': str(hcloud), 'HETZNER_WATCH_DB': str(db), 'HETZNER_WATCH_LOG': str(log)}

        def watcher(*args):
            r = subprocess.run([sys.executable, '-B', str(WATCHER), *args], capture_output=True, text=True, env=env, timeout=60)
            return r.returncode, r.stdout

        def hetzner(blocked):
            def server(sid, name, v4, v6):
                return {'id': sid, 'name': name, 'status': 'running', 'public_net': {
                    'ipv4': {'ip': v4, 'blocked': blocked}, 'ipv6': {'ip': v6, 'blocked': blocked}}}
            hcloud_out.write_text(json.dumps([
                server(127861894, 'openclaw-dispatcher', '178.104.160.250', '2a01:4f8:1c1b:5eb0::/64'),
                server(127930016, 'workers-dispatcher', '178.104.180.220', '2a01:4f8:c013:c5f3::/64'),
                server(163829527, 'club-arena-turn', '178.156.160.206', '2a01:4ff:f0:5296::/64'),
                server(180301784, 'reels-transcode-worker-20261212', '178.105.121.227', '2a01:4f8:c012:ea85::/64'),
                server(180302523, 'ca-static-origin-cpx11', '5.161.121.210', '2a01:4ff:f0:2f9f::/64'),
                server(180302815, 'club-arena-engine-standby-cx53', '49.13.232.218', '2a01:4f8:1c19:f7ea::/64'),
                server(180334729, 'club-arena-engine', '5.161.252.33', '2a01:4ff:f0:f1f7::/64')]))

        # The dry run prints the reading and the one statement, and writes nothing.
        hetzner(False)
        rc, out = watcher('--dry-run')
        lines = out.strip().split('\n')
        assert rc == 0 and lines[1] == "SELECT public.fn_ca_hetzner_network_report(:'r'::jsonb);", out
        dry = json.loads(lines[0])
        assert dry['ok'] is True and len(dry['servers']) == 7 and dry['context'] == 'smarter-poker'
        assert {'name': 'club-arena-engine', 'ipv4_blocked': False}.items() <= dry['servers'][6].items()
        assert sql("SELECT count(*) FROM smarter_private.ca_hetzner_network_readings") == '0'

        # hcloud refusing is a reading the watch could not take: no resolve, no all-clear.
        (scratch / 'hcloud.fail').write_text('hcloud: unauthorized (unauthorized)')
        rc, _ = watcher()
        assert rc == 0
        assert sql("SELECT ok::text || '|' || error FROM smarter_private.ca_hetzner_network_readings ORDER BY id DESC LIMIT 1") \
            == 'false|hcloud server list exited 1: hcloud: unauthorized (unauthorized)'
        assert alerts('HetznerNetworkWatchSilent') != '', 'an unreadable list never ends the silence'
        (scratch / 'hcloud.fail').unlink()
        rc, _ = watcher()
        assert rc == 0 and alerts('HetznerNetworkWatchSilent') == ''
        assert alerts('HetznerNetworkWatchSilent', 'resolved') != ''
        assert 'blocked=- error=- db_rc=0' in log.read_text().strip().split('\n')[-1]

        # 3. The incident. The readings above carried the database's own clock;
        #    from here the times are the incident's own (UTC; 10:50:53Z is 04:50:53 Chicago).
        sql("UPDATE smarter_private.ca_hetzner_network_state SET last_ok_at = '2026-12-18 10:49:00+00', "
            "installed_at = '2026-12-17 00:00:00+00'")
        sql("UPDATE public.test_quiet SET reason = 'the daily 4 to 6 AM Chicago maintenance window'")
        start = '2026-12-18 10:50:53+00'
        probe('2026-12-18 10:51:53+00', start, 4, 'Connection timed out after 5002 milliseconds')
        assert 'unreachable_raised' not in tick('2026-12-18 10:51:53+00'), 'one minute is not an outage'
        probe('2026-12-18 10:52:58+00', start, 9, 'Connection timed out after 5002 milliseconds')
        held = tick('2026-12-18 10:52:58+00')
        assert 'unreachable_raised' not in held and 'daily 4 to 6 AM' in held['unreachable_held'], held

        hetzner(True)
        blocked_reading = json.loads(watcher('--dry-run')[1].split('\n')[0])
        r = report(blocked_reading, '2026-12-18 10:53:10+00')
        assert 'raised' in r and r['blocked'] == 7, r
        instruction = ('Hetzner has blocked the public IP of ca-static-origin-cpx11, club-arena-engine, club-arena-engine-standby-cx53 '
                       'and 4 more (7 of 7 servers): account suspension (usually an unpaid or returned invoice). Do not reboot or re-IP; '
                       'pay the open invoice at accounts.hetzner.com.')
        assert alerts('HetznerPublicIpBlocked') == 'critical|' + instruction, alerts('HetznerPublicIpBlocked')
        assert pages('Hetzner Blocked Our Servers') == instruction, pages('Hetzner Blocked Our Servers')

        probe('2026-12-18 10:53:58+00', start, 13, 'Connection timed out after 5002 milliseconds')
        r = tick('2026-12-18 10:53:58+00')
        assert 'unreachable_raised' in r and r['hetzner'] == 'blocked', r
        page = pages('Engine Unreachable From Outside')
        assert page.startswith('engine.smarter.poker/health has not answered from outside the engine host for 3 minutes '
                               '(since 04:50 Central; last probe: Connection timed out after 5002 milliseconds). Cause: '
                               + instruction[:60]), page
        assert alerts('EngineUnreachableFromOutside').startswith('critical|'), 'critical'
        assert len(page) <= 500

        # 4. Repeats and an unreadable reading change nothing.
        report(blocked_reading, '2026-12-18 10:54:10+00')
        report({'ok': False, 'error': 'hcloud server list did not answer within 25 s'}, '2026-12-18 10:55:10+00')
        report({'ok': True, 'servers': []}, '2026-12-18 10:56:10+00')
        report({'ok': True, 'servers': [{'ipv4_blocked': False}]}, '2026-12-18 10:56:20+00')
        probe('2026-12-18 10:56:58+00', start, 25, 'Connection timed out after 5002 milliseconds')
        tick('2026-12-18 10:56:58+00')
        assert sql("SELECT count(*) FROM public.operational_alert_events WHERE status = 'firing' AND source = 'hetzner-network-watch'") == '2'
        assert sql("SELECT count(*) FROM public.notifications") == '2', 'one page per kind per episode'

        # 5. The invoice is paid: a clear list ends the block page, the probe answering ends the engine page.
        hetzner(False)
        clear = json.loads(watcher('--dry-run')[1].split('\n')[0])
        r = report(clear, '2026-12-18 16:17:10+00')
        assert 'resolved' in r and alerts('HetznerPublicIpBlocked') == '', r
        assert 'unblocked at 10:17 Central, after 324 minutes' in sql(
            "SELECT payload->>'resolution' FROM public.operational_alert_events WHERE alertname = 'HetznerPublicIpBlocked'")
        assert alerts('EngineUnreachableFromOutside') != '', 'still unreachable until the probe answers'
        probe('2026-12-18 16:18:40+00')
        r = tick('2026-12-18 16:18:40+00')
        assert 'unreachable_resolved' in r and alerts('EngineUnreachableFromOutside') == '', r
        assert 'answered from outside again by 10:18 Central, 327 minutes after the first failed probe' in sql(
            "SELECT payload->>'resolution' FROM public.operational_alert_events WHERE alertname = 'EngineUnreachableFromOutside'")

        # 6a. Outside a quiet window, nothing blocked: pages at 2 minutes, and says it is not a suspension.
        sql("UPDATE public.test_quiet SET reason = NULL")
        sql("UPDATE public.ca_owner_page_state SET last_firing_at = NULL, last_paged_at = NULL")
        report(clear, '2026-12-18 20:00:00+00')
        s2 = '2026-12-18 20:00:30+00'
        probe('2026-12-18 20:01:40+00', s2, 5, None)
        sql("UPDATE smarter_private.ca_engine_crash_watch_state SET down_http_status = 502")
        assert 'unreachable_raised' not in tick('2026-12-18 20:01:40+00')
        probe('2026-12-18 20:02:40+00', s2, 9, None)
        sql("UPDATE smarter_private.ca_engine_crash_watch_state SET down_http_status = 502")
        r = tick('2026-12-18 20:02:40+00')
        assert 'unreachable_raised' in r and r['hetzner'] == 'clear', r
        last = pages('Engine Unreachable From Outside').split('\n')[-1]
        assert last == ('engine.smarter.poker/health has not answered from outside the engine host for 2 minutes (since 14:00 Central; '
                        'last probe: HTTP 502). Hetzner reports no blocked public IP on any of its 7 servers (read 14:00 Central), '
                        'so this is not an account suspension.'), last
        probe('2026-12-18 20:03:40+00')
        assert 'unreachable_resolved' in tick('2026-12-18 20:03:40+00')

        # 6b. Inside a quiet window, nothing blocked: held until 15 minutes, then paged.
        sql("UPDATE public.test_quiet SET reason = 'a maintenance break'")
        report(clear, '2026-12-18 21:00:00+00')
        s3 = '2026-12-18 21:00:00+00'
        probe('2026-12-18 21:03:00+00', s3, 12, 'Connection refused')
        assert 'unreachable_raised' not in tick('2026-12-18 21:03:00+00')
        report(clear, '2026-12-18 21:14:30+00')
        probe('2026-12-18 21:15:00+00', s3, 60, 'Connection refused')
        r = tick('2026-12-18 21:15:00+00')
        assert 'unreachable_raised' in r, r
        assert sql("SELECT payload->>'summary' FROM public.operational_alert_events WHERE id = %s" % r['unreachable_raised']) \
            .endswith('It is past any planned break inside a maintenance break.')
        probe('2026-12-18 21:16:00+00')
        tick('2026-12-18 21:16:00+00')

        # 6c. A failure beside the prober is not an outage; a stale crash watch decides nothing;
        #     an old Hetzner reading is said to be unknown.
        sql("UPDATE public.test_quiet SET reason = NULL")
        s4 = '2026-12-18 22:00:00+00'
        probe('2026-12-18 22:05:00+00', s4, 20, 'SSL connection reset', near=True)
        r = tick('2026-12-18 22:05:00+00')
        assert 'unreachable_raised' not in r and 'beside the prober' in r['unreachable_held'], r
        probe('2026-12-18 22:00:00+00', s4, 20, 'Connection refused')
        r = tick('2026-12-18 22:05:00+00')
        assert r['probe'] == 'stale' and 'unreachable_raised' not in r, r
        probe('2026-12-18 22:05:00+00', s4, 20, 'Connection refused')
        r = tick('2026-12-18 22:05:00+00')
        assert 'unreachable_raised' in r and r['hetzner'] == 'unknown', r
        assert 'Whether Hetzner has blocked the servers is unknown' in sql(
            "SELECT payload->>'summary' FROM public.operational_alert_events WHERE id = %s" % r['unreachable_raised'])

        # 7. Only the service role calls the watch.
        for role in ('anon', 'authenticated'):
            for fn in ("public.fn_ca_hetzner_network_report('{}'::jsonb)", 'public.fn_ca_hetzner_network_watch()'):
                assert 'permission denied' in sql(f'SET ROLE {role}; SELECT {fn};', expect_error=True)
        assert sql("SELECT command FROM cron.job WHERE jobname = 'ca-hetzner-network-watch-1m'") == 'SELECT public.fn_ca_hetzner_network_watch();'
        print('OK: a Hetzner suspension is paged in two minutes, with its cause, and resolves when it clears')
    finally:
        subprocess.run([pg_bin('pg_ctl'), '-D', str(data), '-m', 'immediate', 'stop'], capture_output=True)
        shutil.rmtree(scratch, ignore_errors=True)
        shutil.rmtree(sock, ignore_errors=True)


if __name__ == '__main__':
    main()
