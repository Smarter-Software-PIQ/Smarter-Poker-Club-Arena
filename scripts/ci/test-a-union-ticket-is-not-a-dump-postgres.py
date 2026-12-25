#!/usr/bin/env python3
"""A TICKET THE UNION PAID FOR IS NOT A CHIP DUMP (20261223003952), proved on a disposable PostgreSQL.

Installs fn_union_transfer_counts_as_dump exactly as production held it on 2026-12-22, shows the false
alarm, runs the candidate migration itself, and proves that only a ticket paid from the union promo
wallet is left out. No production connection is made.
"""
import os, pathlib, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
CANDIDATE = ROOT / 'supabase/migrations/20261223003952_a_ticket_the_union_paid_for_is_not_a_chip_dump.sql'
LIVE = ROOT / 'scripts/ci/fixtures/union-ticket/fn_union_transfer_counts_as_dump.sql'
if os.environ.get('PG_BIN'):
    PG = P(os.environ['PG_BIN'])
else:
    homes = [P('/usr/lib/postgresql/17/bin'), P('/opt/homebrew/opt/postgresql@17/bin'),
             *sorted(P('/usr/lib/postgresql').glob('*/bin'), reverse=True)]
    PG = next((p for p in homes if (p / 'initdb').is_file()), None)
    if PG is None:
        raise SystemExit('PostgreSQL server binaries unavailable; provide PG_BIN')
w = P(tempfile.mkdtemp(prefix='ut-', dir='/tmp'))
env = {'PATH': f'{PG}:/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = 0


def psql(*args, text=None):
    return subprocess.run([str(PG / 'psql'), '-h', str(w), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-t', '-A',
                           '-v', 'ON_ERROR_STOP=1', *args], input=text, capture_output=True, text=True, env=env)


def dump(name, kind, funding, want, agent=False):
    global passed
    meta = f'{{"funding_source":"{funding}"}}' if funding else '{}'
    r = psql('-f', '-', text=f"""BEGIN;
      {"INSERT INTO agents VALUES ('00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000001');" if agent else ''}
      INSERT INTO chip_transactions VALUES ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000011',
        '00000000-0000-4000-8000-000000000012', 35, '{kind}', '{meta}');
      SELECT fn_union_transfer_counts_as_dump(ct) FROM chip_transactions ct; ROLLBACK;""")
    assert r.returncode == 0, r.stderr
    assert r.stdout.strip() == want, f'{name}: got {r.stdout.strip()!r}, wanted {want!r}'
    passed += 1
    print(f'ok - {name}')


try:
    subprocess.run([str(PG / 'initdb'), '-D', str(w / 'd'), '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'],
                   check=True, capture_output=True, env=env)
    subprocess.run([str(PG / 'pg_ctl'), '-D', str(w / 'd'), '-o', f"-k {w} -c listen_addresses=''", '-l', str(w / 'log'), '-w', 'start'],
                   check=True, capture_output=True, env=env)
    r = psql('-f', '-', text="""
      CREATE TABLE chip_transactions (club_id uuid, from_user_id uuid, to_user_id uuid, amount numeric, transaction_type text, metadata jsonb);
      CREATE TABLE agents (user_id uuid, club_id uuid);
      CREATE TABLE club_members (user_id uuid, club_id uuid, agent_id uuid);""" + LIVE.read_text() + ';')
    assert r.returncode == 0, r.stderr
    dump('before: a union promo ticket was a dump', 'tournament_ticket_issue', 'union_promo_wallet', 't')
    r = psql('-f', str(CANDIDATE))
    assert r.returncode == 0, r.stderr
    proof = psql('-c', 'SELECT ' + CANDIDATE.read_text().split('\n')[0].removeprefix('-- @live-proof: '))
    assert proof.stdout.strip() == 't', proof.stderr
    assert psql('-f', str(CANDIDATE)).returncode != 0, 'a replay must fail closed'
    dump('a union promo ticket is not a dump', 'tournament_ticket_issue', 'union_promo_wallet', 'f')
    dump("a ticket from a player's wallet still is", 'tournament_ticket_issue', 'player_wallet', 't')
    dump('a ticket with no funding source still is', 'tournament_ticket_issue', None, 't')
    dump('another transfer naming the promo wallet still is', 'player_transfer', 'union_promo_wallet', 't')
    dump("an agent's send is still the agent route", 'player_transfer', None, 'f', agent=True)
    print(f'union ticket: {passed} named checks passed')
finally:
    subprocess.run([str(PG / 'pg_ctl'), '-D', str(w / 'd'), '-m', 'immediate', 'stop'], capture_output=True, env=env)
    shutil.rmtree(w, ignore_errors=True)
