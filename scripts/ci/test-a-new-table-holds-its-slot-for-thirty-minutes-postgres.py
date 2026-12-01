#!/usr/bin/env python3
"""A NEW TABLE HOLDS ITS SLOT FOR THIRTY MINUTES (20261201152918), proved on a
disposable PostgreSQL.

Dan 2026-12-01: build the churn fixes. Production, 24 hours to 2026-12-01
15:00 UTC: 30 of 129 hourly-cap closures closed a table under 15 minutes old,
28 of them a popular game's new feeder, 25 of them while another table had
just opened (18:07:02 Chicago: PLO6 0.10/0.25 and NLH 0.05/0.10 each opened a
feeder; the floor went one over; PLO6's 5-minute-old feeder was closed).

This proof rebuilds production's installed hourly-cap chain exactly as
scripts/ci/test-popular-games-get-the-tables-postgres.py does (its setup is
executed from that file, so the two can never drift apart), installs
20261129225316 on top, and proves:
1. The candidate's four pinned preimage MD5s equal the installed chain.
2. RED before: over the cap the drain takes a table that opened 2 minutes ago
   while a settled table of a game nobody plays keeps its slot; an empty
   table may take a slot from a 2-minute-old table.
3. GREEN after: the drain takes the worst ranked SETTLED table; the young
   table keeps its slot; drains covers exactly the tables over the budget;
   an empty table yields only over a settled worse table; once the young
   table has run 30 minutes it is ordinary again.
4. The cap stays hard: when every table over the budget is young, the worst
   young one still drains.
5. fn_cash_hourly_feeder_admissible's ranked branch reads only settled tables.
6. ACLs, probes, @live-proof TRUE, a drifted predecessor and a replay fail
   closed.
No production connection is made.
"""
import pathlib, re, textwrap

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
SOURCE = ROOT / 'scripts/ci/test-popular-games-get-the-tables-postgres.py'
POPULAR = MIG / '20261129225316_popular_games_get_the_tables.sql'
CANDIDATE = MIG / '20261201152918_a_new_table_holds_its_slot_for_thirty_minutes.sql'
SETUP_END = '    # 1. Preimages pinned by the candidate equal the installed chain.'

src = SOURCE.read_text()
head, body = src.split('\ntry:\n', 1)
if SETUP_END not in body:
    raise SystemExit('the popular-games proof changed its setup marker; requalify this proof')
setup = textwrap.dedent(body.split(SETUP_END, 1)[0])
ns = {'__file__': str(SOURCE), '__name__': 'popular_setup'}
exec(compile(head.replace('hc-pop-', 'hc-settle-'), str(SOURCE), 'exec'), ns)
q, check, attempt, uid, game, history, live_table, empty_table, drain, floor_clock_passes, cap, census, beat, feeder_ok = (
    ns[k] for k in ['q', 'check', 'attempt', 'uid', 'game', 'history', 'live_table', 'empty_table', 'drain',
                    'floor_clock_passes', 'cap', 'census', 'beat', 'feeder_ok'])
run, PG, w, passed = ns['run'], ns['PG'], ns['w'], ns['passed']


def plan(table):
    row = q(f"SELECT n || '|' || budget || '|' || coalesce(settled::text,'') || '|' || coalesce(drains::text,'') "
            f"FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{table}';")
    return row


def yields(table):
    return q(f"SELECT yields FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{table}' AND NOT occupied;")


def excess(table):
    return q(f"SELECT public.fn_cash_hourly_table_excess('{table}');") == 't'


