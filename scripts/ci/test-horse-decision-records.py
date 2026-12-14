#!/usr/bin/env python3
"""Real PG17: the Horse decision records reach their service-only table, and nothing else does.

Migration 20261214035854 (every Horse decision keeps its record). Builds the rows the writer
(server/src/services/HorseDecisionRecords.ts) sends, with the real builders
(scripts/ci/fixtures/horse-decision-records/emit-rows.ts), applies the migration to a scratch
cluster and inserts them exactly as the writer's upsert does (service_role, ON CONFLICT (hand_id)
DO NOTHING), then proves: the rows land, Horse seats only and no card of anyone (a person's planted
cards included); a replayed hand inserts nothing twice; a raw card list is refused by the table;
no client role can read or write, and service_role cannot update or delete; the prune follows the
Horse-only retention policy. No DSN or remote connection accepted; private Unix socket, synthetic data.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / 'supabase/migrations/20261214035854_every_horse_decision_keeps_its_record.sql'
EMIT = ROOT / 'scripts/ci/fixtures/horse-decision-records/emit-rows.ts'
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
BASE = Path(os.environ.get('TMPDIR') or os.environ.get('RUNNER_TEMP') or tempfile.gettempdir())
if sys.platform == 'darwin' and not str(BASE).startswith('/Volumes/SmarterWork/agent-work/'):
    raise RuntimeError('TMPDIR must be the task-owned external SSD scratch directory')
# A Unix socket path must stay under ~100 bytes: the socket goes in the shortest task-owned folder.
SOCK_BASE = BASE.parents[1] if sys.platform == 'darwin' else BASE
ENV = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
ENV.update(LANG='C', LC_ALL='C')
PORT = '55514'
CARD = re.compile(r'(^|[^A-Za-z0-9])(?:[2-9TJQKA][shdc])+(?=$|[^A-Za-z0-9])')


def literal(value):
    return "'" + json.dumps(value).replace("'", "''") + "'"


def main():
    checks = []
    if os.geteuid() == 0:
        raise RuntimeError('Run as non-root (initdb requirement)')
    emitted = subprocess.run(['node', '--import', 'tsx', str(EMIT)], cwd=ROOT / 'server',
                             capture_output=True, text=True, timeout=120)
    if emitted.returncode:
        raise RuntimeError(emitted.stderr)
    rows = json.loads(emitted.stdout)
    with tempfile.TemporaryDirectory(prefix='horse-decision-records-', dir=BASE) as raw, \
         tempfile.TemporaryDirectory(prefix='hdr-', dir=SOCK_BASE) as sock:
        data = Path(raw) / 'data'

        def command(args, sql=None):
            return subprocess.run(list(map(str, args)), input=sql, text=True,
                                  capture_output=True, env=ENV, timeout=60)

        def run(sql, ok=True):
            r = command([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', sock,
                         '-p', PORT, '-U', 'postgres', '-d', 'postgres'], sql)
            if (r.returncode == 0) != ok:
                raise AssertionError(r.stderr or r.stdout)
            return r.stdout.strip() if ok else r.stderr

        def check(name, condition):
            if not condition:
                raise AssertionError(name)
            checks.append(name)

        def write(row):
            # The writer's upsert(row, { onConflict: 'hand_id', ignoreDuplicates: true }), as service_role.
            return run('SET ROLE service_role; INSERT INTO public.ca_horse_decision_records '
                       '(hand_id, played_at, has_human, tournament, game_variant, big_blind, decisions) '
                       'SELECT hand_id, played_at, has_human, tournament, game_variant, big_blind, decisions '
                       'FROM jsonb_populate_record(NULL::public.ca_horse_decision_records, ' + literal(row) + '::jsonb) '
                       'ON CONFLICT (hand_id) DO NOTHING RETURNING hand_id;')

        r = command([PG / 'initdb', '-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale'])
        if r.returncode:
            raise RuntimeError(r.stderr)
        r = command([PG / 'pg_ctl', '-D', data, '-l', Path(raw) / 'postgres.log', '-o',
                     f'-k {sock} -p {PORT} -c listen_addresses= -c fsync=off', '-w', 'start'])
        if r.returncode:
            raise RuntimeError(r.stderr)
        try:
            run("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;"
                " CREATE SCHEMA smarter_private; GRANT USAGE ON SCHEMA smarter_private TO anon, authenticated, service_role;"
                " GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;"
                " CREATE TABLE hand_history_retention_policy(id boolean PRIMARY KEY,horse_retention_days integer);"
                " INSERT INTO hand_history_retention_policy VALUES (true,8);")
            run(MIGRATION.read_text())
            check('migration applies (its probes and grant verification pass)', True)

            check('the writer builds two rows', len(rows) == 2 and all(rows))
            check('the writer inserts both rows', all(write(row) for row in rows))
            stored = json.loads(run("SELECT json_agg(decisions ORDER BY hand_id) FROM public.ca_horse_decision_records;"))
            text = json.dumps(stored)
            check('no card of anyone is stored (a person\'s planted cards included)', not CARD.search(text)
                  and '"As' not in text and 'Kd' not in text and 'Qh' not in text and 'JcTh' not in text)
            check('the person\'s own decision is not stored', all(d['s'] != 5 for hand in stored for d in hand))
            check('no player id is stored', '00000000-0000-4000-8000-0000000000a' not in text
                  and '00000000-0000-4000-8000-0000000000b' not in text)
            check('the Horse decisions are stored with their route, option and EV',
                  stored[0] == [{'o': 7, 's': 1, 'a': 'call', 'r': 'reference',
                                 'ev': [{'k': 'river_call', 'u': 'chips', 'c': 3.21, 'b': 0, 'ba': 'fold'}]},
                                {'o': 8, 's': 3, 'a': 'fold', 'r': 'reference'}]
                  and stored[1][0]['r'] == 'rule:holdemTournamentAllInCallIsPriced'
                  and stored[1][0]['op'] == ['holdemTournamentAllInCallIsPriced:call>fold'])
            check('a replayed hand inserts nothing twice', write(rows[0]) == ''
                  and run('SELECT count(*) FROM public.ca_horse_decision_records;') == '2')

            refused = run("SET ROLE service_role; INSERT INTO public.ca_horse_decision_records "
                          "(hand_id, played_at, has_human, tournament, game_variant, big_blind, decisions) VALUES "
                          "(gen_random_uuid(), now(), true, false, 'nlh', 2, "
                          "'[{\"o\":1,\"s\":1,\"a\":\"fold\",\"r\":\"reference\",\"x\":[\"Qs\",\"Qh\"]}]');", False)
            check('the table refuses a card list', 'ca_horse_decision_records_no_card' in refused)

            for role in ('anon', 'authenticated'):
                check(role + ' cannot read', 'permission denied' in run(
                    f'SET ROLE {role}; SELECT count(*) FROM public.ca_horse_decision_records;', False))
                check(role + ' cannot write', 'permission denied' in run(
                    f"SET ROLE {role}; INSERT INTO public.ca_horse_decision_records (hand_id, played_at, has_human,"
                    " tournament, game_variant, big_blind, decisions) VALUES (gen_random_uuid(), now(), false, false,"
                    " 'nlh', 2, '[{\"o\":1,\"s\":1,\"a\":\"fold\",\"r\":\"reference\"}]');", False))
                check(role + ' cannot prune', 'permission denied' in run(
                    f'SET ROLE {role}; SELECT smarter_private.prune_horse_decision_records(10);', False))
            check('service_role cannot update', 'permission denied' in run(
                "SET ROLE service_role; UPDATE public.ca_horse_decision_records SET has_human = true;", False))
            check('service_role cannot delete', 'permission denied' in run(
                "SET ROLE service_role; DELETE FROM public.ca_horse_decision_records;", False))

            # Retention: a 9-day Horse-only hand goes at 8 days; a 9-day person hand stays; at 31 days it goes.
            run("UPDATE public.ca_horse_decision_records SET played_at = now() - interval '9 days';")
            check('prune removes the Horse-only hand past horse_retention_days and keeps the person hand',
                  run('SELECT smarter_private.prune_horse_decision_records(100);') == '1'
                  and run('SELECT bool_and(has_human) FROM public.ca_horse_decision_records;') == 't')
            run("UPDATE public.ca_horse_decision_records SET played_at = now() - interval '31 days';")
            check('prune removes the person hand past 30 days',
                  run('SELECT smarter_private.prune_horse_decision_records(100);') == '1'
                  and run('SELECT count(*) FROM public.ca_horse_decision_records;') == '0')
        finally:
            command([PG / 'pg_ctl', '-D', data, '-m', 'immediate', 'stop'])
    for name in checks:
        print('PASS', name)
    print(f'{len(checks)} checks passed')


if __name__ == '__main__':
    main()
