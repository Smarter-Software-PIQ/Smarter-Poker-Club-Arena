#!/usr/bin/env python3
"""A balance message is sent when a balance moved, and only then.

Production's own functions (20261221203954 and the captured trigger function)
are installed in a throwaway PostgreSQL and the same things happen to a player
before and after 20261227044210: a hand is recorded, activity is stamped, chips
move, an agent's wallet moves, a member joins and leaves, delivery fails.
"""
import json
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG = ROOT / "supabase" / "migrations"
BEFORE = (MIG / "20261221203954_club_member_wallet_private_signals_and_owner_snapshots.sql").read_text()
TARGET = (MIG / "20261227044210_a_balance_message_means_a_balance_moved.sql").read_text()
CAPTURED = json.loads(
    (ROOT / "scripts/ci/fixtures/rakeback-cascade-real-guards/production-functions.json").read_text()
)

CLUB, OTHER, UNION = (f"{n * 8}-0000-4000-8000-000000000000" for n in "123")
PLAYER, AGENT, NEWCOMER = (f"{n * 8}-0000-4000-8000-000000000000" for n in "abc")


def captured(name):
    stack = [CAPTURED]
    while stack:
        node = stack.pop()
        if isinstance(node, dict):
            if name in node and isinstance(node[name], dict) and "def" in node[name]:
                return node[name]["def"]
            stack.extend(node.values())
    raise KeyError(name)


def section(text, start, end):
    return text[text.index(start) : text.index(end)]


def pg_bin():
    for c in (os.environ.get("PG_BIN"), os.environ.get("PG17_BINDIR"), "/opt/homebrew/opt/postgresql@17/bin",
              *(f"/usr/lib/postgresql/{v}/bin" for v in (17, 18, 16))):
        if c and all((pathlib.Path(c) / t).exists() for t in ("initdb", "pg_ctl", "psql")):
            return pathlib.Path(c)
    return None


SCHEMA = f"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA realtime;
CREATE TABLE sent(seq bigserial, payload jsonb, topic text);
CREATE TABLE outage(on_ boolean); INSERT INTO outage VALUES (false);
CREATE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT on_ FROM public.outage) THEN RAISE EXCEPTION 'realtime is down'; END IF;
  INSERT INTO public.sent(payload, topic) VALUES (payload, topic);
END $$;
CREATE TABLE clubs(id uuid PRIMARY KEY, union_id uuid, is_union boolean NOT NULL DEFAULT false);
CREATE TABLE union_clubs(union_id uuid, club_id uuid);
CREATE TABLE club_members(club_id uuid, user_id uuid, role text DEFAULT 'player', agent_id uuid, status text DEFAULT 'active',
  nickname text, notes text, display_name text, joined_at timestamptz DEFAULT now(), last_active_at timestamptz DEFAULT now(),
  chip_balance numeric DEFAULT 0, promo_balance numeric DEFAULT 0, locked_chips numeric DEFAULT 0, PRIMARY KEY(club_id, user_id));
CREATE TABLE agents(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, user_id uuid, status text DEFAULT 'active',
  agent_wallet_balance numeric DEFAULT 0, promo_wallet_balance numeric DEFAULT 0);
CREATE TABLE profiles(id uuid PRIMARY KEY, player_number int, alias text, username text, display_name text, first_name text,
  last_name text, full_name text, status text, last_seen timestamptz);
