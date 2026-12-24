#!/usr/bin/env python3
"""Native proof for 20261223153536_new_money_rows_land_on_one_warm_page.sql.

On a disposable PostgreSQL: the migration refuses a table that is not the one it read, changes only the ten
defaults, makes unique, version 4 shaped, time ordered ids for service_role with no right on the schema, leaves a named
id alone, and new rows touch a few index pages where random ids touch about one each.

Usage: PG_BIN=/usr/lib/postgresql/17/bin python3 scripts/ci/test-money-rows-land-on-one-warm-page.py
"""
import os, re, subprocess, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIG = next((ROOT / 'supabase/migrations').glob('20261223153536_*.sql'))
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
SQL = MIG.read_text()
TABLES = re.findall(r'^ALTER TABLE public\.(\w+) ALTER COLUMN (\w+) SET DEFAULT', SQL, re.M)
assert len(TABLES) == 10, TABLES

with tempfile.TemporaryDirectory(prefix='warm-') as tmp:
    env = {**os.environ, 'PGHOST': tmp, 'PGUSER': 'postgres', 'PGDATABASE': 'postgres', 'PGPORT': '54977'}
    subprocess.run([PG / 'initdb', '-D', f'{tmp}/d', '-U', 'postgres', '-A', 'trust', '--no-sync'], check=True, stdout=subprocess.DEVNULL)
    subprocess.run([PG / 'pg_ctl', '-D', f'{tmp}/d', '-w', '-l', f'{tmp}/log', '-o',
                    f"-k {tmp} -p 54977 -c listen_addresses='' -c fsync=off", 'start'], check=True, stdout=subprocess.DEVNULL)

    def q(sql, ok=True):
        r = subprocess.run([PG / 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1'], input=sql, text=True, capture_output=True, env=env)
        if ok and r.returncode:
            raise SystemExit(f'FAILED\n{sql[:300]}\n{r.stderr}')
        return r.stdout.strip() if ok else r

    try:
        q('CREATE SCHEMA smarter_private; REVOKE ALL ON SCHEMA smarter_private FROM PUBLIC; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;' +
          ''.join(f'CREATE TABLE public.{t}({c} uuid PRIMARY KEY DEFAULT gen_random_uuid(), n int);GRANT INSERT, SELECT ON public.{t} TO service_role;' for t, c in TABLES))
        # A default that is not the one read is refused, and nothing is left behind.
        q('ALTER TABLE public.chip_ledger ALTER COLUMN id DROP DEFAULT')
        r = q(SQL, ok=False)
        assert r.returncode and 'found 9' in r.stderr, r.stderr
        assert q("SELECT to_regprocedure('smarter_private.fn_time_ordered_uuid()') IS NULL") == 't'
        q('ALTER TABLE public.chip_ledger ALTER COLUMN id SET DEFAULT gen_random_uuid(); GRANT INSERT ON public.rake_records TO authenticated')
        r = q(SQL, ok=False)
        assert r.returncode and 'a role other than the owner' in r.stderr, r.stderr
        q('REVOKE INSERT ON public.rake_records FROM authenticated')
        print('PASS refuses a changed table, and another inserting role, whole')

        q('INSERT INTO public.chip_ledger(n) SELECT 0 FROM generate_series(1, 200000); VACUUM ANALYZE public.chip_ledger')
        touched = lambda n: int(q(f"""CREATE EXTENSION IF NOT EXISTS pageinspect;
          CREATE TEMP TABLE b AS SELECT i p, (bt_page_stats('public.chip_ledger_pkey', i)).live_items c
            FROM generate_series(1, pg_relation_size('public.chip_ledger_pkey')/8192 - 1) i;
          INSERT INTO public.chip_ledger(n) SELECT {n} FROM generate_series(1, 300);
          SELECT count(*) FROM (SELECT i p, (bt_page_stats('public.chip_ledger_pkey', i)).live_items c
            FROM generate_series(1, pg_relation_size('public.chip_ledger_pkey')/8192 - 1) i) a
            LEFT JOIN b USING (p) WHERE a.c IS DISTINCT FROM b.c"""))
        before = touched(1)
        q(SQL)
        after = touched(2)
        assert before > 200 and after <= 6, (before, after)
        print(f'PASS 300 new rows changed {before} index pages before, {after} after')

        proof = re.search(r'^-- @live-proof: (.+)$', SQL, re.M).group(1)
        assert q(f'SELECT {proof}') == 't'
        shape = q("""SELECT count(*), count(DISTINCT u), bool_and(u::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
          bool_and(to_timestamp(('x' || left(replace(u::text, '-', ''), 12))::bit(48)::bigint / 1000.0) BETWEEN now() - interval '1 s' AND clock_timestamp())
          FROM (SELECT smarter_private.fn_time_ordered_uuid() u FROM generate_series(1, 100000)) x""")
        assert shape == '100000|100000|t|t', shape
        print('PASS 100,000 ids are unique, version 4 shaped and carry the time')
        for t, c in TABLES:
            q(f"SET ROLE service_role; INSERT INTO public.{t}(n) VALUES (3); INSERT INTO public.{t}({c}, n) VALUES ('11111111-1111-4111-8111-111111111111', 4)")
            assert q(f"SELECT {c} FROM public.{t} WHERE n = 4") == '11111111-1111-4111-8111-111111111111'
        print('PASS service_role inserts with no right on the schema, and a named id is kept')
        assert q(SQL, ok=False).returncode
        print('PASS a second install is refused')
        print('WARM_PAGE_PROOF_OK')
    finally:
        subprocess.run([PG / 'pg_ctl', '-D', f'{tmp}/d', '-m', 'immediate', 'stop'], stdout=subprocess.DEVNULL)
