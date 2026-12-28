"""The three first-generation cashout doors refuse every caller and move nothing.

Production retired them on 2026-09-17 (20260917181100): each body is one refusal, 'cashier_v2_intent_required'. Until that
file was recorded here (2026-12-28) this probe replayed the bodies of 20260908035339 and proved money moves production no
longer makes. The live path is fn_cashier_cashout_transition behind the _v2 doors, tested by
scripts/ci/test-club-minimum-cashout.py. The fixture stays: later cases of this probe read the tables it makes.
"""
from pathlib import Path
import re

CLUB="'10000000-0000-4000-8000-000000000001'"
PLAYER="'10000000-0000-4000-8000-000000000002'"
AGENT="'10000000-0000-4000-8000-000000000003'"
REQUEST="'10000000-0000-4000-8000-000000000004'"
OP="'10000000-0000-4000-8000-000000000006'"
TABLES=["clubs","club_members","agents","cashout_requests","chip_escrow","chip_transactions","chip_ledger","notifications"]
STATE="jsonb_build_array("+",".join(f"(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb) FROM {t} t)" for t in TABLES)+")"

def verify_cashout(run):
 here=Path(__file__).resolve().parent
 root=here.parents[3]
 definitions={}
 for path in sorted((root/"supabase/migrations").glob("*.sql")):
  if path.name<"20260908035339": continue
  source=path.read_text()
  for name in ["fn_cashout_request","fn_cashout_approve","fn_cashout_release"]:
   for match in re.finditer(r"CREATE OR REPLACE FUNCTION public\."+name+r"\s*\(",source,re.I):
    tail=source[match.start():]
    body=re.search(r"\bAS\s+(\$[A-Za-z0-9_]*\$)",tail,re.I)
    end=tail.find(body.group(1),body.end())
    definitions[name]=tail[:end+len(body.group(1))]+";"
 if len(definitions)!=3: raise RuntimeError("Cashout function declarations missing")
 run(here.joinpath("cashout-fixture.sql").read_text()+"\n"+"\n".join(definitions.values()))

 calls={"request":(PLAYER,f"fn_cashout_request({CLUB},25,null,{OP})"),
        "approve":(AGENT,f"fn_cashout_approve({REQUEST},null,{OP})"),
        "release":(AGENT,f"fn_cashout_release({REQUEST},null,{OP})")}
 for name,(actor,operation) in calls.items():
  run(f"""BEGIN;
 INSERT INTO clubs(id,owner_id) VALUES({CLUB},{AGENT});
 INSERT INTO agents(club_id,user_id) VALUES({CLUB},{AGENT});
 INSERT INTO club_members(club_id,user_id,agent_id,chip_balance) VALUES({CLUB},{PLAYER},{AGENT},75);
 INSERT INTO cashout_requests(id,club_id,player_id,agent_id,amount,status) VALUES({REQUEST},{CLUB},{PLAYER},{AGENT},25,'pending');
 INSERT INTO chip_escrow(cashout_request_id,player_id,amount,club_id) VALUES({REQUEST},{PLAYER},25,{CLUB});
 SELECT set_config('test.actor',{actor},true);
 DO $check$ DECLARE before_state jsonb; after_state jsonb; why text;
 BEGIN
 SELECT {STATE} INTO before_state;
 BEGIN PERFORM {operation}; EXCEPTION WHEN SQLSTATE '22023' THEN why:=SQLERRM; END;
 SELECT {STATE} INTO after_state;
 IF why IS DISTINCT FROM 'cashier_v2_intent_required' THEN RAISE EXCEPTION 'A retired cashout door answered: %',why; END IF;
 IF before_state IS DISTINCT FROM after_state THEN RAISE EXCEPTION 'A retired cashout door moved money'; END IF;
 END $check$; ROLLBACK;""")
 print(f"TOTAL fixed cashout: {len(calls)} retired doors refuse and move nothing",flush=True)
