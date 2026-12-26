#!/usr/bin/env python3
"""An add-on asked for in time is served, and one asked for late is not (2026-12-25, real PostgreSQL).

Runs the migration *_an_add_on_asked_for_in_time_is_served.sql over the installed fn_close_tournament_addon_period and a
purchase that takes the event's line and its row as production does, 0.5 s each. The break ends while five are waiting.
Before: the last ones are refused for the length of the line. After: all five are served, the pool closes behind them,
and a request that arrives after the end is still refused.
"""
import importlib.util, subprocess, tempfile
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('foundation', ROOT / 'scripts/ci/test-multi-day-stage-foundation.py')
base = importlib.util.module_from_spec(spec); spec.loader.exec_module(base)
MIG = next((ROOT / 'supabase/migrations').glob('*_an_add_on_asked_for_in_time_is_served.sql')).read_text()
CLOSE = '20261025030526_entry_close_takes_the_tournament_lane_before_its_row.sql'
FIX = ROOT / 'scripts/ci/fixtures/entry-close-lane'
T = '00000000-0000-4000-8000-0000000000a1'
SEED = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE tournaments(id uuid PRIMARY KEY, status text, add_on_available boolean, addon_period_triggered boolean,
 prize_pool_finalized boolean, addon_period_started_at timestamptz, addon_period_ends_at timestamptz);
CREATE TABLE profiles(id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE tournament_players(tournament_id uuid, user_id uuid, status text, chips integer, add_on boolean);
CREATE TABLE bought(id uuid PRIMARY KEY, at timestamptz DEFAULT clock_timestamp()); CREATE TABLE closed(at timestamptz);
CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE FUNCTION fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql AS 'SELECT false';
CREATE FUNCTION fn_ca_lock_settlement_lane_for_tournament(t uuid, b uuid DEFAULT NULL) RETURNS void LANGUAGE sql AS
 $$SELECT pg_advisory_xact_lock(hashtextextended('ca:tournament-terminal-settlement:v1:'||t::text,0))$$;
CREATE FUNCTION fn_finalize_tournament_entry_pool_locked(t uuid, s text, m text) RETURNS jsonb LANGUAGE plpgsql AS $$
 BEGIN UPDATE tournaments SET prize_pool_finalized=true WHERE id=t; INSERT INTO closed VALUES (clock_timestamp()); RETURN '{"ok":true}'; END $$;
CREATE FUNCTION public.process_tournament_rebuy(p_tournament_id uuid,p_user_id uuid,p_rebuy_type text,p_cost numeric,p_chips numeric,p_current_level integer,p_client_token text)
 RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_t public.tournaments%ROWTYPE;
BEGIN
 IF p_tournament_id IS NULL THEN RAISE EXCEPTION 'a tournament is required' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ca:tournament-rebuy-lane:v1:'||p_tournament_id::text,0));
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('ca:tournament-terminal-settlement:v1:'||p_tournament_id::text,0));
 SELECT * INTO v_t FROM public.tournaments t WHERE t.id=p_tournament_id FOR NO KEY UPDATE;
 IF COALESCE(v_t.prize_pool_finalized,false)
       OR clock_timestamp()>=v_t.addon_period_ends_at THEN
  RAISE EXCEPTION 'Add-On Period Is Closed';
 END IF;
 PERFORM pg_sleep(0.5); INSERT INTO bought(id) VALUES (p_user_id); RETURN '{"success":true}';
