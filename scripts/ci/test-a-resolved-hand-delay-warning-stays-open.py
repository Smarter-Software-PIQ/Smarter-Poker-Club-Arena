"""A hand delay warning is still waiting for an agent after the delay has ended.

Runs production's own alert path on a throwaway PostgreSQL: a row in financial_alerts, the capture
trigger, the intake functions, the inbox, its classifier and the resolved-twin rule. Each body comes
from the migration that last wrote it and must have the md5 production holds. A warning is opened and
resolved the way fn_ca_hand_gap_watch does it, and the test then looks for it as an agent would.
"""
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
INTAKE = '20260917062322_*'
# signature: (migration that last wrote it, md5 production held on December 31 2026)
BODIES = {
    'public.fn_operational_alert_severity_rank(text)': ('20261031191120_*', '5e6c025806623b80a4415276e744448a'),
    'public.fn_operational_alert_stamp_destination()': ('20261109184743_*', '805709d4a1d7cc72678686dfa5246212'),
    'public.fn_operational_alert_preserve_last_firing_on_resolve()': ('20261126175536_*', '09ce83aef37476f256f1d61903c6febd'),
    'public.fn_record_operational_alert(text,text,text,text,text,jsonb)': ('writer', 'c0a77cce37f8a05acc9facc335ac646e'),
    'operational_source_intake.mapping(text,jsonb)': (INTAKE, '6ee2f916c376e40a50b2a448d622b746'),
    'operational_source_intake.reference(uuid)': (INTAKE, '16ef8a75f57ea9944a882c5ed1450c86'),
    'operational_source_intake.receipt_row(operational_alert_events,text)': (INTAKE, 'f632abdd64e5ba45a3d74298ef1e10a3'),
    'operational_source_intake.record_strict(text,jsonb,text,uuid)': (INTAKE, 'f544c3bb7508e7c74aff95445ddd19c5'),
    'operational_source_intake.try_delivery(uuid)': (INTAKE, 'c2188e9d92e925966ebdccff40804eaf'),
    'operational_source_intake.preserve(text,jsonb,text)': (INTAKE, 'd65ad45efff48ca9bc43df88b93581c6'),
    'public.fn_capture_operational_source_event()': ('20261229191500_*', '1bce5499ee2c41908ea48a90c21ba5e3'),
    'public.fn_operational_alert_mirror_classify()': ('20261223044500_*', '0259f8f3564ba9089f121523036c8a9e'),
    'public.fn_operational_alert_resolved_twin_closes_firing()': ('20261224043100_*', '20dd33c7b3c0ff0a0da48cf14cc4d05b'),
}
WRITER = ROOT / 'scripts/ci/fixtures/one-open-alert-row/functions.live-20261225.sql'  # production, December 25
SCHEMA = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA operational_source_intake;
CREATE TABLE public.financial_alerts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz DEFAULT now(),
  severity text, source text, message text, context jsonb, resolved boolean NOT NULL DEFAULT false, resolved_at timestamptz, resolution text);
CREATE TABLE public.ca_drift_incidents(id uuid, status text, closure_basis text, root_cause text, resolution text,
  correction_ref text, detected_at timestamptz, resolved_at timestamptz);
CREATE TABLE public.operational_alert_events(
  id bigserial PRIMARY KEY, source text NOT NULL, event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 512),
  alertname text NOT NULL, status text NOT NULL CHECK (status IN ('firing','resolved','info')), severity text NOT NULL,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 262144),
  received_at timestamptz NOT NULL DEFAULT now(), last_received_at timestamptz NOT NULL DEFAULT now(),
  delivery_count bigint NOT NULL DEFAULT 1, investigation_status text NOT NULL DEFAULT 'new',
  investigation jsonb NOT NULL DEFAULT '{}', investigation_touched_at timestamptz, UNIQUE (source, event_key));
"""
TRIGGERS = """
CREATE TRIGGER a00_operational_source_intake AFTER INSERT OR UPDATE ON public.financial_alerts
  FOR EACH ROW EXECUTE FUNCTION fn_capture_operational_source_event();
CREATE TRIGGER a00_operational_alert_stamp_destination BEFORE INSERT ON public.operational_alert_events
  FOR EACH ROW EXECUTE FUNCTION fn_operational_alert_stamp_destination();
