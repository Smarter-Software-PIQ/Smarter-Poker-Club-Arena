#!/usr/bin/env python3
"""Native PostgreSQL proof of smarter_private.fn_engine_money_lane.

Installs the wrapper from its migration into a throwaway cluster, logs in as
the engine's lane login, and proves:
  * each of the eight functions receives the same arguments, of the same types,
    through the lane as through the gateway, and sees the same request context;
  * the request hook runs, and its refusal reaches the caller unchanged;
  * a purchase sent both ways at once is charged once;
  * a rule that runs at COMMIT reads what it needs on the lane, where the login
    itself may read nothing (20261226222605);
  * every other login, a commit that is not durable, an unknown operation or
    argument, a forged actor and an unnamed purchase are refused before anything
    is called.

Usage: PG_BIN=/usr/lib/postgresql/17/bin python3 scripts/ci/test-money-has-its-own-lane.py
"""
import json
import os
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PG = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/16/bin'))
MIGRATION = next((ROOT / 'supabase/migrations').glob('20261226172507_*.sql'))
AT_COMMIT = next((ROOT / 'supabase/migrations').glob('20261226222605_*.sql'))
U = '00000000-0000-4000-8000-{:012d}'
SERVICE = {'x-smarter-data-actor': 'service', 'x-smarter-data-protocol': '1'}
MANAGER = {'x-smarter-data-actor': 'tournament-manager', 'x-smarter-data-protocol': '2',
           'x-smarter-tournament-id': U.format(1), 'x-smarter-tournament-lease-generation': U.format(2)}

# The signatures in force on production on 2026-12-26.
DOORS = {
    'retain_hand': ('fn_ca_retain_hand_submission', 'p_request jsonb', {'p_request': {'hand': 7, 'pots': [1.25, 0]}}),
    'commit_hand': ('fn_ca_commit_hand_submission', 'p_submission_id uuid, p_instance_id text, p_lease_generation uuid',
                    {'p_submission_id': U.format(3), 'p_instance_id': 'engine-1', 'p_lease_generation': None}),
    'tournament_purchase': ('process_tournament_rebuy',
                            'p_tournament_id uuid, p_user_id uuid, p_rebuy_type text, p_cost numeric, p_chips numeric, '
                            'p_current_level integer DEFAULT NULL, p_client_token text DEFAULT NULL',
                            {'p_tournament_id': U.format(1), 'p_user_id': U.format(4), 'p_rebuy_type': 'rebuy', 'p_cost': 10.5,
                             'p_chips': 5000, 'p_client_token': 'horse:9'}),
    'horse_addons_batch': ('fn_process_tournament_horse_addons_batch',
                           'p_tournament_id uuid, p_horse_ids uuid[], p_current_level integer DEFAULT NULL',
                           {'p_tournament_id': U.format(1), 'p_horse_ids': [U.format(9), U.format(4), U.format(6)], 'p_current_level': 6}),
    'horse_cash_rebuy': ('fn_horse_fund_from_treasury', 'p_table_id uuid, p_user_id uuid, p_amount numeric, p_op_id uuid DEFAULT NULL',
                         {'p_table_id': U.format(5), 'p_user_id': U.format(4), 'p_amount': 0.01, 'p_op_id': U.format(7)}),
    'move_player': ('fn_move_tournament_player',
                    'p_tournament_id uuid, p_user_id uuid, p_source_table_id uuid, p_destination_table_id uuid, '
                    'p_destination_seat_number integer, p_request_id uuid, p_source_mode text',
                    {'p_tournament_id': U.format(1), 'p_user_id': U.format(4), 'p_source_table_id': U.format(5),
                     'p_destination_table_id': U.format(6), 'p_destination_seat_number': 3, 'p_request_id': U.format(7),
                     'p_source_mode': 'balance'}),
    'move_players_batch': ('fn_move_tournament_players_batch', 'p_tournament_id uuid, p_moves jsonb',
                           {'p_tournament_id': U.format(1), 'p_moves': [{'request_id': U.format(7), 'seat': 2}]}),
}
BUYIN = {'p_user_id': U.format(4), 'p_table_id': U.format(5), 'p_seat_number': 2, 'p_amount': 40.25, 'p_club_id': U.format(8),
         'p_idempotency_key': U.format(70)}


