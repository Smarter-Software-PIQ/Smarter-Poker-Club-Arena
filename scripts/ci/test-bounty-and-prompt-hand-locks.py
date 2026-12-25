#!/usr/bin/env python3
"""Exercise the installed rebuy prompt and nested bounty payer on two PG17 connections.

The tournament, player and obligation locks are real. Isolated wallet and escrow
stand-ins record exactly which credit the production payer requests.
"""
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get("PG_BIN", "/usr/lib/postgresql/17/bin"))
MIGRATION = ROOT / "supabase/migrations/20261220185708_bounty_payments_and_rebuy_prompts_let_hands_save.sql"
EVENT = "'10000000-0000-0000-0000-000000000001'"
PLAYER = "'20000000-0000-0000-0000-000000000002'"
PROMPT = f"SELECT decision_open FROM fn_open_tournament_rebuy_decisions({EVENT},ARRAY[{PLAYER}::uuid]);"
PAY = f"SELECT fn_settle_tournament_obligation({EVENT},'bounty',NULL,{PLAYER},5,'fn_collect_bounty')->>'paid';"
HAND = "SELECT id FROM tournaments FOR KEY SHARE NOWAIT;"
SETUP = f"""
CREATE TABLE tournaments(id uuid PRIMARY KEY, name text, club_id uuid, prize_pool numeric,
 bounty_pool numeric, bounty_pool_paid numeric, status text, rebuy_levels int, late_reg_levels int,
 add_on_available boolean, addon_levels int, current_level int, prize_pool_finalized boolean,
 is_rebuy boolean, is_reentry boolean, max_rebuys int, max_reentries int);
CREATE TABLE tournament_players(tournament_id uuid, user_id uuid, status text, chips numeric,
 rebuys int, rebuy_prompt_until timestamptz, PRIMARY KEY(tournament_id,user_id));
CREATE TABLE tournament_obligations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid,
 kind text, place int, user_id uuid, amount_owed numeric, amount_paid numeric, source text,
 adjustment_id uuid, updated_at timestamptz, settled_at timestamptz);
CREATE TABLE ca_manual_adjustments(id uuid);
CREATE TABLE ca_settle_sources(source text);
CREATE TABLE ca_payout_freeze(scope text, cleared_at timestamptz);
CREATE TABLE wallet_credit_idempotency(key text PRIMARY KEY, amount numeric);
CREATE FUNCTION fn_ca_escrow_can_pay(uuid,text,numeric) RETURNS jsonb LANGUAGE sql
 AS $$ SELECT jsonb_build_object('known',true,'ok',true) $$;
CREATE FUNCTION fn_ca_promo_profit_prepare_tournament_credit(uuid,text,numeric)
 RETURNS text LANGUAGE sql AS $$ SELECT ''::text $$;
CREATE FUNCTION fn_credit_and_log(uuid,numeric,text,text,text,uuid,text,text,text,int,text)
 RETURNS boolean LANGUAGE sql AS $$
 INSERT INTO wallet_credit_idempotency VALUES ($3,$2) RETURNING true $$;
INSERT INTO tournaments(id,rebuy_levels,current_level,is_rebuy) VALUES ({EVENT},4,1,true);
INSERT INTO tournament_players VALUES ({EVENT},{PLAYER},'playing',0,0,NULL);
INSERT INTO ca_settle_sources VALUES ('fn_collect_bounty');
INSERT INTO tournament_obligations(tournament_id,kind,user_id,amount_owed,amount_paid)
 VALUES ({EVENT},'bounty',{PLAYER},5,0);
"""
INNER = "fn_settle_tournament_obligation_before_atomic_batch_gate"
OPEN = "fn_open_tournament_rebuy_decisions"
HASHES = f"""SELECT proname,md5(pg_get_functiondef(oid)) FROM pg_proc
 WHERE proname IN ('{INNER}','{OPEN}') ORDER BY 1;"""


def definitions():
    dump = (ROOT / "supabase/bootstrap/pokeriq-20261203.sql").read_text()
    for fn in (INNER, "fn_settle_tournament_obligation", OPEN):
        start = dump.index("CREATE FUNCTION public." + fn + "(")
        yield dump[start:dump.index("\n$$;", start) + 4] + "\n"


