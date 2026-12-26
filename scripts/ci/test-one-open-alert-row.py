"""One continuing problem is one open alert row, and one incident key has one holder.

Loads the production bodies read on 2026-12-25 into a throwaway PostgreSQL
cluster on a Unix socket (no network, no production connection), shows both
faults on them, installs 20261225162754 and 20261225162917 and proves the rules.
"""
import json
import os
import pathlib
import re
import shutil
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
FIXTURE = ROOT / 'scripts/ci/fixtures/one-open-alert-row/functions.live-20261225.sql'
pg = pathlib.Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
env['LC_ALL'] = 'C'
as_owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
cluster = pathlib.Path(tempfile.mkdtemp(prefix='one-row-', dir='/tmp'))
if as_owner:
    shutil.chown(cluster, 'postgres')
PSQL = [str(pg / 'psql'), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', str(cluster), '-U', 'postgres', '-d', 'postgres']
passed = 0


def run(args, **kw):
    return subprocess.run(as_owner + [str(a) for a in args], env=env, text=True, capture_output=True, **kw)


def sql(q):
    r = subprocess.run(PSQL + ['-f', '-'], input=q, env=env, text=True, capture_output=True)
    assert r.returncode == 0, q[:2000] + '\n' + r.stderr
    return r.stdout.strip()


def load(path):
    r = subprocess.run(PSQL + ['-f', str(path)], env=env, text=True, capture_output=True)
    assert r.returncode == 0, r.stderr


def bodies(suffix, *names):
    # The text production holds, from the migration that last wrote it.
    text = next(MIG.glob(f'*_{suffix}.sql')).read_text()
    for name in names:
        m = re.search(r'CREATE OR REPLACE FUNCTION ' + re.escape(name) + r'\s*\(.*?AS (\$\w*\$).*?\1[^;]*;', text, re.S)
        assert m, name
        sql('SET check_function_bodies = off;' + m.group(0))


def ok(name, cond, detail=''):
    global passed
    assert cond, f'{name}: {detail}'
    passed += 1
    print('ok', name)


def record(source, key, name, status, severity, payload):
    lit = json.dumps(payload).replace("'", "''")
    return int(sql(f"SELECT public.fn_record_operational_alert('{source}','{key}','{name}','{status}','{severity}','{lit}'::jsonb)"))


def row(i):
    return json.loads(sql(f"SELECT to_jsonb(e) FROM public.operational_alert_events e WHERE id={i}"))


SCHEMA = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA smarter_private; GRANT USAGE ON SCHEMA smarter_private TO service_role;
CREATE TABLE public.operational_alert_events(
  id bigserial PRIMARY KEY, source text NOT NULL, event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 512),
  alertname text NOT NULL, status text NOT NULL CHECK (status IN ('firing','resolved','info')), severity text NOT NULL,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 262144),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(), last_received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivery_count bigint NOT NULL DEFAULT 1, investigation_status text NOT NULL DEFAULT 'new',
  investigation jsonb NOT NULL DEFAULT '{}', investigation_touched_at timestamptz, UNIQUE (source, event_key));
CREATE TABLE smarter_private.host_heartbeats(host text PRIMARY KEY, expected boolean DEFAULT true, beat_at timestamptz DEFAULT now(),
  max_silence interval DEFAULT '15 minutes', details jsonb, silent_since timestamptz, silence_event_key text);
CREATE TABLE smarter_private.reliability_incidents(id uuid PRIMARY KEY);
CREATE TABLE smarter_private.reliability_incident_events(id bigserial, incident_id uuid REFERENCES smarter_private.reliability_incidents(id),
  kind text, detail jsonb, at timestamptz);
CREATE TABLE smarter_private.reliability_incident_claims(incident_id uuid PRIMARY KEY, agent_session text NOT NULL, branch text,
  pull_request text, claimed_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, progress_at timestamptz NOT NULL,
  pr_merged_at timestamptz, CHECK (expires_at > claimed_at));