END $$;
"""
def check(ok, what):
    print(('PASS  ' if ok else 'FAIL  ') + what, flush=True)
    if not ok: raise SystemExit(1)
with tempfile.TemporaryDirectory(prefix='in-time-', dir='/tmp') as d:
    c = base.Cluster(d)
    def spawn(q): return subprocess.Popen([str(base.PG / 'psql'), '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', q], env=c.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    def buy(n): return f"SELECT public.process_tournament_rebuy('{T}',md5('p{n}')::uuid,'addon',NULL,NULL,1,NULL)"
    def begin(seconds):
        c.psql(f"TRUNCATE bought, closed, tournaments, tournament_players, profiles; INSERT INTO tournaments VALUES ('{T}','RUNNING',true,true,false,now()-interval '60 s',clock_timestamp()+interval '{seconds} s');"
               f"INSERT INTO profiles SELECT md5('p'||g)::uuid, g>5 FROM generate_series(1,12) g; INSERT INTO tournament_players SELECT '{T}',md5('p'||g)::uuid,'playing',100,false FROM generate_series(1,12) g;")
    def until_end(): c.psql("SELECT pg_sleep(greatest(0,extract(epoch FROM addon_period_ends_at-clock_timestamp())+0.05)) FROM tournaments")
    close = f"SELECT public.fn_close_tournament_addon_period('{T}','proof')"
    def five_in_line():
        begin(1.2); buyers = [spawn(buy(n)) for n in range(1, 6)]
        until_end(); closer = spawn(close)
        codes = [p.wait(timeout=30) for p in buyers]; closer.wait(timeout=30)
        return sum(x == 0 for x in codes), closer.returncode
    try:
        c.start(); c.psql(SEED)
        for name in ('fn_close_tournament_entry_window', 'fn_close_tournament_addon_period'):
            c.psql((FIX / (name + '.sql')).read_text().rstrip().rstrip(';') + f'; REVOKE ALL ON FUNCTION public.{name}(uuid,text) FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.{name}(uuid,text) TO service_role')
        c.psql((ROOT / 'supabase/migrations' / CLOSE).read_text())
        was = "SELECT md5(pg_get_functiondef('public.%s'::regprocedure))"
        check(c.val(was % 'fn_close_tournament_addon_period(uuid,text)') == 'd5e0ba63cb0540f4fbfa5b84563b7ca4', "the close is production's own")
        served, _ = five_in_line()
        check(served < 5, f'before: the line cost {5 - served} of 5 people an add-on they asked for in time')
        c.psql(MIG.replace('4fb1efabc14c8cefd9030ddf044a3e1e', c.val(was % 'process_tournament_rebuy(uuid,uuid,text,numeric,numeric,integer,text)')))
        check(c.val(was % 'fn_close_tournament_addon_period(uuid,text)') == 'c85656de7e6244ba23ccb6261ee40b1b', 'the close installed is the one declared')
        served, closed = five_in_line()
        check(served == 5 and closed == 0, 'after: all five are served')
        check(c.val('SELECT (SELECT at FROM closed) > max(at) FROM bought') == 't', 'and the pool closes behind them')
        c.psql(buy(6), error='Add-On Period Is Closed')
        print('PASS  a finalized pool sells nothing', flush=True)
        begin(1.0)
        got = c.val(f"SELECT fn_ca_order_tournament_horse_addons('{T}', ARRAY[md5('p6')::uuid,md5('p7')::uuid,md5('p1')::uuid])->>'ordered'")
        check(got == '2', 'an order records Horses only; a person\'s own request is theirs')
        until_end()
        c.psql(buy(6)); print('PASS  a Horse recorded in time is served after the end', flush=True)
        c.psql(buy(8), error='Add-On Period Is Closed'); c.psql(buy(1), error='Add-On Period Is Closed')
        print('PASS  nobody who asks after the end is served', flush=True)
        check(c.val(f"SELECT fn_ca_order_tournament_horse_addons('{T}', ARRAY[md5('p8')::uuid])->>'ok'") == 'false', 'no order is taken after the end')
        c.psql("UPDATE tournaments SET addon_period_ends_at=clock_timestamp()-interval '61 s'; UPDATE tournament_addon_orders SET ordered_at=now()-interval '90 s'")
        c.psql(buy(7), error='Add-On Period Is Closed'); print('PASS  an order lapses a minute after the end', flush=True)
        check(c.val("SELECT has_table_privilege('service_role','tournament_addon_orders','INSERT')") == 'f', 'only the door writes orders')
    finally:
        c.stop()
