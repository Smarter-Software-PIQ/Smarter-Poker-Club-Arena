#!/usr/bin/env python3
"""BIG-NIGHT REHEARSAL (2026-12-25): a Nightly 35K sized event on the Backup engine, measured. It judges nothing.

    ssh ca-backup 'python3 -I - [--entries 700]' < operations/ops-mac/big_night_rehearsal.py

It runs ON the Backup host, against the Backup's own database copy and whatever engine build is serving there. The
event is the Nightly 35K itself: the terms its schedule row carries in the copy. Only its clock is cut short, so the
add-on break comes in about half an hour instead of two: rebuys last three levels, each as short as the database allows
(8 minutes), and stacks are a tenth, so players bust, rebuy and break tables as they do later in the night. Horses are
entered through the door production enters them. Then it watches, and prints one JSON report:

    hand delay        the wait between two hands of one table, breaks left out
    add-ons           players alive when the add-on break opened, and how many bought
    lost replies      calls the engine made to the database that never answered, by kind
    also              rebuys, tables broken, blind level reached, save time, event loop delay

IT CANNOT TOUCH PRODUCTION. The Backup holds no production credential and its network reaches private addresses only
(standby-egress-lock); this checks both the host and the lock before it starts, and speaks only to the local container.

IT NEVER MAKES A CERTIFICATION WAIT. It takes no lease. It refuses to start while a certification runs or holds the
host, and stops within seconds when one arrives. It first marks the copy spent, so no certification can judge a build on
a copy this event ran on; it starts only when the copy is already old enough (--min-copy-age-minutes) that the next
certification would restore it anyway (scripts/release/copy-age.py, 90 minutes).

Exit 0 measured, 3 not run or stopped for a certification, 1 broken. A slow night is exit 0: read the report.
"""
import argparse
import calendar
import json
import os
import re
import subprocess
import sys
import time
import urllib.request

STATE = '/var/lib/club-arena-standby'
OUT = STATE + '/big-night'
DB = 'supabase_db_standby'
ENGINE = 'club-arena-engine-standby'
URL = 'http://127.0.0.1:18080'
NIGHTLY = '099ac5a4-c866-4acb-917c-31337bf468b1'  # tournament_schedules: Nightly 35K (NLH)
NAME = 'Big Night Rehearsal'
SERVICE = """SELECT set_config('request.jwt.claims','{"role":"service_role"}',false), set_config('request.jwt.claim.role','service_role',false) \\g /dev/null
SET ROLE service_role;
"""


class Stop(Exception):
    def __init__(self, code, outcome, why):
        super().__init__(why)
        self.code, self.outcome, self.why = code, outcome, why


def log(text):
    print('[%s] %s' % (time.strftime('%H:%M:%SZ', time.gmtime()), text), file=sys.stderr, flush=True)


def psql(sql, timeout=60):
    done = subprocess.run(['docker', 'exec', '-i', DB, 'psql', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1',
                           '-U', 'supabase_admin', '-d', 'postgres'],
                          input=sql, capture_output=True, text=True, timeout=timeout)
    if done.returncode:
        raise RuntimeError('psql: ' + done.stderr.strip()[-600:])
    return done.stdout.strip()


def metrics():
    with urllib.request.urlopen(URL + '/metrics', timeout=8) as answer:
        return answer.read().decode()


def series(text, name):
    """{labels: value} of one metric."""
    found = {}
    for labels, value in re.findall(r'^%s(\{[^}]*\})? ([-+0-9.eE]+)$' % re.escape(name), text, re.M):
        found[labels or ''] = float(value)
    return found


def lost(text):
    return {re.search(r'kind="([^"]+)"', k).group(1): v for k, v in series(text, 'poker_db_lost_replies_total').items()}


def quantile(before, after, group, q):
    """A Prometheus histogram_quantile over the run, for one rpc_group."""
    buckets = []
    old = series(before, 'poker_db_rpc_duration_ms_bucket')
    for labels, value in series(after, 'poker_db_rpc_duration_ms_bucket').items():
        if 'rpc_group="%s"' % group in labels:
            le = re.search(r'le="([^"]+)"', labels).group(1)
            buckets.append((float('inf') if le == '+Inf' else float(le), value - old.get(labels, 0)))
    buckets.sort()
    if not buckets or buckets[-1][1] <= 0:
        return None
    rank, low, seen = q * buckets[-1][1], 0.0, 0.0
    for le, count in buckets:
        if count >= rank:
            if le == float('inf'):
                return round(low)
            return round(low + (le - low) * ((rank - seen) / (count - seen) if count > seen else 1))
        low, seen = le, count
    return round(low)


