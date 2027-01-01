#!/usr/bin/env python3
"""Club Data downline scope, proved on production's own reader bodies.

Owner direction 2026-12-24: a super agent, agent or sub agent sees Club Data
figures only for their own account and their downline (club_members.agent_id,
any depth), never an upline, a sibling tree or the whole club. Owner, co-owner
and admin read the whole club. A player reads nothing.

The readers are not re-typed here. A private PostgreSQL cluster (127.0.0.1, a
free port, trust auth, a temporary data directory under $TMPDIR) restores
supabase/bootstrap/pokeriq-20261203.sql, the schema-only snapshot of the
production catalog; any later migration that redefines a body these readers
run is applied over it verbatim, in order, before the proof. Statements that need an extension the runner does
not ship (PostGIS, pg_cron, http, vault, plpgsql_check) fail on their own and
touch no reader: every reader below must exist and execute, or the run fails.

A club tree is then seeded twice - a standalone club (the Pacific basis) and a
union member club (the union invoice basis) - with fees and winnings chosen as
distinct powers of two, so every total names exactly the accounts in it:

    admin M  <- super agent S <- agent A <- sub agent B <- player P
    agent X  <- player Q                    (unrelated tree)
    owner O                                 (club owner)

Each viewer signs in through a non-superuser login exactly as PostgREST does
(SET ROLE authenticated + request.jwt.claims) and calls the browser readers
ca_club_data_screen (plain and filtered), ca_club_data_player_totals and
ca_club_data_player_search. Expected answers are computed here from the seed,
independently of the readers. Nothing here reaches production.

Usage: PG_BIN=/usr/lib/postgresql/17/bin python3 -B scripts/ci/test-club-data-downline-scope-postgres.py
"""
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

ROOT = Path(os.environ.get('CA_ROOT') or Path(__file__).resolve().parents[2])
DUMP = ROOT / 'supabase/bootstrap/pokeriq-20261203.sql'
DUMP_CUTOFF = '20261203210156'  # captureCompletedAt 2026-12-03T21:01:56Z (pokeriq-baseline.json)
PG = Path(os.environ.get('PG_BIN') or next(
    (p for p in ('/usr/lib/postgresql/17/bin', '/opt/homebrew/opt/postgresql@17/bin', '/opt/homebrew/bin')
     if (Path(p) / 'initdb').exists()), '/usr/lib/postgresql/17/bin'))
ENV = {'PATH': f'{PG}:/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C', 'PGTZ': 'UTC'}

READERS = (
    'ca_club_data_screen(uuid,date,date,text,text,text,integer)',
    'ca_club_data_screen_pacific_basis_core(uuid,date,date,text,text,text,integer)',
    'ca_club_data_screen_union_basis(uuid,date,date,text,text,text,integer)',
    'ca_club_data_player_totals(uuid,date,date,text,text,text)',
    'ca_club_data_player_totals_pacific_basis_core(uuid,date,date,text,text,text)',
    'ca_club_data_player_totals_union_basis(uuid,date,date,text,text,text)',
    'ca_club_data_player_search(uuid,text,integer)',
    'ca_club_roster_rows(uuid)',
    'fn_ca_club_data_scope(uuid)',
    'fn_ca_club_data_downline(uuid,uuid)',
)

passed = 0


def require(cond, label, detail=''):
    global passed
    if not cond:
        raise AssertionError('FAIL: ' + label + (('\n' + str(detail)) if detail else ''))
    passed += 1
    print('PASS: ' + label, flush=True)


# ---------------------------------------------------------------------------
# 0. No later migration redefines a reader this proof reads from the dump.
# ---------------------------------------------------------------------------
reader_names = sorted({r.split('(')[0] for r in READERS} | {
    'ca_club_data_screen_pacific_basis', 'ca_club_data_player_totals_pacific_basis',
    'fn_ca_club_data_reads_union_basis', 'fn_ca_club_data_union_basis_from', 'fn_ca_club_data_clubs',
    'fn_ca_club_acct_reconciliation', 'fn_ca_club_acct_member_fee_totals',
    'fn_ca_club_pacific_member_fee_totals', 'fn_can_read_club_member_data', 'fn_club_cashier_scope',
    'fn_club_is_in_downline', 'fn_cashier_member_is_active', 'ca_club_member_fee_totals'})
