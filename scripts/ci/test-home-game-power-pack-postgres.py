#!/usr/bin/env python3
"""Home Games Power Pack PostgreSQL 17 proof: season archive/trophies, non-cash chip ledger,
atomic seat swaps, host-only reliability, mutual regulars, k-anonymous demand radar,
roll-call reply, and admin telemetry/duplicate merge."""
import json
import os
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / 'supabase/migrations'
TARGET = MIGRATIONS / '20261228210000_home_game_power_pack_and_hardening.sql'


def main():
    if not __debug__:
        raise SystemExit('Run without -O so all assertions are enabled')
    pg_bin = '/opt/homebrew/bin' if Path('/opt/homebrew/bin/initdb').exists() else ''
    initdb = str(Path(pg_bin) / 'initdb') if pg_bin else 'initdb'
    pg_ctl = str(Path(pg_bin) / 'pg_ctl') if pg_bin else 'pg_ctl'
    psql_bin = str(Path(pg_bin) / 'psql') if pg_bin else 'psql'

    tmp_base = os.environ.get('TMPDIR') or None
    with tempfile.TemporaryDirectory(dir=tmp_base) as d, tempfile.TemporaryDirectory(prefix='hgpp_') as sock:
        pgdata = os.path.join(d, 'pg')
        subprocess.run([initdb, '-D', pgdata, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'],
                       check=True, capture_output=True)
        subprocess.run([pg_ctl, '-D', pgdata, '-l', os.path.join(d, 'pg.log'),
                        '-o', f"-k {sock} -h '' -p 55451", 'start'], check=True, capture_output=True)
        try:
            def sql(text):
                proc = subprocess.run([psql_bin, '-XAtq', '-v', 'ON_ERROR_STOP=1', '-h', sock, '-p', '55451',
                                       '-U', 'postgres', 'postgres'], input=text, text=True, capture_output=True, timeout=120)
                if proc.returncode:
                    raise RuntimeError(proc.stdout + proc.stderr)
                return proc.stdout.strip()

            sql("""
            CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
            CREATE SCHEMA auth; CREATE SCHEMA smarter_private; CREATE SCHEMA extensions; CREATE SCHEMA realtime;
            CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT nullif(current_setting('test.uid',true),'')::uuid$$;
            CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$SELECT coalesce(nullif(current_setting('test.role',true),''),'authenticated')$$;
            CREATE TABLE public.commander_home_groups(
              id uuid PRIMARY KEY, owner_id uuid, name text DEFAULT 'Test Group',
              is_active boolean DEFAULT true, is_private boolean DEFAULT false,
              city text DEFAULT 'Oak Lawn', state text DEFAULT 'IL',
              created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.commander_home_games(
              id uuid PRIMARY KEY, group_id uuid, host_id uuid, status text DEFAULT 'scheduled',
              scheduled_date date DEFAULT current_date+1
            );
            CREATE TABLE public.commander_home_members(
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(), group_id uuid, user_id uuid,
              role text DEFAULT 'member', status text DEFAULT 'approved', banned_at timestamptz,
              display_name text DEFAULT 'Player', joined_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.commander_home_rsvps(
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(), game_id uuid, user_id uuid,
              response text, is_confirmed boolean DEFAULT true, seat_number int,
              checked_in_at timestamptz, UNIQUE(game_id, user_id)
            );
            CREATE TABLE public.commander_home_seat_reservations(
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(), seat_event_id uuid, table_id uuid,
              seat_number int, user_id uuid, is_guest boolean DEFAULT false, status text,
              released_at timestamptz, UNIQUE(table_id, seat_number)
            );
            CREATE TABLE public.commander_home_audit_log(
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(), group_id uuid, actor_id uuid,
              target_type text, target_id uuid, action text, metadata jsonb, created_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.hg_exchange(
              id uuid PRIMARY KEY DEFAULT gen_random_uuid(), game_id uuid, initiator uuid, recipient uuid,
              old_table uuid, new_table uuid, old_seat int, new_seat int, created_at timestamptz DEFAULT now(), state text DEFAULT 'pending'
            );
            CREATE TABLE public.hg_ticket(reservation uuid PRIMARY KEY, confirmed timestamptz);
            CREATE TABLE public.hg_saved_searches(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, value jsonb, alerts boolean DEFAULT true);
            CREATE TABLE public.notifications(user_id uuid, title text, link text);
            CREATE FUNCTION public.fn_emit_home_notification(p_u uuid,p_ty text,p_ti text,p_m text,p_l text,p_d jsonb,p_p text) RETURNS void LANGUAGE sql AS $$INSERT INTO public.notifications VALUES(p_u,p_ti,p_l)$$;
            CREATE FUNCTION public.hg_refresh_offers(uuid) RETURNS void LANGUAGE sql AS $$SELECT NULL::void$$;
            CREATE FUNCTION smarter_private.hg_board_signal(uuid) RETURNS void LANGUAGE sql AS $$SELECT NULL::void$$;
            """)

            sql(TARGET.read_text())

            sql("""
            CREATE FUNCTION who(n int) RETURNS uuid LANGUAGE sql AS $$SELECT lpad(n::text,32,'0')::uuid$$;
            INSERT INTO public.commander_home_groups(id, owner_id, name, is_private, city, state) VALUES
              (who(1), who(10), 'Midway Club', false, 'Oak Lawn', 'IL'),
              (who(2), who(10), 'Second Shared Club', false, 'Oak Lawn', 'IL'),
              (who(3), who(10), 'Duplicate Midway', false, 'Oak Lawn', 'IL');
            INSERT INTO public.commander_home_members(group_id, user_id, role, status, display_name) VALUES
              (who(1), who(10), 'owner', 'approved', 'Host'),
              (who(1), who(11), 'admin', 'approved', 'CoHost'),
              (who(1), who(12), 'member', 'approved', 'Ana'),
              (who(1), who(13), 'member', 'approved', 'Ben'),
              (who(2), who(12), 'member', 'approved', 'Ana'),
              (who(2), who(14), 'member', 'approved', 'Viewer'),
              (who(3), who(15), 'member', 'approved', 'DupMember');
            INSERT INTO public.commander_home_games(id, group_id, host_id, status, scheduled_date) VALUES
              (who(20), who(1), who(10), 'scheduled', current_date + 1),
              (who(21), who(1), who(10), 'completed', current_date - 3);
            INSERT INTO public.commander_home_rsvps(game_id, user_id, response, is_confirmed, seat_number, checked_in_at) VALUES
              (who(20), who(12), 'yes', true, 2, NULL),
              (who(20), who(13), 'yes', true, 7, NULL),
              (who(21), who(12), 'yes', true, 2, now() - interval '3 days'),
              (who(21), who(13), 'yes', true, 5, NULL);
            INSERT INTO public.commander_home_seat_reservations(id, seat_event_id, table_id, seat_number, user_id, status) VALUES
              (who(31), who(20), who(40), 2, who(12), 'reserved'),
              (who(32), who(20), who(40), 7, who(13), 'reserved');
            """)

            # 1. Season archive + Champion trophy + player trophies
            res = json.loads(sql("SELECT set_config('test.uid', who(11)::text, false); SELECT public.hg_archive_season(who(1), 'Winter 2026', '2026-01-01', '2026-03-31', jsonb_build_array(jsonb_build_object('user_id', who(12), 'name', 'Ana', 'score', 42)));").splitlines()[-1])
            assert res['ok'] is True and res['champion_user_id'] == sql('SELECT who(12)::text;')
            hist = json.loads(sql("SELECT set_config('test.uid', who(12)::text, false); SELECT public.hg_list_season_history(who(1));").splitlines()[-1])
            assert len(hist['seasons']) == 1 and len(hist['trophies']) == 1
            pt = json.loads(sql("SELECT set_config('test.uid', who(12)::text, false); SELECT public.hg_player_trophies(who(12));").splitlines()[-1])
            assert pt['trophies'][0]['badge_key'] == 'season_champion'

            # 2. Non-cash chip ledger: ordinary member denied upsert, co-host allowed, discrepancy computed
            try:
                sql("SELECT set_config('test.uid', who(12)::text, false); SELECT public.hg_chip_ledger(who(20), 'upsert', jsonb_build_object('user_id', who(12), 'starting_chips', 5000));")
                raise AssertionError('Expected HOST_ONLY for member chip ledger upsert')
            except RuntimeError as err:
                assert 'HOST_ONLY' in str(err)
            sql("SELECT set_config('test.uid', who(11)::text, false); SELECT public.hg_chip_ledger(who(20), 'upsert', jsonb_build_object('user_id', who(12), 'player_name', 'Ana', 'starting_chips', 5000, 'rebuy_count', 1, 'rebuy_chips', 5000, 'final_chips', 12500));")
            led = json.loads(sql("SELECT set_config('test.uid', who(11)::text, false); SELECT public.hg_chip_ledger(who(20), 'upsert', jsonb_build_object('user_id', who(13), 'player_name', 'Ben', 'starting_chips', 5000, 'rebuy_count', 0, 'rebuy_chips', 0, 'final_chips', 2500));").splitlines()[-1])
            assert led['total_in'] == 15000 and led['total_out'] == 15000 and led['discrepancy'] == 0
            # Player read only sees own row
            p_led = json.loads(sql("SELECT set_config('test.uid', who(12)::text, false); SELECT public.hg_chip_ledger(who(20), 'read');").splitlines()[-1])
            assert len(p_led['entries']) == 1 and p_led['entries'][0]['net_chips'] == 2500

            # 3. Atomic player-to-player seat swap
            req = json.loads(sql("SELECT set_config('test.uid', who(12)::text, false); SELECT public.hg_seat_swap(who(20), 'request', jsonb_build_object('target_reservation', who(32)));").splitlines()[-1])
            swap_id = req['swap_id']
            acc = json.loads(sql(f"SELECT set_config('test.uid', who(13)::text, false); SELECT public.hg_seat_swap(who(20), 'accept', jsonb_build_object('swap_id', '{swap_id}'));").splitlines()[-1])
            assert acc['swapped'] is True
            assert sql('SELECT seat_number FROM public.commander_home_seat_reservations WHERE id=who(31);') == '7'
            assert sql('SELECT seat_number FROM public.commander_home_seat_reservations WHERE id=who(32);') == '2'

            # 4. Host-only reliability signal (member denied, host allowed)
            try:
                sql("SELECT set_config('test.uid', who(12)::text, false); SELECT public.hg_member_reliability(who(1));")
                raise AssertionError('Expected HOST_ONLY for member reliability read')
            except RuntimeError as err:
                assert 'HOST_ONLY' in str(err)
            rel = json.loads(sql("SELECT set_config('test.uid', who(10)::text, false); SELECT public.hg_member_reliability(who(1));").splitlines()[-1])
            by_u = {m['user_id']: m for m in rel['members']}
            assert by_u[sql('SELECT who(12)::text;')]['reliability_pct'] == 100
            assert by_u[sql('SELECT who(13)::text;')]['no_shows'] == 1

            # 5. Mutual regulars count (who(14) shares who(2) with who(12))
            mut = json.loads(sql("SELECT set_config('test.uid', who(14)::text, false); SELECT public.hg_mutual_regulars(who(1));").splitlines()[-1])
            assert mut['mutual_count'] == 1

            # 6. Attribution + Local Demand Radar k >= 3 k-anonymity floor
            sql("SELECT set_config('test.uid', who(12)::text, false); SELECT public.hg_record_attribution(who(1), 'qr_poster', 'rsvp', who(20));")
            sql("""
            INSERT INTO public.hg_saved_searches(user_id, value, alerts) VALUES
              (who(50), '{"state":"IL","game_type":"nlhe"}'::jsonb, true),
              (who(51), '{"state":"IL","game_type":"nlhe"}'::jsonb, true),
              (who(52), '{"state":"IL","game_type":"nlhe"}'::jsonb, true),
              (who(53), '{"state":"IL","game_type":"plo"}'::jsonb, true),
              (who(54), '{"state":"IL","game_type":"plo"}'::jsonb, true);
            """)
            radar = json.loads(sql("SELECT set_config('test.uid', who(10)::text, false); SELECT public.hg_local_demand_radar(who(1));").splitlines()[-1])
            assert radar['demand'] == [{'game_type': 'nlhe', 'interested_players': 3}], f"k<3 plo bucket leaked: {radar['demand']}"
            assert radar['attribution'][0]['source'] == 'qr_poster' and radar['attribution'][0]['rsvps'] == 1

            # 7. Pre-game roll call: still_coming then release_seat
            rc1 = json.loads(sql("SELECT set_config('test.uid', who(12)::text, false); SELECT public.hg_roll_call_reply(who(20), 'still_coming');").splitlines()[-1])
            assert rc1['decision'] == 'still_coming'
            rc2 = json.loads(sql("SELECT set_config('test.uid', who(13)::text, false); SELECT public.hg_roll_call_reply(who(20), 'release_seat');").splitlines()[-1])
            assert rc2['released'] is True
            assert sql("SELECT status FROM public.commander_home_seat_reservations WHERE id=who(32);") == 'released'

            # 8. Admin launch telemetry + duplicate merge (service_role only)
            try:
                sql("SELECT set_config('test.role', 'authenticated', false); SELECT public.hg_admin_launch_telemetry(14);")
                raise AssertionError('Expected SERVICE_ROLE_ONLY')
            except RuntimeError as err:
                assert 'SERVICE_ROLE_ONLY' in str(err)
            tel = json.loads(sql("SELECT set_config('test.role', 'service_role', false); SELECT public.hg_admin_launch_telemetry(14);").splitlines()[-1])
            assert tel['ok'] is True and tel['active_public_groups'] >= 2
            mrg = json.loads(sql("SELECT set_config('test.role', 'service_role', false); SELECT public.hg_admin_merge_duplicate_group(who(3), who(1), who(99), 'Verified duplicate Midway club listing');").splitlines()[-1])
            assert mrg['ok'] is True and mrg['members_moved'] == 1
            assert sql('SELECT is_active FROM public.commander_home_groups WHERE id=who(3);') == 'f'

            for line in TARGET.read_text().splitlines():
                if line.startswith('-- @live-proof:'):
                    expr = line.split('-- @live-proof:', 1)[1].strip()
                    assert sql(f'SELECT ({expr});') == 't', expr

            print('Home Games Power Pack PostgreSQL 17 proofs passed.')
        finally:
            subprocess.run([pg_ctl, '-D', pgdata, 'stop', '-m', 'immediate'], capture_output=True)


if __name__ == '__main__':
    main()
