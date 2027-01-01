#!/usr/bin/env python3
"""Home Games co-host/backup floor authority, transfer, archive, false-positive age review, and actor history on disposable PostgreSQL 17."""
import os
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / 'supabase/migrations'
TARGET = MIGRATIONS / '20261228162500_home_game_cohost_floor_transfer_archive_and_history.sql'


def main():
    if not __debug__:
        raise SystemExit('Run without -O so all assertions are enabled')
    pg_bin = '/opt/homebrew/bin' if Path('/opt/homebrew/bin/initdb').exists() else ''
    initdb = str(Path(pg_bin) / 'initdb') if pg_bin else 'initdb'
    pg_ctl = str(Path(pg_bin) / 'pg_ctl') if pg_bin else 'pg_ctl'
    psql_bin = str(Path(pg_bin) / 'psql') if pg_bin else 'psql'

    tmp_base = os.environ.get('TMPDIR') or None
    with tempfile.TemporaryDirectory(dir=tmp_base) as d, tempfile.TemporaryDirectory(prefix='hgs_') as sock:
        pgdata = os.path.join(d, 'pg')
        subprocess.run([initdb, '-D', pgdata, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'],
                       check=True, capture_output=True)
        subprocess.run([pg_ctl, '-D', pgdata, '-l', os.path.join(d, 'pg.log'),
                        '-o', f"-k {sock} -h '' -p 55449", 'start'], check=True, capture_output=True)
        try:
            def sql(text):
                proc = subprocess.run([psql_bin, '-XAtq', '-v', 'ON_ERROR_STOP=1', '-h', sock, '-p', '55449',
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
              id uuid PRIMARY KEY, owner_id uuid, name text DEFAULT 'Test Group', description text, tagline text,
              is_active boolean DEFAULT true, is_private boolean DEFAULT false, requires_approval boolean DEFAULT true,
              city text, state text, zip_code text, latitude numeric, longitude numeric, timezone text DEFAULT 'America/Chicago',
              default_game_type text, default_stakes text, typical_buyin_min int, typical_buyin_max int, max_players int DEFAULT 9,
              typical_day text, typical_time time, frequency text, cover_photo_url text, profile_photo_url text, tags text[],
              auto_generate_games boolean, auto_generate_weeks_ahead int, auto_ban_after_flakes int, is_21_plus boolean,
              is_charity boolean, charity_beneficiary text, smoking_policy text, messenger_conversation_id uuid, settings jsonb,
              contact_phone text, website_url text, last_activity_at timestamptz DEFAULT now(),
              created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
            );
            CREATE TABLE public.commander_home_games(id uuid PRIMARY KEY, group_id uuid, host_id uuid, status text DEFAULT 'scheduled', scheduled_date date DEFAULT current_date+1, start_time time DEFAULT '19:00', timezone text, format text DEFAULT 'cash', game_type text DEFAULT 'nlhe', stakes text DEFAULT '1/2', buyin_min int DEFAULT 100, buyin_max int DEFAULT 300, max_players int DEFAULT 9, allow_guests boolean DEFAULT true, guest_limit int DEFAULT 1, rsvps_closed boolean DEFAULT false, rsvp_closes_at timestamptz);
            CREATE TABLE public.commander_home_members(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), group_id uuid, user_id uuid, role text, status text, banned_at timestamptz, can_host boolean DEFAULT false, display_name text, is_roster_only boolean DEFAULT false, joined_at timestamptz DEFAULT now(), created_at timestamptz DEFAULT now());
            CREATE TABLE public.commander_home_rsvps(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), game_id uuid, user_id uuid, response text, is_confirmed boolean DEFAULT true, seat_number int, checked_in_at timestamptz, checked_in_by uuid, bringing_guests int DEFAULT 0, UNIQUE(game_id, user_id));
            CREATE TABLE public.commander_home_game_tables(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), game_id uuid, table_number int, max_seats int, status text);
            CREATE TABLE public.commander_home_seat_reservations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), seat_event_id uuid, table_id uuid, seat_number int, user_id uuid, member_id uuid, guest_name text, is_guest boolean DEFAULT false, claimed_by_user_id uuid, status text, seated_at timestamptz, arrival_at timestamptz, released_at timestamptz, late_until timestamptz);
            CREATE TABLE public.commander_home_seats(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), game_id uuid, table_id uuid, seat_number int, user_id uuid, player_name text, status text, seated_at timestamptz, away_since timestamptz, reservation_id uuid);
            CREATE TABLE public.commander_home_audit_log(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), group_id uuid, actor_id uuid, target_type text, target_id uuid, action text, metadata jsonb, created_at timestamptz DEFAULT clock_timestamp());
            CREATE TABLE public.hg_game_seat_rules(game_id uuid PRIMARY KEY, allocation text DEFAULT 'fifo', rolling boolean DEFAULT false, transfers boolean DEFAULT true, paused boolean DEFAULT false, offer_minutes int DEFAULT 10, arrival_minutes int DEFAULT 0, layouts jsonb DEFAULT '{}'::jsonb);
            CREATE TABLE public.hg_seat_queue(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), game_id uuid, user_id uuid, state text, joined_at timestamptz, approved_at timestamptz, ready_at timestamptz, offer_id uuid, offered_until timestamptz, table_id uuid, seat_number int, UNIQUE(game_id, user_id));
            CREATE TABLE public.hg_seat_preferences(group_id uuid, user_id uuid, preferred int, near_friends boolean, accessible boolean, PRIMARY KEY(group_id, user_id));
            CREATE TABLE public.hg_second_table(game_id uuid, user_id uuid, PRIMARY KEY(game_id, user_id));
            CREATE TABLE public.hg_ticket(reservation uuid PRIMARY KEY, admission xid8, eta timestamptz, away_since timestamptz, relief timestamptz, confirm_by timestamptz, confirmed timestamptz, requested timestamptz, access_request boolean DEFAULT false);
            CREATE TABLE public.hg_exchange(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), game_id uuid, initiator uuid, recipient uuid, old_table uuid, new_table uuid, old_seat int, new_seat int, created_at timestamptz DEFAULT now(), state text DEFAULT 'pending');
            CREATE TABLE public.hg_plans(game_id uuid PRIMARY KEY, helper uuid, updated_at timestamptz DEFAULT now());
            CREATE TABLE public.hg_member_changes(id bigserial PRIMARY KEY, group_id uuid, member_id uuid, state text, review_after timestamptz, changed_at timestamptz DEFAULT now());
            CREATE TABLE public.hg_anniversary(member_id uuid PRIMARY KEY);
            CREATE TABLE public.hg_age_flags(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, group_id uuid, flagged_by uuid, note text, alert_event_id bigint, reviewed_at timestamptz, reviewed_by uuid, outcome text);
            CREATE TABLE public.operational_alert_events(id bigserial PRIMARY KEY, source text, event_key text, status text, payload jsonb DEFAULT '{}'::jsonb);
            CREATE TABLE public.notifications(user_id uuid, link text, title text);
            CREATE FUNCTION public.fn_emit_home_notification(p_u uuid,p_ty text,p_ti text,p_m text,p_l text,p_d jsonb,p_p text) RETURNS void LANGUAGE sql AS $$INSERT INTO public.notifications VALUES(p_u,p_l,p_ti)$$;
            CREATE FUNCTION public.fn_record_operational_alert(text,text,text,text,text,jsonb) RETURNS bigint LANGUAGE sql AS $$SELECT 1::bigint$$;
            CREATE FUNCTION public.fn_hg_caller_display_name(uuid) RETURNS text LANGUAGE sql AS $$SELECT 'Player'::text$$;
            CREATE FUNCTION public.hg_refresh_offers(uuid) RETURNS void LANGUAGE sql AS $$SELECT NULL::void$$;
            CREATE FUNCTION public.rpc_hg_claim_seat(uuid,int,boolean) RETURNS void LANGUAGE sql AS $$SELECT NULL::void$$;
            CREATE FUNCTION public.rpc_hg_create_table(uuid,text,text,text,int,int,int,text) RETURNS uuid LANGUAGE sql AS $$SELECT gen_random_uuid()$$;
            CREATE FUNCTION smarter_private.hg_deliver_alert(uuid,uuid,text,text,text,text,text,uuid,uuid,uuid,boolean,timestamptz) RETURNS void LANGUAGE sql AS $$SELECT NULL::void$$;
            CREATE FUNCTION realtime.send(jsonb,text,text,boolean) RETURNS void LANGUAGE sql AS $$SELECT NULL::void$$;
            CREATE FUNCTION smarter_private.hg_check_allocation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions AS $$
            BEGIN
             IF NEW.status NOT IN ('reserved','seated') OR
               (TG_OP='UPDATE' AND OLD.status IN ('reserved','seated') AND OLD.seat_event_id=NEW.seat_event_id AND OLD.user_id IS NOT DISTINCT FROM NEW.user_id)
             THEN RETURN NEW; END IF;
             IF EXISTS(SELECT 1 FROM public.hg_game_seat_rules WHERE game_id=NEW.seat_event_id AND allocation<>'fifo')
              AND NOT EXISTS(SELECT 1 FROM public.hg_seat_queue WHERE game_id=NEW.seat_event_id AND user_id=NEW.user_id
                AND state='claiming' AND table_id=NEW.table_id AND seat_number=NEW.seat_number)
              AND NOT EXISTS(SELECT 1 FROM public.hg_exchange WHERE game_id=NEW.seat_event_id AND initiator=NEW.id AND state='moving')
              AND NOT EXISTS(SELECT 1 FROM public.commander_home_games e JOIN public.commander_home_groups h ON h.id=e.group_id
                WHERE e.id=NEW.seat_event_id AND auth.uid() IN (e.host_id,h.owner_id) AND NEW.claimed_by_user_id=auth.uid() AND
                  (NEW.is_guest OR NEW.user_id IS DISTINCT FROM auth.uid()))
             THEN RAISE EXCEPTION 'SEAT_OFFER_REQUIRED'; END IF;
             RETURN NEW;
            END $$;
            """)

            m_sig = (MIGRATIONS / '20261217183340_home_game_one_board_signal.sql').read_text()
            sql(m_sig[m_sig.index('CREATE FUNCTION smarter_private.hg_board_signal'):m_sig.index('DO $post$')])
            sql('CREATE TRIGGER hg_record_access AFTER INSERT OR UPDATE OR DELETE ON public.commander_home_members FOR EACH ROW EXECUTE FUNCTION public.hg_access_change();')
            m_lin = (MIGRATIONS / '20261217183505_home_game_stale_move_is_refused.sql').read_text()
            sql(m_lin[m_lin.index('CREATE OR REPLACE FUNCTION public.hg_lineup_action'):m_lin.index('DO $post$')])
            m_r3 = (MIGRATIONS / '20261218041100_home_game_round3.sql').read_text()
            for fn_start, fn_end in [
                ('CREATE FUNCTION smarter_private.hg_move_ownership', 'REVOKE ALL ON FUNCTION smarter_private.hg_move_ownership'),
                ('CREATE FUNCTION smarter_private.hg_resolve_page', 'REVOKE ALL ON FUNCTION smarter_private.hg_resolve_page'),
                ('CREATE FUNCTION public.hg_review_age_flag', 'REVOKE ALL ON FUNCTION public.hg_review_age_flag'),
                ('CREATE FUNCTION public.hg_transfer_group', 'REVOKE ALL ON FUNCTION public.hg_transfer_group'),
            ]:
                sql(m_r3[m_r3.index(fn_start):m_r3.index(fn_end)])
            sql((MIGRATIONS / '20261227204101_home_game_atomic_settings_history.sql').read_text())

            sql("""
            CREATE FUNCTION who(n int) RETURNS uuid LANGUAGE sql AS $$SELECT lpad(n::text,32,'0')::uuid$$;
            INSERT INTO public.commander_home_groups(id, owner_id, name, timezone, max_players, updated_at)
              VALUES (who(1), who(2), 'Preserved Name', 'America/Chicago', 9, '2026-12-28T10:00:00Z');
            INSERT INTO public.commander_home_members(id, group_id, user_id, role, status) VALUES
              (who(102), who(1), who(2), 'owner', 'approved'),
              (who(103), who(1), who(3), 'admin', 'approved'),
              (who(104), who(1), who(4), 'member', 'approved'),
              (who(105), who(1), who(5), 'member', 'approved');
            INSERT INTO public.commander_home_games(id, group_id, host_id, status) VALUES (who(11), who(1), who(2), 'in_progress');
            INSERT INTO public.hg_plans(game_id, helper) VALUES (who(11), who(4));
            INSERT INTO public.commander_home_game_tables(id, game_id, table_number, max_seats, status) VALUES (who(20), who(11), 1, 9, 'open_for_rsvp');
            INSERT INTO public.commander_home_rsvps(game_id, user_id, response, seat_number) VALUES (who(11), who(5), 'yes', 2);
            INSERT INTO public.commander_home_seat_reservations(id, seat_event_id, table_id, seat_number, user_id, member_id, status)
              VALUES (who(30), who(11), who(20), 2, who(5), who(105), 'reserved');
            """)

            # Prove pre-migration failure for co-host floor action
            try:
                sql("SELECT set_config('test.uid', who(3)::text, false); SELECT public.hg_lineup_action(who(11), 'move', jsonb_build_object('reservation', who(30), 'table', who(20), 'seat', 5));")
                raise AssertionError('Expected HOST_ONLY before migration')
            except RuntimeError as err:
                assert 'HOST_ONLY' in str(err), err

            # Install migration
            sql(TARGET.read_text())

            # Prove co-host & backup helper floor actions, helper purge on ban, post-completion check-in, transfer, age flag override, actor patch, and archive/reactivate
            assert sql("SELECT set_config('test.uid', who(3)::text, false); SELECT public.hg_lineup_action(who(11), 'move', jsonb_build_object('reservation', who(30), 'table', who(20), 'seat', 5))->>'ok';").endswith('true')
            assert sql("SELECT set_config('test.uid', who(4)::text, false); SELECT public.hg_lineup_action(who(11), 'move', jsonb_build_object('reservation', who(30), 'table', who(20), 'seat', 7, 'from', jsonb_build_object('table', who(20), 'seat', 5)))->>'ok';").endswith('true')
            sql("UPDATE public.commander_home_members SET status='banned', banned_at=now() WHERE user_id=who(4);")
            assert sql('SELECT helper IS NULL FROM public.hg_plans WHERE game_id=who(11);') == 't'
            sql("UPDATE public.commander_home_games SET status='completed' WHERE id=who(11);")
            assert sql("SELECT set_config('test.uid', who(3)::text, false); SELECT public.hg_lineup_action(who(11), 'checkin', jsonb_build_object('reservation', who(30)))->>'ok';").endswith('true')
            assert sql('SELECT checked_in_at IS NOT NULL FROM public.commander_home_rsvps WHERE game_id=who(11) AND user_id=who(5);') == 't'

            sql("INSERT INTO public.commander_home_games(id, group_id, host_id, status) VALUES (who(12), who(1), who(2), 'scheduled');")
            sql("SELECT set_config('test.uid', who(2)::text, false); SELECT public.hg_transfer_group(who(1), who(3));")
            assert sql('SELECT host_id=who(3) FROM public.commander_home_games WHERE id=who(12);') == 't'
            assert sql('SELECT link FROM public.notifications WHERE user_id=who(3) LIMIT 1;') == '/hub/commander/home-games/' + sql('SELECT who(1)::text;')

            sql("SELECT set_config('test.role', 'service_role', false); SELECT set_config('test.uid', '', false); SELECT public.hg_transfer_group(who(1), who(5));")
            assert sql('SELECT owner_id=who(5) FROM public.commander_home_groups WHERE id=who(1);') == 't'

            sql("INSERT INTO public.hg_age_flags(id, user_id, group_id, flagged_by, reviewed_at, reviewed_by, outcome) VALUES (who(40), who(4), who(1), who(5), now(), who(99), 'confirmed');")
            sql("SELECT set_config('test.role', 'service_role', false); SELECT public.hg_review_age_flag(who(40), 'cleared', who(99));")
            assert sql('SELECT outcome FROM public.hg_age_flags WHERE id=who(40);') == 'cleared'

            cur_ts = sql('SELECT updated_at::text FROM public.commander_home_groups WHERE id=who(1);')
            assert sql(f"SELECT set_config('test.role', 'service_role', false); SELECT (public.hg_apply_group_patch(who(1), who(5), '{cur_ts}'::timestamptz, who(3), '{{\"max_players\":8,\"updated_at\":\"2026-12-28T12:00:00Z\"}}'::jsonb)->>'max_players')::int;").endswith('8')
            assert sql("SELECT name || '|' || timezone FROM public.commander_home_groups WHERE id=who(1);") == 'Preserved Name|America/Chicago'
            assert sql("SELECT actor_id=who(3) FROM public.commander_home_audit_log WHERE action='group.settings_changed' ORDER BY created_at DESC LIMIT 1;") == 't'

            assert sql("SELECT set_config('test.role', 'authenticated', false); SELECT set_config('test.uid', who(5)::text, false); SELECT (public.hg_set_group_active(who(1), false)->>'is_active')::boolean;").endswith('f')
            assert sql("SELECT set_config('test.role', 'authenticated', false); SELECT set_config('test.uid', who(5)::text, false); SELECT (public.hg_set_group_active(who(1), true)->>'is_active')::boolean;").endswith('t')

            for line in TARGET.read_text().splitlines():
                if line.startswith('-- @live-proof:'):
                    expr = line.split('-- @live-proof:', 1)[1].strip()
                    assert sql(f'SELECT ({expr});') == 't', expr
            print('Home Games co-host floor, transfer, archive, age-flag override and actor history proofs passed.')
        finally:
            subprocess.run([pg_ctl, '-D', pgdata, 'stop', '-m', 'immediate'], capture_output=True)


if __name__ == '__main__':
    main()
