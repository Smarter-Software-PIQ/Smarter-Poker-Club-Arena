#!/usr/bin/env python3
"""A folded Lightning hand settles after a later hand won first (20261224032509).

Production's installed bodies are loaded on stub tables in a throwaway
PostgreSQL. Each case runs on them first, where the defect must show, and again
after the migration, where it must not. The first two use the figures of hands
5406e119 and 72610ad9 (2026-12-24). No production connection is made.

Exit 0 holds, 1 does not hold, 3 could not run.
"""
import ast
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PG_BIN = Path(os.environ.get("PG_BIN", "/usr/lib/postgresql/17/bin"))
MIGRATION = ROOT / "supabase/migrations/20261224032509_a_folded_lightning_hand_settles_after_a_later_win.sql"
PREIMAGES = ROOT / "scripts/ci/fixtures/lightning-late-settle-promo-preimages.sql"
NOVEMBER = ROOT / "scripts/ci/test-a-promo-player-lightning-hand-settles-postgres.py"
REFUSED = "original_winnings_sources_exceed_accepted_stack"
HELD_REFUSED = "restricted_hand_principal_exceeds_original_stack"

U, V, CLUB, SEAT, HOST, SLOT = (f"{i}0000000-0000-4000-8000-000000000000" for i in "123456")
GRANT, PHASE, CASE = (f"{i}0000000-0000-4000-8000-000000000000" for i in "789")
OLD, NEW = (f"{i}0000000-0000-4000-8000-000000000000" for i in "ab")

# The November harness's stub tables, plus what the integrity door reads.
SCHEMA = next(ast.literal_eval(node.value) for node in ast.parse(NOVEMBER.read_text()).body
              if isinstance(node, ast.Assign) and node.targets[0].id == "SCHEMA")
MORE = """
ALTER TABLE public.lightning_hand_player ADD net_result numeric;
CREATE TABLE public.ca_promo_integrity_hand_receipts(hand_id uuid, request jsonb);
CREATE TABLE public.ca_promo_integrity_hand_funding(hand_id uuid, club_id uuid, user_id uuid, table_id uuid,
  contribution numeric, held_contribution numeric, principal_before numeric, principal_lost numeric);
CREATE TABLE public.cash_hand_provenance_receipts(hand_id uuid, status text, participants jsonb,
  all_players_included boolean, funding_provenance_complete boolean);
CREATE TABLE public.ca_promo_profit_cash_loss_slices(hand_id uuid, grant_id uuid, phase_id uuid, club_id uuid,
  user_id uuid, table_id uuid, profit_before numeric, overlap_before numeric, profit_lost numeric, overlap_lost numeric);
CREATE TABLE public.ca_promo_integrity_source_grants(hand_id uuid, grant_id uuid, club_id uuid, user_id uuid);
CREATE FUNCTION public.fn_ca_promo_profit_retire_cash(uuid) RETURNS void LANGUAGE sql AS 'SELECT';
CREATE FUNCTION public.fn_ca_promo_integrity_move(uuid,uuid,text,uuid,text,uuid,numeric,uuid DEFAULT NULL,uuid DEFAULT NULL)
 RETURNS numeric LANGUAGE sql AS 'SELECT 0::numeric';
"""
TABLES = ("tables ca_promo_play_through_settings ca_promo_cash_hand_clocks ca_promo_play_through_grants "
          "ca_promo_principal_custody ca_promo_profit_custody ca_promo_profit_gates ca_promo_profit_fee_phases "
          "ca_promo_profit_cash_investment ca_promo_profit_cash_positions ca_promo_cash_hand_funding "
          "ca_promo_integrity_custody ca_promo_integrity_hand_receipts ca_promo_integrity_hand_funding "
          "lightning_hand lightning_hand_player").split()


