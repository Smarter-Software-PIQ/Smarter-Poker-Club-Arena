#!/usr/bin/env python3
"""Two add-on batches of one event sell at the same time, and a finished event's books stay closed (2026-12-31).

Runs the batch, its two helpers, the purchase line and the guard on wallet credit keys as the newest migration writes each
(first 20261231203646) on a throwaway PostgreSQL with stub tables. The purchase stub takes the real line and writes a real guarded
row, so it holds the event exactly as a purchase does. One Horse (h1) takes two seconds.

2027-01-01 (alert 466877): each purchase also goes through the real Club Data writer, because the one shared row the batch did
not collect, a club's total for the event, made two batches that met two clubs in opposite order deadlock all break long.
"""
from pathlib import Path
import argparse, os, re, shutil, subprocess, sys, tempfile, threading, time
R = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(R / 'scripts/ci'))
from newest_function_text import newest_all
REAL = newest_all(['fn_ca_addon_pass_is_open', 'fn_ca_addon_pass_collect', 'fn_ca_share_tournament_lane_for_rebuy', 'fn_terminal_credit_key_is_immutable', 'fn_process_tournament_horse_addons_batch', 'fn_ca_club_data_fact_put_pre_pacific'])
SEED = r"""
CREATE TABLE tournaments(id uuid PRIMARY KEY, club_id uuid, status text, prize_pool numeric, bounty_pool numeric, prize_pool_finalized boolean, writes integer DEFAULT 0);
CREATE FUNCTION count_write() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN NEW.writes := OLD.writes + 1; RETURN NEW; END';
CREATE TRIGGER t BEFORE UPDATE OF prize_pool ON tournaments FOR EACH ROW EXECUTE FUNCTION count_write();
CREATE TABLE profiles(id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE tournament_players(tournament_id uuid, user_id uuid, club_id uuid, status text, chips int, add_on boolean);
CREATE TABLE tables(id uuid, tournament_id uuid); CREATE TABLE table_seats(table_id uuid, club_id uuid, user_id uuid, left_at timestamptz);
CREATE TABLE wallet_credit_idempotency(key text PRIMARY KEY, who uuid);
CREATE TABLE escrow(gross numeric, bounty numeric); INSERT INTO escrow VALUES (0, 0);
CREATE TABLE ca_club_tournament_daily(club_id uuid, tournament_id uuid, stat_date date, winnings numeric, updated_at timestamptz, UNIQUE(club_id, tournament_id, stat_date));
CREATE TABLE ca_club_data_fact(club_id uuid, stat_date date, kind text, game_id uuid, user_id uuid, fee numeric, buyins numeric, cashouts numeric, winnings numeric, last_at timestamptz, UNIQUE(club_id, stat_date, game_id, user_id));
CREATE TABLE ca_club_data_fact_ct(club_id uuid, stat_date date, kind text, game_id uuid, user_id uuid, fee numeric, buyins numeric, cashouts numeric, winnings numeric, last_at timestamptz, src smallint NOT NULL DEFAULT 0, UNIQUE(club_id, stat_date, game_id, user_id, src));
CREATE TABLE ca_club_data_game_ct(club_id uuid, stat_date date, kind text, game_id uuid, fee numeric, buyins numeric, cashouts numeric, winnings numeric, last_at timestamptz, src smallint NOT NULL DEFAULT 0, writes int NOT NULL DEFAULT 1, UNIQUE(club_id, stat_date, game_id, src));
CREATE FUNCTION count_club_write() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN NEW.writes := OLD.writes + 1; RETURN NEW; END';
CREATE TRIGGER t BEFORE UPDATE ON ca_club_data_game_ct FOR EACH ROW EXECUTE FUNCTION count_club_write();
CREATE FUNCTION fn_ca_chicago_day(t timestamptz) RETURNS date LANGUAGE sql STABLE AS $$ SELECT (t AT TIME ZONE 'America/Chicago')::date $$;
CREATE FUNCTION fn_ca_club_data_ct_live_from() RETURNS timestamptz LANGUAGE sql AS $$ SELECT '2026-10-22'::timestamptz $$;
CREATE TABLE wakes(n int); INSERT INTO wakes VALUES (0);
CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE FUNCTION fn_seat_club_for_user(uuid,uuid,uuid) RETURNS uuid LANGUAGE sql AS 'SELECT $3';
CREATE FUNCTION fn_ca_tournament_id_from_credit_key(k text) RETURNS uuid LANGUAGE sql AS $$ SELECT split_part(k, ':', 1)::uuid $$;
CREATE FUNCTION fn_ca_has_committed_tournament_receipt(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
CREATE FUNCTION fn_ca_escrow_apply(t uuid, c text, p_gross_in numeric, p_bounty_in numeric) RETURNS void LANGUAGE sql AS 'UPDATE escrow SET gross = gross + p_gross_in, bounty = bounty + p_bounty_in';
CREATE FUNCTION fn_emit_tournament_manager_wake(uuid, text) RETURNS bigint LANGUAGE sql AS 'UPDATE wakes SET n = n + 1 RETURNING n::bigint';
CREATE FUNCTION process_tournament_rebuy(t uuid, h uuid, k text, a numeric, b numeric, l integer, x text) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM fn_ca_share_tournament_lane_for_rebuy(t, h);
  INSERT INTO wallet_credit_idempotency VALUES (t || ':' || h, h);
  PERFORM fn_ca_club_data_fact_put_pre_pacific((SELECT p.club_id FROM tournament_players p WHERE p.user_id = h), CURRENT_DATE, 'TOURNAMENT', t, h, 2, 35, 0, -35, now());
  IF h = md5('h1')::uuid THEN PERFORM pg_sleep(2); END IF;
  IF h IN (SELECT md5('x'||g)::uuid FROM generate_series(1,4) g) THEN PERFORM pg_sleep(.4); END IF;
  IF h = md5('h3')::uuid THEN RAISE EXCEPTION 'Insufficient club chips'; END IF;
  IF fn_ca_addon_pass_collect(t, 'prize', 30) THEN
    PERFORM fn_ca_addon_pass_collect(t, 'bounty', 5), fn_ca_addon_pass_collect(t, 'escrow_gross', 35), fn_ca_addon_pass_collect(t, 'escrow_bounty', 5),
      fn_ca_addon_pass_collect(t, 'purchases', 1), fn_ca_addon_pass_collect(t, 'day:2026-12-31:' || md5('c')::uuid, 7);
  ELSE UPDATE tournaments SET prize_pool = prize_pool + 30, bounty_pool = bounty_pool + 5 WHERE id = t; PERFORM fn_ca_escrow_apply(t, 'addon', 35, 5);
  END IF;
  RETURN '{"success":true}'; END $$;
"""
DATA = r"""
CREATE TRIGGER g BEFORE INSERT OR UPDATE OR DELETE ON wallet_credit_idempotency FOR EACH ROW EXECUTE FUNCTION fn_terminal_credit_key_is_immutable();
INSERT INTO tournaments VALUES (md5('t')::uuid, md5('c')::uuid, 'RUNNING', 1000, 100, false);
INSERT INTO profiles SELECT md5('h'||g)::uuid, true FROM generate_series(1,20) g;
INSERT INTO tables SELECT md5('tb'||g)::uuid, md5('t')::uuid FROM generate_series(0,4) g;
INSERT INTO table_seats SELECT md5('tb'||(g-1)/4)::uuid, md5('c')::uuid, md5('h'||g)::uuid, NULL FROM generate_series(1,20) g;
INSERT INTO tournament_players SELECT md5('t')::uuid, md5('h'||g)::uuid, md5('c')::uuid, 'playing', 100, false FROM generate_series(1,20) g;
-- Two clubs, four tables: batch x1,x2 meets club 1 then club 2, batch x3,x4 meets club 2 then club 1.
INSERT INTO profiles SELECT md5('x'||g)::uuid, true FROM generate_series(1,4) g;
INSERT INTO tables SELECT ('00000000-0000-4000-8000-00000000000'||g)::uuid, md5('t')::uuid FROM generate_series(1,4) g;
INSERT INTO table_seats SELECT ('00000000-0000-4000-8000-00000000000'||g)::uuid, md5('club'||c)::uuid, md5('x'||g)::uuid, NULL FROM (VALUES (1,1),(2,2),(3,2),(4,1)) v(g,c);
INSERT INTO tournament_players SELECT md5('t')::uuid, md5('x'||g)::uuid, md5('club'||c)::uuid, 'playing', 100, false FROM (VALUES (1,1),(2,2),(3,2),(4,1)) v(g,c);
"""
# The other guards an add-on's money rows run: each must hold the event lightly inside a batch, or two batches cannot both end.
for guard in ('fn_terminal_tournament_evidence_is_immutable', 'fn_terminal_wallet_transaction_is_immutable', 'fn_satellite_transfer_ledger_is_immutable'):
    text = newest_all([guard]); shared = len(re.findall(r'FOR SHARE;', text))
    if not shared or shared != len(re.findall(r'FOR KEY SHARE;', text)) or shared != len(re.findall(r'IF public\.fn_ca_addon_pass_is_open\(', text)): sys.exit(f'FAIL  {guard} holds the event for share inside a batch')
