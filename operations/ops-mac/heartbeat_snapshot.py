#!/usr/bin/env python3
"""Collect one bounded heartbeat snapshot; optional probes cannot silence it."""
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import signal
import sys
import time

COMMAND_TIMEOUT = 3
DISK_TIMEOUT = 15
JOB_TIMEOUT = 120  # Well inside the existing five-minute LaunchAgent interval.


def command(args, timeout=COMMAND_TIMEOUT):
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout)


def process_running(args):
    try:
        result = command(args)
        if result.returncode not in (0, 1):
            return None
        return result.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return None


def disk_snapshot(script, timeout=DISK_TIMEOUT):
    # statvfs/ismount may block in the kernel on a busy or unavailable external
    # volume. A try/except around an in-process report() cannot bound that wait.
    try:
        result = command([sys.executable, '-B', str(script)], timeout)
        if result.returncode:
            return {'error': 'disk_report.py exited ' + str(result.returncode)}
        value = json.loads(result.stdout)
        if not isinstance(value, dict):
            raise ValueError('expected an object')
        return value
    except subprocess.TimeoutExpired:
        return {'error': 'disk_report.py timed out', 'timeout_s': timeout}
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        return {'error': ('disk_report.py: ' + str(exc))[:120]}


def queue_snapshot(queue_dir):
    # Directory enumeration is optional evidence too. A blocked filesystem
    # must not hold the parent before it records its heartbeat.
    try:
        result = command([sys.executable, '-c',
            'import glob,json,sys; print(json.dumps({s:len(glob.glob(sys.argv[1]+"/"+s+"/*.job")) for s in ("pending","running")}))',
            str(queue_dir)])
        if result.returncode:
            raise ValueError('queue count child failed')
        counts = json.loads(result.stdout)
        if not isinstance(counts, dict) or any(type(counts.get(k)) is not int for k in ('pending', 'running')):
            raise ValueError('queue count child returned invalid data')
        return counts
    except (OSError, ValueError, subprocess.SubprocessError):
        return {'pending': None, 'running': None}


# WHO HELD THE MEMORY (2026-12-11). On 2026-12-10 07:48-07:59Z macOS killed
# processes under memory pressure, the load reached 231, diskutil timed out
# (false SsdVolumeUnusable, incident 126cb728) and the heartbeat went silent
# (100b050f). The Jetsam reports showed 121 node processes in one coalition
# holding ~135 GiB on a 96 GiB host, but carry no command line, so the jobs
# could not be named. Every heartbeat now records the pressure level, swap and
# the largest process FAMILIES by resident memory. A family is the program name
# plus the script file name only (`node vitest.mjs`, `node horse-memory-replay.ts`):
# never an argument, path or environment value, because this goes to the database.
PRESSURE_LEVELS = {1: 'normal', 2: 'warn', 4: 'critical'}
SCRIPT_RE = re.compile(r'[^/\\\s]+\.(?:m?js|cjs|m?ts|cts|tsx|py)$')
INTERPRETERS = {'node', 'python', 'python3', 'Python', 'bun', 'deno', 'tsx'}
INTERPRETER_VALUE_FLAGS = {
    '-r', '--require', '--import', '--loader', '--experimental-loader',
    '-C', '--conditions', '--env-file', '--redirect-warnings', '--title',
    '--cpu-prof-dir', '--heap-prof-dir', '--diagnostic-dir', '-m',
}
INLINE_CODE_FLAGS = {'-e', '--eval', '-p', '--print', '-c'}
TOP_FAMILIES = 8


