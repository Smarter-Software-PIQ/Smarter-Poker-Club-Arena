#!/usr/bin/env python3
"""Print the id of the one Apply Merged Migration run this driver dispatched.

usage: own_run.py "<exact run title>" < workflow-runs.json

The driver gives each dispatch a one-time 32-hex intent_nonce, which the
workflow's run-name appends to its title. A run is ours only when its title is
exactly that string. Its status does not matter: a run held by the
apply-merged-migration-<file> concurrency group is `waiting` (or `queued`) and
has no jobs yet, which is why matching on the first job's name missed run
48689220909 on 2026-12-11 and failed a correct install (job
20261211T010849-pr13126, "no real run appeared"). Exit 1 when no run matches,
2 when the input is unreadable or more than one run carries the title.
"""
import json
import sys


def own_run(title, payload):
    runs = payload.get('workflow_runs') if isinstance(payload, dict) else None
    if not isinstance(runs, list):
        raise ValueError('not a workflow runs listing')
    ids = sorted({r['id'] for r in runs
                  if isinstance(r, dict) and r.get('display_title') == title and isinstance(r.get('id'), int)})
    if len(ids) > 1:
        raise ValueError('more than one run carries this one-time title')
    return ids[0] if ids else None


if __name__ == '__main__':
    if len(sys.argv) != 2 or not sys.argv[1].strip():
        print('usage: own_run.py "<exact run title>"', file=sys.stderr)
        sys.exit(2)
    try:
        found = own_run(sys.argv[1], json.load(sys.stdin))
    except (ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
        print('own_run: ' + str(exc), file=sys.stderr)
        sys.exit(2)
    if found is None:
        sys.exit(1)
    print(found)
