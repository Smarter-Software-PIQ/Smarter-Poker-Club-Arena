#!/usr/bin/env python3
"""Five more checks a purchase asks answer the same in plpgsql as in SQL (2026-12-25, real PostgreSQL)."""
import importlib.util, tempfile
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('foundation', ROOT / 'scripts/ci/test-multi-day-stage-foundation.py')
base = importlib.util.module_from_spec(spec); spec.loader.exec_module(base)
MIG = next((ROOT / 'supabase/migrations').glob('*_the_rest_of_a_purchase_is_planned_once.sql')).read_text()
BEFORE = [('20261022103651', 'fn_ca_club_data_fact_put_pre_pacific'), ('20261001160611', 'fn_ca_felt_counts_table'), ('20260912061157', 'fn_ca_tournament_chip_supply'),
          ('20260911145935', 'fn_ca_tournament_felt_total'), ('20261224141921', 'fn_ca_promo_play_through_state')]
FACT = "fee numeric, buyins numeric, cashouts numeric, winnings numeric, last_at timestamptz"
SEED = f"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE clubs(id uuid PRIMARY KEY, asset text); CREATE TABLE tables(id uuid PRIMARY KEY, tournament_id uuid, club_id uuid);
CREATE TABLE tournaments(id uuid PRIMARY KEY, starting_chips integer, rebuy_chips integer, addon_chips integer);
CREATE TABLE tournament_players(tournament_id uuid, rebuys integer, add_on boolean); CREATE TABLE table_seats(table_id uuid, stack numeric, left_at timestamptz);
CREATE TABLE tournament_felt_supply_acknowledgements(tournament_id uuid, chips numeric);
CREATE TABLE ca_promo_play_through_grants(id uuid PRIMARY KEY, club_id uuid, user_id uuid, amount numeric, remaining numeric, fee_target numeric, cycle_started_at timestamptz, granted_at timestamptz, expires_at timestamptz, closed_at timestamptz);
CREATE FUNCTION fn_ca_promo_shared_fee_state(c uuid, u uuid) RETURNS TABLE(grant_id uuid,fee_start numeric,fees numeric,principal_target numeric,profit_target numeric,principal_state text,profit_state text,consumed_prefix numeric,phase_id uuid,phase_kind text,profit_earned numeric)
 LANGUAGE sql STABLE AS $$SELECT g.id,1::numeric,7::numeric,1::numeric,1::numeric,CASE WHEN g.amount>50 THEN 'locked' ELSE 'met' END,'x',9::numeric,g.id,CASE WHEN g.amount>90 THEN 'won' ELSE 'gift' END,0::numeric FROM ca_promo_play_through_grants g WHERE g.club_id=c AND g.user_id=u$$;
