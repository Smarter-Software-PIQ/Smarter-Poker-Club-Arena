"""Execute migration 20261231111848 on disposable PostgreSQL.

A player's tournament statistics joined entries, events and clubs, and began
with the clubs, so one player's page read every tournament ever run. The body it
replaces (production's, checked by md5) runs first and must do exactly that, so
the proof cannot pass where the fault could not happen. Afterwards the read
looks up that player's own events and nothing else, and every answer is the same.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
MIGRATIONS = ROOT / 'supabase/migrations'
MIGRATION = next(MIGRATIONS.glob('20261231111848_*.sql')).read_text()
SIGNATURE = 'public.ca_player_stats_overview_separated(uuid,integer,text,text,text)'
CREATE = 'CREATE OR REPLACE FUNCTION public.ca_player_stats_overview_separated('
CLUBS, EVENTS, ENTRIES = 150, 12000, 40


def body(sql):
    start = sql.index(CREATE)
    return sql[start:sql.index('$function$;', start) + len('$function$;')]


BEFORE = body(next(MIGRATIONS.glob('20261227184500_*.sql')).read_text())

cluster = Path(tempfile.mkdtemp(prefix='ts-'))
socket = cluster / 's'
socket.mkdir()
owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
if owner:
    shutil.chown(cluster, 'postgres')
    shutil.chown(socket, 'postgres')
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
env['LC_ALL'] = 'C'
started = False


def run(args, sql=None, check=True):
    done = subprocess.run([str(x) for x in args], input=sql, text=True,
                          capture_output=True, timeout=60, env=env)
    if check and done.returncode:
        raise AssertionError(done.stderr)
    return done


def psql(sql, check=True):
    return run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket,
                '-U', 'postgres', '-d', 'postgres'], sql, check)


def call(who, days, asset, mode):
    return (f"SELECT public.ca_player_stats_overview_separated(md5('{who}')::uuid,"
            f"{days},'UTC','{asset}','{mode}')")


def answers():
    """Every player, window, asset and game mode, without the time it was asked."""
    return [json.loads(psql(f"SELECT x.j - 'generated_at' FROM ({call(who, days, asset, mode)} AS j) x;").stdout)
            for who in ('ann', 'bob', 'nobody') for days in ('NULL', '30', '1')
            for asset in ('chips', 'diamonds') for mode in ('tournament', 'cash')]


def events_read(mode='tournament'):
    """Rows of public.tournaments one call reads."""
    return int(psql(f"BEGIN; {call('ann', 'NULL', 'chips', mode)} \\g /dev/null\n"
                    "SELECT seq_tup_read + coalesce(idx_tup_fetch, 0) FROM pg_stat_xact_user_tables"
                    " WHERE relname = 'tournaments'; ROLLBACK;").stdout)


def check(name, got, want=True):
    assert got == want, f'{name}: got {got}, want {want}'
    print(f'ok - {name}')


try:
    run(owner + [PG / 'initdb', '-D', cluster / 'd', '-U', 'postgres',
                 '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'])
    run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-l', cluster / 'log', '-o',
                 f"-k {socket} -c listen_addresses=''", '-w', 'start'])
    started = True
    # Every club but one plays chips, and most say so by leaving the asset empty,
    # as production's do: that is what makes the planner expect a single club.
    # Ann's events cover each case the read filters or adds up.
    psql(f"""CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.clubs(id uuid PRIMARY KEY, asset text);
CREATE TABLE public.tournaments(id uuid PRIMARY KEY, club_id uuid, name text, start_time timestamptz,
  ended_at timestamptz, status text, variant text, buy_in_amount numeric, buy_in_fee numeric,
  rebuy_cost numeric, addon_cost numeric, is_mystery_bounty boolean);
CREATE TABLE public.tournament_players(id bigserial PRIMARY KEY, tournament_id uuid, user_id uuid, position int,
  status text, prize numeric, bounty_winnings numeric, bounties_collected int, rebuys int, add_on boolean,
  UNIQUE(tournament_id, user_id));
CREATE TABLE public.ca_hand_player_stat(hand_id uuid, user_id uuid, created_at timestamptz, is_cash boolean,
  tournament_id uuid, game_variant text, big_blind numeric, seat_position text, is_winner boolean, vpip boolean,
  pfr boolean, profit numeric, won_amt numeric, invested_actions numeric, my_blind numeric, asset text);
CREATE TABLE public.ca_hand_facts(hand_id uuid, user_id uuid, club_id uuid, played_at timestamptz,
  tournament_id uuid, game_variant text, big_blind numeric, position text, returned numeric, net numeric,
  invested numeric, net_bb numeric, vpip boolean, pfr boolean, three_bet boolean, three_bet_opportunity boolean,
  cbet_flop boolean, cbet_flop_opportunity boolean, faced_three_bet boolean, folded_to_three_bet boolean,
  saw_flop boolean, went_to_showdown boolean, won_at_showdown boolean, af_bet_raise_actions int, af_call_actions int);
CREATE FUNCTION public.ca_assert_self(uuid) RETURNS void LANGUAGE sql AS 'SELECT';
CREATE FUNCTION public.ca_stats_calendar_bounds(p_days int, p_tz text)
 RETURNS TABLE(range_days int, range_tz text, from_at timestamptz, to_at timestamptz) LANGUAGE sql STABLE AS
 $$ SELECT p_days, p_tz, now() - make_interval(days => p_days), CASE WHEN p_days IS NOT NULL THEN now() END $$;
