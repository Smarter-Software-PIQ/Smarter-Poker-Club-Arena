#!/usr/bin/env python3
"""Install the union boards on native PostgreSQL and check hand-worked results."""
import json,os,shutil,subprocess,tempfile
from pathlib import Path
root=Path(__file__).resolve().parents[2];pg=Path(os.environ['PG_BIN'])
sql=(root/'supabase/migrations/20261231035032_union_points_and_new_player_boards_and_the_weekly_play_measu.sql').read_text()
solo_sql=(root/'supabase/migrations/20261231175136_a_standalone_club_has_the_same_leaderboards_as_a_union.sql').read_text()
base=Path(tempfile.mkdtemp(prefix='ug-',dir='/tmp'));started=False
def run(args,s=None,error=None):
 r=subprocess.run(list(map(str,args)),input=s,text=True,capture_output=True,timeout=90,env={**os.environ,'PGOPTIONS':'-c timezone=UTC','LC_ALL':'C','LANG':'C'})
 if error:assert r.returncode and error in r.stderr,(error,r.stdout+r.stderr)
 else:assert r.returncode==0,r.stdout+r.stderr
 return r.stdout.strip()
def q(s,error=None):return run([pg/'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-h',base,'-U','postgres','-d','postgres'],s,error)
def rows(who,call):
 return json.loads(q(f"SET request.jwt.claims='{json.dumps({'role':'authenticated','sub':who})}';SELECT coalesce(jsonb_agg(x),'[]') FROM {call} x"))