def certification_present():
    """Why the host belongs to a certification now, or None. Unreadable counts as present."""
    running = subprocess.run(['pgrep', '-f', r'standby-engine(\.sh)? (certify|restore|restore-snapshot|seed|refresh|trial|run|snapshot-copy)( |$)'],
                             capture_output=True, text=True)
    if running.returncode != 1:
        return 'a standby-engine command is running'
    try:
        with open(STATE + '/run-lease.json') as handle:
            lease = json.load(handle)
        if int(lease['expiresAt']) > time.time():
            return 'Backup run %s holds the host' % lease.get('runId')
    except FileNotFoundError:
        return None
    except (OSError, ValueError, KeyError, TypeError):
        return 'the host lease could not be read'
    return None


def check_host(args):
    if subprocess.run(['systemctl', 'is-active', '--quiet', 'standby-egress-lock']).returncode:
        raise Stop(1, 'refused', 'this host has no active standby-egress-lock: not the Backup')
    why = certification_present()
    if why:
        raise Stop(3, 'not_run', why)
    with open(STATE + '/database.json') as handle:
        copy = json.load(handle)
    if copy.get('restoreValidated') is not True:
        raise Stop(3, 'not_run', 'the copy is already spent')
    age = (time.time() - calendar.timegm(time.strptime(copy['restoredAt'], '%Y-%m-%dT%H:%M:%SZ'))) / 60
    if age < args.min_copy_age_minutes:
        raise Stop(3, 'not_run', 'the copy is %d minutes old; the next certification could still use it' % age)
    health = json.load(urllib.request.urlopen(URL + '/health', timeout=8))
    if health.get('liveness') != 'ok':
        raise Stop(3, 'not_run', 'the Backup engine is not live')
    return round(age)


