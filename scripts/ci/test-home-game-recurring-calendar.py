"""Exercise the real Home Games scheduler on isolated PG17, without live changes."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[2]
pg = Path(os.getenv('PG_BIN', '/opt/homebrew/opt/postgresql@17/bin'))
migrations = root / 'supabase/migrations'
before = (migrations / '20260419162014_phase24j_recurring_strikes_clone_graduation.sql').read_text()
before = before[before.index('CREATE OR REPLACE FUNCTION public.fn_generate_recurring_home_games()'):]
# Reproduce the installed invoker and its later punctuation cleanup.
before = before.replace('\u2014','-')
before = before[:before.index('$fn$;') + 5].replace('SECURITY DEFINER', 'SECURITY INVOKER')
after = (root / 'supabase/migrations/20261229003500_home_games_recurring_calendar.sql').read_text()


def exercise(sql):
    sql("""
        CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
        CREATE TABLE commander_home_groups (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid DEFAULT gen_random_uuid(),
          is_active boolean DEFAULT true, auto_generate_games boolean DEFAULT false,
          frequency text DEFAULT 'weekly', typical_day text, typical_time time DEFAULT '19:00',
          last_activity_at timestamptz DEFAULT now(), created_at timestamptz DEFAULT now(),
          auto_generate_weeks_ahead int DEFAULT 4, timezone text DEFAULT 'America/Chicago',
          settings jsonb, max_players integer, default_game_type text, default_stakes text,
          typical_buyin_min integer, typical_buyin_max integer);
        CREATE TABLE commander_home_members(group_id uuid,user_id uuid,status text,banned_at timestamptz);
        CREATE TABLE commander_home_games(id uuid DEFAULT gen_random_uuid(), group_id uuid, host_id uuid,
          title text,game_type text NOT NULL,stakes text,format text,buyin_min integer,buyin_max integer,
          scheduled_date date,start_time time,timezone text,max_players integer,min_players integer,status text,
          address_visible_to text);
        CREATE UNIQUE INDEX active_date ON commander_home_games(group_id,scheduled_date)
          WHERE status IS DISTINCT FROM 'cancelled';
        CREATE TABLE commander_home_audit_log(group_id uuid,actor_id uuid,target_type text,target_id uuid,action text,metadata jsonb);
    """ + before + """
        REVOKE ALL ON FUNCTION fn_generate_recurring_home_games() FROM PUBLIC,anon,authenticated;
        GRANT EXECUTE ON FUNCTION fn_generate_recurring_home_games() TO service_role;
    """)
    sql(after)
    assert sql("SELECT has_function_privilege('authenticated','fn_generate_recurring_home_games()','execute')") == 'f'
    def run():
        return json.loads(sql("SELECT fn_generate_recurring_home_games()"))
    assert run()['generated'] == 0
    sql("""
      INSERT INTO commander_home_groups(typical_day,auto_generate_games,settings,max_players)
      VALUES('Monday, Wednesday,monday',true,jsonb_build_object('home_calendar_v1',jsonb_build_object(
        'skip',jsonb_build_array(to_char((now() AT TIME ZONE 'America/Chicago')::date +
        (8-extract(isodow FROM now() AT TIME ZONE 'America/Chicago')::int),'YYYY-MM-DD')))),3);
      INSERT INTO commander_home_members SELECT id,owner_id,'approved',null FROM commander_home_groups;
    """)
    assert run()['generated'] == 7
    assert run()['generated'] == 0
    sql("UPDATE commander_home_games SET status='cancelled'")
    assert run()['generated'] == 0
    assert sql("SELECT count(*) FROM commander_home_games WHERE min_players=3 AND timezone='America/Chicago' AND address_visible_to='host'") == '7'
    sql("""
      UPDATE commander_home_groups SET auto_generate_games=false;
      INSERT INTO commander_home_groups(typical_day,auto_generate_games,frequency,timezone,auto_generate_weeks_ahead)
        VALUES ('Friday',true,'biweekly','America/Los_Angeles',4),
               ('Saturday',true,'monthly','Asia/Tokyo',12),
               ('Monday',true,'weekly','Bad/Zone',2),
               ('Tuesday',true,'weekly','America/Denver',2);
      INSERT INTO commander_home_members SELECT id,owner_id,'approved',
        CASE WHEN typical_day='Tuesday' THEN now() END FROM commander_home_groups WHERE auto_generate_games;
    """)
    result = run()
    assert result['failed'] == 1
    assert sql("SELECT max(scheduled_date)-min(scheduled_date) FROM commander_home_games WHERE timezone='America/Los_Angeles'") == '14'
    assert sql("SELECT count(*) FROM commander_home_games WHERE timezone='America/Denver'") == '0'
    assert sql("SELECT count(distinct (extract(day FROM scheduled_date)::int-1)/7) FROM commander_home_games WHERE timezone='Asia/Tokyo'") == '1'
    assert sql("SELECT count(*) FROM commander_home_games") == sql("SELECT count(*) FROM commander_home_audit_log")
    print('PASS: opt-in, grants, multi-day, exceptions, cancellation, limits, audit, stable cadence, invalid zone, revoked host')


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    with tempfile.TemporaryDirectory(prefix='cal') as folder:
        data = Path(folder) / 'pg'
        subprocess.run([pg/'initdb','-D',data,'-U','postgres','-A','trust','--no-locale','-E','UTF8'],check=True,stdout=subprocess.DEVNULL)
        ctl = [pg/'pg_ctl','-D',data,'-w']
        subprocess.run(ctl+['-l',Path(folder)/'log','-o',f"-k {folder} -h '' -p 55327",'start'],check=True)
        try:
            def query(text):
                return subprocess.run([pg/'psql','-XAtq','-v','ON_ERROR_STOP=1','-h',folder,'-p','55327','-U','postgres','postgres'],
                                      input=text,text=True,check=True,stdout=subprocess.PIPE).stdout.strip()
            exercise(query)
        finally:
            subprocess.run(ctl+['-m','fast','stop'],check=True)