def process_family(args):
    args = args.strip()
    if not args:
        return '?'
    # An app bundle path may contain spaces: name the outermost .app.
    bundle = re.match(r'^/(?:[^/]+/)*?([^/]+)\.app/', args)
    if bundle:
        return bundle.group(1)[:40]
    tokens = args.split()
    exe = os.path.basename(tokens[0])
    if re.fullmatch(r'python3(\.\d+)?', exe):
        exe = 'python3'
    if exe in ('npm', 'npx') and len(tokens) > 2 and tokens[1] == 'exec':
        package = next((t for t in tokens[2:] if not t.startswith('-')), '')
        package = re.sub(r'(?<=.)@[^/@]*$', '', package)  # drop @version, keep @scope/
        if re.fullmatch(r'[@A-Za-z0-9._/-]+', package):
            return (exe + ' exec ' + package)[:60]
        return exe
    if exe not in INTERPRETERS:
        return exe[:40]
    # Rejoin tokens broken by spaces inside mounted volume paths (e.g.
    # `/Volumes/SmarterWork 1/agent-work/.../vitest.mjs`) before scanning.
    merged = []
    for token in tokens[1:]:
        if (
            merged
            and merged[-1].startswith('/')
            and not token.startswith('-')
            and not token.startswith('/')
            and '/' in token
            and not SCRIPT_RE.fullmatch(os.path.basename(merged[-1]))
            and not re.search(r'/(?:\.bin|bin)/[^/]+$', merged[-1])
        ):
            merged[-1] = merged[-1] + ' ' + token
        else:
            merged.append(token)
    # The program is the first argument that is a script file or a path
    # (an extension-less entry point such as node_modules/.bin/vitest); a
    # test file or other script passed to it later never replaces it.
    skip_next = False
    for token in merged:
        if skip_next:
            skip_next = False
            continue
        if token in INLINE_CODE_FLAGS:
            return (exe + ' ' + token)[:60]
        if token in INTERPRETER_VALUE_FLAGS:
            skip_next = True
            continue
        if token.startswith('-'):
            continue
        name = os.path.basename(token)
        if SCRIPT_RE.fullmatch(name) or ('/' in token and re.fullmatch(r'[A-Za-z0-9._-]+', name)):
            return (exe + ' ' + name)[:60]
    return exe


def parse_swap_used_mb(raw_output):
    """Parse `sysctl -n vm.swapusage` into integer MiB, with safe None fallback."""
    if not raw_output:
        return None
    match = re.search(r'used\s*=\s*([0-9]+(?:\.[0-9]+)?)\s*([KMGkmg])', str(raw_output))
    if not match:
        return None
    value = float(match.group(1))
    unit = match.group(2).upper()
    if unit == 'G':
        return round(value * 1024)
    if unit == 'K':
        return round(value / 1024)
    return round(value)


def format_pressure_summary(pressure, swap_used_mb, top_families, host=None):
    """Build a concise one-line summary naming pressure, swap MiB, and top 3 families."""
    label = (host + ' ') if host else ''
    swap_part = f'swap={swap_used_mb}MiB' if swap_used_mb is not None else 'swap=unknown'
    top3 = (top_families or [])[:3]
    if top3:
        fam_part = ', '.join(
            f"{t.get('family')} x{t.get('count')} ({t.get('rss_mb', round(float(t.get('rss_gib', 0)) * 1024))} MiB)"
            for t in top3
        )
    else:
        fam_part = 'none'
    return f"{label}pressure={pressure or 'unknown'} | {swap_part} | top3: {fam_part}"


