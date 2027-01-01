#!/usr/bin/env python3
"""THE DOUBLE DEAL DETECTOR READS LIGHTNING BY INSTANCE (20261219003146), on a disposable PostgreSQL.

Installs fn_detect_double_dealing exactly as 20260821003944 wrote it, then the
migration, over the columns both read, and proves:
1. The pinned preimage MD5 is that installed function; the postimage, the
   @live-proof and the grants hold; a replay fails closed.
2. RED before: an ordinary Lightning evening (many instances overlapping on one
   host table, a fast folder dealt again, a player in two games) is reported.
   GREEN after: it is silent.
3. A constructed double deal is still caught: on a classic table (the same rows
   the old function returned, pair for pair), inside one Lightning instance,
   between a classic and a Lightning hand on one table, and one player held by
   one game in two hands ('none', 'fold_watch', and a hand dealt before a fold).
4. Over 20,000 hands, 6,000 of them on one Lightning host, a 120 minute window
   answers inside the 8 s budget of the role that calls it.
5. 20261223031647 answers every case above row for row as 20261219003146 did,
   and never looks a hand up in lightning_hand by its random uuid: the older
   body makes one lookup per hand of the window, this one makes none.
No production connection is made.
"""
import os, pathlib, re, shutil, subprocess, tempfile, time

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
PREDECESSOR = MIG / '20260821003944_fn_detect_double_dealing.sql'
CANDIDATE = MIG / '20261219003146_double_deal_detector_reads_lightning_by_instance.sql'
BY_TIME = MIG / '20261223031647_double_deal_check_reads_lightning_hands_by_time.sql'
SCALAR_MAX = MIG / '20261229141500_attention_five_non_engine_root_cause_fixes.sql'
SIG = 'public.fn_detect_double_dealing(integer)'

if os.environ.get('PG_BIN'):
    PG = P(os.environ['PG_BIN'])
elif os.uname().sysname == 'Darwin':
    PG = P('/opt/homebrew/opt/postgresql@17/bin')
else:
    installed = sorted(P('/usr/lib/postgresql').glob('*/bin'),
                       key=lambda p: int(p.parent.name) if p.parent.name.isdigit() else -1, reverse=True)
    PG = next((p for p in [P('/usr/lib/postgresql/17/bin'), *installed] if (p / 'initdb').is_file()), P('/missing'))
if not (PG / 'initdb').is_file():
    raise SystemExit('PostgreSQL server binaries unavailable; provide PG_BIN')