later = sorted(p for p in (ROOT / 'supabase/migrations').glob('*.sql') if p.name[:14] > DUMP_CUTOFF)
# A later migration that redefines one of these bodies is applied verbatim, in
# order, on top of the snapshot, so the proof reads the source of truth.
LATER = [p for p in later if any(re.search(r'FUNCTION\s+(public\.)?"?' + n + r'"?\s*\(', p.read_text(errors='replace'))
                                 for n in reader_names)]
CREATOR_MASK_MIGRATION = '20261225163307_club_data_downline_masks_non_downline_creator_name.sql'
require(any(p.name == CREATOR_MASK_MIGRATION for p in LATER),
        f'creator-mask migration {CREATOR_MASK_MIGRATION} is discovered and queued over the snapshot',
        [p.name for p in LATER])
print('Later migrations applied over the snapshot: ' + (', '.join(p.name for p in LATER) or 'none'), flush=True)

# ---------------------------------------------------------------------------
# Fixture: one tree, two clubs.
# ---------------------------------------------------------------------------
def uid(name):
    return str(uuid.uuid5(uuid.NAMESPACE_URL, 'club-data-downline-scope/' + name))


PEOPLE = {  # key: (role, upline key, weight)
    'O': ('owner', None, 128),
    'M': ('admin', None, 1),
    'S': ('super_agent', 'M', 2),
    'A': ('agent', 'S', 4),
    'B': ('sub_agent', 'A', 8),
    'P': ('player', 'B', 16),
    'X': ('agent', None, 32),
    'Q': ('player', 'X', 64),
}
U = {k: uid('user-' + k) for k in PEOPLE}
NAME = {k: 'dscope_' + k.lower() for k in PEOPLE}
CLUB_K = uid('club-standalone')
CLUB_U = uid('club-union-member')
UNION = uid('union')
DOWNLINE = {'S': {'S', 'A', 'B', 'P'}, 'A': {'A', 'B', 'P'}, 'B': {'B', 'P'}, 'X': {'X', 'Q'}}
EVERYONE = set(PEOPLE)


def games(club):
    """kind, game key, name, class, status, {user: (fee, winnings)}"""
    w = {k: v[2] for k, v in PEOPLE.items()}
    return [
        ('CASH', 'g1', 'Scope Holdem One', 'HOLDEM', None,
         {k: (w[k], -10 * w[k]) for k in ('O', 'M', 'S', 'A', 'B', 'P')}),
        ('CASH', 'g2', 'Scope Omaha Two', 'OMAHA', None,
         {k: (w[k], 3 * w[k]) for k in ('P', 'X', 'Q')}),
        ('TOURNAMENT', 'm1', 'Scope Finished MTT', 'MTT', 'COMPLETED',
         {k: (w[k], 5 * w[k]) for k in ('S', 'P', 'Q', 'M')}),
        ('TOURNAMENT', 'm2', 'Scope Running MTT', 'MTT', 'RUNNING',
         {k: (w[k], -w[k]) for k in ('B', 'X')}),
    ]


def gid(club, key):
    return uid(f'{club}-{key}')


# Seated chips on g2 (live felt): P and Q.
FELT = {'P': 70, 'Q': 500}