def memory_snapshot(ps_output=None):
    try:
        level = int(command(['sysctl', '-n', 'kern.memorystatus_vm_pressure_level']).stdout.strip())
    except (OSError, ValueError, subprocess.SubprocessError):
        level = None
    try:
        swap_used_mb = parse_swap_used_mb(command(['sysctl', '-n', 'vm.swapusage']).stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        swap_used_mb = None
    pressure = PRESSURE_LEVELS.get(level, None if level is None else str(level))
    result = {'pressure': pressure,
              'swap_used_mb': swap_used_mb}
    try:
        if ps_output is None:
            listed = command(['ps', '-axww', '-o', 'rss=,args='])
            if listed.returncode:
                raise ValueError('ps exited ' + str(listed.returncode))
            ps_output = listed.stdout
        families = {}
        count = 0
        for line in ps_output.splitlines():
            rss, _, args = line.strip().partition(' ')
            if not rss.isdigit():
                continue
            count += 1
            family = families.setdefault(process_family(args.strip()), [0, 0])
            family[0] += 1
            family[1] += int(rss)
        ranked = sorted(families.items(), key=lambda item: -item[1][1])[:TOP_FAMILIES]
        result['processes'] = count
        result['top'] = [{'family': name, 'count': n, 'rss_gib': round(kib / 2**20, 1)} for name, (n, kib) in ranked]
        result['top_process_families'] = [
            {'family': name, 'count': n, 'rss_mb': round(kib / 1024), 'rss_gib': round(kib / 2**20, 1)}
            for name, (n, kib) in ranked[:3]
        ]
        result['pressure_summary'] = format_pressure_summary(
            pressure, swap_used_mb, result['top_process_families']
        )
    except subprocess.TimeoutExpired:
        result['error'] = 'ps timed out'
        result['pressure_summary'] = format_pressure_summary(pressure, swap_used_mb, [])
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        result['error'] = ('ps: ' + str(exc))[:120]
        result['pressure_summary'] = format_pressure_summary(pressure, swap_used_mb, [])
    return result


# MEMORY PRESSURE PAGES BEFORE THE HOST THRASHES (2026-12-11). The memory
# section above only recorded who held the memory. On 2026-12-10 nothing raised
# an alert until the consequences did (false SSD alerts, a silent heartbeat).
# Each heartbeat now turns the kernel's level into one HostMemoryPressure
# episode per level (warning for warn, critical for critical), naming the
# largest families, and ends that exact row when the level is normal again.
# Same discipline as ssd-watch: every transition is saved with its event key
# before it is sent, a failed send is resent under the same key on the next
# heartbeat, a recovery updates the original row (never an appended twin), and
# an unknown level neither opens nor clears an episode.
MEMORY_SOURCE = 'host-heartbeat'
MEMORY_ALERT = 'HostMemoryPressure'
MEMORY_HOST = 'ops-mac-studio'
MEMORY_TARGET_TASK = '01a09b86-5ba8-7290-8657-1041f13dd3ca'  # Production Alerts chat
MEMORY_SEVERITY = {'warn': 'warning', 'critical': 'critical'}
MEMORY_STATE = Path(os.environ.get('HEARTBEAT_MEMORY_STATE', '') or
                    Path.home() / '.smarter-poker/memory-pressure-state.json')
MEMORY_SEND_TIMEOUT = 20


def lit(value):
    return "'" + str(value).replace("'", "''") + "'"


def memory_events(state, memory, now):
    """Advance the saved state by one observation; return (state, new events)."""
    opened = state.get('open')
    events = []
    level = (memory or {}).get('pressure')
    if level not in ('normal', 'warn', 'critical'):
        return state, events  # unknown: retain any open episode, open nothing
    if opened and opened.get('level') != level:
        events.append({'action': 'resolved', 'key': opened['key'], 'since': opened['since'],
                       'cleared_at': now, 'cleared_by': level})
        opened = None
    if level in MEMORY_SEVERITY and not opened:
        key = 'memory-pressure:' + MEMORY_HOST + ':' + level + ':' + now + ':firing'
        opened = {'level': level, 'since': now, 'key': key}
        top = (memory or {}).get('top') or []
        swap_used_mb = (memory or {}).get('swap_used_mb')
        top_process_families = (memory or {}).get('top_process_families')
        if not top_process_families:
            top_process_families = [
                {
                    'family': t.get('family'),
                    'count': t.get('count'),
                    'rss_mb': t.get('rss_mb', round(float(t.get('rss_gib', 0)) * 1024)),
                    'rss_gib': t.get('rss_gib'),
                }
                for t in top[:3]
            ]
        pressure_summary = (memory or {}).get('pressure_summary') or format_pressure_summary(
            level, swap_used_mb, top_process_families, host=MEMORY_HOST
        )
        swap_note = f' (swap {swap_used_mb} MiB)' if swap_used_mb is not None else ''
        summary = MEMORY_HOST + ' memory pressure ' + level + swap_note + '; largest: ' + ', '.join(
            f"{t.get('family')} x{t.get('count')} {t.get('rss_gib')} GiB" for t in top[:4])
        events.append({'action': 'firing', 'key': key, 'severity': MEMORY_SEVERITY[level], 'payload': {
            'target_task_id': MEMORY_TARGET_TASK, 'host': MEMORY_HOST,
            'labels': {'host': MEMORY_HOST, 'scope_id': 'memory:' + MEMORY_HOST},
            'since': now, 'detected_at': now, 'pressure': level,
            'swap_used_mb': swap_used_mb, 'top': top,
            'top_process_families': top_process_families[:3],
            'pressure_summary': pressure_summary[:300],
            'alert': {'annotations': {'summary': summary[:300]}}}})
    new_state = dict(state, open=opened)
    return new_state, events


def memory_alert_sql(event):
    if event['action'] == 'firing':
        record = 'public.fn_record_operational_alert(' + ', '.join([
            lit(MEMORY_SOURCE), lit(event['key']), lit(MEMORY_ALERT), lit('firing'),
            lit(event['severity']), lit(json.dumps(event['payload'])) + '::jsonb']) + ')'
        # A resend after a lost acknowledgement reuses the row; it is not a new firing.
        body = ('DECLARE original public.operational_alert_events%ROWTYPE; BEGIN '
                'PERFORM pg_advisory_xact_lock(hashtextextended(' + lit(MEMORY_SOURCE + ':' + event['key']) + ',0)); '
                'SELECT * INTO original FROM public.operational_alert_events WHERE source=' + lit(MEMORY_SOURCE) +
                ' AND event_key=' + lit(event['key']) + ' FOR UPDATE; '
                'IF NOT FOUND THEN PERFORM ' + record + '; END IF; END;')
        return 'DO ' + lit(body)
    if event['action'] == 'resolved':
        evidence = json.dumps({'resolved_at': event['cleared_at'],
                               'resolution': 'heartbeat measured memory pressure ' + event['cleared_by'],
                               'resolution_evidence': {'since': event['since'], 'cleared_by': event['cleared_by']}})
        body = ('DECLARE original public.operational_alert_events%ROWTYPE; BEGIN '
                'SELECT * INTO STRICT original FROM public.operational_alert_events WHERE source=' + lit(MEMORY_SOURCE) +
                ' AND event_key=' + lit(event['key']) + ' AND alertname=' + lit(MEMORY_ALERT) + ' FOR UPDATE; '
                "IF original.payload->>'since' IS DISTINCT FROM " + lit(event['since']) +
                " THEN RAISE EXCEPTION 'MEMORY_RECOVERY_IDENTITY_MISMATCH'; END IF; "
                "IF original.status='firing' THEN UPDATE public.operational_alert_events SET status='resolved', "
                'payload=payload || ' + lit(evidence) + "::jsonb WHERE id=original.id; END IF; END;")
        return 'DO ' + lit(body)
    raise ValueError('unknown memory alert action')


def db_send(sql, ops_dir=None):
    db = Path(ops_dir or Path(__file__).resolve().parent) / 'db.sh'
    result = subprocess.run([str(db), '-v', 'ON_ERROR_STOP=1', '-f', '-'], input=sql + ';\n',
                            capture_output=True, text=True, timeout=MEMORY_SEND_TIMEOUT)
    if result.returncode:
        raise RuntimeError((result.stderr or result.stdout)[-200:])


def save_memory_state(state_file, state):
    state_file = Path(state_file)
    state_file.parent.mkdir(parents=True, exist_ok=True)
    tmp = state_file.with_name(state_file.name + '.new')
    with open(tmp, 'w') as handle:
        json.dump(state, handle)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, state_file)