# The check that no add-on mints chips must read what was bought and what is on the felt at one moment, or another batch that
# commits between the two reads makes it refuse a Horse who paid (seen with four batches at once, 2026-12-31).
if not re.search(r'SELECT public\.fn_ca_tournament_chip_supply\(p_tournament_id\), public\.fn_ca_tournament_felt_total\(p_tournament_id\) INTO v_supply, v_felt;', newest_all(['fn_ca_assert_tournament_chip_grant'])):
    sys.exit('FAIL  the mint check reads the chips bought and the chips on the felt at two moments')
p = argparse.ArgumentParser(); p.add_argument('--pg-bin', default='/usr/lib/postgresql/17/bin'); p.add_argument('--port', default='55496'); p.add_argument('--mutate', help='a=>b in the real functions: the proof must then fail')
o = p.parse_args(); d = tempfile.mkdtemp(prefix='addon-side-'); env = {**os.environ, 'PGHOST': d, 'PGPORT': o.port, 'PGUSER': 'proof', 'PGDATABASE': 'postgres'}
if o.mutate: a, b = o.mutate.split('=>'); assert a in REAL; REAL = REAL.replace(a, b)
def pg(n, *x, **k): return subprocess.run([f'{o.pg_bin}/{n}', *x], env=env, text=True, capture_output=True, **k)
def sql(s): r = pg('psql', '-XqAt', '-v', 'VERBOSITY=verbose', input="SET statement_timeout='8s';" + s); return r.stdout.strip(), r.stderr
def named(h): return h if str(h)[0] == 'x' else f'h{h}'
def batch(*hs): return sql(f"SELECT r->>'taken', jsonb_array_length(r->'results') FROM fn_process_tournament_horse_addons_batch(md5('t')::uuid, ARRAY[{','.join(f'''md5('{named(h)}')::uuid''' for h in hs)}], 1) r;")
def one(h): return sql(f"SELECT process_tournament_rebuy(md5('t')::uuid, md5('h{h}')::uuid, 'addon', NULL, NULL, 1, NULL)->>'success';")
CLUBS = """SELECT coalesce(string_agg(g.fee||'/'||g.buyins||'/'||g.winnings||'='||f.fee||'/'||f.buyins||'/'||f.winnings||' in '||g.writes, ' ' ORDER BY g.club_id), 'none')
  FROM ca_club_data_game_ct g JOIN (SELECT club_id, sum(fee) fee, sum(buyins) buyins, sum(winnings) winnings FROM ca_club_data_fact_ct GROUP BY 1) f USING (club_id)"""