def expected(club, viewers):
    rows = {}
    fee = win = mtt_win = run_win = 0
    for kind, key, name, klass, status, plays in games(club):
        mine = {k: v for k, v in plays.items() if k in viewers}
        felt = sum(v for k, v in FELT.items() if k in viewers) if key == 'g2' else 0
        seated = sum(1 for k in FELT if k in viewers) if key == 'g2' else 0
        if not mine and not felt:
            continue
        f = sum(v[0] for v in mine.values())
        # Seated chips are part of the Pacific result; the union basis reports
        # them as on_felt beside an accounting result that excludes them.
        wv = sum(v[1] for v in mine.values()) + (felt if club == CLUB_K else 0)
        rows[gid(club, key)] = {'players': max(len(mine), seated), 'fee': f, 'winnings': wv, 'klass': klass}
        fee += f
        win += wv
        if status == 'COMPLETED':
            mtt_win += wv
        if status == 'RUNNING':
            run_win += wv
    players = {}
    for kind, key, name, klass, status, plays in games(club):
        for k, (f, wv) in plays.items():
            if k in viewers:
                p = players.setdefault(U[k], {'fee': 0, 'total_winnings': 0, 'mtt_winnings': 0})
                p['fee'] += f
                p['total_winnings'] += wv
                if status == 'COMPLETED':
                    p['mtt_winnings'] += wv
    for k, stack in FELT.items():
        if k in viewers:
            p = players.setdefault(U[k], {'fee': 0, 'total_winnings': 0, 'mtt_winnings': 0})
            # The Pacific player list counts seated chips as the player's result;
            # the union-basis list lists the seated player with no felt amount.
            if club == CLUB_K:
                p['total_winnings'] += stack
    return {'rows': rows, 'fee': fee, 'total_winnings': win, 'mtt_winnings': mtt_win,
            'running_mtt_entries': run_win, 'on_felt': sum(v for k, v in FELT.items() if k in viewers),
            'players': players}


def q(v):
    return "'" + str(v).replace("'", "''") + "'"


def seed_sql():
    s = []
    tables = ('profiles', 'clubs', 'club_members', 'agents', 'unions', 'union_clubs', 'tables', 'tournaments',
              'table_seats', 'ca_club_data_pacific_fact', 'ca_club_acct_fact', 'ca_club_data_pacific_state',
              'ca_club_acct_state')
    s.append('SET session_replication_role = replica;')
    s += [f'ALTER TABLE public.{t} DISABLE TRIGGER USER;' for t in tables]
    s.append("CREATE TEMP TABLE d AS SELECT (now() AT TIME ZONE 'America/Los_Angeles')::date AS today;")
    for k in PEOPLE:
        s.append(f"INSERT INTO public.profiles(id,username,alias) VALUES({q(U[k])},{q(NAME[k])},{q(NAME[k])});")
    s.append(f"INSERT INTO public.unions(id,name,owner_id,slug) VALUES({q(UNION)},'Scope Union',{q(U['O'])},'scope-union');")
    for club, cname in ((CLUB_K, 'Scope Standalone'), (CLUB_U, 'Scope Union Member')):
        s.append(f"INSERT INTO public.clubs(id,name,owner_id) VALUES({q(club)},{q(cname)},{q(U['O'])});")
        for k, (role, up, _) in PEOPLE.items():
            agent = q(U[up]) if up else 'NULL'
            s.append(f"INSERT INTO public.club_members(club_id,user_id,role,status,agent_id) "
                     f"VALUES({q(club)},{q(U[k])},{q(role)},'active',{agent});")
            if role in ('super_agent', 'agent', 'sub_agent'):
                s.append(f"INSERT INTO public.agents(user_id,club_id,role,status,commission_rate,player_rakeback_rate) "
                         f"VALUES({q(U[k])},{q(club)},{q(role)},'active',0,0);")
        for kind, key, name, klass, status, plays in games(club):
            g = gid(club, key)
            if kind == 'CASH':
                variant = 'plo' if klass == 'OMAHA' else 'nlh'
                # An open cash table belongs to a cash game (tables_cash_needs_a_game).
                s.append(f"INSERT INTO public.tables(id,club_id,name,small_blind,big_blind,status,game_variant,created_by,"
                         f"cluster_id,game_type) VALUES({q(g)},{q(club)},{q(name)},1,2,'running',{q(variant)},{q(U['M'])},"
                         f"{q(uid(g + '-cluster'))},'cash');")
            else:
                s.append(f"INSERT INTO public.tournaments(id,name,buy_in_amount,buy_in_fee,start_time,status,club_id,"
                         f"tournament_type,ban_chat,max_players) VALUES({q(g)},{q(name)},10,1,now()-interval '1 day',{q(status)},"
                         f"{q(club)},'MTT',false,100);")
            for k, (fee, win) in plays.items():
                if club == CLUB_K:
                    s.append(f"INSERT INTO public.ca_club_data_pacific_fact(club_id,utc_day,stat_date,kind,game_id,user_id,"
                             f"fee,buyins,cashouts,winnings,last_at,src) SELECT {q(club)},today-1,today-1,{q(kind)},{q(g)},"
                             f"{q(U[k])},{fee},0,0,{win},now()-interval '1 day',1 FROM d;")
                else:
                    s.append(f"INSERT INTO public.ca_club_acct_fact(club_id,acct_day,kind,game_id,user_id,union_id,fee,"
                             f"result,buyins,cashouts,last_at,src) SELECT {q(club)},today-1,{q(kind)},{q(g)},{q(U[k])},"
                             f"{q(UNION)},{fee},{win},0,0,now()-interval '1 day',1 FROM d;")
        for n, (k, stack) in enumerate(FELT.items(), start=1):
            # A live seat carries its game scope and open parent (stamped by triggers in production).
            s.append(f"INSERT INTO public.table_seats(table_id,seat_number,user_id,stack,joined_at,status,club_id,"
                     f"active_game_scope,active_parent_key) VALUES({q(gid(club, 'g2'))},{n},{q(U[k])},{stack},"
                     f"now()-interval '5 minutes','active',{q(club)},{q('cash:' + gid(club, 'g2'))},'open');")
    s.append(f"INSERT INTO public.union_clubs(union_id,club_id,joined_at) VALUES({q(UNION)},{q(CLUB_U)},now()-interval '20 days');")
    s.append("INSERT INTO public.ca_club_acct_state(live_from) VALUES(now()-interval '20 days');")
    s.append("INSERT INTO public.ca_club_data_pacific_state(attached_at,history_through,facts_from,attachment_xid) "
             "SELECT now(),today-10,today-30,txid_current()::text::xid FROM d;")
    s += [f'ALTER TABLE public.{t} ENABLE TRIGGER USER;' for t in tables]
    s.append('RESET session_replication_role;')
    return '\n'.join(s)