def run_memory_alerts(snapshot_json, state_file=None, send=db_send, now=None):
    """One heartbeat's memory alerting. Never raises: the heartbeat is recorded already."""
    state_file = Path(state_file or MEMORY_STATE)
    try:
        with open(str(state_file) + '.lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            try:
                state = json.loads(state_file.read_text())
            except FileNotFoundError:
                state = {'open': None, 'pending': []}
            if not isinstance(state, dict) or not isinstance(state.get('pending', []), list):
                return 'memory alerts: saved state is invalid; kept for recovery, nothing sent'
            memory = (json.loads(snapshot_json) if isinstance(snapshot_json, str) else snapshot_json).get('memory')
            now = now or time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
            state, events = memory_events(state, memory, now)
            state['pending'] = list(state.get('pending', [])) + events
            save_memory_state(state_file, state)
            notes = []
            while state['pending']:
                event = state['pending'][0]
                try:
                    send(memory_alert_sql(event))
                except Exception as exc:  # resent under the same key next heartbeat
                    notes.append('not sent ' + event['action'] + ' ' + event['key'] + ': ' + str(exc)[:120])
                    break
                notes.append('sent ' + event['action'] + ' ' + event['key'])
                state['pending'].pop(0)
                save_memory_state(state_file, state)
            return 'memory alerts: ' + ('; '.join(notes) or 'no change (' + str((memory or {}).get('pressure')) + ')')
    except BlockingIOError:
        return 'memory alerts: another heartbeat owns the state; skipped'
    except Exception as exc:
        return 'memory alerts failed: ' + (exc.__class__.__name__ + ': ' + str(exc))[:200]


def run_job(command_args, timeout=JOB_TIMEOUT, grace=3):
    """Bound the existing one-shot job, including database/helper cleanup.

    This launches no new service. An expired invocation cannot remain the
    LaunchAgent's running instance and suppress every later heartbeat.
    """
    class Interrupted(Exception):
        def __init__(self, signum):
            self.signum = signum

    def interrupt(signum, _frame):
        raise Interrupted(signum)

    process = subprocess.Popen(command_args, start_new_session=True)
    previous = {sig: signal.getsignal(sig) for sig in (signal.SIGTERM, signal.SIGINT)}
    for sig in previous:
        signal.signal(sig, interrupt)
    abort = False
    try:
        return process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        print('heartbeat job exceeded its deadline', file=sys.stderr)
        abort = True
        return 124
    except Interrupted as exc:
        abort = True
        return 128 + exc.signum
    finally:
        if abort:
            # A stopped wrapper still owns its descendants. Ignore reentrant
            # stop signals while giving the original process group its bounded
            # cleanup; the shell leader may exit before a stubborn child.
            for sig in previous:
                signal.signal(sig, signal.SIG_IGN)
            for sig in (signal.SIGTERM, signal.SIGKILL):
                try:
                    os.killpg(process.pid, sig)
                except ProcessLookupError:
                    pass
                try:
                    process.wait(timeout=grace)
                except subprocess.TimeoutExpired:
                    pass
        for sig, handler in previous.items():
            signal.signal(sig, handler)


def snapshot(ops_dir=None, queue_dir=None):
    ops_dir = Path(ops_dir or Path(__file__).resolve().parent)
    queue_dir = Path(queue_dir or Path.home() / '.smarter-poker/install-queue')
    try:
        boot = command(['sysctl', '-n', 'kern.boottime']).stdout
        uptime = int(time.time()) - int(boot.split('sec =')[1].split(',')[0])
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        uptime = None
    try:
        load = os.getloadavg()[0]
    except OSError:
        load = None
    return {
        'uptime_s': uptime,
        'load': load,
        'disks': disk_snapshot(ops_dir / 'disk_report.py'),
        'install_queue': {
            'service_alive': process_running(['pgrep', '-f', 'install-queue.sh']),
            **queue_snapshot(queue_dir),
        },
        'claude_app_running': process_running(['pgrep', '-x', 'Claude']),
        'memory': memory_snapshot(),
    }


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--memory-alerts':
        print(run_memory_alerts(sys.argv[2]))
        sys.exit(0)
    if len(sys.argv) == 3 and sys.argv[1] == '--run-job':
        sys.exit(run_job(['/bin/zsh', sys.argv[2], '--within-heartbeat-deadline']))
    print(json.dumps(snapshot()))
