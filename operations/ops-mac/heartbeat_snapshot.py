#!/usr/bin/env python3
"""Collect one bounded heartbeat snapshot; optional probes cannot silence it."""
import json
import os
from pathlib import Path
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
    }


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--run-job':
        sys.exit(run_job(['/bin/zsh', sys.argv[2], '--within-heartbeat-deadline']))
    print(json.dumps(snapshot()))