def exercise(socket):
    psql = [str(PG / "psql"), "-XqAt", "-h", socket, "-U", "postgres", "-d", "postgres",
            "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose"]

    def sql(source, failure=None):
        result = subprocess.run(psql, input="SET lock_timeout='1s';\n" + source,
                                text=True, capture_output=True, timeout=15)
        if failure:
            assert result.returncode and failure in result.stderr, result
        elif result.returncode:
            raise RuntimeError(result.stderr)
        return result.stdout.strip()

    def held(operation, blocked):
        # Keep the owner open until the other backend has made its attempts.
        # NOWAIT proves conflict directly without comparing elapsed times.
        with subprocess.Popen(psql, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as writer:
            try:
                writer.stdin.write("BEGIN; SET LOCAL statement_timeout='4s';\n" + operation + "\n")
                writer.stdin.flush()
                assert writer.stdout.readline().strip() == ("t" if operation == PROMPT else "5.00")
                sql(HAND, "55P03" if blocked else None)
                sql("SELECT id FROM tournaments FOR NO KEY UPDATE NOWAIT;", "55P03")
                sql("SELECT id FROM tournaments FOR UPDATE NOWAIT;", "55P03")
                target = "tournament_players" if operation == PROMPT else "tournament_obligations"
                sql(f"SELECT * FROM {target} FOR UPDATE NOWAIT;", "55P03")
            finally:
                writer.stdin.close()  # EOF rolls back the transaction.
        print(("prompt" if operation == PROMPT else "bounty"), "hand blocked" if blocked else "hand admitted")

    sql(SETUP + "".join(definitions()))
    assert sql(HASHES).splitlines() == [
        OPEN + "|1c466d152887eb9aa057b485f57d1b33",
        INNER + "|94cadb1836d8d0b67246cd4df4c47b3c",
    ]
    for operation in (PAY, PROMPT):
        held(operation, True)
    migration = MIGRATION.read_text()
    sql(migration)
    hashes = sql(HASHES)
    assert hashes.splitlines() == [
        OPEN + "|66106352193677ebd0f569b8e7fde259",
        INNER + "|4cb7077125398ca4f4e116a33726a56e",
    ], hashes
    print(hashes)
    for operation in (PAY, PROMPT):
        held(operation, False)
    # The hand may arrive first. Neither nested call may upgrade past it.
    with subprocess.Popen(psql, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as reader:
        try:
            reader.stdin.write("BEGIN; " + HAND + "\n")
            reader.stdin.flush()
            assert reader.stdout.readline().strip() == EVENT.strip("'")
            assert sql("BEGIN; " + PAY + " ROLLBACK;") == "5.00"
            assert sql("BEGIN; " + PROMPT + " ROLLBACK;") == "t"
        finally:
            reader.stdin.close()
    sql("INSERT INTO ca_payout_freeze VALUES ('tournament_payouts',NULL);")
    assert sql(PAY.replace("'paid'", "'refused_reason'")) == "payout_frozen"
    sql("UPDATE ca_payout_freeze SET cleared_at=now();")
    assert sql(PAY) == "5.00" and sql(PAY) == "0"
    assert sql("SELECT count(*),sum(amount) FROM wallet_credit_idempotency;") == "1|5.00"
    assert sql(PROMPT) == "t"
    deadline = "SELECT rebuy_prompt_until FROM tournament_players;"
    original = sql(deadline)
    assert original and sql(PROMPT) == "t" and sql(deadline) == original
    assert sql("UPDATE tournament_players SET rebuy_prompt_until=now()-interval '1s';" + PROMPT) == "f"
    assert sql("UPDATE tournament_players SET chips=100;" + PROMPT) == ""
    sql(migration, "unexpected preimage")
    print("PASS: writer and player exclusion, one credit, no deadline renewal, replay refused")


with tempfile.TemporaryDirectory(prefix="locks-", dir=os.environ.get("TMPDIR")) as tmp:
    data = str(Path(tmp) / "pg")
    subprocess.run([PG / "initdb", "-D", data, "-U", "postgres", "-A", "trust", "--no-locale",
                    "-E", "UTF8"], check=True, stdout=subprocess.DEVNULL)
    ctl = [PG / "pg_ctl", "-D", data, "-w"]
    subprocess.run([*ctl, "-l", str(Path(tmp) / "pg.log"), "-o", f"-h '' -k '{tmp}'", "start"], check=True)
    try:
        exercise(tmp)
    finally:
        subprocess.run([*ctl, "-m", "immediate", "stop"], check=True)
