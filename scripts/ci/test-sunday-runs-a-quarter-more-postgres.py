#!/usr/bin/env python3
"""SUNDAY RUNS A QUARTER MORE CASH TABLES (20261213203759), proved on a disposable PostgreSQL.

Dan 2026-12-13: "sunday should always have 25% more cash tables at all hours
then any other day."

Installs fn_cash_hourly_table_range exactly as 20261210164850 wrote it (production's
live body, md5 43390303) over a pass-through fn_cash_floor_live_cap (the live-humans
switch is off in production, where it returns the ceiling), then proves:
1. The pinned preimage MD5 equals that installed function.
2. RED before: every Sunday quarter hour has the same cap as the same Wednesday
   quarter hour.
3. GREEN after: every Sunday quarter hour is at least ceil(weekday x 1.25) and
   above the weekday number; Sunday settles on 5 / 3 / 5 / 8 / 5 (110 table-hours
   against 82); Tuesday to Saturday, and Monday from 01:00, are unchanged at
   every quarter hour; the
   minimum the alarms read is unchanged on every day; the lowest cap of the week
   is still 2; Saturday night into Sunday rises at once and Sunday night into
   Monday steps down across Monday's first quarters; both DST Sundays hold;
   grants unchanged; @live-proof TRUE; the declared postimage MD5 is what is
   installed; a replay fails closed.
No production connection is made.
"""
import math, os, pathlib, re, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
PREDECESSOR = MIG / '20261210164850_cash_tables_follow_the_owner_hours_and_human_tables_never_co.sql'
CANDIDATE = MIG / '20261213203759_sunday_runs_a_quarter_more_cash_tables.sql'
SIG = 'public.fn_cash_hourly_table_range(timestamp with time zone)'

if os.environ.get('PG_BIN'):
    PG = P(os.environ['PG_BIN'])
elif os.uname().sysname == 'Darwin':
    PG = P('/opt/homebrew/opt/postgresql@17/bin')
else:
    installed = sorted(P('/usr/lib/postgresql').glob('*/bin'),
                       key=lambda p: int(p.parent.name) if p.parent.name.isdigit() else -1, reverse=True)
    PG = next((p for p in [P('/usr/lib/postgresql/17/bin'), *installed] if (p / 'initdb').is_file()), None)
    if PG is None:
        raise SystemExit('PostgreSQL server binaries unavailable; provide PG_BIN')

