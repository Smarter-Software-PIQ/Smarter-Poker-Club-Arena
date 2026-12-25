"""Isolated PostgreSQL proof: the operator integrity review queue.

Migration 20261211150730 adds three on-demand detectors for a club's
operators (chip dumping, soft play, multi-accounting), a queue read with an
authority check and an escalation that opens anti_cheat_flags rows. This
installs the migration into an empty throwaway cluster over a minimal stub of
the production tables it reads, seeds patterns and fair games, and proves:

  * chip_dump flags a one-way pair (giver folding to small bets), flags a
    horse pair identically (CLAUDE.md 10.5) and does not flag a fair pair;
  * chip_dump flags a repeated cashier chain player -> agent -> player and
    not a single chain or a plain cashout to one's own agent;
  * soft_play flags a pair who never bet into each other while betting 60% of
    the time against everyone else, and not a pair who bet into each other at
    their usual rate;
  * multi_account flags two accounts on one device who sat in the same hands,
    two accounts on one verified phone who entered the same tournament, and
    not two accounts on one phone where only one played in the club;
  * the queue refuses a stranger, serves the club owner and a union overseer;
  * escalation opens one flag per player once, and refuses a stranger player;
  * detectors and _for forms are not executable by anon or authenticated.

An empty cluster on a Unix socket; no network, no production connection.
"""
import argparse
import json
import os
import pathlib
import shutil
import subprocess
import tempfile
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIGRATION = ROOT / 'supabase' / 'migrations' / '20261211150730_integrity_review_queue_for_operators.sql'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=pathlib.Path, default=ROOT / 'artifacts/integrity-review-queue')
out = parser.parse_args().output.resolve()
out.mkdir(parents=True, exist_ok=True)
pg = pathlib.Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
env['LC_ALL'] = 'C'
as_owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
cluster = pathlib.Path(tempfile.mkdtemp(prefix='integrity-review-queue-'))
sock = cluster / 'socket'
sock.mkdir(mode=0o700)
if as_owner:
    shutil.chown(cluster, 'postgres')
    shutil.chown(sock, 'postgres')
PORT = '55841'
psql = [pg / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', sock, '-p', PORT, '-U', 'postgres', '-d', 'postgres']
results = {'checks': [], 'production_mutations': False}


def U(n):
    return str(uuid.UUID(int=n))


CLUB, OTHER_CLUB, UNION = U(0xC1), U(0xC2), U(0xA1)
OWNER, OVERSEER, STRANGER = U(0xE1), U(0xE2), U(0xE3)
D, R, F1, F2, H1, H2 = U(0x101), U(0x102), U(0x103), U(0x104), U(0x105), U(0x106)
S1, S2, F3, F4 = U(0x201), U(0x202), U(0x203), U(0x204)
OTHERS = [U(0x210 + i) for i in range(4)]
M1, M2, M3, M4, M5, M6 = (U(0x301 + i) for i in range(6))
A1, B1, A3, B3, A4, AGENT = U(0x401), U(0x402), U(0x403), U(0x404), U(0x405), U(0x4AA)
OUTSIDER = U(0x999)
TABLE, TOURNEY = U(0x7001), U(0x7002)
HORSES = {H1, H2}

SCHEMA = f"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT coalesce(nullif(current_setting('test.uid', true), ''),
                        nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
CREATE TABLE profiles(id uuid PRIMARY KEY, is_horse boolean DEFAULT false);
CREATE TABLE clubs(id uuid PRIMARY KEY, owner_id uuid);
CREATE TABLE club_members(club_id uuid, user_id uuid, role text, status text);
CREATE TABLE union_clubs(union_id uuid, club_id uuid);
CREATE TABLE union_overseers(union_id uuid, user_id uuid);
CREATE FUNCTION public.fn_is_platform_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_can_review_integrity(p_club_id uuid) RETURNS boolean LANGUAGE sql STABLE
  AS $$ SELECT EXISTS (SELECT 1 FROM clubs c WHERE c.id = p_club_id AND c.owner_id = auth.uid()) $$;
CREATE FUNCTION public.fn_can_see_horse_flag(p_club_id uuid) RETURNS boolean LANGUAGE sql STABLE
  AS $$ SELECT EXISTS (SELECT 1 FROM clubs c WHERE c.id = p_club_id AND c.owner_id = auth.uid()) $$;
CREATE FUNCTION public.fn_is_union_overseer(p_union uuid, p_user uuid) RETURNS boolean LANGUAGE sql STABLE
  AS $$ SELECT EXISTS (SELECT 1 FROM union_overseers o WHERE o.union_id = p_union AND o.user_id = p_user) $$;
CREATE TABLE tables(id uuid PRIMARY KEY, club_id uuid);
CREATE TABLE hand_history(id uuid PRIMARY KEY, table_id uuid, created_at timestamptz, big_blind numeric,
  players jsonb, actions jsonb, showdown jsonb);
CREATE TABLE ca_hand_transfers(hand_id uuid, winner_id uuid, loser_id uuid, amount numeric,
  played_at timestamptz, club_id uuid, table_id uuid, PRIMARY KEY (hand_id, winner_id, loser_id));
CREATE TABLE chip_ledger(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), from_type text, from_entity_id uuid,
  to_type text, to_entity_id uuid, amount numeric, category text, club_id uuid, status text DEFAULT 'posted',
  created_at timestamptz);
