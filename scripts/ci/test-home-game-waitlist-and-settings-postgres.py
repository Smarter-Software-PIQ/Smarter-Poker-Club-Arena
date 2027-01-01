#!/usr/bin/env python3
"""Home Games' waitlist and listing history, on a fresh, local PostgreSQL 17.

Pass the pre-change or matching post-install window-rehearsal-schema artifact's schema.dump. Only
the relevant trigger and routine definitions are restored, never player data.
The table fixtures are isolated. Notifications go to a local test sink.
"""
import argparse
import os
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / 'supabase/migrations'
parser = argparse.ArgumentParser()
parser.add_argument('dump', type=Path)
parser.add_argument('--socket', type=Path, required=True, help='private directory for a disposable Unix-socket-only cluster')
parser.add_argument('--port', type=int, default=5432)
args = parser.parse_args()
socket = args.socket.resolve(strict=True)
if not __debug__:
    raise SystemExit('Run without -O so all assertions are enabled')
if not socket.is_dir() or socket == Path('/'):
    raise SystemExit('Provide a private Unix socket directory')
env = {'PATH': os.environ['PATH'], 'LC_ALL': 'C', 'PGCONNECT_TIMEOUT': '5'}
base = ['psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-h', str(socket), '-p', str(args.port), '-U', 'postgres']


def run(argv, sql=None):
    proc = subprocess.run(argv, text=True, env=env, input=sql, capture_output=True, timeout=480)
    if proc.returncode:
        raise RuntimeError(proc.stdout + proc.stderr)
    return proc.stdout.strip()


admin = [*base, 'postgres']
if run(admin, "SELECT inet_server_addr() IS NULL AND current_setting('listen_addresses')='' AND current_setting('server_version_num')::int/10000=17") != 't':
    raise SystemExit('Requires disposable offline PostgreSQL 17')
db = f'hg_test_{os.getpid()}'
run(admin, f'CREATE DATABASE {db}')


def sql(text):
    return run([*base, db], "SET statement_timeout = '45s'; SET lock_timeout = '6s';\n" + text)


def restore():
    wanted = {
        'promote_home_game_waitlist', 'fn_auto_promote_waitlist', 'hg_refresh_offers',
        'fn_hg_enforce_rsvp_capacity', 'fn_enforce_home_rsvp_field_permissions',
        'fn_enforce_rsvp_deadline', 'fn_hg_enforce_rsvp_membership_state',
        'hg_hold_capacity', 'hg_policy_reply',
    }
    triggers = {
        'trg_auto_promote_waitlist', 'trg_enforce_home_rsvp_field_permissions',
        'trg_enforce_rsvp_deadline', 'trg_hg_enforce_rsvp_capacity',
        'trg_hg_enforce_rsvp_membership_state', 'trg_hg_hold_capacity', 'trg_hg_policy_reply',
    }
    selected = []
    for row in run(['pg_restore', '-l', args.dump]).splitlines():
        fn = re.search(r' FUNCTION (?:public|smarter_private) (\w+)\(', row)
        tg = re.search(r' TRIGGER public commander_home_rsvps (\w+) ', row)
        if (fn and fn[1] in wanted) or (tg and tg[1] in triggers):
            selected.append(row)
    assert len(selected) == len(wanted) + len(triggers), selected
    with TemporaryDirectory(dir=socket) as folder:
        toc = Path(folder) / 'functions.list'
        toc.write_text('\n'.join(selected) + '\n')
        sql(run(['pg_restore', '--no-owner', '--no-acl', '-L', toc, '-f', '-', args.dump]))