try:
    exec(compile(setup, str(SOURCE), 'exec'), ns)
    q(POPULAR.read_text())
    floor_clock_passes()

    text = CANDIDATE.read_text()
    pinned = dict(re.findall(r"\('(fn_[a-z_]+\([a-z,]*\))',\s*'([0-9a-f]{32})'\)", text))
    check(len(pinned) == 4, f'migration pins four predecessors ({len(pinned)})')
    for sig, digest in pinned.items():
        got = q(f"SELECT md5(pg_get_functiondef('public.{sig}'::regprocedure));")
        check(got == digest, f'preimage digest matches installed {sig}')

    c = cap()
    check(c >= 5, f'the hour has a cap of at least five tables ({c})')
    # The floor at a full cap, every table settled (hours old) except YOUNG:
    #   D:  a game nobody plays, its table 300 minutes old (settled).
    #   Y:  a game nobody plays either, its table 2 minutes old (YOUNG). Same
    #       popularity as D and newer, so Y ranks last and D next to last.
    #   M1..Mk: played 3 times each, settled.
    #   Z:  played 25 times, an EMPTY Main 1 waiting for a slot.
    for g in ['D', 'Y', 'Z', 'E']:
        game(g)
    k = c - 2
    for i in range(1, k + 1):
        game(f'M{i}')
        history(f'M{i}', 3, i + 1)
    history('Z', 25, 1)
    history('E', 1, 1)
    d_table = live_table('D', 'Main 1', 6, 300)
    m_tables = {i: live_table(f'M{i}', 'Main 1', 6, 200 - i) for i in range(1, k + 1)}
    young = live_table('Y', 'Main 1', 6, 2)
    z_main = empty_table('Z', 'Main 1')
    e_main = empty_table('E', 'Main 1')
    # Popularity as 20261129225316 backfills it (and the seat trigger keeps it).
    q("""INSERT INTO cash_game_human_days(game_id, day, human_tables, last_human_at)
          SELECT t.cluster_id, (t.last_human_seen_at AT TIME ZONE 'America/Chicago')::date, count(*)::integer,
                 max(t.last_human_seen_at)
            FROM tables t
           WHERE t.cluster_id IS NOT NULL AND t.tournament_id IS NULL AND t.last_human_seen_at IS NOT NULL
           GROUP BY 1, 2 ON CONFLICT DO NOTHING;""")
    floor_clock_passes()
    check(census() == c, f'the floor holds {c} of {c} counted tables')
    check(yields(e_main) == 't', 'before: a once-played game\'s empty table may take the 2-minute-old table\'s slot')

    # 2. RED before: one more table puts the floor over; the drain takes YOUNG.
    over = live_table('M1', 'Feeder', 6, 120, role='feeder', main_index=None)
    check(census() == c + 1, 'one table over the cap')
    check(drain() == young, 'before: over the cap the drain takes the table that opened 2 minutes ago')
    check(excess(young) and not excess(d_table), 'before: the young table is excess, the settled one nobody plays is not')
    q(f"UPDATE table_seats SET left_at = clock_timestamp() WHERE table_id = '{over}';")
    check(census() == c, 'back to a full cap')

    # Drift fails closed: a predecessor that is not production's refuses the install.
    q("""CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_excess(p_table_id uuid) RETURNS boolean
         LANGUAGE sql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp'
         AS $f$ SELECT false $f$;""")
    err = attempt(text)
    check(err is not None and 'slot_settle_predecessor_changed:fn_cash_hourly_table_excess(uuid)' in err,
          'a drifted predecessor fails closed')
    check(q("SELECT to_regprocedure('public.fn_cash_hourly_table_settle()') IS NULL;") == 't',
          'the refused install left nothing behind')
    q('BEGIN;' + ns['function_block'](POPULAR, 'fn_cash_hourly_table_excess', '$function$;') + 'COMMIT;')
    check(q("SELECT md5(pg_get_functiondef('public.fn_cash_hourly_table_excess(uuid)'::regprocedure));")
          == pinned['fn_cash_hourly_table_excess(uuid)'], 'the predecessor is restored byte for byte')

    # 3. Apply the candidate.
    q(text)
    check(q("SELECT public.fn_cash_hourly_table_settle() = interval '30 minutes';") == 't',
          'after: the settle time is thirty minutes, in one function')
    check(plan(young).split('|')[2] == 'false' and plan(d_table).split('|')[2] == 'true',
          'after: the plan marks the 2-minute-old table unsettled and the 300-minute-old one settled')

    over = live_table('M1', 'Feeder 2', 6, 120, role='feeder', main_index=None)
    check(census() == c + 1, 'one table over the cap again')
    check(drain() == d_table, 'GREEN: the drain takes the worst ranked SETTLED table, not the young one')
    check(excess(d_table) and not excess(young), 'GREEN: the settled table is excess and the young one keeps its slot')
    check(q('SELECT count(*) FROM public.fn_cash_hourly_slot_plan() WHERE drains;') == '1',
          'exactly as many tables drain as the floor is over its budget')
    q(f"UPDATE table_seats SET left_at = clock_timestamp() WHERE table_id = '{d_table}';")
    check(census() == c and drain() == '', 'after the settled table closes the floor is at its cap and nothing drains')

    # An empty table yields only over a SETTLED worse table. The M tables
    # (played 3, settled) rank below Z (25), so Z yields.
    check(yields(z_main) == 't', 'GREEN: the most played empty table yields over a settled worse table')
    # E (played once): the only kept table below it is YOUNG, which is
    # unsettled, so E may not take YOUNG's slot.
    check(yields(e_main) == 'f', 'GREEN: an empty table never takes the slot of a young table')

    # Once YOUNG has run its thirty minutes it is an ordinary table.
    q(f"UPDATE tables SET created_at = clock_timestamp() - interval '31 minutes' WHERE id = '{young}';")
    check(plan(young).split('|')[2] == 'true', 'after thirty minutes the young table is settled')
    check(yields(e_main) == 't', '... and then the slot may be taken by rank, as before')
    q(f"UPDATE tables SET created_at = clock_timestamp() - interval '2 minutes' WHERE id = '{young}';")

    # 4. The cap stays hard: every table over the budget young -> the worst young drains.
    over_a = live_table('Y', 'Feeder A', 6, 1, role='feeder', main_index=None)
    over_b = live_table('Y', 'Feeder B', 6, 1, role='feeder', main_index=None)
    over_n = int(q('SELECT count(*) FILTER (WHERE occupied) - max(budget) FROM public.fn_cash_hourly_slot_plan();'))
    drains = q('SELECT count(*) FROM public.fn_cash_hourly_slot_plan() WHERE drains;')
    check(over_n == 2 and drains == '2', f'over by two, two drain ({over_n}, {drains})')
    settled_drain = q('SELECT count(*) FROM public.fn_cash_hourly_slot_plan() WHERE drains AND settled;')
    check(settled_drain == '2', 'settled tables drain first even when the newest ones are the worst ranked')
    young_kept = q(f"""SELECT count(*) FROM public.fn_cash_hourly_slot_plan()
                       WHERE table_id IN ('{young}','{over_a}','{over_b}') AND NOT drains;""")
    check(young_kept == '3', 'all three young tables keep their slots')
    q(f"UPDATE tables SET created_at = clock_timestamp() - interval '1 minute' WHERE cluster_id <> '{uid('Y')}' AND id IN (SELECT table_id FROM public.fn_cash_hourly_slot_plan() WHERE occupied);")
    hard = q('SELECT count(*) FROM public.fn_cash_hourly_slot_plan() WHERE drains;')
    check(hard == '2', 'when every table is young the cap still drains as many as it is over')
    check(drain() == q('SELECT table_id FROM public.fn_cash_hourly_slot_plan() WHERE occupied ORDER BY n DESC LIMIT 1;'),
          '... the worst ranked young table first')
    q(f"UPDATE tables SET created_at = clock_timestamp() - interval '200 minutes' WHERE id IN (SELECT table_id FROM public.fn_cash_hourly_slot_plan() WHERE occupied) AND id NOT IN ('{young}','{over_a}','{over_b}');")
    q(f"UPDATE table_seats SET left_at = clock_timestamp() WHERE table_id IN ('{over_a}','{over_b}');")

    # 5. The feeder opener's ranked branch reads settled tables only.
    fa = q("SELECT pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure);")
    check('WHERE pl.occupied AND pl.settled' in fa, 'the feeder opener compares only against settled tables')
    beat(True)
    floor_clock_passes()
    check(feeder_ok('Z'), 'the most played game may open its next table over a settled worse one')

    # 6. ACLs, probes, live-proof, replay.
    for fn in ['fn_cash_hourly_slot_plan()', 'fn_cash_hourly_table_settle()']:
        for role in ['anon', 'authenticated']:
            check(q(f"SELECT has_function_privilege('{role}', 'public.{fn}', 'EXECUTE');") == 'f', f'{fn} private from {role}')
        check(q(f"SELECT has_function_privilege('service_role', 'public.{fn}', 'EXECUTE');") == 't',
              f'{fn} executable by service_role')
    for fn in ['fn_cash_hourly_slot_plan', 'fn_cash_hourly_table_settle', 'fn_cash_hourly_table_excess',
               'fn_cash_hourly_table_drain_candidate', 'fn_cash_hourly_feeder_admissible']:
        check(text.count(f'-- @probe-for: public.{fn}\nDO $probe$') == 1, f'{fn} is probed before commit')
    m = re.search(r'^--\s*@live-proof:\s*(.+)$', text, re.M)
    check(m is not None and q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')
    replay = attempt(text)
    check(replay is not None and 'slot_settle_predecessor_changed' in replay, 're-applying the migration fails closed')
    print({'passed': len(passed), 'postgres_version_num': q('SHOW server_version_num;')})
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    import shutil
    shutil.rmtree(w, ignore_errors=True)