CREATE TABLE tournaments(id uuid PRIMARY KEY, club_id uuid, start_time timestamptz);
CREATE TABLE tournament_registrations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid,
  user_id uuid, registered_at timestamptz);
CREATE TABLE anti_cheat_device_sightings(user_id uuid, device_id text, ip text);
CREATE TABLE user_devices(user_id uuid, device_id text);
CREATE TABLE ca_signup_promo_verified_phones(user_id uuid PRIMARY KEY, phone_hash text);
CREATE TABLE ca_signup_promo_identity_claims(identity_kind text, identity_hash text, user_id uuid,
  PRIMARY KEY (identity_kind, identity_hash));
CREATE TABLE ca_referral_reward_identity_claims(identity_kind text, identity_hash text, user_id uuid,
  PRIMARY KEY (identity_kind, identity_hash));
CREATE TABLE anti_cheat_exemptions(player_id uuid, flag_type text, reason text);
CREATE TABLE anti_cheat_flags(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id uuid REFERENCES profiles(id), club_id uuid, table_id uuid,
  flag_type text CHECK (flag_type IN ('ip_conflict','multi_account','downline_limit','gps_proximity','emulator',
    'bot_timing','bot_pattern','bot_speed','collusion','rate_limit','manual')),
  reason text, severity text CHECK (severity IN ('low','medium','high','critical')),
  status text CHECK (status IN ('open','reviewed','dismissed','actioned')),
  reviewed_by uuid, reviewed_at timestamptz, review_notes text, flagged_at timestamptz, created_at timestamptz);