CREATE FUNCTION public.ca_player_recorded_hand_coverage(uuid, jsonb, timestamptz, timestamptz)
 RETURNS jsonb LANGUAGE sql AS $$ SELECT '{{}}'::jsonb $$;
CREATE FUNCTION public.fn_player_stats_for_caller(p_user uuid, p jsonb) RETURNS jsonb LANGUAGE sql AS 'SELECT p';
INSERT INTO public.clubs SELECT md5('c'||n)::uuid, CASE WHEN n = 1 THEN 'diamonds' END
  FROM generate_series(1,{CLUBS}) n;
INSERT INTO public.tournaments
 SELECT md5('t'||n)::uuid, CASE WHEN n % 97 = 5 THEN NULL WHEN n % 11 = 1 THEN md5('c1')::uuid
          ELSE md5('c'||(1 + n % {CLUBS}))::uuid END, 'Event '||n, now() - make_interval(mins => n * 47 + 90),
        CASE WHEN n % 13 = 4 THEN NULL ELSE now() - make_interval(mins => n * 47 + 5) END,
        CASE WHEN n % 7 = 3 THEN 'CANCELLED' WHEN n % 5 = 2 THEN 'completed' ELSE 'COMPLETED' END,
        'nlh', 10 + n % 9, 1, 10, 5, CASE WHEN n % 3 = 0 THEN true WHEN n % 3 = 1 THEN false END
   FROM generate_series(1,{EVENTS}) n;
INSERT INTO public.tournament_players(tournament_id,user_id,position,status,prize,bounty_winnings,bounties_collected,rebuys,add_on)
 SELECT md5('t'||n)::uuid, md5(who)::uuid, CASE WHEN n % 4 = 0 THEN 1 WHEN n % 4 = 1 THEN 1 + n % 50 END,
        CASE WHEN n % 4 = 0 THEN 'winner' ELSE 'eliminated' END, CASE WHEN n % 4 < 2 THEN 25.5 END,
        CASE WHEN n % 6 = 0 THEN 3.25 END, CASE WHEN n % 6 = 0 THEN 2 END, n % 3, n % 2 = 0
   FROM (VALUES ('ann',{ENTRIES}),('bob',7)) p(who,many) CROSS JOIN LATERAL generate_series(1,many) n;
INSERT INTO public.tournament_players(tournament_id,user_id,status)
 SELECT md5('t'||n)::uuid, md5('p'||n%400||'-'||s)::uuid, 'eliminated'
   FROM generate_series(1,{EVENTS}) n CROSS JOIN generate_series(1,3) s;
INSERT INTO public.ca_hand_facts(hand_id,user_id,club_id,played_at,game_variant,big_blind,position,returned,net,invested,net_bb,vpip,pfr)
 SELECT md5('h'||n)::uuid, md5('ann')::uuid, md5('c2')::uuid, now() - make_interval(mins => n), 'nlh', 2, 'BTN', n, n - 5, 5, 1, true, false
   FROM generate_series(1,20) n;
CREATE INDEX ON public.tournaments(club_id);
CREATE INDEX ON public.tournaments(ended_at);
CREATE INDEX ON public.tournament_players(user_id);
CREATE INDEX ON public.tournament_players(tournament_id);
ANALYZE;""")
    psql(BEFORE + f'\nREVOKE ALL ON FUNCTION {SIGNATURE} FROM PUBLIC;'
                  f'GRANT EXECUTE ON FUNCTION {SIGNATURE} TO authenticated, service_role;')
    in_chip_clubs = int(psql("SELECT count(*) FROM public.tournaments t JOIN public.clubs c ON c.id = t.club_id"
                             " WHERE coalesce(c.asset,'chips') = 'chips';").stdout)
    before = answers()
    check('the body it replaces reads the events of every chip club', events_read() >= in_chip_clubs)
    seen = [a['tournaments']['entries'] for a in before]
    check('the player has chip events, diamond events and events outside the window',
          seen[0] > seen[8] > 0 and seen[2] > 0 and seen[0] < ENTRIES)

    psql(MIGRATION)
    # tests/a-fix-is-proved-on-the-body-the-migrations-leave.law.test.ts gives a body to play instead: the newest, or the one before the fix.
    if os.environ.get('PLAY_BODY'):
        psql(Path(os.environ['PLAY_BODY']).read_text())
    check('every player, window, asset and game mode answers as before', answers() == before)
    check("it reads the player's own events and no other", events_read(), ENTRIES)
    check('a cash page reads no event', events_read('cash'), 0)
    check('who may call it is unchanged',
          psql(f"SELECT string_agg(has_function_privilege(r,'{SIGNATURE}','EXECUTE')::text,',' ORDER BY r)"
               " FROM unnest(ARRAY['anon','authenticated','service_role']) r;").stdout.strip(), 'false,true,true')
    print('md5', psql(f"SELECT md5(pg_get_functiondef('{SIGNATURE}'::regprocedure));").stdout.strip())
    again = psql(MIGRATION, check=False)
    check('a second run refuses', 'TOURNAMENT_STATS_PREIMAGE_MISMATCH' in again.stderr)
finally:
    if started:
        run(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', 'stop'], check=False)
    shutil.rmtree(cluster, ignore_errors=True)