def echo(fn, signature):
    """A stand-in that answers with what it was given and what it could see."""
    pairs = ', '.join(f"'{a.split()[0]}', to_jsonb({a.split()[0]}), '{a.split()[0]}_type', pg_typeof({a.split()[0]})::text"
                      for a in signature.split(', '))
    return f"""CREATE FUNCTION public.{fn}({signature}) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
 RETURN jsonb_build_object({pairs}, 'role', current_setting('request.jwt.claims')::jsonb->>'role', 'hook', current_setting('app.hook'));
END $$; REVOKE ALL ON FUNCTION public.{fn} FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.{fn} TO service_role;"""


WORLD = """
CREATE ROLE anon LOGIN; CREATE ROLE authenticated LOGIN; CREATE ROLE service_role;
CREATE ROLE authenticator LOGIN NOINHERIT; GRANT service_role TO authenticator;
CREATE ROLE engine_lightning_lane LOGIN NOINHERIT CONNECTION LIMIT 24;
ALTER ROLE engine_lightning_lane SET search_path = pg_catalog;
CREATE SCHEMA smarter_private; GRANT USAGE ON SCHEMA smarter_private TO service_role, engine_lightning_lane;
CREATE TABLE lease(generation text); INSERT INTO lease VALUES('%s');
CREATE FUNCTION smarter_private.fn_smarter_data_api_pre_request() RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE h jsonb := current_setting('request.headers')::jsonb; BEGIN
 IF h->>'x-smarter-data-actor'='tournament-manager' AND NOT EXISTS(SELECT 1 FROM public.lease WHERE generation=h->>'x-smarter-tournament-lease-generation')
 THEN RAISE EXCEPTION 'TOURNAMENT_MANAGER_FENCED: lease generation is no longer current' USING ERRCODE='42501'; END IF;
 PERFORM set_config('app.hook', (h->>'x-smarter-data-actor')||' '||current_setting('request.method')||' '||current_setting('request.path'), true);
END $$;
CREATE TABLE receipts(key uuid PRIMARY KEY); CREATE TABLE charges(user_id uuid, amount numeric, auto_rebuy boolean);
CREATE FUNCTION public.atomic_table_buyin(p_user_id uuid, p_table_id uuid, p_seat_number integer, p_amount numeric,
 p_auto_rebuy boolean DEFAULT false, p_club_id uuid DEFAULT NULL, p_idempotency_key uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
 INSERT INTO public.receipts VALUES(p_idempotency_key) ON CONFLICT DO NOTHING; IF NOT FOUND THEN RETURN; END IF;
 IF p_amount > 100 THEN RAISE EXCEPTION 'Buy-in above table maximum (max 100)' USING HINT='Lower it'; END IF;
 PERFORM pg_sleep(0.1); INSERT INTO public.charges VALUES(p_user_id,p_amount,p_auto_rebuy); END $$;
""" % U.format(2)

work = Path(tempfile.mkdtemp(prefix='money-lane-'))
root = os.geteuid() == 0
if root:
    shutil.chown(work, 'postgres')
owner = ['runuser', '-u', 'postgres', '--'] if root else []


def run(*cmd):
    subprocess.run([*owner, *map(str, cmd)], check=True, capture_output=True, text=True, cwd='/')


def psql(sql, user='postgres', ok=True):
    p = subprocess.run([*owner, str(PG / 'psql'), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-h', str(work),
                        '-U', user, '-d', 'postgres'], input=sql, capture_output=True, text=True, cwd='/')
    if ok and p.returncode:
        raise SystemExit(p.stderr)
    return p


def text(value):
    return "'" + (value if isinstance(value, str) else json.dumps(value)).replace("'", "''") + "'"


def lane(operation, args, actor=None, user='engine_lightning_lane', commit='on', ok=False):
    actor = SERVICE if actor is None else actor
    return psql(f"BEGIN; SET LOCAL synchronous_commit={commit}; SELECT smarter_private.fn_engine_money_lane"
                f"({text(operation)},{text(args)}::jsonb,{text(actor)}::jsonb); COMMIT;", user, ok)


