#!/usr/bin/env python3
"""Disposable PostgreSQL 17 proofs for 20261229004500_home_game_phase3_supercharge.sql."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PHASE2 = ROOT / "supabase/migrations/20261228210000_home_game_power_pack_and_hardening.sql"
TARGET = ROOT / "supabase/migrations/20261229004500_home_game_phase3_supercharge.sql"


def find_pg_bin() -> Path:
    for candidate in (
        Path("/opt/homebrew/opt/postgresql@17/bin"),
        Path("/usr/local/opt/postgresql@17/bin"),
        Path("/usr/lib/postgresql/17/bin"),
    ):
        if (candidate / "initdb").exists():
            return candidate
    found = shutil.which("initdb")
    if found:
        return Path(found).parent
    raise RuntimeError("PostgreSQL 17 binaries not found")


def main() -> None:
    pg_bin = find_pg_bin()
    base_tmp = os.environ.get("TMPDIR") or tempfile.gettempdir()
    with tempfile.TemporaryDirectory(prefix="p3-", dir=base_tmp) as tmp:
        data_dir = Path(tmp) / "d"
        sock_dir = Path(tmp)
        subprocess.run(
            [str(pg_bin / "initdb"), "-D", str(data_dir), "-U", "postgres", "--no-locale", "-E", "UTF8"],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        pg_ctl = str(pg_bin / "pg_ctl")
        subprocess.run(
            [pg_ctl, "-D", str(data_dir), "-o", f"-k {sock_dir} -h ''", "-l", str(Path(tmp) / "pg.log"), "start"],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        try:
            def sql(stmt: str) -> str:
                proc = subprocess.run(
                    [str(pg_bin / "psql"), "-h", str(sock_dir), "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-At", "-c", stmt],
                    text=True,
                    capture_output=True,
                )
                if proc.returncode != 0:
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

            sql(PHASE2.read_text())
            sql(TARGET.read_text())
            sql((TARGET.parent / "20261229085443_hg_sanitize_public_text_invoker.sql").read_text())
            assert sql("SELECT NOT prosecdef FROM pg_proc WHERE oid = 'public.hg_sanitize_public_text(text)'::regprocedure") == "t"
            assert sql("SELECT NOT has_function_privilege('anon', 'public.hg_sanitize_public_text(text)', 'EXECUTE')") == "t"


            sql("""
            CREATE FUNCTION who(n int) RETURNS uuid LANGUAGE sql AS $$SELECT lpad(n::text,32,'0')::uuid$$;
            INSERT INTO public.commander_home_groups(id, owner_id, name, is_private, city, state) VALUES
              (who(1), who(10), 'Midway Club', false, 'Oak Lawn', 'IL');
            INSERT INTO public.commander_home_games(id, group_id, host_id, status, scheduled_date) VALUES
              (who(101), who(1), who(10), 'scheduled', current_date + 2);
            INSERT INTO public.commander_home_members(group_id, user_id, role, status, display_name) VALUES
              (who(1), who(10), 'owner', 'approved', 'Host Dan'),
              (who(1), who(11), 'admin', 'approved', 'CoHost Sam'),
              (who(1), who(12), 'member', 'approved', 'Regular Alex');
            INSERT INTO public.commander_home_rsvps(game_id, user_id, response, is_confirmed) VALUES
              (who(101), who(12), 'waitlist', false);
            """)

            def call_json(setup_sql: str, select_sql: str) -> dict:
                out = sql(f"BEGIN; {setup_sql}; {select_sql}; COMMIT;")
                for line in reversed(out.splitlines()):
                    line = line.strip()
                    if line.startswith("{"):
                        return json.loads(line)
                raise RuntimeError(f"No JSON output from: {select_sql}\nGot: {out}")

            # 1. Server-side privacy sanitizer
            sanitized = sql("SET ROLE authenticated; SELECT public.hg_sanitize_public_text('Come to 4250 W 95th St Apt 4B or https://maps.google.com/?q=1 call 312-555-0199');")
            assert "4250" not in sanitized and "maps.google" not in sanitized and "312-555-0199" not in sanitized, sanitized

            # 2. Potluck add & player claim
            res = call_json("SET LOCAL test.uid = '00000000-0000-0000-0000-000000000010'", "SELECT public.hg_potluck_manage(who(101), 'add', '{\"label\":\"Pizza & Ice\"}'::jsonb)")
            assert res["ok"] and len(res["items"]) == 1, res
            item_id = res["items"][0]["id"]
            res2 = call_json("SET LOCAL test.uid = '00000000-0000-0000-0000-000000000012'", f"SELECT public.hg_potluck_manage(who(101), 'claim', '{{\"item_id\":\"{item_id}\",\"player_name\":\"Alex\"}}'::jsonb)")
            assert res2["items"][0]["claimed_name"] == "Alex", res2

            # 3. Private host-only notes & VIP regular flag
            nres = call_json("SET LOCAL test.uid = '00000000-0000-0000-0000-000000000010'", "SELECT public.hg_member_private_note(who(1), 'upsert', '{\"member_user_id\":\"00000000-0000-0000-0000-000000000012\",\"note\":\"Prefers PLO\",\"tags\":[\"brings drinks\"],\"vip_regular\":true}'::jsonb)")
            assert nres["ok"] and nres["notes"][0]["vip_regular"] is True, nres

            # 4. Sub-host 1-night handoff
            sres = call_json("SET LOCAL test.uid = '00000000-0000-0000-0000-000000000010'", "SELECT public.hg_subhost_handoff(who(101), 'assign', '{\"subhost_user_id\":\"00000000-0000-0000-0000-000000000011\",\"hours\":8}'::jsonb)")
            assert sres["ok"] and len(sres["active_subhosts"]) == 1, sres

            # 5. Local request board sanitizes PII server-side
            lres = call_json("SET LOCAL test.uid = '00000000-0000-0000-0000-000000000012'", "SELECT public.hg_local_game_requests('create', '{\"city\":\"Oak Lawn\",\"state\":\"IL\",\"game_type\":\"PLO\",\"stakes\":\"$1/$2\",\"preferred_day\":\"Thursday\",\"notes\":\"Near 123 Main St call 708-555-1234\"}'::jsonb)")
            assert lres["ok"] and "123 Main St" not in lres["sanitized_notes"] and "708-555-1234" not in lres["sanitized_notes"], lres

            # 6. Waitlist auto-offer 30-min countdown & claim
            ores = call_json("SET LOCAL test.uid = '00000000-0000-0000-0000-000000000010'", "SELECT public.hg_waitlist_offer(who(101), 'offer', '{\"user_id\":\"00000000-0000-0000-0000-000000000012\",\"minutes\":30}'::jsonb)")
            offer_id = ores["offers"][0]["id"]
            cres = call_json("SET LOCAL test.uid = '00000000-0000-0000-0000-000000000012'", f"SELECT public.hg_waitlist_offer(who(101), 'claim', '{{\"offer_id\":\"{offer_id}\"}}'::jsonb)")
            assert cres["offers"][0]["status"] == "claimed", cres

            # 7. Member self-exit clears future RSVP & private note
            eres = call_json("SET LOCAL test.uid = '00000000-0000-0000-0000-000000000012'", "SELECT public.hg_member_self_exit(who(1))")
            assert eres["ok"] and eres["left"] is True and eres["future_rsvps_cleared"] == 1, eres

            # 8. Admin channel cohorts (service_role)
            ares = call_json("SET LOCAL test.role = 'service_role'", "SELECT public.hg_admin_channel_cohorts(30)")
            assert ares["ok"] and ares["cohorts"]["open_local_requests"] == 1, ares

            print("Home Games Phase 3 PostgreSQL 17 proofs passed.")
        finally:
            subprocess.run([pg_ctl, "-D", str(data_dir), "stop", "-m", "immediate"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


if __name__ == "__main__":
    main()
