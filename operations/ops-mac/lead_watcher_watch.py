#!/usr/bin/env python3
"""Is the lead watcher working? Its faults and recoveries reach the alert store. (2026-12-31)

scripts/ops/lead-watcher runs on this Mac under launchd. When it broke, its
watchdog told the owner directly and nothing was recorded, so no lane ever saw
the fault. The heartbeat now measures it from the watcher's own local files, so
this works with the watcher that is already installed and needs no key of its own:

  damaged   lead_watcher.py is missing or does not compile
  stopped   no check has completed for 15 minutes
  blind     the watcher says Meta is refusing it
  faulted   the watchdog reported a fault or a rollback in the last 7 hours
            (it repeats a continuing fault every 6)

One open row, closed by the first heartbeat that finds none of these. A folder
or log that cannot be read says nothing either way. Only a state, a time and
the watchdog's own fixed titles are sent: never a lead, an address or a log line.

  lead_watcher_watch.py            prints what it found
  lead_watcher_watch.py --record   also opens or closes the alert
"""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))
from credential_watch import HOST, TASK, record  # noqa: E402

SOURCE = 'local.lead-watcher-runtime'
ALERT = 'LocalScraperRuntimeFailure'
PROBLEM = 'lead-watcher:' + HOST
WATCHER = Path.home() / '.smarter-poker/lead-watcher'
CHICAGO = ZoneInfo('America/Chicago')
STALE = timedelta(minutes=15)       # STALE_MINUTES in lead_watcher.py
FAULT_WINDOW = timedelta(hours=7)   # watchdog.py repeats a continuing fault every 6 hours
TAIL = 512 * 1024
FAULTS = ('LEAD WATCHER REPAIRED ITSELF', 'LEAD WATCHER PROGRAM IS DAMAGED',
          'LEAD WATCHER PROGRAM ERRORS', 'LEAD WATCHER HEALTH CHECK TIMED OUT')
SUMMARY = {
    'damaged': 'The lead watcher program file is missing or damaged; new Facebook leads are not alerting',
    'stopped': 'The lead watcher has not completed a check for 15 minutes; new Facebook leads are not alerting',
    'blind': 'Meta is refusing the lead watcher; new Facebook leads are not alerting',
    'faulted': 'The lead watcher watchdog reported a fault',
}


def line_time(line):
    """'2026-12-31 00:05:00 CST | ...' as an aware time, or None."""
    stamp, _, rest = line.partition(' | ')
    try:
        at = datetime.strptime(stamp[:19], '%Y-%m-%d %H:%M:%S')
    except ValueError:
        return None
    # In the repeated hour of November, CST is the second pass.
    return at.replace(tzinfo=CHICAGO, fold=1 if stamp[20:].strip() == 'CST' else 0) if rest else None


def observe(folder=WATCHER, now=None):
    now = now or datetime.now(timezone.utc)
    folder = Path(folder)
    try:
        if not folder.is_dir():
            return {'state': 'unknown'}
        program = folder / 'lead_watcher.py'
        try:
            compile(program.read_bytes(), 'lead_watcher.py', 'exec')
        except (FileNotFoundError, SyntaxError, ValueError):
            return {'state': 'damaged'}
        with open(folder / 'checks.log', 'rb') as handle:
            handle.seek(0, 2)
            handle.seek(max(0, handle.tell() - TAIL))
            lines = handle.read().decode('utf-8', 'replace').splitlines()
    except OSError:
        return {'state': 'unknown'}

    checked = fault = None
    for line in reversed(lines):
        at = line_time(line)
        if at is None:
            continue
        text = line.partition(' | ')[2]
        if text.startswith('WATCHDOG: '):
            title = next((t for t in FAULTS if text[10:].startswith(t + ':')), None)
            fault = fault or (title and (at, title))
        elif not text.startswith('skipped:'):
            checked = checked or (at, text)
        if checked and (fault or now - at > FAULT_WINDOW):
            break
    if not checked:
        return {'state': 'unknown'}
    found = {'last_check': checked[0].astimezone(timezone.utc).isoformat()}
    if now - checked[0] > STALE:
        return {'state': 'stopped', **found}
    # The watcher adds this only once it has decided it is blind, not on one failed check.
    if checked[1].startswith('BLOCKED:') and '| blind alert ' in checked[1]:
        return {'state': 'blind', **found}
    if fault and now - fault[0] <= FAULT_WINDOW:
        return {'state': 'faulted', 'fault': fault[1],
                'fault_at': fault[0].astimezone(timezone.utc).isoformat(), **found}
    return {'state': 'working', **found}


def alerts(found):
    if found['state'] == 'unknown':
        return []
    working = found['state'] == 'working'
    payload = {'target_task_id': TASK, 'problem_key': PROBLEM, 'host': HOST, **found}
    if working:
        payload['resolution'] = 'the lead watcher is completing its checks'
    else:
        payload['summary'] = SUMMARY[found['state']]
        payload['action'] = 'scripts/ops/lead-watcher/RUNBOOK.txt'
    return [{'event_key': PROBLEM + ':open', 'alertname': ALERT,
             'status': 'resolved' if working else 'firing', 'payload': payload}]


def main():
    found = observe()
    print('lead-watcher-watch: ' + json.dumps(found))
    events = alerts(found)
    if '--record' in sys.argv[1:] and events and not record(events, source=SOURCE, timeout=20):
        print('lead-watcher-watch: the alert could not be written; the next heartbeat tries again')
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