CREATE FUNCTION fn_ca_chicago_day(timestamptz) RETURNS date LANGUAGE sql IMMUTABLE AS $$SELECT ($1 AT TIME ZONE 'America/Chicago')::date$$;
CREATE FUNCTION fn_ca_club_data_ct_live_from() RETURNS timestamptz LANGUAGE sql STABLE AS $$SELECT '2026-10-22'::timestamptz$$;
CREATE TABLE ca_club_data_fact(club_id uuid, stat_date date, kind text, game_id uuid, user_id uuid, {FACT}, PRIMARY KEY(club_id,stat_date,game_id,user_id));
CREATE TABLE ca_club_data_fact_ct(club_id uuid, stat_date date, kind text, game_id uuid, user_id uuid, {FACT}, src smallint DEFAULT 0, PRIMARY KEY(club_id,stat_date,game_id,user_id,src));
CREATE TABLE ca_club_data_game_ct(club_id uuid, stat_date date, kind text, game_id uuid, {FACT}, src smallint DEFAULT 0, PRIMARY KEY(club_id,stat_date,game_id,src));
CREATE FUNCTION fn_ca_guard_watchlist() RETURNS text[] LANGUAGE sql AS $$SELECT ARRAY['fn_ca_felt_counts_table']$$;
CREATE TABLE declared(f text); CREATE FUNCTION fn_ca_declare_guard_redefinition(a text,b text) RETURNS text LANGUAGE sql AS $$INSERT INTO declared VALUES(a) RETURNING f$$;
INSERT INTO clubs SELECT md5('c'||g)::uuid, CASE g%3 WHEN 0 THEN 'diamonds' WHEN 1 THEN 'chips' END FROM generate_series(1,9) g;
INSERT INTO tournaments SELECT md5('t'||g)::uuid, 5000, CASE g%3 WHEN 0 THEN 0 WHEN 1 THEN 4000 END, CASE g%2 WHEN 0 THEN 6000 END FROM generate_series(1,60) g;
INSERT INTO tables SELECT md5('b'||g)::uuid, CASE WHEN g%4<>0 THEN md5('t'||(g%60+1))::uuid END, md5('c'||(g%9+1))::uuid FROM generate_series(1,300) g;
INSERT INTO table_seats SELECT md5('b'||(g%300+1))::uuid, g%977, CASE WHEN g%5=0 THEN now() END FROM generate_series(1,2500) g;
INSERT INTO tournament_players SELECT md5('t'||(g%60+1))::uuid, CASE WHEN g%7=0 THEN NULL ELSE g%4-1 END, g%3=0 FROM generate_series(1,2500) g;
INSERT INTO tournament_felt_supply_acknowledgements SELECT md5('t'||g)::uuid, 77 FROM generate_series(1,60,9) g;
INSERT INTO ca_promo_play_through_grants SELECT md5('g'||g)::uuid, md5('c'||(g%9+1))::uuid, md5('u'||(g%40))::uuid, g%100, g%50, 25, now(), '2026-12-01'::timestamptz+make_interval(hours=>g), '2027-01-01', CASE WHEN g%6=0 THEN '2026-12-20'::timestamptz END FROM generate_series(1,900) g;
"""
ASK = {
 'fn_ca_felt_counts_table': "SELECT md5(string_agg(fn_ca_felt_counts_table(id)::text,',' ORDER BY id)) FROM (SELECT id FROM tables UNION SELECT md5('none')::uuid) x",
 'fn_ca_tournament_chip_supply': "SELECT md5(string_agg(coalesce(fn_ca_tournament_chip_supply(id)::text,'null'),',' ORDER BY id)) FROM (SELECT id FROM tournaments UNION SELECT md5('none')::uuid) x",
 'fn_ca_tournament_felt_total': "SELECT md5(string_agg(fn_ca_tournament_felt_total(id)::text,',' ORDER BY id)) FROM (SELECT id FROM tournaments UNION SELECT md5('none')::uuid) x",
 'fn_ca_promo_play_through_state': "SELECT count(*)||md5(string_agg(s::text,',' ORDER BY c,u,s.granted_at,s.grant_id)) FROM (SELECT DISTINCT club_id c,user_id u FROM ca_promo_play_through_grants) k CROSS JOIN LATERAL fn_ca_promo_play_through_state(c,u) s",
 'fn_ca_club_data_fact_put_pre_pacific': """TRUNCATE ca_club_data_fact,ca_club_data_fact_ct,ca_club_data_game_ct;
  SELECT count(fn_ca_club_data_fact_put_pre_pacific(md5('c'||g%9)::uuid,'2026-12-24','CASH',md5('x'||g%30)::uuid,CASE WHEN g%5<>0 THEN md5('u'||g%11)::uuid END,g,NULL,g%3,-g,CASE WHEN g%4=0 THEN '2026-10-01'::timestamptz ELSE '2026-12-24 05:30Z'::timestamptz+make_interval(mins=>g) END)) FROM generate_series(1,800) g;
  SELECT md5((SELECT string_agg(t::text,',' ORDER BY t::text) FROM ca_club_data_fact t)||(SELECT string_agg(t::text,',' ORDER BY t::text) FROM ca_club_data_fact_ct t)||(SELECT string_agg(t::text,',' ORDER BY t::text) FROM ca_club_data_game_ct t))"""}
def check(ok, what):
    print(('PASS  ' if ok else 'FAIL  ') + what, flush=True)
    if not ok: raise SystemExit(1)
with tempfile.TemporaryDirectory(prefix='plan-once-', dir='/tmp') as d:
    c = base.Cluster(d)
    try:
        c.start(); c.psql(SEED)
        for v, name in BEFORE:
            # 20261116163311 renamed the Club Data writer and kept its body.
            old = name.replace('_pre_pacific', '')
            c.psql(base.function_source(next((ROOT / 'supabase/migrations').glob(v + '_*.sql')).name, old).replace(f'public.{old}(', f'public.{name}(', 1))
            was = c.val(f"SELECT md5(pg_get_functiondef(oid)) FROM pg_proc WHERE proname='{name}'")
            check(was in MIG, f"{name} starts as production's own ({was})")
        before = {n: c.psql(q).split()[-1] for n, q in ASK.items()}
        c.psql(MIG)
        for n, q in ASK.items():
            check(c.psql(q).split()[-1] == before[n], f'{n} gives the same answers')
        check(c.val("SELECT count(*) FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE l.lanname='plpgsql' AND proname IN ('%s')" % "','".join(ASK)) == '5', 'all five keep their plan')
        check(c.val('SELECT string_agg(f,\',\') FROM declared') == 'fn_ca_felt_counts_table', 'a watched guard is declared, and only that one')
        c.psql(MIG, error='pre-image drift'); print('PASS  it refuses a body it was not built from', flush=True)
    finally:
        c.stop()