def main():
    if not (PG_BIN / "initdb").exists():
        print(f"COULD NOT TELL: no PostgreSQL server in {PG_BIN}")
        return 3
    home = Path(tempfile.mkdtemp(prefix="late-settle."))
    env = {**os.environ, "LC_ALL": "C", "LANG": "C"}
    failures = []

    def psql(sql):
        return subprocess.run([PG_BIN / "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-h", home, "-U", "postgres",
                               "postgres"], input=sql, text=True, capture_output=True, env=env, timeout=60)

    def sql(text):
        done = psql(text)
        if done.returncode:
            raise RuntimeError(done.stderr)
        return done.stdout.strip()

    def check(ok, label):
        print("PASS" if ok else "FAIL", label)
        if not ok:
            failures.append(label)

    def seed(principal=0, winnings=0, held=0, old=(0, 0), new=None):
        """OLD is the hand being settled, dealt from old[0] with old[1] in at the fold.
        new=(dealt, net) is the later hand; net None means it is still running."""
        sql("TRUNCATE " + ",".join("public." + t for t in TABLES) + f""";
INSERT INTO ca_promo_play_through_settings VALUES(true, now()-interval '1 day');
INSERT INTO tables VALUES('{SEAT}',NULL),('{HOST}',NULL);
INSERT INTO ca_promo_play_through_grants(id,amount,club_id,user_id,remaining,granted_at,cycle_started_at,expires_at,fee_target)
 VALUES('{GRANT}',50,'{CLUB}','{U}',50,now(),now(),now()+interval '30 days',200);
INSERT INTO ca_promo_profit_gates VALUES('{GRANT}',NULL);
INSERT INTO ca_promo_profit_fee_phases VALUES('{PHASE}','{GRANT}',now());
INSERT INTO ca_promo_principal_custody SELECT 'table_stack',{principal},'{GRANT}','{SEAT}' WHERE {principal}>0;
INSERT INTO ca_promo_profit_custody SELECT '{GRANT}','{CLUB}','{U}','table_stack','{SEAT}',{winnings} WHERE {winnings}>0;
INSERT INTO ca_promo_integrity_custody SELECT '{CASE}','{CLUB}','{U}','table_stack','{SEAT}',{held} WHERE {held}>0;
INSERT INTO lightning_hand(hand_id,formed_at) VALUES('{OLD}',now()-interval '60 s');
INSERT INTO lightning_hand_player VALUES('{OLD}','{U}','{SLOT}',{old[0]},now()-interval '50 s',{old[1]},NULL);""")
        if new:
            net = "NULL" if new[1] is None else new[1]
            sql(f"""INSERT INTO lightning_hand(hand_id,formed_at,settled_at)
 VALUES('{NEW}',now()-interval '40 s',CASE WHEN {net}::numeric IS NULL THEN NULL ELSE now()-interval '10 s' END);
INSERT INTO lightning_hand_player VALUES('{NEW}','{U}','{SLOT}',{new[0]},NULL,NULL,{net});""")

    def settle(before, after, hand=OLD, marker=True):
        """Both doors, in the order fn_ca_commit_hand_settlement calls them. None, or the refusal."""
        args = f"""'{hand}','{HOST}','[{{"user_id":"{U}","stack_before":{before},"stack":{after}}},
 {{"user_id":"{V}","stack_before":100,"stack":100}}]','{{"contributions":{{"{U}":{round(before - after, 2)}}}}}'"""
        places = f"""'{{"{U}":"{SEAT}","{V}":"{HOST}"}}'"""
        mark = (f"""INSERT INTO lightning_settlement_marker(txid,anchor_table_id,player_id,hand_id)
 VALUES(pg_current_xact_id(),'{SEAT}','{U}','{hand}');""" if marker else "")
        done = psql(f"""BEGIN; {mark}
SELECT fn_ca_promo_accept_cash_hand({args},{places});
SELECT fn_ca_promo_integrity_accept_hand({args},{places},0);
DELETE FROM lightning_settlement_marker; COMMIT;""")
        return done.stderr if done.returncode else None

    def refusal(out, name):
        return out is not None and name in out

    def position():
        return sql("SELECT trim_scale(stack_before)||' '||trim_scale(stack_after) FROM ca_promo_profit_cash_positions")

    def cases(fixed):
        when = "after" if fixed else "before"

        def expect(out, name, label):
            check(out is None if fixed else refusal(out, name), f"{when}: {label}: {'settles' if fixed else 'is refused'}")

        seed(19.87, 71.47, old=(83.24, 0), new=(83.24, 8.10))
        expect(settle(83.24, 83.24), REFUSED, "5406e119, folded for nothing, next hand won 8.10")
        if fixed:
            check(position() == "91.34 91.34", "after: both ends carry the later win, so no locked chip is struck off")
            check(sql("SELECT amount FROM ca_promo_principal_custody") == "19.87", "after: the grant's own chips are untouched")
        seed(60, 32, old=(88, 4), new=(84, 12))
        out = settle(88, 84)
        check(out is None, f"{when}: a fold for 4 whose next hand won 12 settles while the locked chips still fit"
              ) if fixed else check(refusal(out, REFUSED), "before: a fold for 4 whose next hand won 12 is refused")
        if fixed:
            check(position() == "100 96", "after: the 4 it lost is still a loss")
        seed(held=91.34, old=(83.24, 0), new=(83.24, 8.10))
        expect(settle(83.24, 83.24), HELD_REFUSED, "chips held for review, next hand won")
        if fixed:
            check(sql("SELECT trim_scale(principal_lost) FROM ca_promo_integrity_hand_funding") == "0",
                  "after: no held chip is struck off")
            check(sql("SELECT request->'stacks'->0->>'stack_before' FROM ca_promo_integrity_hand_receipts") == "83.24",
                  "after: the receipt keeps the request as it was sent")
            check(settle(83.24, 83.24) is None, "after: a replay of the same hand is accepted")
        seed(held=50, old=(50, 2), new=(48, None))
        expect(settle(48, 48, hand=NEW), HELD_REFUSED, "chips held for review, earlier hand still running")

        # Unchanged by the migration.
        seed(50, old=(60, 0), new=(60, -10))
        check(settle(60, 60) is None and sql("SELECT amount FROM ca_promo_principal_custody") == "50",
              f"{when}: a later loss that settled first is not charged twice")
        seed(50, old=(50, 2))
        check(settle(50, 48) is None and sql("SELECT amount FROM ca_promo_principal_custody") == "48",
              f"{when}: a hand settled in order charges its own loss")
        seed(60, old=(50, 0), new=(50, None))
        check(refusal(settle(50, 50), REFUSED), f"{when}: a later hand that has not settled excuses nothing")
        seed(60, old=(50, 0), new=(50, 10))
        check(refusal(settle(50, 50, marker=False), REFUSED), f"{when}: a physical hand over its stack is still refused")

    try:
        subprocess.run([PG_BIN / "initdb", "-D", home / "data", "-U", "postgres", "-A", "trust", "--no-locale",
                        "-E", "UTF8"], check=True, capture_output=True, env=env)
        subprocess.run([PG_BIN / "pg_ctl", "-D", home / "data", "-l", home / "log", "-w", "-o",
                        f"-k {home} -c listen_addresses='' -c fsync=off", "start"], check=True, capture_output=True, env=env)
        sql(SCHEMA + MORE + "SET check_function_bodies=off;" + PREIMAGES.read_text())
        cases(fixed=False)
        sql(MIGRATION.read_text())
        cases(fixed=True)
        check("preimage_refused" in psql(MIGRATION.read_text()).stderr, "the migration refuses any other body")
        print("HOLDS" if not failures else f"{len(failures)} FAILED")
        return 1 if failures else 0
    finally:
        subprocess.run([PG_BIN / "pg_ctl", "-D", home / "data", "-m", "immediate", "stop"], capture_output=True, env=env)
        shutil.rmtree(home, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
