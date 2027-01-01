#!/usr/bin/env python3
"""The Lightning clock and the Horse fleet reading answer as they did, and far faster (real PostgreSQL).

The SQL functions 20261225162410 replaced are read from the migrations that made them, checked by the md5 of
their bodies, and run over the same rows as the new ones: every ruled and unruled game, at 100 instants that
cover ramp, window, peak, taper, weekend and both daylight-saving nights.

THE CLOCK IS PINNED (2026-12-31). Five of the questions read the clock themselves. The old answers were taken, the
migration was applied, and the new answers were taken up to minutes later: when a half hour passed in between, a
taper step or a window's end had passed too, and the check called the functions different for an hour's difference of
its own. Every reading of the clock in the fixture, the old functions and the migration is now one pinned instant, so
both are asked at exactly the same moment, and they are asked at each of the moments in PINS: on, and a hair before, a
half hour, an hour, midnight, a month's end and a daylight-saving change.
"""
import hashlib
import importlib.util
import re
import tempfile
from pathlib import Path

PINS = [
    '2026-12-23 20:10:17+00',          # an ordinary afternoon
    '2026-12-23 20:29:59.999+00', '2026-12-23 20:30:00+00',    # the half hour
    '2026-12-23 20:59:59.999+00', '2026-12-23 21:00:00+00',    # the hour
    '2026-12-31 23:59:59.999+00', '2027-01-01 00:00:00+00',    # midnight and the month's end, UTC
    '2027-01-01 05:59:59.999+00', '2027-01-01 06:00:00+00',    # the same in Chicago
    '2026-11-01 06:59:59.999+00', '2026-11-01 07:00:00+00',    # the clocks go back
]
# The fleet reading takes seconds the old way and reads only how old an event is, which is the same at every pin.
PINS_OF = {'fn_ca_horse_fleet_metrics': [PINS[0], '2027-01-01 00:00:00+00']}
ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / 'supabase/migrations'
spec = importlib.util.spec_from_file_location('foundation', ROOT / 'scripts/ci/test-multi-day-stage-foundation.py')
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
MIGRATION = next(MIGRATIONS.glob('20261225162410_*.sql'))
BEFORE = [
    ('20261222061318', 'fn_lightning_prime_time_state', '37ae72ab573bfa72fb711d723e50ed16'),
    ('20261218031113', 'fn_lightning_prime_time_active', 'cdf8295a793b1d5ea2bd55a75d382154'),
    ('20261219005135', 'fn_lightning_prime_time_target', 'b5416bc0fa2ad7ff79ae1ae0441624d9'),
    ('20261219005135', 'fn_lightning_prime_time_table', '5eb3a8dec54f0975f31a966b5e0b7160'),
    ('20261222204500', 'fn_cash_cluster_human_demand', '8104dcf329a233657cf89e40a463caae'),
    ('20261222204500', 'fn_ca_horse_lightning_pool_room', '5679b94a0181f95d77f384c223cda438'),
    ('20261219193500', 'fn_ca_horse_lightning_pool_full', 'ff200b19bf95a328f40b771df1f02dbe'),
    ('20261221174128', 'fn_ca_lightning_pool_needs_ring', '77f3ae6f48ec3eb443dfccf7a9309201'),
    ('20261020201951', 'fn_ca_horse_fleet_metrics', '22f30591ff366da1f84446f24cef43e6'),
]
FIXTURE = """
-- Production runs with jit off; a Linux build of Postgres defaults to on.
DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET jit = off', current_database()); END $$;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA smarter_private;
CREATE TABLE public.cash_games(id uuid PRIMARY KEY, handedness integer, ruleset_snapshot jsonb, enabled boolean, cluster_mode text, lightning_enabled boolean);
CREATE TABLE public.cash_lightning_prime_time(game_id uuid PRIMARY KEY, tz text, starts_local time, ends_local time, ramp_minutes integer, min_players integer, target_players integer, enabled boolean, peak_starts_local time, peak_ends_local time, peak_target_players integer, taper_minutes integer, weekend_ends_local time);
CREATE TABLE public.profiles(id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE public.tables(id uuid PRIMARY KEY, cluster_id uuid, tournament_id uuid, is_deleted boolean, lifecycle text, last_human_seen_at timestamptz);
CREATE INDEX ON public.tables(cluster_id);
CREATE TABLE public.table_seats(id uuid PRIMARY KEY, table_id uuid, user_id uuid, horse_id uuid, is_sitting_out boolean, left_at timestamptz, leave_pending boolean);
CREATE INDEX ON public.table_seats(table_id);
CREATE TABLE public.lightning_pool_session(cluster_id uuid, player_id uuid, state text, exited_at timestamptz, anchor_seat_id uuid);
CREATE INDEX ON public.lightning_pool_session(cluster_id);
CREATE TABLE public.cash_player_session(player_id uuid, table_id uuid, cluster_id uuid, closed_at timestamptz);
CREATE INDEX ON public.cash_player_session(cluster_id);
CREATE TABLE public.tournaments(id uuid PRIMARY KEY, status text, updated_at timestamptz);
CREATE TABLE public.tournament_players(tournament_id uuid, status text);
CREATE TABLE public.rake_records(id uuid PRIMARY KEY, tournament_id uuid, rake_amount numeric, is_tournament boolean);
CREATE INDEX ON public.rake_records(tournament_id);
CREATE TABLE public.accounting_tournament_fee_batches(rake_record_id uuid PRIMARY KEY, status text);
CREATE FUNCTION public.fn_cash_human_departure_dwell(p uuid) RETURNS interval LANGUAGE sql IMMUTABLE AS $$ SELECT interval '30 minutes' + make_interval(mins => ('x' || substr(md5(p::text), 1, 2))::bit(8)::integer % 31) $$;
CREATE FUNCTION public.fn_cash_cluster_lightning_thresholds_probe(p_cfg jsonb, p_handedness integer) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$ BEGIN RETURN jsonb_build_object('off', coalesce((p_cfg ->> 'off_threshold')::integer, CASE WHEN p_handedness <= 6 THEN 12 ELSE 18 END)); END $$;
-- The shared fee plan, about as slow as production's: a millisecond a fee.
CREATE FUNCTION smarter_private.owner_direct_fee_close_ready(p uuid) RETURNS boolean LANGUAGE plpgsql STABLE AS $$ BEGIN PERFORM pg_sleep(0.001); RETURN right(p::text, 1) IN ('0', '1', '2', '3'); END $$;

-- Every id and every chance below comes from this seed, so each run asks the same questions.
SELECT setseed(0.42);
INSERT INTO public.cash_games SELECT md5(random()::text)::uuid, (ARRAY[6,2,NULL])[1+n%3],
  CASE WHEN n%4=0 THEN '{"lightning":{"off_threshold":8}}'::jsonb ELSE '{}'::jsonb END, n%9<>0,
  (ARRAY['lightning','must_move','pending_on','pending_off','standard'])[1+n%5], n%7<>0 FROM generate_series(1,60) n;
CREATE TABLE public.games AS SELECT id, row_number() OVER (ORDER BY id) AS n FROM public.cash_games;
INSERT INTO public.games VALUES (md5(random()::text)::uuid, 61);
INSERT INTO public.cash_lightning_prime_time SELECT id, 'America/Chicago', (ARRAY['18:00','19:30','20:00'])[1+n%3]::time,
  (ARRAY['01:00','23:30','02:30'])[1+n%3]::time, (n%4)*15, 6, 12+(n%5)::int*6, n%8<>0,
  CASE WHEN n%2=0 THEN '20:30'::time END, CASE WHEN n%2=0 THEN '22:30'::time END, 36, (n%3)*30,
  CASE WHEN n%3=0 THEN '03:00'::time END FROM public.games WHERE n<=40;
INSERT INTO public.profiles SELECT md5(random()::text)::uuid, (ARRAY[true,true,true,false,NULL])[1+n%5] FROM generate_series(1,600) n;
INSERT INTO public.tables SELECT md5(random()::text)::uuid, g.id, NULL, k=5, (ARRAY['live','opening','closed','breaking',NULL])[1+(g.n+k)%5],
  CASE WHEN random()<0.6 THEN now()-make_interval(mins=>(random()*90)::int) END FROM public.games g, generate_series(1,5) k WHERE g.n<=55;
INSERT INTO public.table_seats SELECT md5(random()::text)::uuid, t.id, p.id, CASE WHEN p.is_horse THEN p.id END, random()<0.3, CASE WHEN random()<0.3 THEN now() END, random()<0.1
  FROM public.tables t CROSS JOIN LATERAL (SELECT * FROM public.profiles ORDER BY md5(id::text||t.id) LIMIT 5) p;
INSERT INTO public.table_seats SELECT md5(random()::text)::uuid, id, md5(random()::text)::uuid, NULL, false, NULL, false FROM public.tables WHERE random()<0.05;
INSERT INTO public.lightning_pool_session SELECT t.cluster_id, s.user_id, (ARRAY['waiting','sit_out','disconnected','playing'])[1+(random()*3)::int],
  CASE WHEN random()<0.5 THEN now() END, CASE WHEN random()<0.8 THEN s.id END FROM public.table_seats s JOIN public.tables t ON t.id=s.table_id WHERE random()<0.4;
INSERT INTO public.cash_player_session SELECT s.user_id, s.table_id, t.cluster_id, CASE WHEN random()<0.8 THEN now() END FROM public.table_seats s JOIN public.tables t ON t.id=s.table_id WHERE random()<0.4;
-- One unruled game is a full pool with no people in it, at any hour: which pools fill by chance is not left to decide the proof.
UPDATE public.cash_games SET handedness=6, ruleset_snapshot='{}', enabled=true, cluster_mode='lightning', lightning_enabled=true
  WHERE id=(SELECT id FROM public.games WHERE n=60);
INSERT INTO public.tables SELECT md5('full pool')::uuid, id, NULL, false, 'live', NULL FROM public.games WHERE n=60;
INSERT INTO public.table_seats SELECT md5('full pool'||id)::uuid, md5('full pool')::uuid, id, id, false, NULL, false
  FROM (SELECT id FROM public.profiles WHERE is_horse ORDER BY id LIMIT 60) p;
INSERT INTO public.lightning_pool_session SELECT t.cluster_id, s.user_id, 'waiting', NULL, s.id
  FROM public.table_seats s JOIN public.tables t ON t.id=s.table_id WHERE t.id=md5('full pool')::uuid;
CREATE TABLE public.instants AS SELECT i, timestamptz '2026-12-24 00:00+00' + make_interval(mins => i*141) AS at FROM generate_series(1,60) i
  UNION ALL SELECT 60+i, timestamptz '2026-10-31 22:00+00' + make_interval(mins => i*61) FROM generate_series(1,20) i
  UNION ALL SELECT 80+i, timestamptz '2027-03-13 22:00+00' + make_interval(mins => i*61) FROM generate_series(1,20) i;
INSERT INTO public.tournaments SELECT md5(random()::text)::uuid, (ARRAY['RUNNING','RUNNING','COMPLETED'])[1+n%3], now()-make_interval(mins=>n) FROM generate_series(1,12) n;
INSERT INTO public.tournament_players SELECT id, CASE WHEN random()<0.2 THEN 'playing' ELSE 'busted' END FROM public.tournaments, generate_series(1,6);
INSERT INTO public.rake_records SELECT md5(random()::text)::uuid, id, CASE WHEN k%50=0 THEN 0 ELSE 1 END, k%40<>0 FROM public.tournaments, generate_series(1,80) k;
INSERT INTO public.tables SELECT md5(random()::text)::uuid, NULL, id, false, 'live', NULL FROM public.tournaments;
INSERT INTO public.table_seats SELECT md5(random()::text)::uuid, t.id, p.id, p.id, false, NULL, false FROM public.tables t CROSS JOIN LATERAL
  (SELECT * FROM public.profiles WHERE is_horse ORDER BY md5(id::text||t.id) LIMIT 2) p WHERE t.tournament_id IS NOT NULL;
-- Every fee captured in most events; a few open, pending or unmarked in the rest, some of them ready to close.
INSERT INTO public.accounting_tournament_fee_batches SELECT r.id, CASE WHEN t.n%4=0 AND random()<0.05 THEN 'pending' ELSE 'captured' END
  FROM public.rake_records r JOIN (SELECT id, row_number() OVER (ORDER BY id) n FROM public.tournaments) t ON t.id=r.tournament_id WHERE t.n%4<>0 OR random()<0.95;
ANALYZE;
"""
# Ten games are inside their window now and five are tapering now, for the questions that read the clock themselves,
# and a seat or an event is as old as it was, whichever instant "now" is. A question asked at a fixed instant keeps
# the fixed dates.
DATES = """
ALTER TABLE public.tournaments ADD COLUMN was timestamptz, ADD COLUMN age interval;
UPDATE public.tournaments SET was = updated_at, age = now() - updated_at;
ALTER TABLE public.tables ADD COLUMN was timestamptz, ADD COLUMN age interval;
UPDATE public.tables SET was = last_human_seen_at, age = now() - last_human_seen_at;
"""
FIXED_DATES = 'UPDATE public.tournaments SET updated_at = was; UPDATE public.tables SET last_human_seen_at = was;'
AS_OF_NOW = """
UPDATE public.tournaments SET updated_at = now() - age; UPDATE public.tables SET last_human_seen_at = now() - age;
DELETE FROM public.cash_lightning_prime_time WHERE game_id IN (SELECT id FROM public.games WHERE n BETWEEN 41 AND 55);
INSERT INTO public.cash_lightning_prime_time SELECT id, 'UTC', ((now() AT TIME ZONE 'UTC') - interval '5 hours')::time,
  ((now() AT TIME ZONE 'UTC') + CASE WHEN n<=50 THEN interval '3 hours' ELSE interval '-10 minutes' END)::time, 0, 6, 24, true, NULL, NULL, NULL, 600, NULL
  FROM public.games WHERE n BETWEEN 41 AND 55;
"""
# The instant every reading of the clock answers. The two keep the kind of function they stand in for, because a
# planner may fold a stable one and may not fold a volatile one.
PINNED = """
CREATE OR REPLACE FUNCTION public.pinned_now() RETURNS timestamptz LANGUAGE plpgsql STABLE AS $$ BEGIN RETURN timestamptz '%(at)s'; END $$;
CREATE OR REPLACE FUNCTION public.pinned_clock() RETURNS timestamptz LANGUAGE plpgsql VOLATILE AS $$ BEGIN RETURN timestamptz '%(at)s'; END $$;
"""
AT = 'public.games g CROSS JOIN public.instants i'
# The clock is asked for every game at every instant. What only passes its answer on is asked for every game and
# every instant, but not every pair: the old body costs 11 ms a call on Linux, as it did in production.
SOME = AT + ' WHERE i.i % 10 = g.n % 10'
ASKED = {
    'fn_lightning_prime_time_state': ('public.fn_lightning_prime_time_state(g.id, i.at)', AT, 'g.n, i.i'),
    'fn_lightning_prime_time_active': ('public.fn_lightning_prime_time_active(g.id, i.at)', SOME, 'g.n, i.i'),
    'fn_lightning_prime_time_target': ('public.fn_lightning_prime_time_target(g.id, i.at)', SOME, 'g.n, i.i'),
    'fn_cash_cluster_human_demand': ('public.fn_cash_cluster_human_demand(g.id, i.at)', AT + ' WHERE i.i % 20 = g.n % 20', 'g.n, i.i'),
    'fn_lightning_prime_time_table': ('public.fn_lightning_prime_time_table(t.id)', 'public.tables t', 't.id'),
    'fn_ca_horse_lightning_pool_room': ('(SELECT r FROM public.fn_ca_horse_lightning_pool_room(g.id, p.id) r)',
                                        'public.games g CROSS JOIN (SELECT id FROM public.profiles ORDER BY id LIMIT 8) p', 'g.n, p.id'),
    'fn_ca_horse_lightning_pool_full': ('public.fn_ca_horse_lightning_pool_full(g.id)', 'public.games g', 'g.n'),
    'fn_ca_lightning_pool_needs_ring': ('public.fn_ca_lightning_pool_needs_ring(g.id)', 'public.games g', 'g.n'),
    'fn_ca_horse_fleet_metrics': ('(SELECT to_jsonb(m) - ARRAY[\'deadlocks_total\'] FROM public.fn_ca_horse_fleet_metrics(k.k) m)', 'generate_series(1,12,5) k(k)', 'k.k'),
}
# Asked once a call from inside another function, which is how production asks them.
TIMED = {
    'fn_lightning_prime_time_active': 0.4,
    'fn_cash_cluster_human_demand': 0.4,
    'fn_ca_horse_lightning_pool_full': 0.6,
    'fn_ca_horse_fleet_metrics': 0.4,
}