cluster = Path(tempfile.mkdtemp(prefix='club-data-downline-scope-', dir=os.environ.get('TMPDIR')))
data = cluster / 'data'
with socket.socket() as sock:
    sock.bind(('127.0.0.1', 0))
    PORT = sock.getsockname()[1]
started = False


def psql_argv(user='postgres'):
    return [str(PG / 'psql'), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', str(PORT),
            '-U', user, '-d', 'postgres']


def run_sql(text, user='postgres', expect_fail=None):
    source = cluster / 'input.sql'
    source.write_text(text)
    p = subprocess.run([*psql_argv(user), '-f', str(source)], capture_output=True, text=True, env=ENV, timeout=600)
    if expect_fail is not None:
        if p.returncode == 0 or expect_fail not in p.stderr:
            raise AssertionError(f'expected failure containing {expect_fail!r}\n{p.stdout[-2000:]}\n{p.stderr[-2000:]}')
        return p.stderr
    if p.returncode:
        raise RuntimeError(p.stdout[-3000:] + p.stderr[-3000:])
    return p.stdout.strip()


def as_viewer(k, call, expect_fail=None):
    claims = json.dumps({'sub': U[k], 'role': 'authenticated'})
    text = (f"SET ROLE authenticated;\nSELECT set_config('request.jwt.claims', {q(claims)}, false) \\g /dev/null\n"
            f"SELECT coalesce(({call})::text, 'null');\n")
    out = run_sql(text, user='scope_viewer', expect_fail=expect_fail)
    return out if expect_fail else json.loads(out.splitlines()[-1])