def gateway(fn, signature, args):
    """What PostgREST does: its login, the service role, the request context, the hook, the named arguments of the JSON body."""
    names = [a.split()[0] for a in signature.split(', ') if a.split()[0] in args]
    record = ', '.join(f'"{a.split()[0]}" {a.split()[1]}' for a in signature.split(', ') if a.split()[0] in args)
    call = ', '.join(f'"{n}" := b."{n}"' for n in names)
    return psql(f"""BEGIN; SET LOCAL ROLE service_role; SELECT set_config('request.jwt.claims','{{"role":"service_role"}}',true),
 set_config('request.headers',{text(SERVICE)},true), set_config('request.method','POST',true), set_config('request.path','rpc/{fn}',true) \\g /dev/null
SELECT smarter_private.fn_smarter_data_api_pre_request() \\g /dev/null
SELECT r FROM json_to_record({text(args)}::json) AS b({record}), LATERAL public.{fn}({call}) r; COMMIT;""", 'authenticator').stdout.strip()


def check(name, ok, detail=''):
    print(('PASS ' if ok else 'FAIL ') + name + ('' if ok else f'  [{detail}]'))
    if not ok:
        raise SystemExit(1)


try:
    run(PG / 'initdb', '-D', work / 'data', '-U', 'postgres', '-A', 'trust', '--no-sync')
    run(PG / 'pg_ctl', '-D', work / 'data', '-w', '-l', work / 'log', '-o', f"-c listen_addresses='' -k {work} -c fsync=off", 'start')
    psql(WORLD + '\n'.join(echo(fn, signature) for fn, signature, _ in DOORS.values()))
    psql(MIGRATION.read_text())
    psql(MIGRATION.read_text())
    check('the migration installs, and installs again', True)

    for operation, (fn, signature, args) in DOORS.items():
        ours, theirs = lane(operation, args, ok=True).stdout.strip(), gateway(fn, signature, args)
        check(f'{fn}: same arguments, types and request context either way', json.loads(ours) == json.loads(theirs), f'{ours} / {theirs}')

    fenced = lane('move_player', DOORS['move_player'][2], {**MANAGER, 'x-smarter-tournament-lease-generation': U.format(99)})
    check('a replaced manager is refused in the words and code of the hook', '42501: TOURNAMENT_MANAGER_FENCED' in fenced.stderr, fenced.stderr)
    check('the current manager is served', lane('move_player', DOORS['move_player'][2], MANAGER).returncode == 0)

    out = []
    threads = []
    for i in range(10):
        args = {**BUYIN, 'p_user_id': U.format(100 + i), 'p_idempotency_key': U.format(500 + i)}
        direct = "SET ROLE service_role; SELECT public.atomic_table_buyin(" + ','.join(
            f'{k} := {text(str(v))}' for k, v in args.items()) + ");"
        threads += [threading.Thread(target=lambda a=args: out.append(lane('cash_buyin', a))) for _ in range(2)]
        threads += [threading.Thread(target=lambda d=direct: out.append(psql(d, 'authenticator', False)))]
    [t.start() for t in threads]
    [t.join() for t in threads]
    state = psql("SELECT count(*)||'|'||count(DISTINCT user_id)||'|'||sum(amount)||'|'||bool_or(auto_rebuy) FROM charges").stdout.strip()
    check('30 buy-ins, both ways at once: 10 players charged once each', all(o.returncode == 0 for o in out) and state == '10|10|402.50|false',
          state + ''.join(o.stderr for o in out)[:400])
    over = lane('cash_buyin', {**BUYIN, 'p_amount': 101})
    check("the table's own refusal keeps its words, code and hint",
          all(w in over.stderr for w in ('P0001: Buy-in above table maximum', 'Lower it')), over.stderr)
    check('a refused buy-in leaves no receipt behind', psql(f"SELECT count(*) FROM receipts WHERE key='{U.format(70)}'").stdout.strip() == '0')

    rebuy = DOORS['tournament_purchase'][2]
    for name, code, answer in [
        ('an unnamed cash buy-in', 'MONEY_LANE_RECEIPT_REQUIRED', lane('cash_buyin', {k: v for k, v in BUYIN.items() if k != 'p_idempotency_key'})),
        ('an unnamed rebuy', 'MONEY_LANE_RECEIPT_REQUIRED', lane('tournament_purchase', {**rebuy, 'p_client_token': ' '})),
        ('an unnamed move in a batch', 'MONEY_LANE_RECEIPT_REQUIRED', lane('move_players_batch', {'p_tournament_id': U.format(1), 'p_moves': [{'seat': 1}]})),
        ('an operation nobody knows', 'MONEY_LANE_OPERATION_INVALID', lane('drop_everything', {})),
        ('an argument nobody knows', 'MONEY_LANE_ARGS_INVALID', lane('cash_buyin', {**BUYIN, 'p_free': True})),
        ('a forged actor', 'MONEY_LANE_ACTOR_INVALID', lane('cash_buyin', BUYIN, {'x-smarter-data-actor': 'owner', 'x-smarter-data-protocol': '1'})),
        ('no actor', 'MONEY_LANE_ACTOR_INVALID', lane('cash_buyin', BUYIN, {})),
        ('a commit that is not durable', 'MONEY_LANE_DURABLE_COMMIT_REQUIRED', lane('cash_buyin', BUYIN, commit='off')),
        ('the database owner', 'MONEY_LANE_SESSION_FORBIDDEN', lane('cash_buyin', BUYIN, user='postgres')),
        ('a browser visitor', 'permission denied', lane('cash_buyin', BUYIN, user='anon')),
        ('a signed-in browser', 'permission denied', lane('cash_buyin', BUYIN, user='authenticated')),
    ]:
        check(f'refused: {name}', answer.returncode != 0 and code in answer.stderr, answer.stderr)
    addon = lane('tournament_purchase', {**{k: v for k, v in rebuy.items() if k != 'p_client_token'}, 'p_rebuy_type': 'addon'})
    check('an add-on needs no token: its receipt is its event and player', addon.returncode == 0, addon.stderr)
    check('none of the refused requests charged anybody', psql('SELECT count(*) FROM charges').stdout.strip() == '10')

    # Production's rule that closes a cash session when a seat empties, as it was: deferred, with the caller's rights.
    psql("""CREATE TABLE clubs(id uuid, asset text); CREATE TABLE tables(id uuid, club_id uuid, tournament_id uuid);
CREATE TABLE cash_player_session(player_id uuid, scope_type text, scope_id uuid, closed_at timestamptz, closed_reason text);
CREATE TABLE table_seats(table_id uuid, user_id uuid, stack numeric, left_at timestamptz);
CREATE FUNCTION public.trg_fn_close_session_when_seat_vacated() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$ BEGIN
 IF EXISTS (SELECT 1 FROM public.tables t JOIN public.clubs c ON c.id=t.club_id WHERE t.id=NEW.table_id AND c.asset='diamonds') THEN RETURN NULL; END IF;
 IF OLD.left_at IS NULL AND NEW.left_at IS NOT NULL THEN
  UPDATE public.cash_player_session SET closed_at=now(), closed_reason='seat_vacated' WHERE player_id=NEW.user_id AND scope_id=NEW.table_id AND closed_at IS NULL;
 END IF; RETURN NULL; END $$;
CREATE CONSTRAINT TRIGGER zz_close_session_when_seat_vacated AFTER UPDATE OF left_at ON table_seats DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION public.trg_fn_close_session_when_seat_vacated();
CREATE OR REPLACE FUNCTION public.fn_horse_fund_from_treasury(p_table_id uuid, p_user_id uuid, p_amount numeric, p_op_id uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN UPDATE public.table_seats SET left_at=now() WHERE user_id=p_user_id; RETURN '{}'; END $$;
""" + f"INSERT INTO table_seats VALUES('{U.format(5)}','{U.format(4)}',10,NULL); "
         f"INSERT INTO cash_player_session VALUES('{U.format(4)}','table','{U.format(5)}',NULL,NULL);")
    closed = "SELECT (SELECT count(left_at) FROM table_seats)||'|'||(SELECT count(closed_at) FROM cash_player_session)"
    empties = DOORS['horse_cash_rebuy'][2]
    before = lane('horse_cash_rebuy', empties)
    check("a rule at COMMIT with the caller's rights rolls the lane's save back",
          'permission denied for table' in before.stderr and psql(closed).stdout.strip() == '0|0', before.stderr)
    psql(AT_COMMIT.read_text())
    after = lane('horse_cash_rebuy', empties)
    check("with its owner's rights the seat empties and its session closes, on the lane",
          after.returncode == 0 and psql(closed).stdout.strip() == '1|1', after.stderr)
    print('ALL PASS')
finally:
    subprocess.run([*owner, str(PG / 'pg_ctl'), '-D', str(work / 'data'), '-m', 'immediate', 'stop'], capture_output=True, cwd='/')
    shutil.rmtree(work, ignore_errors=True)