parent = P(os.environ.get('TMPDIR', str(ROOT / 'work')))
parent.mkdir(exist_ok=True)
w = P(tempfile.mkdtemp(prefix='hc-sunday-', dir=parent))
sock = w / 's'
sock.mkdir()
env = {'PATH': str(PG) + ':/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = []
WEEKDAY_HI = [4, 4, 4, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 4, 4, 4, 4, 6, 6, 6, 6, 4, 4]
WEEKDAY_LO = [3, 3, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 5, 5, 5, 5, 3, 3]
SUNDAY_HI = [5, 5, 5, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 5, 5, 5, 5, 8, 8, 8, 8, 5, 5]
OTHER_DAYS = ('2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19')  # Monday..Saturday
WEDNESDAY, SUNDAY = '2026-12-16', '2026-12-20'


def run(args, sql=None):
    r = subprocess.run([str(x) for x in args], input=sql, text=True, capture_output=True, env=env, timeout=90)
    if r.returncode:
        raise RuntimeError(r.stdout + r.stderr)
    return r.stdout.strip()


def q(sql):
    return run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', sock, '-U', 'postgres', '-d', 'postgres'], sql)


def check(ok, label):
    if not ok:
        raise AssertionError(label)
    passed.append(label)
    print('PASS', label, flush=True)


def day(d):
    """(target_min, table_cap) at :05, :20, :35 and :50 of every hour of one Chicago day."""
    rows = q("SELECT r.target_min || ',' || r.table_cap FROM generate_series(0, 23) h, "
             "unnest(ARRAY[5, 20, 35, 50]) m, LATERAL public.fn_cash_hourly_table_range("
             f"(timestamp '{d} 00:00' + make_interval(hours => h, mins => m)) AT TIME ZONE 'America/Chicago') r "
             "ORDER BY h, m;").split('\n')
    return [tuple(int(x) for x in row.split(',')) for row in rows]


def rng(local):
    a, b = q(f"SELECT target_min || ',' || table_cap FROM public.fn_cash_hourly_table_range(timestamp '{local}' AT TIME ZONE 'America/Chicago');").split(',')
    return int(a), int(b)


try:
    run([PG / 'initdb', '-D', w / 'd', '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
    run([PG / 'pg_ctl', '-D', w / 'd', '-l', w / 'pg.log', '-o', f"-h '' -k {sock}", '-w', 'start'])
    q("DO $$ BEGIN CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; "
      "EXCEPTION WHEN duplicate_object THEN NULL; END $$;")
    # The live-humans switch is off in production: fn_cash_floor_live_cap returns the ceiling.
    q("CREATE FUNCTION public.fn_cash_floor_live_cap(p_ceiling integer, p_at timestamptz, "
      "p_now timestamptz DEFAULT clock_timestamp()) RETURNS TABLE(live_cap integer, floor_basis integer) "
      "LANGUAGE sql STABLE AS $f$ SELECT p_ceiling, p_ceiling $f$;")
    text = PREDECESSOR.read_text()
    start = text.index('CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_range(')
    grant = f'GRANT EXECUTE ON FUNCTION {SIG} TO service_role;'
    q(text[start:text.index(grant, start) + len(grant)])

    cand = CANDIDATE.read_text()
    pinned = re.search(r"\$preimage\$.*?IS DISTINCT FROM '([0-9a-f]{32})'", cand, re.S).group(1)
    declared = re.search(r"\$postimage\$.*?IS DISTINCT FROM '([0-9a-f]{32})'", cand, re.S).group(1)
    got = q(f"SELECT md5(pg_get_functiondef('{SIG}'::regprocedure));")
    check(got == pinned == '43390303d75c1058ac81f8bcd3bf49fe', 'preimage digest matches production (43390303)')
    before = {d: day(d) for d in (*OTHER_DAYS, SUNDAY)}
    check(before[SUNDAY] == before[WEDNESDAY], 'before: every Sunday quarter hour runs the Wednesday number')

    q(cand)

    after = {d: day(d) for d in (*OTHER_DAYS, SUNDAY)}
    for d in OTHER_DAYS[1:]:
        check(after[d] == before[d], f'{d} (Tuesday to Saturday) is unchanged at every quarter hour')
    # Monday's first hour carries Sunday's step-down (checked below); the rest is unchanged.
    check(after[OTHER_DAYS[0]][4:] == before[OTHER_DAYS[0]][4:], 'Monday from 01:00 on is unchanged at every quarter hour')
    weekday, sunday = after[WEDNESDAY], after[SUNDAY]
    for i, ((wlo, wcap), (slo, scap)) in enumerate(zip(weekday, sunday)):
        t = f'{i // 4:02d}:{(5, 20, 35, 50)[i % 4]:02d}'
        check(scap >= math.ceil(wcap * 1.25) and scap > wcap,
              f'Sunday {t} runs at least a quarter more than the weekday ({scap} against {wcap})')
        check(slo == wlo and slo <= scap, f'Sunday {t} keeps the weekday alarm minimum ({slo})')
    for h in range(24):
        check(sunday[h * 4 + 3] == (WEEKDAY_LO[h], SUNDAY_HI[h]), f'Sunday {h:02d}:00 settles at {SUNDAY_HI[h]} tables')
        check(weekday[h * 4 + 3] == (WEEKDAY_LO[h], WEEKDAY_HI[h]), f'a weekday {h:02d}:00 settles at {WEEKDAY_HI[h]} tables')
        check(SUNDAY_HI[h] == math.ceil(WEEKDAY_HI[h] * 1.25), f'{h:02d}:00 Sunday is ceil(weekday x 1.25)')
    check(sum(SUNDAY_HI) == 110 and sum(WEEKDAY_HI) == 82, 'Sunday table-hours are 110 (a weekday is 82)')
    check(min(cap for d in after for _, cap in after[d]) == 2,
          'the lowest cap of the week is still 2 (FLEET_FLOOR_TABLES and NIGHT_MIN_OPEN_TABLES stay 2)')
    check(max(cap for _, cap in sunday) == 8, 'no Sunday quarter hour is above 8')
    check(rng('2026-12-19 23:50') == (3, 4) and rng('2026-12-20 00:05') == (3, 5),
          'Saturday night into Sunday rises from 4 to 5 at once')
    check([rng(f'2026-12-20 03:{m:02d}')[1] for m in (5, 20, 35, 50)] == [4, 4, 3, 3],
          'Sunday 03:00 steps 5 -> 4 -> 3 across its quarters')
    check([rng(f'2026-12-20 22:{m:02d}')[1] for m in (5, 20, 35, 50)] == [7, 7, 6, 5],
          'Sunday 22:00 steps 8 -> 7 -> 6 -> 5 across its quarters')
    check([rng(f'2026-12-21 00:{m:02d}')[1] for m in (5, 20, 35, 50)] == [5, 4, 4, 4],
          'Sunday night into Monday steps 5 -> 4 across the first quarters, then holds the weekday 4')
    for d in ('2027-03-14', '2027-11-07'):
        hours = q("SELECT count(DISTINCT local_hour) FROM generate_series("
                  f"timestamptz '{d} 00:00 America/Chicago', timestamptz '{d} 23:59 America/Chicago', interval '15 minutes') g, "
                  f"LATERAL public.fn_cash_hourly_table_range(g) r;")
        check(int(hours) in (23, 24), f'{d} (DST) still reads its local hours ({hours})')
        top = q("SELECT max(r.table_cap) || ',' || min(r.table_cap) FROM generate_series("
                f"timestamptz '{d} 00:00 America/Chicago', timestamptz '{d} 23:59 America/Chicago', interval '15 minutes') g, "
                "LATERAL public.fn_cash_hourly_table_range(g) r;")
        check(top == '8,3', f'{d} (a DST Sunday) runs 3 to 8 tables ({top})')
    for role, want in (('anon', 'f'), ('authenticated', 'f'), ('service_role', 't')):
        check(q(f"SELECT has_function_privilege('{role}', '{SIG}', 'EXECUTE');") == want,
              f'{role} execute on the range is still {want}')
    m = re.search(r'^--\s*@live-proof:\s*(.+)$', cand, re.M)
    check(m is not None and q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')
    post = q(f"SELECT md5(pg_get_functiondef('{SIG}'::regprocedure));")
    check(post == declared == '3a825f857e8babc62564b6ae2dd322de', 'the declared postimage digest is what is installed (3a825f85)')
    try:
        q(cand)
        refused = False
    except RuntimeError as e:
        refused = 'sunday_quarter_more_predecessor_changed' in str(e)
    check(refused, 'a replay fails closed on the changed preimage')
    print(f'ALL {len(passed)} CHECKS PASSED')
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    shutil.rmtree(w, ignore_errors=True)