def spend_copy(sha):
    """The same mark standby-engine.sh mark_copy_spent writes: assert_valid_copy refuses it, the workflow restores."""
    path = STATE + '/database.json'
    with open(path) as handle:
        doc = json.load(handle)
    doc['restoreValidated'] = False
    doc['spentBy'] = {'sha': sha, 'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'by': 'big-night-rehearsal'}
    with open(path + '.spent.tmp', 'w') as handle:
        json.dump(doc, handle)
    os.replace(path + '.spent.tmp', path)


def create_event(args):
    return psql("""
DO $$
DECLARE v_terms jsonb; v_columns text; v_id uuid := gen_random_uuid();
BEGIN
  SELECT config -> 'midwayWeeklyTerms' INTO STRICT v_terms FROM public.tournament_schedules WHERE id = '%(nightly)s';
  IF v_terms IS NULL THEN RAISE EXCEPTION 'the Nightly 35K schedule carries no terms'; END IF;
  v_terms := v_terms || jsonb_build_object('id', v_id, 'name', '%(name)s', 'status', 'REGISTERING',
      'start_time', now() + make_interval(mins => %(lead)d), 'is_pinned', false, 'max_players', NULL, 'min_players', 4,
      'is_xmtt', true, 'rebuy_levels', %(rebuy_levels)d, 'late_reg_levels', %(rebuy_levels)d,
      'starting_chips', (v_terms ->> 'starting_chips')::int / 10, 'rebuy_chips', (v_terms ->> 'rebuy_chips')::int / 10,
      'addon_chips', (v_terms ->> 'addon_chips')::int / 10,
      'blind_structure', (SELECT jsonb_agg(l || jsonb_build_object('durationMinutes', 8) ORDER BY n)
                            FROM jsonb_array_elements(CASE jsonb_typeof(v_terms -> 'blind_structure')
                              WHEN 'string' THEN (v_terms ->> 'blind_structure')::jsonb ELSE v_terms -> 'blind_structure' END) WITH ORDINALITY x(l, n))::text)
    || (SELECT jsonb_build_object('club_id', club_id, 'union_id', union_id) FROM public.tournament_schedules WHERE id = '%(nightly)s');
  SELECT string_agg(quote_ident(a.attname), ', ') INTO v_columns FROM pg_attribute a
   WHERE a.attrelid = 'public.tournaments'::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' AND v_terms ? a.attname;
  EXECUTE format('INSERT INTO public.tournaments (%%1$s) SELECT %%1$s FROM jsonb_populate_record(NULL::public.tournaments, $1)', v_columns) USING v_terms;
END $$;
SELECT id FROM public.tournaments WHERE name = '%(name)s' ORDER BY created_at DESC LIMIT 1;
""" % {'nightly': NIGHTLY, 'name': NAME, 'lead': args.lead_minutes, 'rebuy_levels': args.rebuy_levels})


def enter_horses(event, args):
    """Through fn_register_horse_for_tournament_to_target, in batches, funded Horses only."""
    horses = psql("""SELECT DISTINCT p.id FROM public.profiles p JOIN public.club_members m ON m.user_id = p.id
      JOIN public.clubs c ON c.id = m.club_id JOIN public.tournaments t ON t.id = '%s'
     WHERE p.is_horse AND m.chip_balance >= 500 AND (c.id = t.club_id OR c.union_id = t.union_id)
     ORDER BY 1 LIMIT %d""" % (event, args.entries + 200)).split()
    entered, refusals = 0, {}
    for start in range(0, len(horses), 10):
        if entered >= args.entries:
            break
        why = certification_present()
        if why:
            raise Stop(3, 'yielded', why)
        answers = psql(SERVICE + '\n'.join(
            "SELECT public.fn_register_horse_for_tournament_to_target('%s','%s',true,%d);" % (event, h, args.entries)
            for h in horses[start:start + 10]), timeout=300)
        for line in answers.splitlines():
            if not line.startswith('{'):
                continue
            answer = json.loads(line)
            if answer.get('ok') is True:
                entered += 1
            else:
                reason = str(answer.get('reason') or answer.get('error'))[:60]
                refusals[reason] = refusals.get(reason, 0) + 1
    return entered, refusals


STATUS = """SELECT jsonb_build_object('status', t.status, 'level', t.current_level, 'started', t.started_at IS NOT NULL,
  'addon_started', t.addon_period_started_at, 'addon_ended', t.addon_period_ends_at,
  'addon_over', coalesce(t.addon_period_ends_at < now(), false),
  'playing', (SELECT count(*) FROM public.tournament_players p WHERE p.tournament_id = t.id AND p.status = 'playing'),
  'tables', (SELECT count(DISTINCT s.table_id) FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
              WHERE tb.tournament_id = t.id AND s.left_at IS NULL))
 FROM public.tournaments t WHERE t.id = '%s'"""

# Reads one event's rows. The same text measures a production night read-only, so the two can be compared.
MEASURE = """WITH t AS (SELECT * FROM public.tournaments WHERE id = '%(event)s'),
 hands AS (SELECT h.table_id, h.started_at, h.ended_at, lead(h.started_at) OVER (PARTITION BY h.table_id ORDER BY h.hand_number) AS next_at
   FROM public.hand_history h, t WHERE h.tournament_id = t.id AND h.started_at < coalesce(t.addon_period_ends_at, now()) + interval '3 minutes'),
 gaps AS (SELECT extract(epoch FROM g.next_at - g.ended_at) AS s FROM hands g, t
   WHERE g.next_at IS NOT NULL AND g.next_at >= g.ended_at
     -- The add-on break and the hourly synchronized break are owed waits.
     AND NOT (t.addon_period_started_at IS NOT NULL AND g.ended_at < t.addon_period_ends_at + interval '10 seconds' AND g.next_at > t.addon_period_started_at - interval '20 seconds')
     AND NOT (extract(minute FROM g.next_at) < 2 AND extract(minute FROM g.ended_at) >= 53)),
 p AS (SELECT * FROM public.tournament_players WHERE tournament_id = '%(event)s')
SELECT jsonb_build_object(
 'entries', (SELECT count(*) FROM p), 'rebuys', (SELECT coalesce(sum(rebuys), 0) FROM p), 'level_reached', (SELECT current_level FROM t),
 'tables_dealt', (SELECT count(DISTINCT table_id) FROM hands), 'hands', (SELECT count(*) FROM hands),
 'hand_delay_s', (SELECT jsonb_build_object('waits', count(*), 'p50', round(percentile_cont(0.5) WITHIN GROUP (ORDER BY s)::numeric, 2),
    'p95', round(percentile_cont(0.95) WITHIN GROUP (ORDER BY s)::numeric, 2), 'p99', round(percentile_cont(0.99) WITHIN GROUP (ORDER BY s)::numeric, 2),
    'max', round(max(s)::numeric, 1), 'over_10s', count(*) FILTER (WHERE s > 10)) FROM gaps),
 'add_on', (SELECT jsonb_build_object('break_opened', addon_period_started_at, 'break_seconds', round(extract(epoch FROM addon_period_ends_at - addon_period_started_at)),
    'alive_at_break', (SELECT count(*) FROM p WHERE registered_at <= addon_period_started_at AND (eliminated_at IS NULL OR eliminated_at > addon_period_started_at)),
    'bought', (SELECT count(*) FROM p WHERE add_on)) FROM t))"""


def run(args):
    copy_age = check_host(args)
    sha = subprocess.run(['docker', 'inspect', '-f', '{{index .Config.Labels "com.smarterpoker.standby.sha"}}', ENGINE],
                         capture_output=True, text=True, check=True).stdout.strip()
    report = {'kind': 'big_night_rehearsal', 'engine_sha': sha, 'copy_age_minutes': copy_age, 'rebuy_levels': args.rebuy_levels,
              'started_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
    event = None
    try:
        spend_copy(sha)
        event = create_event(args)
        report['event'] = event
        log('event %s on engine %s' % (event, sha[:12]))
        began = time.time()
        report['entered'], report['entry_refusals'] = enter_horses(event, args)
        report['entry_seconds'] = round(time.time() - began)
        log('entered %d Horses in %d s; refused %s' % (report['entered'], report['entry_seconds'], report['entry_refusals']))
        if report['entered'] < args.entries * 0.8:
            raise Stop(1, 'broken', 'only %d of %d Horses could be entered' % (report['entered'], args.entries))
        before = metrics()
        deadline = time.time() + args.max_minutes * 60
        peak_tables, loop_ms, said = 0, 0.0, None
        while True:
            why = certification_present()
            if why:
                raise Stop(3, 'yielded', why)
            now = json.loads(psql(STATUS % event))
            peak_tables = max(peak_tables, now['tables'])
            after = metrics()
            loop_ms = max([loop_ms] + list(series(after, 'poker_event_loop_delay_recent_p99_ms').values()))
            state = (now['status'], now['level'], now['addon_started'] is not None)
            if state != said:
                log('%s level %s: %d playing at %d tables' % (now['status'], now['level'], now['playing'], now['tables']))
                said = state
            if now['addon_over'] and time.time() > calendar.timegm(time.strptime(now['addon_ended'][:19], '%Y-%m-%dT%H:%M:%S')) + 180:
                break
            if now['status'] in ('COMPLETED', 'CANCELLED') or time.time() > deadline:
                report['incomplete'] = 'the add-on break was not reached (%s, level %s)' % (now['status'], now['level'])
                break
            time.sleep(5)
        report.update(json.loads(psql(MEASURE % {'event': event}, timeout=120)))
        old, new = lost(before), lost(after)
        report['lost_replies'] = {k: int(new[k] - old.get(k, 0)) for k in sorted(new)}
        report['db_p95_ms'] = {g: quantile(before, after, g, 0.95) for g in ('hand_commit', 'f06_continuation', 'f06_lifecycle', 'tournament_rebuy', 'tournament_move')}
        report['peak_tables'], report['tables_left'], report['event_loop_p99_ms_max'] = peak_tables, now['tables'], round(loop_ms)
        report['outcome'] = 'incomplete' if 'incomplete' in report else 'measured'
        return 0, report
    except Stop as stop:
        report['outcome'], report['why'] = stop.outcome, stop.why
        return stop.code, report
    except Exception as error:  # a broken rehearsal says so; it never leaves a certification waiting
        report['outcome'], report['why'] = 'broken', '%s: %s' % (type(error).__name__, str(error)[-600:])
        return 1, report


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--entries', type=int, default=700)
    parser.add_argument('--rebuy-levels', type=int, default=3, help='levels before the add-on break')
    parser.add_argument('--lead-minutes', type=int, default=6)
    parser.add_argument('--max-minutes', type=int, default=55)
    parser.add_argument('--min-copy-age-minutes', type=int, default=45)
    args = parser.parse_args()
    try:
        code, report = run(args)
    except Stop as stop:
        code, report = stop.code, {'kind': 'big_night_rehearsal', 'outcome': stop.outcome, 'why': stop.why}
    if report.get('event'):
        os.makedirs(OUT, exist_ok=True)
        with open('%s/%s.json' % (OUT, report['started_at'].replace(':', '')), 'w') as handle:
            json.dump(report, handle, indent=1)
    print(json.dumps(report), flush=True)
    return code


if __name__ == '__main__':
    sys.exit(main())
