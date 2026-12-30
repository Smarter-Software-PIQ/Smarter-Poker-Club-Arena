#!/usr/bin/env python3
"""Native PostgreSQL proof of the promo engine (first deposit bonus, chip drops,
micro tasks, spotlights) on a throwaway cluster, never production. Runs
tests/sql/promo-engine.sql over the maintained fn_promo_disburse, then the same
doors from eight real sessions at once.

Usage: python3 -B scripts/ci/test-promo-engine.py --pg-bin /usr/lib/postgresql/17/bin
"""
import argparse
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VERDICT = "PROMO ENGINE PROOF PASSED"


def only(pattern: str) -> Path:
    found = list((ROOT / "supabase/migrations").glob(pattern))
    if len(found) != 1:
        raise SystemExit(f"expected one migration for {pattern}, found {len(found)}")
    return found[0]


# Real sessions at once. The last campaign the SQL proof left running is a first
# deposit bonus; its budget is set to pay exactly three of nine players.
SETUP = """
UPDATE smarter_private.promo_campaign_claims SET paid_at=now()-interval '20 days' WHERE state='paid';
DELETE FROM social_messages; DELETE FROM smarter_private.promo_budget_notices; DELETE FROM notifications; DELETE FROM smarter_private.promo_deposit_requests;
UPDATE union_wallets SET promo_wallet=1000;
CREATE FUNCTION t_launch(c uuid, k uuid) RETURNS text LANGUAGE plpgsql AS $$ BEGIN
 PERFORM fn_club_promo_engine(c,'status',jsonb_build_object('id',k,'status','live')); RETURN 'live';
EXCEPTION WHEN invalid_parameter_value THEN RETURN SQLERRM; END $$;
CREATE TABLE race(kind text, n int, u uuid, camp uuid, club uuid);
DO $$ DECLARE c uuid := (SELECT id FROM clubs WHERE owner_id=(SELECT owner_id FROM unions)); dep uuid; x uuid; c3 uuid := gen_random_uuid(); BEGIN
 SELECT id INTO STRICT dep FROM smarter_private.promo_campaigns WHERE kind='deposit_match' AND status='live';
 UPDATE smarter_private.promo_campaigns SET max_bonus=20, weekly_budget=65, holdout_percent=0 WHERE id=dep;
 FOR i IN 1..8 LOOP x := t_player(c); PERFORM t_deposit(c,x,80,interval '1 hour'); INSERT INTO race VALUES('budget',i,x,dep,c); END LOOP;
 x := t_player(c); FOR i IN 1..8 LOOP INSERT INTO race VALUES('ask',i,x,dep,c); END LOOP;
 x := t_player(c); PERFORM t_deposit(c,x,80,interval '1 hour'); FOR i IN 1..8 LOOP INSERT INTO race VALUES('double',i,x,dep,c); END LOOP;
 INSERT INTO clubs VALUES(c3,gen_random_uuid(),(SELECT id FROM unions),false,0); INSERT INTO union_clubs VALUES((SELECT id FROM unions),c3);
 FOR i IN 1..8 LOOP INSERT INTO race VALUES('page',i,t_player(c3),dep,c3); END LOOP;
 UPDATE smarter_private.promo_campaigns SET status='ended' WHERE kind='deposit_reload';
 FOR i IN 1..8 LOOP x := gen_random_uuid();
  INSERT INTO smarter_private.promo_campaigns(id,union_id,kind,title,banner,icon,match_percent,min_deposit,max_bonus,weekly_budget,cadence,created_by)
  SELECT x,u.id,'deposit_reload','Reload '||i,'fallback','claim-reward',10,20,20,100,'weekly',u.owner_id FROM unions u;
  INSERT INTO race SELECT 'launch',i,u.owner_id,x,c FROM unions u; END LOOP;
END $$;
"""
RACES = [
    # Ask first: the budget race uses the week up, and then nobody may ask.
    ("ask", "fn_club_promo_deposit_request(club,camp)", """SELECT (SELECT count(*) FROM smarter_private.promo_deposit_requests)=1 AND (SELECT count(*) FROM social_messages)=1
       AND (SELECT count(*) FROM notifications WHERE data->>'source'='promo_deposit_request')=1"""),
    ("launch", "t_launch(club,camp)", "SELECT count(*)=1 FROM smarter_private.promo_campaigns WHERE kind='deposit_reload' AND status='live'"),
    ("page", "fn_club_promo_offer_tap(club,'page')", """SELECT (SELECT count(*) FROM notifications WHERE data->>'source'='promo_host_reminder')=1
       AND (SELECT count(*) FROM smarter_private.promo_host_misses m WHERE m.club_id=(SELECT club FROM race WHERE kind='page' LIMIT 1))=8"""),
    ("double", "fn_club_promo_claim(club,camp)", """SELECT (SELECT promo_wallet FROM union_wallets)=980
       AND (SELECT count(*) FROM notifications n JOIN race r ON r.u=n.user_id AND r.n=1 AND r.kind='double')=1"""),
    ("budget", "fn_club_promo_claim(club,camp)", """SELECT (SELECT promo_wallet FROM union_wallets)=940
       AND (SELECT count(*) FROM smarter_private.promo_campaign_claims k JOIN race r ON r.u=k.user_id AND r.kind='budget' WHERE k.state='paid')=2
       AND (SELECT count(*) FROM notifications WHERE data->>'source'='promo_budget' AND data->>'level'='100' AND user_id=(SELECT owner_id FROM unions))=1"""),
]