U='fade0000-0000-0000-0000-000000000001';K='a41434bb-8d0c-400a-8f0d-e8b3d65afed4';D='2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'
P=lambda n:'00000000-0000-4000-8000-%012d'%n
SCHEMA="""
CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub','')::uuid$$;
CREATE TABLE clubs(id uuid,name text,owner_id uuid,is_union boolean,union_id uuid,is_platform boolean,asset text DEFAULT 'chips');
CREATE TABLE union_clubs(union_id uuid,club_id uuid);
CREATE TABLE club_members(club_id uuid,user_id uuid,status text,joined_at timestamptz,role text DEFAULT 'member');
CREATE TABLE profiles(id uuid,alias text,username text,display_name text,first_name text,last_name text,full_name text,avatar_url text,is_horse boolean);
CREATE TABLE unlisted(id uuid);
CREATE TABLE tournaments(id uuid,union_id uuid,status text,ended_at timestamptz,satellite_target_id uuid,is_private boolean,buy_in_amount numeric,buy_in_fee numeric,club_id uuid);
CREATE TABLE tournament_players(tournament_id uuid,user_id uuid,position integer);
CREATE TABLE ca_stats_member_record_daily_facts(club_id uuid,user_id uuid,played_on date,hands bigint);
CREATE TABLE leaderboard_reward_program_versions(club_id uuid,rewards_enabled boolean,weekly_prizes jsonb,weekly_effective_from date);
CREATE FUNCTION fn_arena_name(a text,b text,c text,d text,e text,f text) RETURNS text LANGUAGE sql AS $$SELECT coalesce(a,b,'Player')$$;
CREATE FUNCTION fn_ca_listed_player(p uuid) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT NOT EXISTS(SELECT 1 FROM unlisted WHERE id=p)$$;
CREATE FUNCTION fn_can_read_club_leaderboard(c uuid) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT auth.uid() IS NULL OR EXISTS(SELECT 1 FROM club_members m WHERE m.user_id=auth.uid() AND (m.club_id=c OR m.club_id IN(SELECT club_id FROM union_clubs WHERE union_id=c)))$$;
CREATE FUNCTION fn_union_can_manage_wallets(u uuid,p uuid) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT EXISTS(SELECT 1 FROM clubs WHERE id=u AND owner_id=p)$$;
CREATE FUNCTION fn_leaderboard_period_window(p text,o integer) RETURNS TABLE(start_date date,start_at timestamptz,end_at timestamptz) LANGUAGE sql STABLE AS $$
 SELECT d,d::timestamp AT TIME ZONE 'UTC',(d+7)::timestamp AT TIME ZONE 'UTC' FROM (SELECT (now() AT TIME ZONE 'UTC')::date-extract(dow FROM now() AT TIME ZONE 'UTC')::integer+7*o AS d) x$$;
"""
try:
 run([pg/'initdb','-D',base/'d','-U','postgres','-A','trust','--no-locale','--encoding=UTF8'])
 run([pg/'pg_ctl','-D',base/'d','-l',base/'log','-o',f"-h '' -k {base}",'-w','start']);started=True
 q(SCHEMA);q(sql) # an empty copy installs, probes included
 week="(SELECT start_at FROM fn_leaderboard_period_window('weekly',0))"
 q(f"INSERT INTO clubs VALUES('{U}','Midway Union','{P(99)}',true),('{K}','Kings','{P(98)}',false),('{D}','Deep','{P(98)}',false);INSERT INTO union_clubs VALUES('{U}','{K}'),('{U}','{D}')")
 # 1..60 players: 3 is unlisted, 4 and 5 are Horses, 6 is private to nobody, 97 is an outsider.
 q("INSERT INTO profiles SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,NULL,'p'||n,NULL,NULL,NULL,NULL,NULL,n IN(4,5) FROM generate_series(1,99) n")
 q(f"INSERT INTO unlisted VALUES('{P(3)}');INSERT INTO club_members SELECT '{K}',id,'active',now()-interval '10 days' FROM profiles WHERE username<>'p97'")
 ev=lambda i,n,fee,when,extra='NULL,false',status='COMPLETED':q(f"INSERT INTO tournaments VALUES('{P(1000+i)}','{U}','{status}',{when},{extra},{fee},0);INSERT INTO tournament_players SELECT '{P(1000+i)}',('00000000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid,g FROM generate_series(1,{n}) g")
 now='least(now(),'+week+"+interval '6 days')"
 ev(1,36,10,now)          # factor 2: 1st 120, 2nd 85, 3rd 69 (unlisted), 4th 60 ... 9th 40; 10th scores nothing
 ev(2,3,1,now)            # factor 1: winner only, 17
 ev(3,2,100,now)          # heads up never scores
 ev(4,36,10,now,f"'{P(1)}',false")  # satellite
 ev(5,36,10,now,'NULL,true')        # private
 ev(6,36,10,week+"-interval '1 day'") # last week
 ev(7,36,10,now,status='CANCELLED')
 b=rows(P(20),f"fn_union_tournament_points('{U}','weekly',0,25)")
 got=[(r['display_name'],r['points'],r['scoring_finishes'],r['wins'],r['rank']) for r in b]
 assert got[:4]==[('p1',137,2,2,1),('p2',85,1,0,2),('p4',60,1,0,3),('p5',54,1,0,4)],got
 assert len(b)==8 and b[-1]['display_name']=='p9' and b[-1]['points']==40,got
 assert 'p3' not in [r['display_name'] for r in b]
 last=rows(P(20),f"fn_union_tournament_points('{U}','weekly',-1,25)");assert last[0]['points']==120 and len(last)==8
 mine=rows(P(9),f"fn_union_tournament_points('{U}','weekly',0,2)")
 assert [(r['display_name'],r['rank'],r['is_me']) for r in mine]==[('p1',1,False),('p2',2,False),('p9',None,True)],mine
 assert rows(P(97),f"fn_union_tournament_points('{U}','weekly',0,25)")==[]
 assert rows(P(20),f"fn_union_tournament_points('{K}','weekly',0,25)")==[]
 q(f"SELECT fn_union_tournament_points('{U}','all_time',0,25)",'Choose A Weekly Or Monthly Round')
 # New players: p10 rejoined and is old; p4 is a Horse; p3 unlisted; play before joining does not count.
 q(f"INSERT INTO club_members VALUES('{D}','{P(10)}','departed',now()-interval '90 days')")
 day="(now() AT TIME ZONE 'UTC')::date"
 q(f"INSERT INTO ca_stats_member_record_daily_facts VALUES('{K}','{P(1)}',{day},50),('{D}','{P(1)}',{day},25),('{K}','{P(1)}',{day}-20,900),('{K}','{P(2)}',{day},60),('{K}','{P(3)}',{day},500),('{K}','{P(4)}',{day},500),('{K}','{P(10)}',{day},500)")
 n=rows(P(20),f"fn_union_new_players('{U}',25)")
 assert [(r['display_name'],r['hands'],r['rank'],r['days_left']) for r in n]==[('p1',75,1,20),('p2',60,2,20)],n
 assert rows(P(97),f"fn_union_new_players('{U}',25)")==[]
 # Weekly play: managers only; listed players who are not Horses.
 q(f"INSERT INTO leaderboard_reward_program_versions VALUES('{U}',true,'[{{}}]',{day}-extract(dow FROM {day})::integer)")
 p=rows(P(99),f"fn_union_weekly_play('{U}',5)")
 assert len(p)==10
 cur={r['club_name']:(r['active_players'],r['hands'],r['since_prizes']) for r in p if r['is_current']}
 assert cur=={'Kings':(3,610,True),'Deep':(1,25,True)},cur
 assert not any(r['since_prizes'] for r in p if not r['is_current'])
 assert sum(r['hands'] for r in p)==1535
 q(f"SET request.jwt.claims='{json.dumps({'sub':P(98)})}';SELECT fn_union_weekly_play('{U}',5)",'Only Union Managers')
 q(f"SET ROLE anon;SELECT fn_union_tournament_points('{U}')",'permission denied')
 # A club outside every union gets the same three boards from its own play
 # (owner, 2026-12-31: a standalone club is a 1:1 clone). The union's answers do not move.
 day2=day
 union_before=[rows(P(20),f"fn_union_tournament_points('{U}','weekly',0,25)"),rows(P(20),f"fn_union_new_players('{U}',25)"),rows(P(99),f"fn_union_weekly_play('{U}',5)")]
 S='c1000000-0000-4000-8000-000000000001';A='d1000000-0000-4000-8000-000000000001'
 q(f"INSERT INTO clubs VALUES('{S}','Solo','{P(97)}',false,NULL,false,'chips'),('{A}','Arena','{P(97)}',false,NULL,true,'diamonds');INSERT INTO club_members SELECT c,id,'active',now()-interval '5 days' FROM profiles,unnest(ARRAY['{S}'::uuid,'{A}'::uuid]) c WHERE username IN('p1','p2','p3','p4','p5');INSERT INTO club_members VALUES('{S}','{P(6)}','active',now()-interval '90 days','co_owner')")
 q(f"INSERT INTO tournaments VALUES('{P(2001)}',NULL,'COMPLETED',{now},NULL,false,10,0,'{S}'),('{P(2002)}','{U}','COMPLETED',{week}-interval '30 days',NULL,false,10,0,'{S}'),('{P(2003)}',NULL,'COMPLETED',{now},NULL,false,10,0,'{A}');INSERT INTO tournament_players SELECT t,('00000000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid,g FROM generate_series(1,8) g,unnest(ARRAY['{P(2001)}'::uuid,'{P(2003)}'::uuid]) t")
 q(f"INSERT INTO ca_stats_member_record_daily_facts VALUES('{S}','{P(1)}',{day2},40),('{S}','{P(4)}',{day2},70)")
 assert rows(P(1),f"fn_union_tournament_points('{S}','weekly',0,25)")==[] # the gap, before
 q(solo_sql)
 assert [(r['display_name'],r['points'],r['rank']) for r in rows(P(1),f"fn_union_tournament_points('{S}','weekly',0,25)")]==[('p1',57,1),('p2',40,2)]
 assert [(r['display_name'],r['hands']) for r in rows(P(2),f"fn_union_new_players('{S}',25)")]==[('p1',40)]
 for who in (97,6): # the owner and a co-owner
  mine=rows(P(who),f"fn_union_weekly_play('{S}',5)")
  assert len(mine)==5 and [(r['club_name'],r['active_players'],r['hands']) for r in mine if r['is_current']]==[('Solo',1,40)],mine
 q(f"SET request.jwt.claims='{json.dumps({'sub':P(1)})}';SELECT fn_union_weekly_play('{S}',5)",'Only The Owner Or A Manager')
 assert rows(P(50),f"fn_union_tournament_points('{S}','weekly',0,25)")==[] # not a member
 for c in (A,K): # the Diamond Arena, and a club whose union already has the boards
  assert rows(P(1),f"fn_union_tournament_points('{c}','weekly',0,25)")==[] and rows(P(1),f"fn_union_new_players('{c}',25)")==[]
  q(f"SET request.jwt.claims='{json.dumps({'sub':P(98 if c==K else 97)})}';SELECT fn_union_weekly_play('{c}',5)",'Only The Owner Or A Manager')
 assert union_before==[rows(P(20),f"fn_union_tournament_points('{U}','weekly',0,25)"),rows(P(20),f"fn_union_new_players('{U}',25)"),rows(P(99),f"fn_union_weekly_play('{U}',5)")]
 q(f"SET ROLE anon;SELECT fn_union_new_players('{S}')",'permission denied')
 print('ALL PASS')
finally:
 if started:run([pg/'pg_ctl','-D',base/'d','-m','immediate','-w','stop'])
 shutil.rmtree(base)