try:
    subprocess.run([str(PG / 'initdb'), '-D', str(data), '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'],
                   check=True, capture_output=True, env=ENV)
    with (data / 'postgresql.conf').open('a') as f:
        f.write(f"\nlisten_addresses='127.0.0.1'\nport={PORT}\nunix_socket_directories=''\nfsync=off\n"
                "autovacuum=off\ntimezone='UTC'\n")
    subprocess.run([str(PG / 'pg_ctl'), '-D', str(data), '-l', str(cluster / 'server.log'), '-w', 'start'],
                   check=True, capture_output=True, env=ENV)
    started = True
    run_sql(';'.join(f'CREATE ROLE {r} NOLOGIN' for r in (
        'anon', 'authenticated', 'service_role', 'authenticator', 'supabase_auth_admin', 'supabase_storage_admin',
        'dashboard_user', 'pgbouncer', 'supabase_realtime_admin', 'supabase_replication_admin',
        'supabase_read_only_user', 'supabase_privileged_role', 'supabase_etl_admin')) +
        '; CREATE ROLE supabase_admin SUPERUSER NOLOGIN; CREATE ROLE scope_viewer LOGIN NOINHERIT; '
        'GRANT authenticated TO scope_viewer;')
    restore = subprocess.run([str(PG / 'psql'), '-X', '-q', '-h', '127.0.0.1', '-p', str(PORT), '-U', 'postgres',
                              '-d', 'postgres', '-f', str(DUMP)], capture_output=True, text=True,
                             env=ENV, timeout=900)
    errors = [ln for ln in restore.stderr.splitlines() if 'ERROR:' in ln]
    reader_errors = [e for e in errors if re.search(r'club_data|club_acct|club_members|club_roster|cashier|'
                                                    r'fn_ca_club|public\.agents\b|public\.profiles\b', e)]
    require(not reader_errors, 'the production snapshot restores every Club Data object '
            f'({len(errors)} unrelated extension statements skipped)', reader_errors[:20])
    for migration in LATER:
        run_sql(migration.read_text())
        require(True, f'{migration.name} applies over the snapshot')
    missing = [r for r in READERS if run_sql(f"SELECT to_regprocedure('public.{r}') IS NULL") == 't']
    require(not missing, 'every reader under test is the snapshot body', missing)
    require(run_sql("SELECT bool_and(has_function_privilege('authenticated',p,'EXECUTE')) FROM unnest(ARRAY["
                    "'public.ca_club_data_screen(uuid,date,date,text,text,text,integer)',"
                    "'public.ca_club_data_player_totals(uuid,date,date,text,text,text)',"
                    "'public.ca_club_data_player_search(uuid,text,integer)']::regprocedure[]) p") == 't',
            'the three browser readers are executable by a signed-in browser, as in production')
    require(run_sql("SELECT has_function_privilege('authenticated','public.fn_ca_club_data_downline(uuid,uuid)','EXECUTE')") == 'f',
            'a browser cannot call the private downline helper')

    run_sql(seed_sql())
    today = run_sql("SELECT (now() AT TIME ZONE 'America/Los_Angeles')::date")
    start = run_sql(f"SELECT {q(today)}::date - 2")

    # 1. The server's tree: self plus every descendant, never upline or a sibling tree.
    for club in (CLUB_K, CLUB_U):
        for k, want in DOWNLINE.items():
            got = set(run_sql(f"SELECT string_agg(u::text, ',') FROM unnest(public.fn_ca_club_data_downline({q(club)},{q(U[k])})) u").split(','))
            require(got == {U[x] for x in want}, f'downline of {k} is exactly {sorted(want)} ({"union" if club == CLUB_U else "standalone"} club)',
                    sorted(next(n for n, v in U.items() if v == g) for g in got))

    for club, basis in ((CLUB_K, 'pacific_net_money_flow'), (CLUB_U, None)):
        label = 'standalone club' if club == CLUB_K else 'union member club'
        # 2. Scope per viewer.
        for k, want in (('O', 'club'), ('M', 'club'), ('S', 'downline'), ('A', 'downline'), ('B', 'downline'),
                        ('X', 'downline'), ('P', None), ('Q', None)):
            got = as_viewer(k, f"to_jsonb(public.fn_ca_club_data_scope({q(club)}))")
            require(got == want, f'{label}: {k} ({PEOPLE[k][0]}) has scope {want}', got)

        viewers = {'O': EVERYONE, 'M': EVERYONE, **DOWNLINE}
        for k, seen in viewers.items():
            exp = expected(club, seen)
            who = f'{label}: {k} ({PEOPLE[k][0]})'
            # 3. The plain screen: totals and every row, players counted only inside the scope.
            r = as_viewer(k, f"public.ca_club_data_screen({q(club)},{q(start)}::date,{q(today)}::date)")
            if basis:
                require(r.get('accounting_basis') == basis, f'{who}: routed to the Pacific basis', r.get('accounting_basis'))
            else:
                require(r.get('accounting_basis') != 'pacific_net_money_flow', f'{who}: routed to the union basis',
                        r.get('accounting_basis'))
            s = r['summary']
            for field in ('fee', 'total_winnings', 'mtt_winnings', 'running_mtt_entries', 'on_felt'):
                require(float(s[field]) == exp[field], f'{who}: screen {field} = {exp[field]}', s)
            rows = {row['id']: row for row in r['rows']}
            require(set(rows) == set(exp['rows']), f'{who}: screen rows are exactly the games the scope played',
                    (sorted(rows), sorted(exp['rows'])))
            for g, want in exp['rows'].items():
                got = rows[g]
                require((int(got['players']), float(got['fee']), float(got['winnings'])) ==
                        (want['players'], want['fee'], want['winnings']),
                        f'{who}: row {want["klass"]} players/fee/winnings = {want["players"]}/{want["fee"]}/{want["winnings"]}', got)
            require(int(s['games']) == len(exp['rows']), f'{who}: screen game count = {len(exp["rows"])}', s)
            mf = r.get('member_fees')
            if k in DOWNLINE:
                require(mf is not None, f'{who}: agent fee panel present', r)
            # 4. A filtered screen keeps the same user set.
            for game in ('HOLDEM', 'OMAHA', 'MTT'):
                fr = as_viewer(k, f"public.ca_club_data_screen({q(club)},{q(start)}::date,{q(today)}::date,{q(game)})")
                fexp = {g: v for g, v in exp['rows'].items() if v['klass'] == game}
                require(set(x['id'] for x in fr['rows']) == set(fexp), f'{who}: {game} filter rows stay in scope', fr['rows'])
                require(float(fr['summary']['fee']) == sum(v['fee'] for v in fexp.values()),
                        f'{who}: {game} filter fee stays in scope', fr['summary'])
                for x in fr['rows']:
                    require(int(x['players']) == fexp[x['id']]['players'], f'{who}: {game} filter row players stay in scope', x)
            sr = as_viewer(k, f"public.ca_club_data_screen({q(club)},{q(start)}::date,{q(today)}::date,'ALL','ALL','Scope')")
            require(float(sr['summary']['fee']) == exp['fee'] and set(x['id'] for x in sr['rows']) == set(exp['rows']),
                    f'{who}: a search keeps the same scope', sr['summary'])
            # 5. Player totals: exactly the scope's accounts and their figures.
            t = as_viewer(k, f"public.ca_club_data_player_totals({q(club)},{q(start)}::date,{q(today)}::date)")
            got = {p['user_id']: p for p in t['players']}
            require(set(got) == set(exp['players']), f'{who}: player totals list exactly the scope',
                    sorted(next((n for n, v in U.items() if v == g), g) for g in got))
            for pid, want in exp['players'].items():
                require((float(got[pid]['fee']), float(got[pid]['total_winnings']), float(got[pid]['mtt_winnings'])) ==
                        (want['fee'], want['total_winnings'], want['mtt_winnings']),
                        f'{who}: player totals for {next(n for n, v in U.items() if v == pid)}', got[pid])
            # 6. Player search: only accounts inside the scope.
            ps = as_viewer(k, f"public.ca_club_data_player_search({q(club)},'dscope',20)")
            found = {i['user_id'] for i in ps['items']}
            require(found == {U[x] for x in seen}, f'{who}: player search finds exactly the scope',
                    sorted(next((n for n, v in U.items() if v == g), g) for g in found))
            # 6b. Creator masking: upline admin M ('dscope_m') is never exposed to downline agents
            # in screen, player totals, or player search, and never matches creator search;
            # owner O (whole-club scope) still sees 'dscope_m'.
            upline_name = NAME['M']
            ms = as_viewer(k, f"public.ca_club_data_screen({q(club)},{q(start)}::date,{q(today)}::date,'ALL','ALL',{q(upline_name)})")
            mt = as_viewer(k, f"public.ca_club_data_player_totals({q(club)},{q(start)}::date,{q(today)}::date,'ALL','ALL',{q(upline_name)})")
            mp = as_viewer(k, f"public.ca_club_data_player_search({q(club)},{q(upline_name)},20)")
            if k in DOWNLINE:
                require(upline_name not in json.dumps(r), f'{who}: plain screen never leaks {upline_name}', r['rows'])
                require(upline_name not in json.dumps(sr), f'{who}: filtered screen never leaks {upline_name}', sr['rows'])
                require(upline_name not in json.dumps(t), f'{who}: player totals never leaks {upline_name}', t['players'])
                require(upline_name not in json.dumps(ps), f'{who}: player search never leaks {upline_name}', ps['items'])
                require(ms['rows'] == [] and int(ms['summary']['games']) == 0,
                        f'{who}: screen search for upline creator {upline_name} matches nothing', ms)
                require(mt['players'] == [],
                        f'{who}: player totals search for upline creator {upline_name} matches nothing', mt)
                require(mp['items'] == [],
                        f'{who}: player search for upline {upline_name} matches nothing', mp)
            elif k == 'O':
                require(upline_name in json.dumps(r), f'{who}: plain screen still exposes {upline_name} in club scope', r['rows'])
                require(upline_name in json.dumps(sr), f'{who}: filtered screen still exposes {upline_name} in club scope', sr['rows'])
                require(upline_name in json.dumps(t), f'{who}: player totals still exposes {upline_name} in club scope', t['players'])
                require(upline_name in json.dumps(ps), f'{who}: player search still exposes {upline_name} in club scope', ps['items'])
                require({row['id'] for row in ms['rows']} == {gid(club, 'g1'), gid(club, 'g2')},
                        f'{who}: screen search for creator {upline_name} still finds cash tables in club scope', ms['rows'])
                require(len(mt['players']) > 0,
                        f'{who}: player totals search for creator {upline_name} still matches in club scope', mt['players'])
                require(any(i['user_id'] == U['M'] for i in mp['items']),
                        f'{who}: player search for {upline_name} still finds M in club scope', mp['items'])

        # 7. Players get nothing.
        for k in ('P', 'Q'):
            for call in (f"public.ca_club_data_screen({q(club)},{q(start)}::date,{q(today)}::date)",
                         f"public.ca_club_data_player_totals({q(club)},{q(start)}::date,{q(today)}::date)",
                         f"public.ca_club_data_player_search({q(club)},'dscope',20)"):
                as_viewer(k, call, expect_fail='not authorized')
                require(True, f'{label}: player {k} refused {call.split("(")[0]}')
        # 8. Agents cannot read the union's whole answer.
        if club == CLUB_U:
            for k in DOWNLINE:
                as_viewer(k, f"public.ca_club_data_screen({q(UNION)},{q(start)}::date,{q(today)}::date)",
                          expect_fail='not authorized')
                require(True, f'union: agent {k} refused the union screen')
    print(f'CLUB DATA DOWNLINE SCOPE PASSED ({passed} checks)', flush=True)
finally:
    if started:
        subprocess.run([str(PG / 'pg_ctl'), '-D', str(data), '-m', 'immediate', '-w', 'stop'],
                       capture_output=True, env=ENV)
    shutil.rmtree(cluster, ignore_errors=True)