def races(psql: list) -> None:
    subprocess.run([*psql, "-c", SETUP], check=True, capture_output=True, text=True)
    for kind, call, check in RACES:
        workers = [subprocess.Popen([*psql, "-c", f"SELECT set_config('request.jwt.claim.sub',(SELECT u::text FROM race WHERE kind='{kind}' AND n={n}),false)",
                                     "-c", f"SELECT {call} FROM race WHERE kind='{kind}' AND n={n}"],
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) for n in range(1, 9)]
        said = [w.communicate(timeout=60) for w in workers]
        if any(w.returncode for w in workers):
            raise SystemExit(f"race {kind}: a session failed\n{said}")
        if subprocess.run([*psql, "-c", check], capture_output=True, text=True).stdout.strip() != "t":
            raise SystemExit(f"race {kind}: the wrong number went through\n{said}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pg-bin", default=os.environ.get("PG_BIN", "/usr/lib/postgresql/17/bin"))
    pg = Path(parser.parse_args().pg_bin)
    work = Path(tempfile.mkdtemp(prefix="promo-engine-"))
    data = work / "d"
    try:
        subprocess.run([pg / "initdb", "-D", data, "-A", "trust", "-U", "postgres"], check=True, stdout=subprocess.DEVNULL)
        subprocess.run([pg / "pg_ctl", "-D", data, "-w", "-l", work / "log", "-o",
                        f"-p 5599 -k {work} -c listen_addresses=", "start"], check=True, stdout=subprocess.DEVNULL)
        psql = [pg / "psql", "-X", "-qAt", "-h", work, "-p", "5599", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"]
        run = subprocess.run(
            [*psql, "-v", f"transfer_file={only('20261213024000_*.sql')}", "-v", f"ready_file={only('20261222012853_*.sql')}",
             "-v", f"engine_file={only('*_promo_engine_and_first_deposit_bonus.sql')}",
             "-v", f"host_file={only('*_first_deposit_bonus_is_turned_on_by_its_host.sql')}",
             "-v", f"words_file={only('*_promo_notices_say_it_in_plain_words.sql')}",
             "-v", f"asked_file={only('*_promo_deposits_are_asked_for_reloaded_targeted_and_measured.sql')}",
             "-v", f"dm_file={only('*_first_deposit_requests_reach_messenger.sql')}",
             "-v", f"request_tools_file={only('*_first_deposit_request_delivery_and_owner_tools.sql')}",
             "-v", f"record_contact_file={only('*_record_existing_deposit_contact_without_new_outreach.sql')}",
             "-v", f"referral_file={only('*_a_referral_reward_sends_one_notice_that_names_the_friend.sql')}", "-f", ROOT / "tests/sql/promo-engine.sql"],
            capture_output=True, text=True)
        if run.returncode != 0 or not run.stdout.strip().endswith(VERDICT):
            raise SystemExit(f"promo engine proof FAILED\n{run.stderr[-4000:]}")
        races(psql)
        print(VERDICT)
    finally:
        subprocess.run([pg / "pg_ctl", "-D", data, "-m", "immediate", "stop"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
