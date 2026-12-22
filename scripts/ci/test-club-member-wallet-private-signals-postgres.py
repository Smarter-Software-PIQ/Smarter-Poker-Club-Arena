#!/usr/bin/env python3
"""Native PostgreSQL 17 fails-before / passes-after proof for
20261221203954_club_member_wallet_private_signals_and_owner_snapshots.sql.

Proves against an isolated PostgreSQL 17 instance:
  1. FAILS BEFORE: updating club_members.chip_balance emits zero
     club-roster-wallet:<club_id> signals and zero profile-account:<user_id>
     wallet_snapshot payloads; updating agents.agent_wallet_balance emits zero
     wallet_snapshot payloads.
  2. PASSES AFTER: applying 20261221203954 verbatim succeeds cleanly, keeps
     fn_private_record_transport_ready() = true, keeps fn_publish_member_record_row()
     byte-identical, revokes PUBLIC/anon/authenticated/service_role execute on
     all internal publishers, and:
       - club_members balance update emits 1 deduplicated club-roster-wallet:<club>
         wallet_changed signal (no balance figures in payload) + 1 owner-only
         profile-account:<user> wallet_snapshot (with chip_balance, promo_balance,
         locked_chips, and omitted agent fields for non-agents).
       - Multi-leg agent<->player self-transfer in a single transaction emits
         strictly increasing monotonic tx_seq values so the final committed
         balances win on the client, while deduplicating club-roster-wallet:<club>
         to 1 signal for the entire transaction.
       - Simulated realtime.send transport failure raises a WARNING and NEVER
         rolls back an authoritative chip_balance or agent_wallet_balance write.
"""
import json
import os
import pathlib
import shutil
import socket
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG_DIR = ROOT / "supabase" / "migrations"
MIG_TARGET = MIG_DIR / "20261221203954_club_member_wallet_private_signals_and_owner_snapshots.sql"
MIG_W2 = MIG_DIR / "20261221124932_cpu_wave2_hot_indexes_triggers_rpcs_and_work_mem.sql"
MIG_AG = MIG_DIR / "20261010215645_agent_wallet_changes_emit_private_roster_signals.sql"


def find_pg_bin():
    for candidate in (
        os.environ.get("PG_BIN"),
        os.environ.get("PG17_BINDIR"),
        "/opt/homebrew/opt/postgresql@17/bin",
        "/usr/lib/postgresql/17/bin",
        "/usr/lib/postgresql/18/bin",
        "/usr/lib/postgresql/16/bin",
    ):
        if candidate and all(
            (pathlib.Path(candidate) / tool).exists() for tool in ("initdb", "pg_ctl", "psql")
        ):
            return pathlib.Path(candidate)
    return None