schema = """
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('CREATE ROLE %I',r); END IF;
  END LOOP;
END $$;
CREATE SCHEMA auth;
CREATE SCHEMA smarter_private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT nullif(current_setting('test.uid',true),'')::uuid$$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$SELECT nullif(current_setting('test.role',true),'')$$;
CREATE TABLE commander_home_groups(
 id uuid PRIMARY KEY,owner_id uuid, is_active boolean DEFAULT true, requires_approval boolean DEFAULT false,
 max_players int,is_private boolean,auto_generate_games boolean,timezone text DEFAULT 'America/Chicago',
 default_game_type text,default_stakes text,typical_buyin_min int,typical_buyin_max int,name text,description text,
 contact_phone text,website_url text,city text,state text,typical_day text,typical_time time,frequency text,
 auto_generate_weeks_ahead int,tagline text,tags text[],settings jsonb,is_21_plus boolean,is_charity boolean,
 smoking_policy text,charity_beneficiary text,cover_photo_url text,profile_photo_url text,view_count int);
CREATE TABLE commander_home_games(
 id uuid PRIMARY KEY,group_id uuid,host_id uuid,status text DEFAULT 'scheduled',rsvp_closes_at timestamptz,
 rsvps_closed boolean DEFAULT false,scheduled_date date DEFAULT current_date+2,start_time time DEFAULT '19:00',
 timezone text,max_players int DEFAULT 2,rsvp_yes int DEFAULT 0,allow_guests boolean DEFAULT true,
 guest_limit int DEFAULT 3,settings jsonb, address_visible_to text DEFAULT 'rsvp',format text DEFAULT 'cash');
CREATE TABLE commander_home_members(group_id uuid,user_id uuid,role text,status text,banned_at timestamptz);
CREATE TABLE commander_home_rsvps(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),game_id uuid,user_id uuid,response text,bringing_guests int DEFAULT 0,
 is_confirmed boolean DEFAULT false,responded_at timestamptz DEFAULT clock_timestamp(),updated_at timestamptz,
 seat_number int, checked_in_at timestamptz,checked_in_by uuid,flaked boolean,final_result_note text,
 reminder_6h_sent_at timestamptz,reminder_1h_sent_at timestamptz,review_prompt_sent_at timestamptz,
 message text,guest_names text,rsvp_reason text, UNIQUE(game_id,user_id));
CREATE TABLE hg_game_seat_rules(game_id uuid,paused boolean,allocation text,offer_minutes int,layouts jsonb,rolling boolean);
CREATE TABLE hg_exchange(game_id uuid,state text);
CREATE TABLE hg_seat_queue(id uuid DEFAULT gen_random_uuid(),game_id uuid,user_id uuid,state text,joined_at timestamptz,
 approved_at timestamptz,table_id uuid,seat_number int,offer_id uuid,offered_until timestamptz);
CREATE TABLE hg_seat_preferences(group_id uuid,user_id uuid,preferred int,near_friends boolean,accessible boolean);
CREATE TABLE commander_home_game_tables(id uuid,game_id uuid,status text,max_seats int,table_number int);
CREATE TABLE commander_home_seat_reservations(seat_event_id uuid,user_id uuid,is_guest boolean,status text,table_id uuid,seat_number int);
CREATE TABLE commander_home_seats(table_id uuid,seat_number int,status text);
CREATE TABLE friendships(status text,user_id uuid,friend_id uuid);
CREATE TABLE commander_home_audit_log(group_id uuid, actor_id uuid,target_type text,target_id uuid,action text,metadata jsonb);
CREATE TABLE notifications(user_id uuid,message text,data jsonb);
CREATE FUNCTION fn_emit_home_notification(p_user_id uuid,p_type text,p_title text,p_message text,p_link text,p_data jsonb,p_pref_column text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$INSERT INTO public.notifications VALUES(p_user_id,p_message,p_data)$$;
CREATE FUNCTION who(n integer) RETURNS uuid LANGUAGE sql AS $$SELECT lpad(n::text,32,'0')::uuid$$;
INSERT INTO commander_home_groups (id,owner_id,max_players) VALUES (who(1),who(2),9);
INSERT INTO commander_home_members SELECT who(1),who(n),'member','approved',NULL FROM generate_series(3,10) n;
CREATE FUNCTION reset_game() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM commander_home_games; DELETE FROM commander_home_rsvps;
  DELETE FROM notifications; DELETE FROM hg_seat_queue; DELETE FROM hg_game_seat_rules;
  DELETE FROM commander_home_audit_log;
  INSERT INTO commander_home_games (id,group_id,host_id) VALUES(who(11),who(1),who(2));
  INSERT INTO commander_home_rsvps(game_id,user_id,response,is_confirmed,responded_at) VALUES
    (who(11),who(3),'yes',true,now()),(who(11),who(4),'waitlist',false,now()+interval '1 second'),
    (who(11),who(5),'waitlist',false,now()+interval '2 seconds');
END $$;
"""

service = "SET test.role='service_role';"
release = "UPDATE commander_home_rsvps SET response='no' WHERE user_id=who(3);"
promote = "SELECT public.promote_home_game_waitlist(who(11),NULL)->>'promoted_count';"
tally = "SELECT count(*) FROM notifications;"
fixture = "SELECT reset_game();"
receipt = """SELECT md5(pg_get_functiondef('public.promote_home_game_waitlist(uuid,uuid)'::regprocedure)),
md5(pg_get_functiondef('public.fn_auto_promote_waitlist()'::regprocedure));"""