"""
TRIGGERS = """
CREATE TRIGGER a0_preserve BEFORE UPDATE OF status, last_received_at ON public.operational_alert_events FOR EACH ROW
  WHEN (old.status='firing' AND new.status='resolved' AND new.delivery_count=old.delivery_count AND new.last_received_at>old.last_received_at)
  EXECUTE FUNCTION public.fn_operational_alert_preserve_last_firing_on_resolve();
CREATE TRIGGER b_operational_alert_resolved_twin_closes_firing AFTER INSERT OR UPDATE OF status, delivery_count, payload
  ON public.operational_alert_events FOR EACH ROW
  WHEN (new.status='resolved' AND (new.source='host-heartbeat' OR jsonb_typeof(new.payload->'resolves_event_ids')='array'))
  EXECUTE FUNCTION public.fn_operational_alert_resolved_twin_closes_firing();
"""
CRED = {'host': 'm', 'variable': 'A', 'verdict': 'rejected'}
VERCEL = {'provider': 'vercel', 'http_status': 403, 'endpoints': ['vercel:b', 'vercel:a']}
try:
    r = run([pg / 'initdb', '-D', cluster / 'd', '-U', 'postgres', '-A', 'trust'])
    assert r.returncode == 0, r.stderr
    r = run([pg / 'pg_ctl', '-D', cluster / 'd', '-w', '-l', cluster / 'log', '-o', f'-k {cluster} -h ""', 'start'])
    assert r.returncode == 0, r.stderr
    sql(SCHEMA)
    bodies('mirror_alert_receipts_and_resolved_twins_are_informational', 'public.fn_operational_alert_severity_rank')
    bodies('digest_dispatch_and_alert_resolution_preserve_last_firing_at', 'public.fn_operational_alert_preserve_last_firing_on_resolve')
    bodies('primetime_phase7_breaks_f06_lane_alert_twins_bounty_hold', 'public.fn_operational_alert_resolved_twin_closes_firing')
    bodies('a_shipped_or_stale_incident_claim_stops_blocking', 'smarter_private.reliability_incident_claim_state', 'smarter_private.fn_claim_reliability_incident')
    load(FIXTURE)
    sql(TRIGGERS)

    # The faults, on the production bodies.
    old = [record('host-heartbeat', f'env-credential-rejected:m:A:{d}', 'HostEnvCredentialRejected', 'firing', 'warning', CRED)
           for d in ('20261211', '20261212', '20261213')]
    ok('before: three days of one refused key are three firing rows',
       sql("SELECT count(*) FROM operational_alert_events WHERE status='firing'") == '3')
    b = record('host-heartbeat', 'env-credential-rejected:m:B:20261211', 'HostEnvCredentialRejected', 'firing', 'warning', {**CRED, 'variable': 'B'})
    x = record('host-heartbeat', 'worse', 'Other', 'firing', 'warning', {'n': 1})
    record('host-heartbeat', 'worse', 'Other', 'firing', 'critical', {'n': 2})
    ok('before: a warning that turned critical stayed a warning', row(x)['severity'] == 'warning')
    cov = [record('worldhub.provider-account-watch', f'k{d}', 'ProviderAccountWatchCoverageGap', 'firing', 'warning', VERCEL) for d in range(3)]
    sql(f"UPDATE operational_alert_events SET investigation='{{\"note\":\"kept\"}}', investigation_status='investigating' WHERE id={cov[1]}")
    named = [record('worldhub.credential-watch', k, 'CredentialNeedsRenewal', 'firing', 'warning', {'problem_key': 'credential:v', 'n': 1}) for k in ('v:open', 'v:open2')]
    done = record('host-heartbeat', 'env-credential-rejected:m:A:20261101', 'HostEnvCredentialRejected', 'firing', 'warning', CRED)
    sql(f"UPDATE operational_alert_events SET investigation_status='verified_fixed' WHERE id={done}")

    load(next(MIG.glob('*_one_open_alert_row_per_continuing_problem.sql')))
    load(next(MIG.glob('*_an_incident_key_is_claimed_before_a_fix_is_built.sql')))

    keep = row(old[0])
    ok('the oldest row of a problem stays open and carries every delivery',
       keep['status'] == 'firing' and keep['delivery_count'] == 3 and [m['id'] for m in keep['payload']['merged_events']] == old)
    ok('its repeats are linked and keep their payload',
       all(row(i)['status'] == 'resolved' and row(i)['payload']['merged_into'] == old[0] and row(i)['payload']['variable'] == 'A' for i in old[1:]))
    ok('a problem already named before the install keeps its row',
       record('worldhub.credential-watch', 'v:open', 'CredentialNeedsRenewal', 'firing', 'warning', {'problem_key': 'credential:v', 'n': 1}) == named[0]
       and row(named[0])['delivery_count'] == 3 and row(named[1])['payload']['merged_into'] == named[0])
    ok('another variable is another problem', row(b)['status'] == 'firing' and 'merged_events' not in row(b)['payload'])
    ok('an existing note is kept', row(cov[1])['investigation']['note'] == 'kept' and row(cov[1])['investigation']['linked_20261225']['duplicate_of'] == cov[0])
    ok('a row somebody already closed is left alone', row(done)['investigation_status'] == 'verified_fixed' and row(done)['status'] == 'firing')

    pk = {**CRED, 'problem_key': 'env-credential-rejected:m:A'}
    again = record('host-heartbeat', 'env-credential-rejected:m:A:open', 'HostEnvCredentialRejected', 'firing', 'warning', pk)
    ok('the next delivery lands on the linked row', again == old[0] and row(again)['delivery_count'] == 4)
    ok('the same evidence is not written twice', 'evidence_history' not in row(again)['payload'])
    record('host-heartbeat', 'k', 'HostEnvCredentialRejected', 'firing', 'critical', {**pk, 'verdict': 'missing'})
    now = row(again)
    ok('a worse delivery raises the row, is unread again and is kept',
       now['severity'] == 'critical' and now['investigation_status'] == 'new' and now['payload']['verdict'] == 'rejected'
       and now['payload']['evidence_history'][-1]['payload']['verdict'] == 'missing')
    record('host-heartbeat', 'k', 'HostEnvCredentialRejected', 'firing', 'warning', pk)
    ok('a milder delivery never lowers it', row(again)['severity'] == 'critical')
    sql(f"UPDATE operational_alert_events SET investigation_status='verified_fixed' WHERE id={again}")
    record('host-heartbeat', 'k', 'HostEnvCredentialRejected', 'firing', 'warning', pk)
    ok('a problem closed as fixed but still true is unread again', row(again)['investigation_status'] == 'new')

    # Recovery the way operations/ops-mac/heartbeat.sh writes it.
    sql("UPDATE operational_alert_events SET status='resolved', payload=payload||'{\"resolution\":\"accepted\"}' WHERE source='host-heartbeat' "
        "AND alertname='HostEnvCredentialRejected' AND status='firing' AND investigation_status<>'verified_fixed' AND left(event_key,28)='env-credential-rejected:m:A:'")
    ok('recovery closes its own row', row(again)['status'] == 'resolved')
    ok('and not the row of another variable', row(b)['status'] == 'firing')
    new = record('host-heartbeat', 'k', 'HostEnvCredentialRejected', 'firing', 'warning', pk)
    ok('a new episode after recovery is a new row, and the old one is untouched',
       new != again and row(new)['delivery_count'] == 1 and row(new)['severity'] == 'warning' and row(again)['payload']['resolution'] == 'accepted')
    ok('its key still matches the prefix the producers resolve by', row(new)['event_key'].startswith('env-credential-rejected:m:A:'))
    ok('a resolved delivery closes the open row and answers with its id',
       record('host-heartbeat', 'k', 'HostEnvCredentialRejected', 'resolved', 'info', pk) == new and row(new)['status'] == 'resolved')
    ok('a second resolved delivery changes nothing', record('host-heartbeat', 'k', 'HostEnvCredentialRejected', 'resolved', 'info', pk) == new)

    cg = json.loads(sql("SELECT payload->'problem_key' FROM operational_alert_events WHERE id=%d" % cov[0]))
    want = sql("SELECT encode(sha256('vercel:a,vercel:b'),'hex')")
    ok('the coverage gap key is the one World Hub sends', cg == f'coverage-gap:vercel:403:{want}', cg)

    for i in range(230):
        record('t', 'k', 'T', 'firing', 'warning', {'problem_key': 'noisy', 'n': i})
    t = json.loads(sql("SELECT payload FROM operational_alert_events WHERE source='t'"))
    ok('evidence is bounded and the loss is counted', t['n'] == 0 and len(t['evidence_history']) == 200 and t['evidence_dropped'] == 29)
    big = {'problem_key': 'big', 'x': 'y' * 200000}
    record('t2', 'k', 'T', 'firing', 'warning', big)
    record('t2', 'k', 'T', 'firing', 'warning', {**big, 'x': 'z' * 200000})
    ok('two payloads too large for one row never fail the alert', sql("SELECT delivery_count FROM operational_alert_events WHERE source='t2'") == '2')

    # Ten producers at once.
    ps = [subprocess.Popen(PSQL + ['-c', "SELECT public.fn_record_operational_alert('race','k','R','firing','warning','{\"problem_key\":\"race\"}')"],
                           env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE) for _ in range(10)]
    assert all(p.wait() == 0 for p in ps)
    ok('ten deliveries at once are one row', sql("SELECT count(*)||'/'||max(delivery_count) FROM operational_alert_events WHERE source='race'") == '1/10')

    record('host-heartbeat', 'worse', 'Other', 'firing', 'critical', {'n': 3})
    ok('without a problem key a repeat can still raise the severity', row(x)['severity'] == 'critical' and row(x)['payload']['n'] == 1)

    sql("""INSERT INTO smarter_private.host_heartbeats(host,details) VALUES ('m','{"disks":{"ssd1":{"free_pct":3},"ssd2":{"free_pct":2}}}')""")
    for _ in range(3):
        sql('SELECT smarter_private.host_heartbeat_check()')
    ok('a full disk is one row each', sql("SELECT string_agg(delivery_count::text,',') FROM operational_alert_events WHERE alertname='HostDiskNearlyFull'") == '3,3')
    sql("""UPDATE smarter_private.host_heartbeats SET details='{"disks":{"ssd1":{"free_pct":30},"ssd2":{"free_pct":2}}}'""")
    sql('SELECT smarter_private.host_heartbeat_check()')
    ok('one drive recovering leaves the other open',
       sql("SELECT string_agg(payload->>'volume'||status,',' ORDER BY id) FROM operational_alert_events WHERE alertname='HostDiskNearlyFull'") == 'ssd1resolved,ssd2firing')

    # A green attestation closes and never opens.
    sql("""CREATE TABLE public.operational_notification_destinations(notification_id uuid PRIMARY KEY, recipient_user_id uuid,
      original_notification jsonb, captured_at timestamptz DEFAULT now(), target_task_id uuid DEFAULT '01a09b86-5ba8-7290-8657-1041f13dd3ca',
      inbox_event_id bigint, last_attempt_at timestamptz, last_error text)""")
    load(FIXTURE.with_name('owner-notification.live-20261226.sql'))

    def attest(n, title, data):
        i = f'00000000-0000-4000-8000-{n:012d}'
        note = json.dumps({'id': i, 'user_id': '47965354-0e56-43ef-931c-ddaab82af765', 'type': 'financial_attestation', 'title': title, 'data': data})
        sql(f"INSERT INTO operational_notification_destinations(notification_id,recipient_user_id,original_notification) VALUES ('{i}','47965354-0e56-43ef-931c-ddaab82af765','{note}')")
        return row(int(sql(f"SELECT public.fn_try_record_owner_notification('{i}')")))['id']
    ATT, GATE = 'Chip integrity: attention needed', 'Midway burn-in gate is GREEN'
    red = attest(1, ATT, {'green': False, 'open': 3})
    gate = attest(2, GATE, {'gate': 'green'})
    ok('before: a passed gate opened an alert and closed an unrelated one', row(gate)['status'] == 'firing' and row(red)['status'] == 'resolved')
    load(next(MIG.glob('*_a_green_attestation_closes_and_never_opens_an_alert.sql')))
    ok('the green row standing open is closed', row(gate)['status'] == 'resolved' and row(gate)['investigation_status'] == 'informational')
    red = attest(3, ATT, {'green': False, 'open': 3})
    gate = attest(4, GATE, {'gate': 'green'})
    ok('a passed gate is resolved and info', (row(gate)['status'], row(gate)['severity']) == ('resolved', 'info'))
    ok('and leaves open chip-integrity attention alone', row(red)['status'] == 'firing' and row(red)['severity'] == 'warning')
    ok('a red gate still opens', row(attest(5, 'Midway burn-in gate is RED', {'gate': 'red'}))['status'] == 'firing')
    green = attest(6, 'Chip integrity: all green', {'green': True, 'open': 0})
    ok('a green chip check is info and closes the older chip check', row(green)['severity'] == 'info' and row(red)['status'] == 'resolved')

    # Claims.
    def claim(session, branch='', pr='', key='stuck-migration-x', ttl='4 hours'):
        return json.loads(sql(f"SELECT smarter_private.fn_claim_incident_key('{key}','{session}','{branch}','{pr}','{ttl}')"))
    ok('the first session holds the key', claim('one', 'fix/a')['claimed'] is True)
    second = claim('two')
    ok('the second is told who holds it', second['claimed'] is False and second['owner'] == 'one' and second['branch'] == 'fix/a')
    ok('the holder adds its pull request', claim('one', '', '#12')['pull_request'] == '#12' and claim('two')['pull_request'] == '#12')
    ok('only the holder can release', sql("SELECT smarter_private.fn_release_incident_key('stuck-migration-x','two')") == 'f')
    sql("UPDATE smarter_private.reliability_incident_claims SET claimed_at=now()-interval '9 hours', progress_at=now()-interval '9 hours', expires_at=now()-interval '1 hour'")
    taken = claim('two')
    ok('an abandoned claim is taken over, and the earlier work is named', taken['claimed'] is True and taken['previous']['pull_request'] == '#12')
    ok('released', sql("SELECT smarter_private.fn_release_incident_key('stuck-migration-x','two')") == 't')
    ps = [subprocess.Popen(PSQL + ['-c', f"SELECT smarter_private.fn_claim_incident_key('race-key','s{i}')->>'claimed'"], env=env, text=True,
                           stdout=subprocess.PIPE) for i in range(8)]
    ok('eight sessions at once: one wins', sorted(p.communicate()[0].strip() for p in ps) == ['false'] * 7 + ['true'])
    ok('a bad key is refused', subprocess.run(PSQL + ['-c', "SELECT smarter_private.fn_claim_incident_key('A b','s')"], env=env, capture_output=True).returncode != 0)
    sql("INSERT INTO smarter_private.reliability_incidents VALUES ('00000000-0000-4000-8000-000000000001')")
    ok('an incident id still goes through its own door', claim('one', key='00000000-0000-4000-8000-000000000001')['incident_id'].endswith('1'))
    for role in ('anon', 'authenticated'):
        ok(f'{role} can call neither', sql(f"SELECT has_function_privilege('{role}','smarter_private.fn_claim_incident_key(text,text,text,text,interval)','EXECUTE') OR has_function_privilege('{role}','smarter_private.fn_record_operational_condition(text,text,text,text,text,jsonb)','EXECUTE')") == 'f')
    print(f'{passed} checks passed')
finally:
    run([pg / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', 'stop'])
    shutil.rmtree(cluster, ignore_errors=True)
