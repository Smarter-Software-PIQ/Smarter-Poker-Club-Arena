#!/usr/bin/env python3
"""The rows a schema-only rehearsal copy needs besides production's schema.

A schema-only copy holds no rows, so a migration whose own guard reads a
code-pinning table (incident 2026-12-18: smarter_private.heads_up_rematch_rederive()
refuses unless public.ca_heads_up_rematch_sources holds its eight pins) is
refused on the copy although production installs it. The tables listed in
scripts/ci/rehearsal-reference-rows.json carry only that kind of metadata.

  capture <out.json>             read-only, from $DATABASE_URL (psql on PATH or $PSQL)
  load <rows.json> <container>   into the throwaway rehearsal container, then verified

Nothing is printed but table names and row counts.
"""
import json
import os
import re
import secrets
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LIST = ROOT / 'scripts' / 'ci' / 'rehearsal-reference-rows.json'
NAME = re.compile(r'^(public|smarter_private)\.[a-z0-9_]+$')


def tables():
    listed = json.loads(LIST.read_text())['tables']
    for name, entry in listed.items():
        if not NAME.match(name):
            raise SystemExit('rehearsal reference rows: refused table name %r' % name)
        if not isinstance(entry.get('max_rows'), int) or not 0 < entry['max_rows'] <= 100:
            raise SystemExit('rehearsal reference rows: %s needs max_rows between 1 and 100' % name)
    return listed


def capture(out):
    psql = os.environ.get('PSQL', 'psql')
    env = dict(os.environ, PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=15s')
    rows = {}
    for name, entry in tables().items():
        sql = "SELECT COALESCE(json_agg(row_to_json(t) ORDER BY row_to_json(t)::text), '[]'::json) FROM %s t" % name
        got = subprocess.run([psql, os.environ['DATABASE_URL'], '-X', '-Atq', '-v', 'ON_ERROR_STOP=1', '-c', sql],
                             env=env, check=True, capture_output=True, text=True).stdout
        rows[name] = json.loads(got)
        n = len(rows[name])
        if not 0 < n <= entry['max_rows']:
            raise SystemExit('rehearsal reference rows: %s holds %d rows (expected 1..%d)' % (name, n, entry['max_rows']))
        print('captured %s: %d rows' % (name, n))
    Path(out).write_text(json.dumps(rows, sort_keys=True))


def load(path, container):
    rows = json.loads(Path(path).read_text())
    listed = tables()
    if sorted(rows) != sorted(listed):
        raise SystemExit('rehearsal reference rows: captured %s, listed %s' % (sorted(rows), sorted(listed)))
    password = os.environ.get('REHEARSAL_DB_PASSWORD', 'rehearsal-only')
    for name in sorted(rows):
        payload = json.dumps(rows[name])
        tag = 'rows_' + secrets.token_hex(8)
        assert '$' + tag + '$' not in payload
        sql = ('BEGIN;\nDELETE FROM %s;\nINSERT INTO %s SELECT * FROM json_populate_recordset(NULL::%s, $%s$%s$%s$::json);\n'
               "DO $v$ BEGIN IF (SELECT count(*) FROM %s) <> %d THEN RAISE EXCEPTION 'reference rows did not load'; END IF; END $v$;\nCOMMIT;\n"
               % (name, name, name, tag, payload, tag, name, len(rows[name])))
        subprocess.run(['docker', 'exec', '-i', '-e', 'PGPASSWORD=' + password, container,
                        'psql', '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-U', 'supabase_admin', '-d', 'postgres'],
                       input=sql, text=True, check=True, stdout=subprocess.DEVNULL)
        print('loaded %s: %d rows' % (name, len(rows[name])))


def main(argv):
    if len(argv) == 3 and argv[1] == 'capture':
        capture(argv[2])
    elif len(argv) == 4 and argv[1] == 'load':
        load(argv[2], argv[3])
    else:
        raise SystemExit(__doc__)


if __name__ == '__main__':
    main(sys.argv)