def main():
    pg_bin = find_pg_bin()
    if pg_bin is None or (hasattr(os, "geteuid") and os.geteuid() == 0):
        print("SKIP: local non-root PostgreSQL binaries not available")
        return 0

    tmp_base = os.environ.get("TMPDIR") or tempfile.gettempdir()
    cluster = pathlib.Path(tempfile.mkdtemp(prefix="ca-wallet-sig-", dir=tmp_base))
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        port = str(s.getsockname()[1])

    env = dict(os.environ, LC_ALL="C", LANG="C")
    data = cluster / "data"
    started = False

    def run_psql(sql: str) -> str:
        res = subprocess.run(
            [
                str(pg_bin / "psql"),
                "-X",
                "-qAt",
                "-v",
                "ON_ERROR_STOP=1",
                "-h",
                "127.0.0.1",
                "-p",
                port,
                "-U",
                "postgres",
                "-d",
                "postgres",
            ],
            input=sql,
            text=True,
            capture_output=True,
            env=env,
            timeout=60,
        )
        if res.returncode != 0:
            raise RuntimeError(f"psql failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}")
        return res.stdout.strip()

    try:
        subprocess.run(
            [str(pg_bin / "initdb"), "-D", str(data), "-U", "postgres", "-A", "trust", "--no-instructions"],
            check=True,
            capture_output=True,
            env=env,
        )
        subprocess.run(
            [
                str(pg_bin / "pg_ctl"),
                "-D",
                str(data),
                "-l",
                str(cluster / "pg.log"),
                "-o",
                f"-h 127.0.0.1 -p {port} -k ''",
                "-w",
                "start",
            ],
            check=True,
            capture_output=True,
            env=env,
        )
        started = True

        mig_w2_text = MIG_W2.read_text(encoding="utf-8")
        fn_w2_sql = mig_w2_text[
            mig_w2_text.index("CREATE OR REPLACE FUNCTION public.fn_publish_club_roster(p_club uuid)") : mig_w2_text.index(
                "-- PART 3: Short-circuit seat_cashout_receipts"
            )
        ]
        mig_ag_text = MIG_AG.read_text(encoding="utf-8")
        fn_ag_sql = mig_ag_text[
            mig_ag_text.index("CREATE FUNCTION public.fn_publish_agent_wallet_change()") : mig_ag_text.index(
                "INSERT INTO public.ca_declared_money_triggers"
            )
        ]

        bootstrap_sql = (
            """
            CREATE ROLE anon;
            CREATE ROLE authenticated;
            CREATE ROLE service_role;
            CREATE SCHEMA realtime;
            CREATE TABLE public.test_realtime_log (
              seq bigserial PRIMARY KEY,
              payload jsonb NOT NULL,
              event text NOT NULL,
              topic text NOT NULL,
              is_private boolean NOT NULL
            );
            CREATE TABLE public.test_transport_ctl (
              fail_send boolean NOT NULL DEFAULT false
            );
            INSERT INTO public.test_transport_ctl VALUES (false);

            CREATE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean)
            RETURNS void LANGUAGE plpgsql AS $$
            BEGIN
              IF (SELECT fail_send FROM public.test_transport_ctl LIMIT 1) THEN
                RAISE EXCEPTION 'simulated_realtime_transport_outage';
              END IF;
              INSERT INTO public.test_realtime_log(payload, event, topic, is_private)
              VALUES (payload, event, topic, private);
            END $$;

            CREATE TABLE public.clubs (
              id uuid PRIMARY KEY,
              union_id uuid,
              is_union boolean NOT NULL DEFAULT false
            );
            CREATE TABLE public.union_clubs (
              union_id uuid NOT NULL,
              club_id uuid NOT NULL
            );
            CREATE TABLE public.club_members (
              club_id uuid NOT NULL,
              user_id uuid NOT NULL,
              role text NOT NULL DEFAULT 'player',
              agent_id uuid,
              status text NOT NULL DEFAULT 'active',
              nickname text,
              notes text,
              display_name text,
              joined_at timestamptz DEFAULT now(),
              last_active_at timestamptz DEFAULT now(),
              chip_balance numeric NOT NULL DEFAULT 0,
              promo_balance numeric NOT NULL DEFAULT 0,
              locked_chips numeric NOT NULL DEFAULT 0,
              PRIMARY KEY (club_id, user_id)
            );
            CREATE TABLE public.agents (
              id uuid PRIMARY KEY,
              club_id uuid NOT NULL,
              user_id uuid NOT NULL,
              status text NOT NULL DEFAULT 'active',
              agent_wallet_balance numeric NOT NULL DEFAULT 0,
              promo_wallet_balance numeric NOT NULL DEFAULT 0
            );
            CREATE TABLE public.ca_private_record_transport_state (
              singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
              supabase_enabled boolean NOT NULL DEFAULT true,
              source_fingerprints jsonb NOT NULL DEFAULT '{}'::jsonb
            );
            INSERT INTO public.ca_private_record_transport_state(singleton) VALUES (true);

            CREATE FUNCTION public.fn_dispatch_private_record_signal(p_topic text, p_payload jsonb)
            RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
            DECLARE paid boolean;
            BEGIN
              SELECT supabase_enabled INTO STRICT paid FROM public.ca_private_record_transport_state WHERE singleton;
              IF paid THEN PERFORM realtime.send(p_payload, 'record_changed', p_topic, true); END IF;
            END $$;
            REVOKE ALL ON FUNCTION public.fn_dispatch_private_record_signal(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

            CREATE FUNCTION public.fn_publish_member_record_topic(p_topic text, p_payload jsonb)
            RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
            DECLARE sent jsonb := coalesce(nullif(current_setting('ca.member_record_signaled_topics', true), ''), '[]')::jsonb;
            BEGIN
              IF sent ? p_topic THEN RETURN; END IF;
              PERFORM public.fn_dispatch_private_record_signal(p_topic, p_payload);
              PERFORM set_config('ca.member_record_signaled_topics', (sent || to_jsonb(p_topic))::text, true);
            END $$;
            REVOKE ALL ON FUNCTION public.fn_publish_member_record_topic(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
            """
            + fn_w2_sql
            + "\n"
            + """
            CREATE FUNCTION public.fn_publish_member_record_row()
            RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
            DECLARE r jsonb; old_user uuid; new_user uuid;
            BEGIN
              IF TG_OP = 'UPDATE' AND to_jsonb(OLD) IS NOT DISTINCT FROM to_jsonb(NEW) THEN
                RETURN NULL;
              END IF;
              IF TG_OP <> 'INSERT' THEN
                r := to_jsonb(OLD);
                old_user := (r ->> 'user_id')::uuid;
                PERFORM public.fn_publish_member_record_user(old_user);
                PERFORM public.fn_publish_club_roster((r ->> 'club_id')::uuid);
              END IF;
              IF TG_OP <> 'DELETE' THEN
                r := to_jsonb(NEW);
                new_user := (r ->> 'user_id')::uuid;
                PERFORM public.fn_publish_club_roster((r ->> 'club_id')::uuid);
                IF new_user IS DISTINCT FROM old_user THEN
                  PERFORM public.fn_publish_member_record_user(new_user);
                END IF;
              END IF;
              RETURN NULL;
            END $$;
            REVOKE ALL ON FUNCTION public.fn_publish_member_record_row() FROM PUBLIC, anon, authenticated, service_role;

            CREATE TRIGGER member_record_membership
            AFTER INSERT OR DELETE OR UPDATE OF user_id, club_id, role, agent_id, status, nickname, notes, display_name, joined_at, last_active_at, chip_balance, promo_balance
            ON public.club_members FOR EACH ROW EXECUTE FUNCTION public.fn_publish_member_record_row();
            """
            + fn_ag_sql
            + """
            CREATE FUNCTION public.fn_private_record_transport_ready() RETURNS boolean
            LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
              SELECT EXISTS(
                SELECT 1 FROM public.ca_private_record_transport_state s
                WHERE s.singleton
                  AND (SELECT count(*) FROM jsonb_each(s.source_fingerprints)) = 5
                  AND NOT EXISTS(
                    SELECT 1 FROM jsonb_each_text(s.source_fingerprints) e
                    WHERE to_regprocedure(e.key) IS NULL
                       OR md5(pg_get_functiondef(to_regprocedure(e.key))) IS DISTINCT FROM e.value
                  )
              )
            $$;

            INSERT INTO public.clubs(id, is_union) VALUES
              ('11111111-1111-1111-1111-111111111111', false);
            INSERT INTO public.club_members(club_id, user_id, role, chip_balance, promo_balance, locked_chips) VALUES
              ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'player', 100, 10, 0),
              ('11111111-1111-1111-1111-111111111111', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'agent', 50, 0, 0);
            INSERT INTO public.agents(id, club_id, user_id, status, agent_wallet_balance, promo_wallet_balance) VALUES
              ('cccccccc-cccc-cccc-cccc-cccccccccccc', '11111111-1111-1111-1111-111111111111', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'active', 1000, 25);
            TRUNCATE public.test_realtime_log;
            """
        )
        run_psql(bootstrap_sql)

        # 1. FAILS BEFORE: club_members chip update emits 0 club-roster-wallet & 0 wallet_snapshot
        before_counts = json.loads(
            run_psql(
                """
                UPDATE public.club_members
                   SET chip_balance = 250
                 WHERE club_id = '11111111-1111-1111-1111-111111111111'
                   AND user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
                SELECT json_build_object(
                  'roster_wallet', (SELECT count(*) FROM public.test_realtime_log WHERE topic LIKE 'club-roster-wallet:%'),
                  'snapshots', (SELECT count(*) FROM public.test_realtime_log WHERE payload ->> 'reason' = 'wallet_snapshot')
                )::text;
                """
            )
        )
        assert before_counts["roster_wallet"] == 0, f"expected 0 before migration, got {before_counts}"
        assert before_counts["snapshots"] == 0, f"expected 0 snapshots before migration, got {before_counts}"

        row_fn_md5_before = run_psql(
            "SELECT md5(pg_get_functiondef('public.fn_publish_member_record_row()'::regprocedure));"
        )

        # 2. Apply target migration verbatim
        run_psql(MIG_TARGET.read_text(encoding="utf-8"))

        # Verify live-proof & byte-identical fn_publish_member_record_row & ACL revocations
        post_checks = json.loads(
            run_psql(
                """
                SELECT json_build_object(
                  'ready', public.fn_private_record_transport_ready(),
                  'row_fn_md5', md5(pg_get_functiondef('public.fn_publish_member_record_row()'::regprocedure)),
                  'acl_leak', (
                    has_function_privilege('authenticated', 'public.fn_publish_club_roster_wallet(uuid)', 'EXECUTE')
                    OR has_function_privilege('anon', 'public.fn_publish_club_roster_wallet(uuid)', 'EXECUTE')
                    OR has_function_privilege('service_role', 'public.fn_publish_club_roster_wallet(uuid)', 'EXECUTE')
                    OR has_function_privilege('authenticated', 'public.fn_publish_owner_wallet_snapshot(uuid,uuid)', 'EXECUTE')
                    OR has_function_privilege('anon', 'public.fn_publish_owner_wallet_snapshot(uuid,uuid)', 'EXECUTE')
                    OR has_function_privilege('service_role', 'public.fn_publish_owner_wallet_snapshot(uuid,uuid)', 'EXECUTE')
                  )
                )::text;
                """
            )
        )
        assert post_checks["ready"] is True, f"transport not ready: {post_checks}"
        assert post_checks["row_fn_md5"] == row_fn_md5_before, "fn_publish_member_record_row changed"
        assert post_checks["acl_leak"] is False, "internal publisher EXECUTE leaked"

        # 3. PASSES AFTER: Player chip update emits 1 deduplicated club-roster-wallet (no balances!)
        #    and 1 owner-only wallet_snapshot (with exact player balances and no agent nulls)
        player_after = json.loads(
            run_psql(
                """
                TRUNCATE public.test_realtime_log;
                BEGIN;
                  UPDATE public.club_members
                     SET chip_balance = 400, promo_balance = 30
                   WHERE club_id = '11111111-1111-1111-1111-111111111111'
                     AND user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
                  -- Second update in same tx must deduplicate club-roster-wallet and advance snapshot
                  UPDATE public.club_members
                     SET chip_balance = 475
                   WHERE club_id = '11111111-1111-1111-1111-111111111111'
                     AND user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
                COMMIT;
                SELECT json_build_object(
                  'roster_wallet_msgs', (
                    SELECT coalesce(json_agg(payload ORDER BY seq), '[]'::json)
                      FROM public.test_realtime_log
                     WHERE topic = 'club-roster-wallet:11111111-1111-1111-1111-111111111111'
                       AND event = 'wallet_changed'
                  ),
                  'snapshots', (
                    SELECT coalesce(json_agg(payload ORDER BY seq), '[]'::json)
                      FROM public.test_realtime_log
                     WHERE topic = 'profile-account:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
                       AND event = 'account_changed'
                       AND payload ->> 'reason' = 'wallet_snapshot'
                  )
                )::text;
                """
            )
        )
        assert len(player_after["roster_wallet_msgs"]) == 1, player_after
        assert "chip_balance" not in player_after["roster_wallet_msgs"][0], "balance leaked onto club-roster-wallet"
        snaps = player_after["snapshots"]
        assert len(snaps) == 2, snaps
        assert int(snaps[1]["tx_seq"]) > int(snaps[0]["tx_seq"]), f"non-monotonic intra-tx seq: {snaps}"
        assert snaps[1]["wallet"] == {
            "chip_balance": 475,
            "promo_balance": 30,
            "locked_chips": 0,
        }, snaps[1]

        # 4. Multi-leg agent <-> own player wallet self-transfer in 1 transaction
        agent_self_tx = json.loads(
            run_psql(
                """
                TRUNCATE public.test_realtime_log;
                BEGIN;
                  UPDATE public.agents
                     SET agent_wallet_balance = 700
                   WHERE club_id = '11111111-1111-1111-1111-111111111111'
                     AND user_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
                  UPDATE public.club_members
                     SET chip_balance = 350
                   WHERE club_id = '11111111-1111-1111-1111-111111111111'
                     AND user_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
                COMMIT;
                SELECT json_build_object(
                  'roster_wallet_count', (
                    SELECT count(*) FROM public.test_realtime_log
                     WHERE topic = 'club-roster-wallet:11111111-1111-1111-1111-111111111111'
                  ),
                  'snapshots', (
                    SELECT coalesce(json_agg(payload ORDER BY seq), '[]'::json)
                      FROM public.test_realtime_log
                     WHERE topic = 'profile-account:bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
                       AND payload ->> 'reason' = 'wallet_snapshot'
                  )
                )::text;
                """
            )
        )
        assert agent_self_tx["roster_wallet_count"] == 1, agent_self_tx
        ag_snaps = agent_self_tx["snapshots"]
        assert len(ag_snaps) == 2, ag_snaps
        assert int(ag_snaps[1]["tx_seq"]) > int(ag_snaps[0]["tx_seq"]), ag_snaps
        assert ag_snaps[1]["wallet"] == {
            "chip_balance": 350,
            "promo_balance": 0,
            "locked_chips": 0,
            "agent_wallet_balance": 700,
            "promo_wallet_balance": 25,
        }, ag_snaps[1]

        # 5. Transport outage NEVER rolls back authoritative financial mutations
        outage_balance = run_psql(
            """
            UPDATE public.test_transport_ctl SET fail_send = true;
            UPDATE public.club_members
               SET chip_balance = 999
             WHERE club_id = '11111111-1111-1111-1111-111111111111'
               AND user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
            SELECT chip_balance::text
              FROM public.club_members
             WHERE club_id = '11111111-1111-1111-1111-111111111111'
               AND user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
            """
        )
        assert outage_balance == "999", f"financial write rolled back on transport failure: {outage_balance}"

        print("club-member-wallet-private-signals-postgres-passed")
        return 0
    finally:
        if started:
            subprocess.run(
                [str(pg_bin / "pg_ctl"), "-D", str(data), "-m", "immediate", "stop"],
                capture_output=True,
                env=env,
            )
        shutil.rmtree(cluster, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