def prove():
    sql(schema)
    restore()
    # Before installation, the old function announces the first party even
    # though the deployed capacity trigger changed its reply back to waitlist.
    prior = sql(receipt)
    parent = MIGRATIONS / '20261227203935_home_game_waitlist_confirmed_seat_eligibility.sql'
    if prior.startswith('d822182cff511afd8c2b208ced76ba9d|'):
        assert sql(service + fixture + """
          UPDATE commander_home_rsvps SET bringing_guests=1 WHERE user_id=who(4);
          UPDATE commander_home_games SET rsvp_yes=1;
        """ + promote + "SELECT response FROM commander_home_rsvps WHERE user_id=who(4);" + tally) == '1\nwaitlist\n1'
        assert sql(service + fixture + 'UPDATE commander_home_games SET rsvps_closed=true;' + release + tally) == '2'
        print('Before: reproduced a false promotion and a closed-game promotion')
        sql(parent.read_text())
    else:
        # Also usable with the post-install capture after the old artifact expires.
        assert all(digest in parent.read_text() for digest in prior.split('|')), prior
    print('waitlist fingerprints', sql(receipt))
    sql((MIGRATIONS / '20261227204101_home_game_atomic_settings_history.sql').read_text())
    print('history fingerprint', sql("SELECT md5(pg_get_functiondef('smarter_private.hg_settings_history()'::regprocedure));"))
    assert sql("""SELECT has_function_privilege('anon','public.promote_home_game_waitlist(uuid,uuid)','execute'),
      has_function_privilege('authenticated','public.promote_home_game_waitlist(uuid,uuid)','execute'),
      has_function_privilege('authenticated','smarter_private.hg_settings_history()','execute');""") == 'f|t|f'
    for conditions in [
            'UPDATE commander_home_games SET rsvps_closed=true',
            "UPDATE commander_home_games SET status='completed'",
            "UPDATE commander_home_games SET status='cancelled'",
            'UPDATE commander_home_games SET rsvp_closes_at=now()',
            'UPDATE commander_home_games SET scheduled_date=current_date-1',
            "INSERT INTO hg_game_seat_rules VALUES(who(11),true,'fifo')",
            "INSERT INTO hg_game_seat_rules VALUES(who(11),false,'approval')",
            "UPDATE commander_home_rsvps SET is_confirmed=false WHERE user_id=who(3)"]:
        assert sql(service + fixture + conditions + ';' + release + tally) == '0', conditions
    assert sql(service + fixture + "DELETE FROM commander_home_rsvps WHERE user_id=who(4);" + tally) == '0'
    assert sql(service + fixture + """
        UPDATE commander_home_rsvps SET bringing_guests=1 WHERE user_id=who(3);
        UPDATE commander_home_games SET rsvp_yes=0;
    """ + promote + tally) == '0\n0'
    assert sql(service + fixture + """
        UPDATE commander_home_rsvps SET bringing_guests=1 WHERE user_id=who(4);
    """ + promote + "SELECT user_id=who(5) FROM notifications;") == '1\nt'
    assert sql(service + fixture + """
        UPDATE commander_home_games SET allow_guests=false;
        UPDATE commander_home_rsvps SET bringing_guests=1 WHERE user_id=who(4);
        DELETE FROM commander_home_rsvps WHERE user_id=who(3);
        SELECT user_id=who(5) FROM notifications;
    """) == 't'
    for state in ['banned', 'pending', 'declined']:
        assert sql(service + fixture + f"""
          UPDATE commander_home_members SET status='{state}' WHERE user_id=who(4);
        """ + promote + "SELECT user_id=who(5) FROM notifications;") == '1\nt'
        sql("UPDATE commander_home_members SET status='approved' WHERE user_id=who(4);")
    sql(service + fixture)
    for user, role, caller in [(3, 'authenticated', 3), (3, 'authenticated', 2), (2, '', 2)]:
        try:
            sql(f"""SET test.role='{role}'; SELECT set_config('test.uid',who({user})::text,false);
                SELECT public.promote_home_game_waitlist(who(11),who({caller}));""")
            raise AssertionError('unauthorized promotion')
        except RuntimeError as error:
            assert 'AUTHORIZED' in str(error), error
    assert sql("SET test.role='authenticated'; SELECT set_config('test.uid',who(2)::text,false); SELECT public.promote_home_game_waitlist(who(11),who(2))->>'promoted_count';").endswith('\n1')
    print('Windows, capacity, guest parties, membership, withdrawal and authorization passed')

    # Exercise a downstream policy reverting an UPDATE after the initial screen.
    assert sql(service + fixture + """
       CREATE FUNCTION block_yes() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN NEW.response := 'waitlist'; NEW.is_confirmed := false; RETURN NEW; END $$;
       CREATE TRIGGER z_test_policy BEFORE UPDATE ON commander_home_rsvps FOR EACH ROW EXECUTE FUNCTION block_yes();
    """ + promote + tally + """
       SELECT count(*) FROM commander_home_audit_log;
       DROP TRIGGER z_test_policy ON commander_home_rsvps;
    """) == '0\n0\n0'
    assert sql(service + fixture + """
       INSERT INTO hg_seat_queue(game_id,user_id,state) VALUES(who(11),who(4),'waiting');
       INSERT INTO commander_home_game_tables VALUES(who(20),who(11),'open_for_rsvp',2,1);
    """ + release + tally + "SELECT state FROM hg_seat_queue;") == '0\noffered'
    for approval in ["address_visible_to='approved'", 'address_visible_to=NULL',
                     """settings='{"require_host_approval":true}'"""]:
        assert sql(service + fixture + 'UPDATE commander_home_games SET ' + approval + ';' + release + """
          SELECT count(*) FROM notifications WHERE message LIKE '%Awaiting Host Approval%' AND data->>'is_confirmed'='false';
        """) == '2'
    assert sql(service + fixture + """
       UPDATE commander_home_groups SET requires_approval=true;
    """ + release + """
       SELECT count(*) FROM notifications WHERE data->>'is_confirmed'='false';
       UPDATE commander_home_groups SET requires_approval=false;
    """) == '2'
    assert sql(service + fixture + """
       UPDATE commander_home_groups SET is_active=false;
    """ + release + tally + "UPDATE commander_home_groups SET is_active=true;") == '0'
    sql(service + fixture)
    with ThreadPoolExecutor(max_workers=2) as pool:
        answers = list(pool.map(sql, [service + promote] * 2))
        assert sorted(answers) == ['0','1'], answers
    assert sql(tally + "SELECT count(*) FROM commander_home_audit_log; SELECT is_confirmed FROM commander_home_rsvps WHERE user_id=who(4);") == '1\n1\nt'
    # While one applicant is being cancelled, skip their locked reply.
    sql(service + fixture)
    with subprocess.Popen([*base,db], text=True, env=env, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE) as worker:
        worker.stdin.write("BEGIN; UPDATE commander_home_rsvps SET response='no' WHERE user_id=who(4); SELECT 'held';\n")
        worker.stdin.flush()
        assert worker.stdout.readline().strip() == 'held'
        try:
            assert sql(service + promote + "SELECT user_id=who(5) FROM notifications;") == '1\nt'
        finally:
            worker.communicate('COMMIT;\n',timeout=30)
        assert worker.returncode == 0
    print('Queued offers, verified writes, approvals and concurrent requests passed')

    assert sql(service + fixture + """
        UPDATE commander_home_groups SET name='private words',description='private words',
          contact_phone='private number',website_url='private site',settings='{"private":"text"}',max_players=8;
        UPDATE commander_home_groups SET max_players=8;
        UPDATE commander_home_groups SET view_count=3;
        SELECT actor_id IS NULL, metadata->'before'='{"max_players":9}'::jsonb,
          metadata->'after'='{"max_players":8}'::jsonb,metadata::text NOT LIKE '%private%',
          metadata->'fields' ?& ARRAY['name','contact_phone','website_url','settings']
          FROM commander_home_audit_log WHERE action='group.settings_changed' AND target_id=who(1);
    """) == 't|t|t|t|t'
    assert sql("""SET test.role='authenticated'; SELECT set_config('test.uid',who(2)::text,false);
        UPDATE commander_home_groups SET is_private=true;
        BEGIN; UPDATE commander_home_groups SET is_private=false; ROLLBACK;
        SELECT count(*),count(*) FILTER(WHERE actor_id=who(2)) FROM commander_home_audit_log;
    """).endswith('\n2|1')
    print('Atomic history, attribution, privacy and no-op deduplication passed')


try:
    prove()
finally:
    run(admin, f'DROP DATABASE {db}')