w = P(tempfile.mkdtemp(prefix='ddeal-', dir='/tmp'))
sock = w / 's'
sock.mkdir()
env = {'PATH': f'{PG}:/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = []


def run(args, sql=None, ok=True):
    r = subprocess.run([str(x) for x in args], input=sql, text=True, capture_output=True, env=env, timeout=120)
    if ok and r.returncode:
        raise RuntimeError(r.stdout + r.stderr)
    return r.stdout.strip() if ok else r


def q(sql, ok=True):
    return run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', sock, '-U', 'postgres', '-d', 'postgres'], sql, ok)


def check(ok, label):
    if not ok:
        raise AssertionError(label)
    passed.append(label)
    print('PASS', label, flush=True)


def u(kind, n):
    return f'{kind:08x}-0000-4000-8000-{n:012x}'


T, HOST, HOST2, GAME, GAME2 = u(1, 1), u(1, 2), u(1, 3), u(2, 1), u(2, 2)
A, B, C, D, E = (u(3, n) for n in (1, 2, 3, 4, 5))


def classic(number, start, end, table=T):
    """A hand `start`..`end` seconds after a point ten minutes ago."""
    return (f"INSERT INTO hand_history(table_id,hand_number,started_at,ended_at,created_at) SELECT '{table}',{number},"
            f"t+interval '{start} s',t+interval '{end} s',t+interval '{end} s' FROM (SELECT now()-interval '10 min' t) x;")


def lightning(number, instance, start, end, players, table=HOST, game=GAME):
    sql = classic(number, start, end, table)
    sql += (f"INSERT INTO lightning_hand(hand_id,hand_history_id,cluster_id,lightning_instance_id) "
            f"SELECT '{u(4, number)}',id,'{game}','{u(5, instance)}' FROM hand_history WHERE hand_number={number};")
    for player, fold, at in players:
        when = 'NULL' if at is None else f"now()-interval '10 min'+interval '{at} s'"
        sql += (f"INSERT INTO lightning_hand_player(hand_id,player_id,fold_type,folded_at) "
                f"VALUES('{u(4, number)}','{player}','{fold}',{when});")
    return sql


EMPTY = 'TRUNCATE hand_history,lightning_hand,lightning_hand_player;'


def found(rows, mins=120):
    q(EMPTY + ''.join(rows))
    out = q(f'SELECT table_id,hand_a,hand_b,overlap_seconds FROM fn_detect_double_dealing({mins}) ORDER BY 2,3;')
    return [tuple(line.split('|')) for line in out.split('\n') if line]


EVENING = [
    lightning(1, 1, 0, 60, [(A, 'fast', 3), (B, 'none', None), (C, 'none', None)]),
    lightning(2, 2, 5, 50, [(A, 'normal', 20), (D, 'none', None)]),        # A folded at 3, dealt again at 5
    lightning(3, 3, 22, 40, [(A, 'none', None)]),                           # and again after the normal fold
    lightning(4, 4, 10, 45, [(B, 'none', None), (C, 'none', None)], HOST2, GAME2),  # B and C sit in two games
    lightning(5, 5, 60.4, 90, [(B, 'none', None)]),
]
CLASSIC_DOUBLE = [classic(1, 0, 30), classic(2, 10, 45), classic(3, 20, 25), classic(4, 45, 60), classic(5, 59.5, 70),
                  classic(6, 0, 30, u(1, 9)), classic(7, 30, 31, u(1, 9))]


def answers(classic_before):
    """Every behaviour case, against whichever body is installed."""
    check(found(EVENING) == [], 'GREEN after: the same Lightning evening is silent')
    check(found(CLASSIC_DOUBLE) == classic_before, 'classic tables answer row for row as before')
    two = [(A, 'none', None)], [(B, 'none', None)]
    check(found(EVENING + [lightning(9, 3, 30, 48, [(E, 'fast', 31)])]) == [(HOST, '3', '9', '10.0')],
          'two hands of one Lightning instance at once are reported')
    check(found([classic(1, 0, 30, HOST), lightning(2, 1, 20, 50, two[0])]) == [(HOST, '1', '2', '10.0')],
          'a classic hand under a Lightning hand on one table is reported')
    check(found([classic(1, 0, 30, HOST), lightning(2, 1, 30, 50, two[0])]) == [],
          'a table that converts between hands is silent')
    for fold, at, label in [('none', None, 'a player still in the hand'), ('fold_watch', 4, 'a player watching the hand'),
                            ('fast', 25, 'a player who folded only later')]:
        got = found([lightning(1, 1, 0, 60, [(A, fold, at), (B, 'none', None)]), lightning(2, 2, 10, 50, [(A, 'none', None)])])
        check([r[:3] for r in got] == [(HOST, '1', '2')], f'{label} and dealt another is reported')
    check(found([lightning(1, 1, 0, 60, two[0]), lightning(2, 2, 59.2, 90, two[0])]) == [],
          'boundary jitter under one second is silent')
    got = found([lightning(1, 1, 0, 60, two[0]), lightning(2, 2, 5, 9, [(A, 'fast', 6)]), lightning(3, 3, 30, 50, two[0])])
    check(('1', '3') in [r[1:3] for r in got], 'a long held hand is remembered past a shorter one')


try:
    run([PG / 'initdb', '-D', w / 'd', '-U', 'postgres', '-A', 'trust', '--no-sync'])
    run([PG / 'pg_ctl', '-D', w / 'd', '-l', w / 'log', '-w', '-o', f"-k {sock} -c listen_addresses='' -c fsync=off", 'start'])
    q('''CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE hand_history(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, hand_number integer,
        started_at timestamptz, ended_at timestamptz, created_at timestamptz);
      CREATE INDEX ON hand_history(created_at DESC);
      CREATE TABLE lightning_hand(hand_id uuid PRIMARY KEY, hand_history_id uuid, cluster_id uuid, lightning_instance_id uuid,
        formed_at timestamptz NOT NULL DEFAULT clock_timestamp());
      CREATE INDEX lightning_by_history ON lightning_hand(hand_history_id);
      CREATE INDEX lightning_by_formed ON lightning_hand(formed_at,cluster_id);
      CREATE TABLE lightning_hand_player(hand_id uuid, player_id uuid, fold_type text NOT NULL, folded_at timestamptz,
        PRIMARY KEY(hand_id,player_id));''')
    q(PREDECESSOR.read_text())
    sql = CANDIDATE.read_text()
    pre = re.search(r"IS DISTINCT FROM '([0-9a-f]{32})' THEN\s+RAISE EXCEPTION 'DOUBLE_DEAL_PREIMAGE", sql).group(1)
    md5 = f"SELECT md5(pg_get_functiondef('{SIG}'::regprocedure));"
    check(q(md5) == pre, 'the pinned preimage is the installed definition')
    red = found(EVENING)
    check(len(red) == 3, f'RED before: an ordinary Lightning evening is reported ({len(red)} rows)')
    classic_before = found(CLASSIC_DOUBLE)
    check([r[1:3] for r in classic_before] == [('1', '2'), ('1', '3'), ('2', '3')], 'the old function reports the three classic pairs')

    q(sql)
    proof = re.search(r'^-- @live-proof: (.*)$', sql, re.M).group(1)
    check(q(proof + ';') == 't', 'the live proof is true after install')
    check(q(sql, ok=False).returncode != 0, 'a replay fails closed')

    answers(classic_before)

    q(EMPTY + f'''
      INSERT INTO hand_history(table_id,hand_number,started_at,ended_at,created_at)
      SELECT CASE WHEN n<=6000 THEN '{HOST}'::uuid ELSE ('{u(6, 0)[:24]}'||lpad(to_hex(n%100),12,'0'))::uuid END, n, s, e, e
      FROM (SELECT n, CASE WHEN n<=6000 THEN now()-interval '119 min'+n*interval '1.1 s'
                           ELSE now()-interval '119 min'+((n-6000)/100)*interval '50 s' END s FROM generate_series(1,20000) n) x,
      LATERAL (SELECT s+interval '45 s' e) y;
      INSERT INTO lightning_hand SELECT gen_random_uuid(),id,'{GAME}',gen_random_uuid(),started_at FROM hand_history WHERE hand_number<=6000;
      INSERT INTO lightning_hand_player SELECT l.hand_id,gen_random_uuid(),'none',NULL FROM lightning_hand l, generate_series(1,6);
      ANALYZE;''')

    def window():
        """Rows found, seconds, and lookups by random uuid, for one 120 minute call."""
        q("SELECT pg_stat_reset_single_table_counters('lightning_by_history'::regclass);")
        started = time.time()
        rows = q("SET statement_timeout='8s'; SELECT count(*) FROM fn_detect_double_dealing(120); SELECT pg_stat_force_next_flush();")
        took = time.time() - started
        return rows, took, int(q("SELECT idx_scan FROM pg_stat_user_indexes WHERE indexrelname='lightning_by_history';"))

    # A production sized lightning_hand (3.7 million rows) makes the planner look
    # each hand up; the fixture is small, so the older body is held to that plan.
    q('ALTER DATABASE postgres SET enable_hashjoin=off; ALTER DATABASE postgres SET enable_mergejoin=off;')
    rows, took, lookups = window()
    check(rows == '0' and lookups >= 20000, f'RED before: one lookup by random uuid per hand ({lookups}, {took:.2f} s)')
    q('ALTER DATABASE postgres RESET enable_hashjoin; ALTER DATABASE postgres RESET enable_mergejoin;')

    sql = BY_TIME.read_text()
    pre = re.search(r"IS DISTINCT FROM '([0-9a-f]{32})' THEN\s+RAISE EXCEPTION 'DOUBLE_DEAL_PREIMAGE", sql).group(1)
    check(q(md5) == pre, 'the second preimage is the first migration, installed')
    q(sql)
    proof = re.search(r'^-- @live-proof: (.*)$', sql, re.M).group(1)
    check(q(proof + ';') == 't', 'the live proof of 20261223031647 is true after install')
    check(q(sql, ok=False).returncode != 0, 'a replay of 20261223031647 fails closed')
    rows, took, lookups = window()
    check(rows == '0' and lookups == 0, f'GREEN after: no lookup by random uuid over 20,000 hands ({took:.2f} s)')

    scalar_src = SCALAR_MAX.read_text()
    dd_start = scalar_src.index('CREATE OR REPLACE FUNCTION public.fn_detect_double_dealing(')
    dd_end = scalar_src.index('$function$;', dd_start) + len('$function$;')
    q(scalar_src[dd_start:dd_end])
    rows, took, lookups = window()
    check(rows == '0' and lookups == 0, f'GREEN after scalar max(released_at): no random uuid lookup over 20,000 hands ({took:.2f} s)')
    answers(classic_before)
    late = [lightning(1, 1, 0, 60, [(A, 'none', None)]), lightning(2, 2, 5, 50, [(B, 'none', None)]),
            "UPDATE lightning_hand SET formed_at=now()-interval '238 min';"]
    check(found(late) == [], 'a hand formed hours before its history row is still read as Lightning')
    past = late[:2] + ["UPDATE lightning_hand SET formed_at=now()-interval '242 min' WHERE hand_id='" + u(4, 1) + "';"]
    check([r[:3] for r in found(past)] == [(HOST, '1', '2')], 'past the margin it is reported, never hidden')
    print(f'PASS  every double deal detector assertion held ({len(passed)})')
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    shutil.rmtree(w, ignore_errors=True)