CREATE TRIGGER a0_operational_alert_mirror_classify BEFORE INSERT ON public.operational_alert_events
  FOR EACH ROW WHEN (new.investigation_status = 'new') EXECUTE FUNCTION fn_operational_alert_mirror_classify();
CREATE TRIGGER a0_operational_alert_preserve_last_firing_on_resolve BEFORE UPDATE OF status, last_received_at
  ON public.operational_alert_events FOR EACH ROW WHEN (old.status = 'firing' AND new.status = 'resolved'
  AND new.delivery_count = old.delivery_count AND new.last_received_at > old.last_received_at)
  EXECUTE FUNCTION fn_operational_alert_preserve_last_firing_on_resolve();
CREATE TRIGGER b_operational_alert_resolved_twin_closes_firing AFTER INSERT OR UPDATE OF status, delivery_count, payload
  ON public.operational_alert_events FOR EACH ROW WHEN (new.status = 'resolved' AND new.event_key NOT LIKE '%:firing'
  AND NOT (new.payload ? 'problem_key') AND new.source LIKE 'financial-alerts-%')
  EXECUTE FUNCTION fn_operational_alert_resolved_twin_closes_firing();
"""
base = Path(tempfile.mkdtemp(prefix='hdw-', dir='/tmp'))
owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')} | {'LC_ALL': 'C'}
checks = 0


def command(args, sql=None):
    r = subprocess.run([str(a) for a in args], input=sql, text=True, capture_output=True, env=env, timeout=120)
    if r.returncode or 'WARNING' in r.stderr:
        raise SystemExit(r.stderr or r.stdout)
    return r.stdout.strip()


def run(sql):
    return command([PG / 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-h', base, '-p', '55863', '-U', 'postgres', '-d', 'postgres'], sql)


def check(name, got, want):
    global checks
    if got != want:
        raise SystemExit(f'FAIL {name}\n  got  {got}\n  want {want}')
    checks += 1


def migration(pattern):
    found = sorted(MIG.glob(pattern + '.sql'))
    assert len(found) == 1, (pattern, found)
    return found[0].read_text()


def install():
    text = migration(INTAKE)
    for table in ('snapshots', 'deliveries'):
        run(re.search(r'CREATE TABLE operational_source_intake\.' + table + r' \(.*?\n\);', text, re.S).group(0))
    for sig, (where, md5) in BODIES.items():
        name = re.escape(sig.split('(')[0].removeprefix('public.'))
        text = WRITER.read_text() if where == 'writer' else migration(where)
        m = re.search(r'CREATE (?:OR REPLACE )?FUNCTION\s+(?:public\.)?' + name + r'\s*\(.*?\bAS\s+(\$\w*\$).*?\1[^;]*;',
                      text, re.S | re.I)
        assert m, sig
        run('SET search_path = public, pg_catalog; ' + m.group(0))
        if sig.startswith('public.fn_operational_alert_severity_rank'):  # 20261031192524 set it afterwards
            run(f"ALTER FUNCTION {sig} SET search_path TO 'pg_catalog'")
        if '.receipt_row(' in sig:  # and 20260917072941 edited it in place
            later = migration('20260917072941_*')
            old, new = (re.search(rf'\${k}_fragment\$(.*?)\${k}_fragment\$', later, re.S).group(1) for k in ('old', 'new'))
            body = run(f"SELECT pg_get_functiondef('{sig}'::regprocedure)")
            assert body.count(old) == 1, sig
            run(body.replace(old, new))
        if where == 'writer':  # and 20261225162754 edited it in place: the first edit of its $edit$ block
            edit = re.search(r'DO \$edit\$.*?EXECUTE v_def;', migration('20261225162754_*'), re.S).group(0)
            run(edit + ' END $edit$;')
        check(f"production's {sig}", run(f"SELECT md5(pg_get_functiondef('{sig}'::regprocedure))"), md5)
    run(TRIGGERS)


def inbox(alert):
    return run("SELECT status || '/' || investigation_status FROM operational_alert_events"
               f" WHERE source = 'financial-alerts-backfill' AND event_key = '{alert}'")


def unread():
    """The rows an agent still has to read."""
    return run("SELECT coalesce(string_agg(event_key, ' ' ORDER BY id), '') FROM operational_alert_events WHERE investigation_status = 'new'")


def resolved(source, resolution, severity='warning'):
    """Open an alert, resolve it as the watch does, and return what the inbox holds for it."""
    alert = run(f"INSERT INTO financial_alerts(severity, source, message, context) VALUES ('{severity}', '{source}', 'm', '{{}}') RETURNING id")
    check(f'{source}: it arrives open and unread', inbox(alert), 'firing/new')
    run(f"UPDATE financial_alerts SET resolved = true, resolved_at = now(), resolution = '{resolution}' WHERE id = '{alert}'")
    return alert, inbox(alert)


CLEAR = 'unintended p95 back within the 250 ms budget for cash fold'
INTENDED = ('reliability runbook hand_gap_classification: every slow hand (3) in the 15-minute window ending'
            ' 2026-12-31 12:15:00+00 was an intended wait {"rebuy": 3}')
REPLACED = 'replaced by a critical alert: 14 slow hands of 119 in 15 minutes for cash fold'
try:
    if owner:
        shutil.chown(base, 'postgres')
    command(owner + [PG / 'initdb', '-D', base / 'data', '-A', 'trust', '-U', 'postgres'])
    command(owner + [PG / 'pg_ctl', '-D', base / 'data', '-o', f"-k {base} -p 55863 -c listen_addresses=''", '-l', base / 'log', '-w', 'start'])
    run(SCHEMA)
    install()

    _, state = resolved('fn_ca_hand_gap_watch', CLEAR)
    check('OLD: a resolved hand delay warning is closed unread', (state, unread()), ('resolved/informational', ''))
    print('old rule: a resolved hand delay warning is marked informational and nobody has to read it')

    run('TRUNCATE operational_alert_events, financial_alerts, operational_source_intake.snapshots CASCADE')
    run(migration('*_a_resolved_hand_delay_warning_stays_open'))
    check('the probe leaves nothing', run('SELECT count(*) FROM operational_alert_events'), '0')

    alert, state = resolved('fn_ca_hand_gap_watch', CLEAR)
    check('NEW: the resolved warning is unread, and an agent finds it', (state, unread()), ('resolved/new', alert))
    check('a warning replaced by a critical alert closes with it', resolved('fn_ca_hand_gap_watch', REPLACED)[1], 'resolved/informational')
    check('its critical alert stays unread', resolved('fn_ca_hand_gap_watch', CLEAR, 'critical')[1], 'resolved/new')
    check('another resolved warning closes as before', resolved('some.other.warning', 'cleared')[1], 'resolved/informational')
    check('two rows wait for an agent, no more', len(unread().split()), 2)
    run(f"UPDATE operational_alert_events SET investigation_status = 'verified_fixed' WHERE event_key = '{alert}'")
    run(f"UPDATE financial_alerts SET resolution = resolution || '.' WHERE id = '{alert}'")
    check("an agent's review closes it, and it stays closed", inbox(alert), 'resolved/verified_fixed')

    # A runbook looked at every slow hand and found only waits the rules owe: nothing is left to read.
    check('BEFORE: a warning classified as an intended wait stays unread', resolved('fn_ca_hand_gap_watch', INTENDED)[1], 'resolved/new')
    run('TRUNCATE operational_alert_events, financial_alerts, operational_source_intake.snapshots CASCADE')
    run(migration('*_an_intended_wait_is_not_left_unread'))
    check('the second probe leaves nothing', run('SELECT count(*) FROM operational_alert_events'), '0')
    # tests/a-fix-is-proved-on-the-body-the-migrations-leave.law.test.ts gives a body to play instead: the newest, or the one before the fix.
    if os.environ.get('PLAY_BODY'):
        run(Path(os.environ['PLAY_BODY']).read_text())
    check('AFTER: it closes', resolved('fn_ca_hand_gap_watch', INTENDED)[1], 'resolved/informational')
    check('a critical one still waits for an agent', resolved('fn_ca_hand_gap_watch', INTENDED, 'critical')[1], 'resolved/new')
    check('a real delay still waits for an agent', resolved('fn_ca_hand_gap_watch', CLEAR)[1], 'resolved/new')
    check('a replaced warning still closes', resolved('fn_ca_hand_gap_watch', REPLACED)[1], 'resolved/informational')
    check('two rows wait for an agent, no more', len(unread().split()), 2)
    print(f'PASS: {checks} checks')
finally:
    subprocess.run([str(a) for a in owner + [PG / 'pg_ctl', '-D', base / 'data', '-m', 'immediate', 'stop']], capture_output=True)
    shutil.rmtree(base, ignore_errors=True)