CREATE TABLE ca_club_rake_daily_user(club_id uuid, user_id uuid, rake numeric);
CREATE TABLE ca_private_record_transport_state(singleton boolean PRIMARY KEY, source_fingerprints jsonb);
INSERT INTO ca_private_record_transport_state VALUES (true, '{{}}');
CREATE FUNCTION fn_dispatch_private_record_signal(p_topic text, p_payload jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN PERFORM realtime.send(p_payload, 'record_changed', p_topic, true); END $$;
CREATE FUNCTION fn_publish_member_record_topic(p_topic text, p_payload jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE sent jsonb := coalesce(nullif(current_setting('ca.member_record_signaled_topics', true), ''), '[]')::jsonb;
BEGIN
  IF sent ? p_topic THEN RETURN; END IF;
  PERFORM public.fn_dispatch_private_record_signal(p_topic, p_payload);
  PERFORM set_config('ca.member_record_signaled_topics', (sent || to_jsonb(p_topic))::text, true);
END $$;
CREATE FUNCTION fn_private_record_transport_ready() RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM public.ca_private_record_transport_state s WHERE s.singleton
  AND (SELECT count(*) FROM jsonb_each(s.source_fingerprints))=5
  AND NOT EXISTS(SELECT 1 FROM jsonb_each_text(s.source_fingerprints) e
   WHERE to_regprocedure(e.key) IS NULL OR md5(pg_get_functiondef(to_regprocedure(e.key))) IS DISTINCT FROM e.value)) $$;
"""

FUNCTIONS = (
    section(BEFORE, "CREATE OR REPLACE FUNCTION public.fn_publish_club_roster_wallet", "-- ---------------------------------------------------------------------------\n-- 5.")
    + captured("public.fn_publish_member_record_row()")
    + ";\n"
)

TRIGGERS = f"""
CREATE TRIGGER member_record_membership AFTER INSERT OR DELETE OR UPDATE OF user_id, club_id, role, agent_id, status, nickname,
  notes, display_name, joined_at, last_active_at, chip_balance, promo_balance ON club_members
  FOR EACH ROW EXECUTE FUNCTION fn_publish_member_record_row();
CREATE TRIGGER member_record_agent AFTER INSERT OR DELETE OR UPDATE OF user_id, club_id, status, agent_wallet_balance,
  promo_wallet_balance ON agents FOR EACH ROW EXECUTE FUNCTION fn_publish_member_record_row();
CREATE TRIGGER agent_wallet_changed AFTER INSERT OR DELETE OR UPDATE ON agents
  FOR EACH ROW EXECUTE FUNCTION fn_publish_agent_wallet_change();
CREATE TRIGGER member_record_cash_fee AFTER INSERT OR DELETE OR UPDATE ON ca_club_rake_daily_user
  FOR EACH ROW EXECUTE FUNCTION fn_publish_member_record_row();
CREATE TRIGGER member_record_profile AFTER UPDATE OF player_number, alias, username, display_name, first_name, last_name,
  full_name, last_seen, status ON profiles FOR EACH ROW EXECUTE FUNCTION fn_publish_member_record_row();
INSERT INTO profiles(id, alias) VALUES ('{AGENT}', 'one');
INSERT INTO clubs VALUES ('{UNION}', NULL, true), ('{CLUB}', '{UNION}', false), ('{OTHER}', NULL, false);
INSERT INTO club_members(club_id, user_id, agent_id, chip_balance) VALUES
  ('{CLUB}', '{AGENT}', NULL, 50), ('{CLUB}', '{PLAYER}', '{AGENT}', 100), ('{OTHER}', '{PLAYER}', NULL, 7);
INSERT INTO agents(club_id, user_id, agent_wallet_balance) VALUES ('{CLUB}', '{AGENT}', 1000);
INSERT INTO ca_club_rake_daily_user VALUES ('{CLUB}', '{PLAYER}', 1);
"""

PLAYED = f"UPDATE ca_club_rake_daily_user SET rake = rake + 1 WHERE user_id = '{PLAYER}';"
ACTIVE = f"UPDATE club_members SET last_active_at = last_active_at + interval '1 second' WHERE user_id = '{PLAYER}' AND club_id = '{CLUB}';"
CHIPS = f"UPDATE club_members SET chip_balance = chip_balance - 5 WHERE user_id = '{PLAYER}' AND club_id = '{CLUB}';"
AGENT_MOVE = f"UPDATE agents SET agent_wallet_balance = agent_wallet_balance - 5 WHERE user_id = '{AGENT}';"
RENAME = f"UPDATE profiles SET alias = alias || 'x' WHERE id = '{AGENT}';"
SEEN = f"UPDATE profiles SET last_seen = clock_timestamp() WHERE id = '{AGENT}';"
JOIN = f"INSERT INTO club_members(club_id, user_id) VALUES ('{CLUB}', '{NEWCOMER}');"
LEAVE = f"DELETE FROM club_members WHERE user_id = '{NEWCOMER}';"


def main():
    binaries = pg_bin()
    if binaries is None:
        print("SKIP: no local PostgreSQL")
        return 0
    if os.geteuid() == 0:
        print("SKIP: PostgreSQL refuses to run as root")
        return 0
    home = pathlib.Path(tempfile.mkdtemp(prefix="ca-balance-msg-"))
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = str(s.getsockname()[1])
    env = dict(os.environ, LC_ALL="C")

    def sql(text):
        done = subprocess.run(
            [binaries / "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", port, "-U", "postgres", "-d", "postgres"],
            input=text, text=True, capture_output=True, env=env, timeout=60)
        if done.returncode:
            raise RuntimeError(done.stderr)
        return done.stdout.strip()

    def said(*statements):
        """What one transaction holding these statements sends."""
        rows = sql("TRUNCATE sent; BEGIN;" + "".join(statements) + "COMMIT;"
                   "SELECT coalesce(json_agg(json_build_object('topic', topic, 'payload', payload) ORDER BY seq), '[]') FROM sent;")
        rows = json.loads(rows)
        return {
            "balances": [r["payload"] for r in rows if r["payload"].get("reason") == "wallet_snapshot"],
            "wallet": sorted(r["topic"].split(":")[1] for r in rows if r["topic"].startswith("club-roster-wallet:")),
            "record": sorted(r["topic"] for r in rows if r["topic"].startswith(("member-record:", "club-roster:"))),
        }

    try:
        subprocess.run([binaries / "initdb", "-D", home / "d", "-U", "postgres", "-A", "trust", "--no-sync"],
                       check=True, capture_output=True, env=env)
        subprocess.run([binaries / "pg_ctl", "-D", home / "d", "-l", home / "log", "-w", "-o",
                        f"-h 127.0.0.1 -p {port} -k ''", "start"], check=True, capture_output=True, env=env)
        sql(SCHEMA + FUNCTIONS + TRIGGERS)

        before = {name: said(s) for name, s in (("played", PLAYED), ("active", ACTIVE), ("chips", CHIPS), ("agent", AGENT_MOVE), ("rename", RENAME), ("seen", SEEN))}
        # The fault: a hand moved no balance and still sent one message per club the player is in.
        assert len(before["played"]["balances"]) == 2, before["played"]
        # Being active told the player's agent too, about a wallet nobody had touched.
        assert len(before["active"]["balances"]) == 3, before["active"]

        sql(TARGET)
        assert sql("SELECT fn_private_record_transport_ready()") == "t"
        after = {name: said(s) for name, s in (("played", PLAYED), ("active", ACTIVE), ("chips", CHIPS), ("agent", AGENT_MOVE), ("rename", RENAME), ("seen", SEEN))}

        for name in ("played", "active", "rename", "seen"):
            assert after[name]["balances"] == [] and after[name]["wallet"] == [], (name, after[name])
        # Everything else those rows said is still said, word for word.
        for name in before:
            assert after[name]["record"] == before[name]["record"], (name, before[name], after[name])

        # A renamed agent is announced to the players below; an agent merely seen online is not.
        below = f"member-record:{CLUB}:{PLAYER}"
        assert below in after["rename"]["record"] and below not in after["seen"]["record"], after

        # Chips moved: one message, to that player, for that club, with the new figures; the club and its union hear of it.
        [snapshot] = after["chips"]["balances"]
        assert (snapshot["user_id"], snapshot["club_id"]) == (PLAYER, CLUB), snapshot
        assert snapshot["wallet"] == {"chip_balance": 90, "promo_balance": 0, "locked_chips": 0}, snapshot
        assert after["chips"]["wallet"] == sorted([CLUB, UNION]), after["chips"]
        [snapshot] = after["agent"]["balances"]
        assert snapshot["wallet"]["agent_wallet_balance"] == 990, snapshot
        assert after["agent"]["wallet"] == sorted([CLUB, UNION]), after["agent"]

        # Twice in one transaction: each figure is sent, the last one with the higher number.
        twice = said(CHIPS, PLAYED, CHIPS)["balances"]
        assert [s["wallet"]["chip_balance"] for s in twice] == [85, 80], twice
        assert int(twice[1]["tx_seq"]) > int(twice[0]["tx_seq"]), twice
        # Moved and moved back within one transaction: the last message is the true figure.
        back = said(CHIPS, CHIPS.replace("- 5", "+ 5"))["balances"]
        assert back[-1]["wallet"]["chip_balance"] == 80, back

        joined, left = said(JOIN), said(LEAVE)
        assert [s["user_id"] for s in joined["balances"]] == [NEWCOMER], joined
        assert joined["wallet"] == left["wallet"] == sorted([CLUB, UNION]), (joined, left)
        assert left["balances"] == [], left

        # A failed message never undoes the money.
        sql("UPDATE outage SET on_ = true;" + CHIPS)
        assert sql(f"SELECT chip_balance FROM club_members WHERE user_id='{PLAYER}' AND club_id='{CLUB}'") == "75"

        print("a-balance-message-means-a-balance-moved-passed")
        return 0
    finally:
        subprocess.run([binaries / "pg_ctl", "-D", home / "d", "-m", "immediate", "stop"], capture_output=True, env=env)
        shutil.rmtree(home, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