def old_source(version, name, body_md5):
    text = next(MIGRATIONS.glob(version + '_*.sql')).read_text()
    for match in re.finditer(r'CREATE (?:OR REPLACE )?FUNCTION\s+(?:public\.)?%s\s*\(' % name, text):
        tag = re.search(r'AS\s+(\$\w*\$)', text[match.start():])
        start = match.start() + tag.end()
        end = text.index(tag.group(1), start)
        if hashlib.md5(text[start:end].encode()).hexdigest() == body_md5:
            return 'CREATE OR REPLACE ' + text[text.index('FUNCTION', match.start()):end] + tag.group(1) + ';'
    raise SystemExit('%s: the body production ran is not in %s' % (name, version))


def pinned(sql):
    """The same SQL with its clock pinned. How long a running query has run is a real duration, and stays one."""
    sql = re.sub(r'\bclock_timestamp\(\)(?! - a\.query_start)', 'public.pinned_clock()', sql)
    sql = re.sub(r'\b(?:now|transaction_timestamp|statement_timestamp)\(\)', 'public.pinned_now()', sql)
    if re.search(r'\b(?:CURRENT_(?:TIMESTAMP|DATE|TIME)|LOCALTIME(?:STAMP)?|timeofday)\b', sql, re.I):
        raise SystemExit('this SQL reads the clock in a way the pin does not cover')
    return sql