def books(): return sql("SELECT prize_pool, bounty_pool, writes, (SELECT gross||'/'||bounty FROM escrow), (SELECT coalesce(sum(winnings),0) FROM ca_club_tournament_daily), (SELECT n FROM wakes), (SELECT count(*) FROM wallet_credit_idempotency) FROM tournaments;")[0]
out = {}
def go(name, f, *a):
    def run(): r = f(*a); out[name] = (*r, time.time())
    t = threading.Thread(target=run); t.start(); return t
def need(ok, why):
    if not ok: sys.exit(f'FAIL  {why}\n{out}\n{books()}')
try:
    r = pg('initdb', '-D', d + '/d', '-U', 'proof', '-A', 'trust')
    if r.returncode == 0: r = subprocess.run([f'{o.pg_bin}/pg_ctl', '-D', d + '/d', '-w', '-l', d + '/log', '-o', f"-k {d} -p {o.port} -c listen_addresses=''", 'start'], stdout=subprocess.DEVNULL)
    if r.returncode: sys.exit('COULD NOT TELL: PostgreSQL did not start')
    r = pg('psql', '-XqAtv', 'ON_ERROR_STOP=1', input=SEED + REAL + DATA)
    if r.returncode: sys.exit(f'COULD NOT TELL: {r.stderr[-600:]}')
    # A slow batch is open. A second batch at other tables starts and finishes while it is; a batch that also names one of
    # the slow batch's Horses' table-mates leaves only them out; a single purchase takes the line alone, so it waits.
    a = go('slow', batch, 1, 2, 3); time.sleep(.5); b = go('fast', batch, 5, 6); c = go('mixed', batch, 4, 9); time.sleep(.3); s = go('single', one, 13)
    for t in (a, b, c, s): t.join()
    need(out['slow'][0] == '2|3' and out['fast'][0] == '2|2', 'the two batches did not both sell')
    need(out['fast'][2] < out['slow'][2] - .5, 'the second batch waited for the first')
    need(out['mixed'][0] in ('1|1', '2|2'), 'a batch that shares a table with an open one did not answer for the rest')
    need(out['single'][0] == 'true' and out['single'][2] >= out['slow'][2] - .1, 'a single purchase did not wait for the open batch')
    n = 5 + int(out['mixed'][0][0]); need(books() == f'{1000+30*n}|{100+5*n}|4|{35*n}/{5*n}|{7*(n-1)}|3|{n}', f'{n} purchases, but the shared rows do not add up to them once each batch')
    club = sql(CLUBS)[0]; need(club == f'{2*n}/{35*n}/{-35*n}={2*n}/{35*n}/{-35*n} in 4', f"the club's total is not its players' added up, written once a batch and once for the single purchase: {club}")
    # Two batches meet the same two clubs in opposite order (alert 466877). Neither waits for the other and nobody is refused.
    was = time.time(); x = go('there', batch, 'x1', 'x2'); y = go('back', batch, 'x3', 'x4'); x.join(); y.join(); took = time.time() - was
    need(out['there'][0] == '2|2' and out['back'][0] == '2|2' and took < 1.6, f'two batches that cross two clubs got in each other\'s way ({took:.2f}s)')
    dead = sql("SELECT pg_stat_clear_snapshot(); SELECT deadlocks FROM pg_stat_database WHERE datname = current_database();")[0].split()[-1]; need(dead == '0', f'{dead} deadlocks')
    need(sql("SELECT count(*), sum(buyins), sum(writes) FROM ca_club_data_game_ct WHERE club_id IN (md5('club1')::uuid, md5('club2')::uuid);")[0] == '2|140|4', "the crossed clubs' totals are wrong")
    # The event finishes, or its pool closes, while a batch is open: all of the batch is undone.
    for how in ("status = 'COMPLETED'", 'prize_pool_finalized = true'):
        sql("ALTER TABLE wallet_credit_idempotency DISABLE TRIGGER g; DELETE FROM wallet_credit_idempotency WHERE who = md5('h1')::uuid; ALTER TABLE wallet_credit_idempotency ENABLE TRIGGER g;")
        was = books(); a = go('slow', batch, 1, 17); time.sleep(.7); sql(f'UPDATE tournaments SET {how};'); a.join()
        need('55000' in out['slow'][1] and books() == was, f'a batch outlived its event ({how})')
        if 'status' in how: need('55000' in one(18)[1] and books() == was, 'a finished event took a money row')
        sql("UPDATE tournaments SET status = 'RUNNING', prize_pool_finalized = false;")
    # A hand holds the event: the batch gives way before the deadlock check, whole, and sells when asked again.
    h = subprocess.Popen([f'{o.pg_bin}/psql', '-XqAt'], env=env, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    h.stdin.write("BEGIN; SELECT 'holding' FROM tournaments FOR SHARE;\n"); h.stdin.flush(); h.stdout.readline()
    was = books(); t = time.time(); r = batch(18, 19); took = time.time() - t; h.communicate('ROLLBACK;')
    need('55P03' in r[1] and took < 1 and books() == was, f'the batch did not give way whole within a second ({took:.2f}s {r})')
    need(batch(18, 19)[0] == '2|2', 'the batch did not sell when asked again')
    print('PASS  two batches sell side by side even across the same clubs in opposite order, each shared row is written once a batch, and a finished event takes nothing')
finally:
    pg('pg_ctl', '-D', d + '/d', '-m', 'immediate', 'stop'); shutil.rmtree(d, ignore_errors=True)
