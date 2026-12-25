"""Read-only inventory of the engine host's release request records (2026-12-10).

Runs on engine-01 over pinned SSH from .github/workflows/inspect-engine-release-requests.yml
(script on stdin, python3 -). It lists /var/lib/club-arena/engine-release-requests and
/var/lib/club-arena/engine-intake-requests and, for every <run>.request, answers the exact
question engine-release-transaction.sh's newer_release_in_flight("any") asks: is its first
line one 40-hex SHA, and what are its club-arena-engine-release-v1@<run>.service states.
A record that function cannot classify is what makes a release die with "foreign runtime
ownership is unreadable" (refuse_foreign_floor_owner); this names it.

It never writes, moves, deletes, restarts or changes anything. It prints names, owners,
modes, sizes, ages, a first-line CLASS (sha40 / empty / other) and systemd states; it
never prints file contents other than a 40-hex SHA.
"""
import json
import os
import re
import stat
import subprocess
import sys
import time

ROOTS = ('/var/lib/club-arena/engine-release-requests', '/var/lib/club-arena/engine-intake-requests')
SHA = re.compile(r'[0-9a-f]{40}')
RUN = re.compile(r'[0-9]{1,20}-[0-9]{1,4}')
KNOWN = {'active', 'activating', 'reloading', 'deactivating', 'inactive', 'failed'}


def unit_states(run):
    unit = f'club-arena-engine-release-v1@{run}.service'
    try:
        out = subprocess.run(['systemctl', 'show', unit, '-p', 'LoadState', '-p', 'ActiveState',
                              '-p', 'SubState', '-p', 'MainPID', '-p', 'ControlPID'],
                             capture_output=True, text=True, timeout=10)
    except Exception as exc:  # noqa: BLE001 - "could not tell" is its own answer
        return {'readError': type(exc).__name__}
    states = {}
    for line in out.stdout.splitlines():
        key, _, value = line.partition('=')
        states[key] = value
    states['exit'] = out.returncode
    return states


def first_line_class(path):
    try:
        with open(path, 'rb') as handle:
            line = handle.readline(200).decode('ascii', 'replace').rstrip('\r\n')
    except OSError as exc:
        return {'class': 'unreadable', 'error': type(exc).__name__}
    if SHA.fullmatch(line):
        return {'class': 'sha40', 'sha': line}
    return {'class': 'empty' if line == '' else 'other', 'length': len(line)}


def verdict(name, first, states):
    # Mirrors newer_release_in_flight "any" (engine-release-transaction.sh).
    if first.get('class') == 'unreadable':
        return 'skipped (head failed: continue)'
    if first.get('class') != 'sha40':
        return 'UNREADABLE: first line is not one 40-hex SHA (return 2)'
    if states.get('SubState') == 'auto-restart':
        return 'skipped (auto-restart)'
    active = states.get('ActiveState', '')
    if active in ('inactive', 'failed'):
        return 'skipped (no live owner)'
    if active in ('active', 'activating', 'reloading', 'deactivating'):
        return 'ACTIVE OWNER (refuses competing release)'
    return f'UNREADABLE: ActiveState {active!r} is outside the known set (return 2)'


def main():
    now = time.time()
    report = {'schema': 'engine-release-request-inventory/v1', 'readOnly': True,
              'observedAtEpoch': int(now), 'roots': {}}
    for root in ROOTS:
        entry = {'entries': []}
        try:
            st = os.lstat(root)
            entry['root'] = {'uid': st.st_uid, 'mode': oct(stat.S_IMODE(st.st_mode))}
            names = sorted(os.listdir(root))
        except OSError as exc:
            entry['error'] = type(exc).__name__
            report['roots'][root] = entry
            continue
        for name in names:
            path = os.path.join(root, name)
            try:
                st = os.lstat(path)
            except OSError as exc:
                entry['entries'].append({'name': name, 'error': type(exc).__name__})
                continue
            kind = ('link' if stat.S_ISLNK(st.st_mode) else 'dir' if stat.S_ISDIR(st.st_mode)
                    else 'file' if stat.S_ISREG(st.st_mode) else 'other')
            item = {'name': name, 'kind': kind, 'uid': st.st_uid, 'mode': oct(stat.S_IMODE(st.st_mode)),
                    'size': st.st_size, 'nlink': st.st_nlink, 'ageSeconds': int(now - st.st_mtime)}
            if root.endswith('engine-release-requests') and name.endswith('.request') and kind == 'file':
                run = name[:-len('.request')]
                item['run'] = run if RUN.fullmatch(run) else 'nonstandard'
                item['firstLine'] = first_line_class(path)
                item['unit'] = unit_states(run) if RUN.fullmatch(run) else {'skipped': 'nonstandard name'}
                item['inFlightAnyVerdict'] = verdict(name, item['firstLine'], item['unit'])
            entry['entries'].append(item)
        report['roots'][root] = entry
    json.dump(report, sys.stdout, indent=1, sort_keys=True)
    print()


if __name__ == '__main__':
    main()