def check(value, message):
    print(('PASS ' if value else 'FAIL ') + message, flush=True)
    if not value:
        raise SystemExit(1)


def main():
    with tempfile.TemporaryDirectory(prefix='lt-clock-') as directory:
        c = base.Cluster(directory)
        try:
            c.start()
            c.psql(PINNED % {'at': PINS[0]})
            c.psql(pinned(FIXTURE))
            c.psql(pinned(DATES))
            bodies = {'before': [old_source(*old) for old in BEFORE], 'after': [MIGRATION.read_text()]}
            answers, timed, distinct = {}, {}, {}

            def ask(phase, name, at):
                call, rows, order = ASKED[name]
                answers[phase, name, at], count = c.val(
                    "SELECT md5(string_agg(coalesce(a.v,'-'),',' ORDER BY a.o))||' '||count(DISTINCT a.v) FROM (SELECT (%s)::text AS v, row_number() OVER (ORDER BY %s) AS o FROM %s OFFSET 0) a"
                    % (call, order, rows)).split()
                distinct[name] = max(distinct.get(name, 0), int(count))

            at_an_instant = [name for name in ASKED if 'i.at' in ASKED[name][0]]
            for phase, sources in bodies.items():
                for sql in sources:
                    c.psql(pinned(sql))
                c.psql(PINNED % {'at': PINS[0]})
                c.psql(pinned(AS_OF_NOW))
                c.psql(FIXED_DATES)
                for name in at_an_instant:
                    ask(phase, name, None)
                for at in PINS:
                    c.psql(PINNED % {'at': at})
                    c.psql(pinned(AS_OF_NOW))
                    for name in ASKED:
                        if name not in at_an_instant and at in PINS_OF.get(name, PINS):
                            ask(phase, name, at)
                # How long one pass takes is asked of the functions as they ship, on the real clock.
                for sql in sources:
                    c.psql(sql)
                c.psql(AS_OF_NOW)
                for name in TIMED:
                    call = 'PERFORM * FROM public.%s(10)' % name if 'fleet' in name else 'PERFORM public.%s(r.id)' % name
                    timed[phase, name] = float(c.psql(
                        "CREATE TEMP TABLE t(ms float8); DO $$ DECLARE r record; a timestamptz; BEGIN FOR i IN 1..3 LOOP a:=clock_timestamp(); "
                        "FOR r IN SELECT id FROM public.games LIMIT %d LOOP %s; END LOOP; END LOOP; "
                        "INSERT INTO t SELECT extract(epoch FROM clock_timestamp()-a)*1000; END $$; SELECT ms FROM t"
                        % (1 if 'fleet' in name else 61, call)).splitlines()[-1])
            for name in ASKED:
                check(distinct[name] > 1, '%s: the rows ask %s different answers' % (name, distinct[name]))
                for at in [None] if name in at_an_instant else PINS_OF.get(name, PINS):
                    check(answers['before', name, at] == answers['after', name, at],
                          '%s gives the same answers%s' % (name, ' at %s' % at if at else ''))
            for name, share in TIMED.items():
                old, new = timed['before', name], timed['after', name]
                check(new < old * share, '%s: %.1f ms before, %.1f ms after for one pass' % (name, old, new))
        finally:
            c.stop()


if __name__ == '__main__':
    main()