INSERT INTO clubs VALUES ('{CLUB}', '{OWNER}'), ('{OTHER_CLUB}', '{STRANGER}');
INSERT INTO union_clubs VALUES ('{UNION}', '{CLUB}');
INSERT INTO union_overseers VALUES ('{UNION}', '{OVERSEER}');
INSERT INTO tables VALUES ('{TABLE}', '{CLUB}');
INSERT INTO tournaments VALUES ('{TOURNEY}', '{CLUB}', now() - interval '1 day');
"""

sql_rows = []
hand_seq = [0]


def j(v):
    return json.dumps(v).replace("'", "''")


def hand(players, actions, transfers=(), showdown=None, bb=1):
    """One hand; players are uuids, actions are (uid, stage, action, extra) tuples."""
    hand_seq[0] += 1
    hid = U(0x10_0000 + hand_seq[0])
    at = f"now() - interval '{hand_seq[0]} minutes'"
    acts = []
    for uid, stage, act, *extra in actions:
        a = {'userId': uid, 'stage': stage, 'action': act, 'amount': 0}
        if extra:
            a['publicNode'] = extra[0]
        acts.append(a)
    sql_rows.append(
        f"INSERT INTO hand_history VALUES ('{hid}','{TABLE}',{at},{bb},'{j([{'userId': p} for p in players])}',"
        f"'{j(acts)}','{j(showdown or [])}');")
    for winner, loser, amount in transfers:
        sql_rows.append(f"INSERT INTO ca_hand_transfers VALUES ('{hid}','{winner}','{loser}',{amount},{at},"
                        f"'{CLUB}','{TABLE}');")


def hu_hand(a, b, a_bets, b_bets):
    acts = [(a, 'preflop', 'call'), (b, 'preflop', 'check'),
            (a, 'flop', 'bet' if a_bets else 'check'), (b, 'flop', 'raise' if b_bets else 'check')]
    hand([a, b], acts)


def seed():
    everyone = [OWNER, OVERSEER, STRANGER, D, R, F1, F2, H1, H2, S1, S2, F3, F4, *OTHERS,
                M1, M2, M3, M4, M5, M6, A1, B1, A3, B3, A4, AGENT, OUTSIDER]
    for p in everyone:
        sql_rows.append(f"INSERT INTO profiles VALUES ('{p}', {'true' if p in HORSES else 'false'});")
    small_bet = {'pot': 6, 'toCall': 1}
    # Chip dump: D gives R 10 big blinds in each of 20 hands, folding to a small bet.
    for _ in range(20):
        hand([D, R], [(D, 'preflop', 'raise'), (R, 'flop', 'bet'), (D, 'flop', 'fold', small_bet)],
             transfers=[(R, D, 10)])
    # The same pattern between two horses must be flagged identically.
    for _ in range(20):
        hand([H1, H2], [(H1, 'preflop', 'raise'), (H2, 'flop', 'bet'), (H1, 'flop', 'fold', small_bet)],
             transfers=[(H2, H1, 10)])
    # A fair pair: chips go both ways.
    for i in range(20):
        w, l = (F1, F2) if i % 2 else (F2, F1)
        hand([F1, F2], [(l, 'flop', 'call'), (w, 'river', 'bet')], transfers=[(w, l, 10)],
             showdown=[{'user_id': l, 'hand_name': 'Two Pair', 'mucked': False}])
    # Soft play: everyone bets 60% heads-up against the pool, S1/S2 never into each other.
    for player in (S1, S2, F3, F4):
        for i in range(40):
            hu_hand(player, OTHERS[i % 4], a_bets=(i % 5) < 3, b_bets=(i % 5) < 3)
    for _ in range(20):
        hu_hand(S1, S2, a_bets=False, b_bets=False)
    for i in range(20):
        hu_hand(F3, F4, a_bets=(i % 5) < 3, b_bets=(i % 5) < 3)
    # Multi-accounting.
    for _ in range(5):
        hand([M1, M2], [(M1, 'preflop', 'fold')])
    hand([M3], [(M3, 'preflop', 'fold')])
    sql_rows.append(f"INSERT INTO anti_cheat_device_sightings VALUES ('{M1}','dev-1','1.1.1.1'),"
                    f"('{M2}','dev-1','2.2.2.2');")
    ph = 'a' * 64
    ph2 = 'b' * 64
    sql_rows.append(f"INSERT INTO ca_signup_promo_verified_phones VALUES ('{M3}','{ph2}'),('{M4}','{ph2}'),"
                    f"('{M5}','{ph}');")
    sql_rows.append(f"INSERT INTO ca_signup_promo_identity_claims VALUES ('phone','{ph}','{M6}');")
    sql_rows.append(f"INSERT INTO tournament_registrations(tournament_id,user_id,registered_at) VALUES "
                    f"('{TOURNEY}','{M5}',now() - interval '2 days'),('{TOURNEY}','{M6}',now() - interval '2 days');")
    # Cashier: A1 -> AGENT -> B1 twice (flag); A3 -> AGENT -> B3 once (no flag); A4 -> AGENT only (no flag).
    def leg(f_type, f_id, t_type, t_id, amount, minutes):
        sql_rows.append(f"INSERT INTO chip_ledger(from_type,from_entity_id,to_type,to_entity_id,amount,category,"
                        f"club_id,created_at) VALUES ('{f_type}','{f_id}','{t_type}','{t_id}',{amount},'x',"
                        f"'{CLUB}',now() - interval '{minutes} minutes');")
    leg('player_wallet', A1, 'agent_wallet', AGENT, 100, 300)
    leg('agent_wallet', AGENT, 'player_wallet', B1, 99, 290)
    leg('player_wallet', A1, 'agent_wallet', AGENT, 250, 200)
    leg('agent_wallet', AGENT, 'player_wallet', B1, 250, 190)
    leg('player_wallet', A3, 'agent_wallet', AGENT, 777, 100)
    leg('agent_wallet', AGENT, 'player_wallet', B3, 777, 90)
    leg('player_wallet', A4, 'agent_wallet', AGENT, 333, 80)
    sql_rows.append(f"INSERT INTO club_members VALUES ('{CLUB}','{A1}','member','active'),"
                    f"('{CLUB}','{B1}','member','active');")


def command(args, sql=None):
    r = subprocess.run(list(map(str, args)), input=sql, text=True, capture_output=True, env=env, timeout=120)
    if r.returncode:
        raise RuntimeError(r.stderr)
    return r.stdout.strip()


def run(sql):
    return command(psql, sql)


def check(name, passed, detail=None):
    results['checks'].append({'name': name, 'passed': bool(passed), 'detail': detail})
    if not passed:
        raise AssertionError(f'{name}: {json.dumps(detail, default=str)[:2000]}')


def queue_as(uid, kind):
    return json.loads(run(f"SET test.uid = '{uid}'; SET ROLE authenticated; "
                          f"SELECT public.fn_ca_integrity_review_queue('{CLUB}', '{kind}', 7, 5000);"))


def pairs(findings, a, b):
    return sorted((f[a], f[b]) for f in findings)


try:
    if shutil.disk_usage(tempfile.gettempdir()).free < 256 * 1024 ** 2:
        raise RuntimeError('256 MiB disk reserve required')
    command(as_owner + [pg / 'initdb', '-D', cluster / 'data', '-U', 'postgres', '--auth-local=trust',
                        '--auth-host=reject', '--no-locale', '--encoding=UTF8'])
    command(as_owner + [pg / 'pg_ctl', '-D', cluster / 'data', '-l', cluster / 'server.log', '-o',
                        f"-k {sock} -p {PORT} -c listen_addresses='' -c shared_buffers=16MB -c max_connections=10",
                        '-w', 'start'])
    # The pre-merge rehearsal installs on a schema with no rows: the probes
    # must pass there too. Install once on the empty stub inside a
    # transaction that is rolled back, then seed and install for real.
    bare = '\n'.join(l for l in SCHEMA.split('\n') if not l.startswith('INSERT INTO'))
    empty = run(bare + MIGRATION.read_text().replace('COMMIT;', "SELECT 'empty-install-ok';\nROLLBACK;"))
    for stmt in ['DROP SCHEMA public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO PUBLIC;',
                 'DROP SCHEMA auth CASCADE; DROP ROLE anon; DROP ROLE authenticated; DROP ROLE service_role;']:
        run(stmt)
    check('installs-on-an-empty-schema', 'empty-install-ok' in empty, empty[-300:])
    run(SCHEMA)
    seed()
    run('\n'.join(sql_rows))
    run(MIGRATION.read_text())
    leftover = run("SELECT count(*) FROM anti_cheat_flags")
    check('the-install-probes-leave-nothing-behind', leftover == '0', leftover)
    run('GRANT USAGE ON SCHEMA auth TO authenticated; GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;')

    # Both read shapes of the hand window return the club's own hands only.
    run(f"""INSERT INTO tables SELECT gen_random_uuid(), '{OTHER_CLUB}' FROM generate_series(1, 5000);
        INSERT INTO hand_history SELECT gen_random_uuid(), (SELECT id FROM tables WHERE club_id = '{OTHER_CLUB}' LIMIT 1),
          now() - make_interval(mins => g), 1, '[]', '[]', '[]' FROM generate_series(1, 3) g;""")
    big = run(f"SELECT count(*) FROM public.fn_ca_integrity_window_hands('{OTHER_CLUB}', now() - interval '7 days', now(), 10000)")
    small = run(f"SELECT count(*) FROM public.fn_ca_integrity_window_hands('{CLUB}', now() - interval '7 days', now(), 10000)")
    capped = run(f"SELECT count(*) FROM public.fn_ca_integrity_window_hands('{CLUB}', now() - interval '7 days', now(), 7)")
    check('window-reads-a-many-table-club', big == '3', big)
    check('window-reads-a-few-table-club', small == str(hand_seq[0]) and capped == '7', [small, hand_seq[0], capped])

    # Authority.
    try:
        queue_as(STRANGER, 'chip_dump')
        check('a-stranger-is-refused', False, 'stranger read the queue')
    except RuntimeError as e:
        check('a-stranger-is-refused', 'not authorized for this club' in str(e), str(e)[:300])
    check('a-union-overseer-may-read', queue_as(OVERSEER, 'soft_play')['kind'] == 'soft_play')
    over = queue_as(OVERSEER, 'chip_dump')['findings']
    check('a-reviewer-not-entitled-to-the-horse-flag-sees-a-uniform-false',
          len(over) == 3 and not any(f['from_is_horse'] or f['to_is_horse'] for f in over), over)

    dump = queue_as(OWNER, 'chip_dump')['findings']
    flagged = {(f['from_player'], f['to_player']): f for f in dump}
    check('chip-dump-flags-the-one-way-pair', (D, R) in flagged, dump)
    dr = flagged[(D, R)]
    check('chip-dump-evidence-names-small-bet-folds',
          dr['hands_together'] == 20 and dr['giver_small_bet_folds'] == 20 and dr['giver_hands_read'] == 20
          and 'folds_to_small_bets' in dr['signals'] and dr['one_way_bb'] == 200, dr)
    check('chip-dump-flags-a-horse-pair-identically',
          (H1, H2) in flagged and flagged[(H1, H2)]['from_is_horse'] is True
          and flagged[(H1, H2)]['score'] == dr['score'], dump)
    check('chip-dump-does-not-flag-a-fair-pair',
          not any({f['from_player'], f['to_player']} == {F1, F2} for f in dump), dump)
    check('chip-dump-flags-a-repeated-cashier-chain',
          (A1, B1) in flagged and flagged[(A1, B1)]['cashier_chains'] == 2
          and flagged[(A1, B1)]['signals'] == ['cashier_chain'], dump)
    check('chip-dump-does-not-flag-one-chain-or-an-own-agent-cashout',
          (A3, B3) not in flagged and not any(A4 in (f['from_player'], f['to_player']) for f in dump), dump)
    check('chip-dump-flags-nothing-else', len(dump) == 3, pairs(dump, 'from_player', 'to_player'))

    soft = queue_as(OWNER, 'soft_play')['findings']
    check('soft-play-flags-the-pair-that-never-bets-into-each-other',
          pairs(soft, 'player_a', 'player_b') == [tuple(sorted((S1, S2)))], soft)
    check('soft-play-evidence', soft[0]['heads_up_pots'] == 20 and soft[0]['aggression_vs_others'] == 0.6
          and soft[0]['z_score'] >= 3, soft[0])

    multi = queue_as(OWNER, 'multi_account')['findings']
    got = {(f['player_a'], f['player_b']): f for f in multi}
    check('multi-account-flags-a-shared-device-at-one-table',
          (M1, M2) in got and got[(M1, M2)]['hands_together'] == 5
          and got[(M1, M2)]['identity_kinds'] == ['device'], multi)
    check('multi-account-flags-a-shared-phone-in-one-tournament',
          (M5, M6) in got and got[(M5, M6)]['tournaments_together'] == 1
          and got[(M5, M6)]['identity_kinds'] == ['phone'], multi)
    check('multi-account-ignores-a-shared-phone-that-never-played-together', (M3, M4) not in got
          and len(multi) == 2, multi)

    # Escalation.
    esc = f"SET test.uid = '{OWNER}'; SET ROLE authenticated; " \
          f"SELECT public.fn_ca_integrity_escalate_pair('{CLUB}', 'chip_dump', '{D}', '{R}', 'high', 'Seen');"
    first = json.loads(run(esc))
    second = json.loads(run(esc))
    rows = int(run(f"SELECT count(*) FROM anti_cheat_flags WHERE club_id = '{CLUB}' AND flag_type = 'collusion' "
                   f"AND status = 'open' AND severity = 'high'"))
    check('escalation-opens-one-flag-per-player-once',
          first == {'ok': True, 'flags_opened': 2} and second == {'ok': True, 'flags_opened': 0} and rows == 2,
          {'first': first, 'second': second, 'rows': rows})
    outsider = json.loads(run(f"SET test.uid = '{OWNER}'; SET ROLE authenticated; "
                              f"SELECT public.fn_ca_integrity_escalate_pair('{CLUB}', 'multi_account', "
                              f"'{D}', '{OUTSIDER}');"))
    check('escalation-refuses-a-player-who-never-played-here',
          outsider.get('reason') == 'player_did_not_play_here' and outsider.get('player_id') == OUTSIDER, outsider)
    try:
        run(f"SET test.uid = '{STRANGER}'; SET ROLE authenticated; "
            f"SELECT public.fn_ca_integrity_escalate_pair('{CLUB}', 'chip_dump', '{D}', '{R}');")
        check('escalation-refuses-a-stranger', False, 'stranger escalated')
    except RuntimeError as e:
        check('escalation-refuses-a-stranger', 'not authorized for this club' in str(e), str(e)[:300])

    # Grants.
    internal = [
        'fn_ca_integrity_window_hands(uuid,timestamptz,timestamptz,integer)',
        'fn_ca_integrity_chip_dump_pairs(uuid,timestamptz,timestamptz,integer,integer)',
        'fn_ca_integrity_soft_play_pairs(uuid,timestamptz,timestamptz,integer,integer)',
        'fn_ca_integrity_shared_identity_pairs(uuid,timestamptz,timestamptz,integer)',
        'fn_ca_integrity_review_queue_for(uuid,text,timestamptz,timestamptz,integer)',
        'fn_ca_integrity_escalate_pair_for(uuid,uuid,text,uuid,uuid,text,text)',
    ]
    leaks = run("SELECT string_agg(f || ':' || r, ',') FROM unnest(ARRAY[" + ','.join(f"'public.{f}'" for f in internal)
                + "]) f, unnest(ARRAY['anon','authenticated']) r WHERE has_function_privilege(r, f, 'EXECUTE')")
    check('detectors-are-service-role-only', leaks == '', leaks)
    anon_public = run("SELECT has_function_privilege('anon', "
                      "'public.fn_ca_integrity_review_queue(uuid,text,integer,integer)', 'EXECUTE')")
    check('anon-cannot-read-the-queue', anon_public == 'f', anon_public)
    # The installed text never reads is_horse to decide anything: only as returned data.
    decides = run("SELECT count(*) FROM pg_proc WHERE proname LIKE 'fn_ca_integrity_%' "
                  "AND prosrc ~* '\\m(where|and|or|having|on)\\M[^,;]*is_horse'")
    check('no-detector-filters-on-is_horse', decides == '0', decides)
    results['passed'] = True
finally:
    (out / 'RESULTS.json').write_text(json.dumps(results, indent=2, default=str))
    try:
        command(as_owner + [pg / 'pg_ctl', '-D', cluster / 'data', '-m', 'immediate', 'stop'])
    except Exception:
        pass
    shutil.rmtree(cluster, ignore_errors=True)

print(json.dumps(results, indent=2, default=str))
