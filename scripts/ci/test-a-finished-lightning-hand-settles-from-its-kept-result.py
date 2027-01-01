#!/usr/bin/env python3
"""A finished Lightning hand is settled from its kept result, once, and never after a void (20261228144703).

Production's installed fn_lightning_settle_hand, fn_lightning_settlement_freeze and reaper run unchanged on stub tables
in a throwaway PostgreSQL. The physical commit door is a stand-in that keeps the real one's lease fence, its refusal
while the platform is frozen and its marker-guarded stack write. Figures are those of hand 63585729 (2026-12-27).
"""
import importlib.util
import json
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('foundation', ROOT / 'scripts/ci/test-multi-day-stage-foundation.py')
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
KEEPS = next((ROOT / 'supabase/migrations').glob('20261225163623_*.sql'))
MIGRATION = next((ROOT / 'supabase/migrations').glob('*_a_finished_lightning_hand_settles_from_its_kept_result.sql'))
PREIMAGES = ROOT / 'scripts/ci/fixtures/lightning-kept-hand-preimages.sql'
TABLE = '019b8da5-0000-4000-8000-000000000001'
CLUSTER = '57ca90e4-0000-4000-8000-000000000001'
FIXTURE = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA smarter_private;
GRANT USAGE ON SCHEMA smarter_private TO service_role;
CREATE TABLE cash_games(id uuid PRIMARY KEY, cluster_mode text, updated_at timestamptz);
CREATE TABLE clubs(id uuid PRIMARY KEY, asset text);
CREATE TABLE tables(id uuid PRIMARY KEY, club_id uuid, tournament_id uuid, small_blind numeric, big_blind numeric,
  max_buy_in numeric, game_variant text, cluster_id uuid);
CREATE TABLE engine_table_leases(table_id uuid PRIMARY KEY, instance_id text, lease_generation uuid, protocol_version integer, heartbeat_at timestamptz);
CREATE TABLE table_seats(id uuid PRIMARY KEY, table_id uuid, user_id uuid, left_at timestamptz, joined_at timestamptz DEFAULT now(),
  stack numeric, time_bank_uses_remaining integer, time_bank_remaining integer);
CREATE TABLE lightning_instance(id uuid PRIMARY KEY, cluster_id uuid, cluster_epoch integer, state text, hand_id uuid,
  created_at timestamptz DEFAULT now(), started_at timestamptz, completed_at timestamptz, deadline_at timestamptz, abandon_reason text);
CREATE TABLE lightning_hand(hand_id uuid PRIMARY KEY, cluster_id uuid, cluster_epoch integer, lightning_instance_id uuid,
  hand_number bigint, host_table_id uuid, settle_request_id uuid, settle_request_hash text, settle_receipt jsonb,
  hand_history_id uuid, settled_at timestamptz, voided_at timestamptz, void_reason text);
CREATE TABLE lightning_pool_session(id uuid PRIMARY KEY, anchor_seat_id uuid, hands integer DEFAULT 0, fast_folds integer DEFAULT 0,
  normal_folds integer DEFAULT 0, fold_and_watch integer DEFAULT 0, showdowns integer DEFAULT 0, net_result numeric DEFAULT 0, updated_at timestamptz);
CREATE TABLE lightning_pool_slot(id uuid PRIMARY KEY, pool_session_id uuid, hands integer DEFAULT 0, fast_folds integer DEFAULT 0,
  normal_folds integer DEFAULT 0, fold_and_watch integer DEFAULT 0, showdowns integer DEFAULT 0, updated_at timestamptz);
CREATE TABLE lightning_hand_player(hand_id uuid, player_id uuid, pool_slot_id uuid, seat smallint, stack_before numeric,
  stack_after numeric, net_result numeric, showed boolean, fold_type text DEFAULT 'none', folded_at timestamptz, committed_at_fold numeric);
CREATE TABLE lightning_reservation(player_id uuid, cluster_id uuid, lightning_instance_id uuid, state text, reason text,
  expires_at timestamptz, resolved_at timestamptz);
CREATE TABLE lightning_settlement_marker(txid xid8, seat_id uuid, anchor_table_id uuid, player_id uuid, hand_id uuid,
  host_table_id uuid, hand_number bigint);
CREATE TABLE hand_history(id uuid PRIMARY KEY, table_id uuid, hand_number bigint, rake numeric, bbj numeric, UNIQUE(table_id, hand_number));
CREATE TABLE hand_atomic_commits(hand_id uuid, table_id uuid, post_commit_payload jsonb);
CREATE TABLE cash_cluster_events(game_id uuid, kind text, payload jsonb, cluster_epoch integer, request_id uuid);
CREATE TABLE financial_alerts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), severity text, source text, message text, context jsonb);
CREATE TABLE platform(frozen boolean); INSERT INTO platform VALUES(false);
CREATE FUNCTION fn_platform_frozen() RETURNS boolean LANGUAGE sql AS 'SELECT frozen FROM public.platform';
CREATE FUNCTION fn_engine_lease_stale_seconds() RETURNS integer LANGUAGE sql IMMUTABLE AS 'SELECT 30';
CREATE FUNCTION fn_lightning_hand_stats_facts(jsonb,uuid,uuid,uuid) RETURNS jsonb LANGUAGE sql AS 'SELECT ''{}''::jsonb';
CREATE FUNCTION fn_raise_server_financial_alert(p_severity text, p_source text, p_message text, p_context jsonb, p_dedupe_key text, p_entity_id text)
RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$ INSERT INTO public.financial_alerts(severity,source,message,context)
  VALUES(p_severity,p_source,p_message,p_context) RETURNING id $$;
CREATE FUNCTION fn_lightning_abandoned_instance_voids_its_hand() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
CREATE TRIGGER voids AFTER UPDATE OF state ON lightning_instance FOR EACH ROW
  WHEN (NEW.state='abandoned' AND OLD.state<>'abandoned') EXECUTE FUNCTION fn_lightning_abandoned_instance_voids_its_hand();
CREATE FUNCTION releases() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  UPDATE public.lightning_reservation SET state='released', resolved_at=now() WHERE lightning_instance_id=NEW.id AND state='committed'; RETURN NULL; END $$;
CREATE TRIGGER releases AFTER UPDATE ON lightning_instance FOR EACH ROW
  WHEN (NEW.state IN ('complete','abandoned') AND OLD.state IS DISTINCT FROM NEW.state) EXECUTE FUNCTION releases();
-- The physical door's stand-in: lease fence, platform freeze, one hand number once, a stack moves only at a marked seat.
CREATE FUNCTION fn_ca_commit_hand_settlement(p_table uuid, p_no bigint, p_stacks jsonb, p_rake numeric, p_bbj numeric, p_ref text,
  p_inflow numeric, p_row jsonb, p_units jsonb, p_instance text, p_generation uuid, p_env jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_id uuid := gen_random_uuid(); s jsonb; l record;
BEGIN
  IF (SELECT frozen FROM public.platform) THEN RAISE EXCEPTION 'platform is frozen'; END IF;
  SELECT * INTO l FROM public.engine_table_leases WHERE table_id=p_table FOR KEY SHARE;
  IF NOT FOUND OR l.instance_id<>p_instance OR l.lease_generation<>p_generation THEN
    RETURN jsonb_build_object('success',false,'reason','hand_lease_lost'); END IF;
  INSERT INTO public.hand_history VALUES(v_id,p_table,p_no,p_rake,p_bbj);
  INSERT INTO public.hand_atomic_commits VALUES(v_id,p_table,jsonb_build_object('accepted_hand_facts',p_row->'_accepted_post_commit_facts'));
  FOR s IN SELECT * FROM jsonb_array_elements(p_stacks) LOOP
    UPDATE public.table_seats t SET stack = t.stack + (s->>'stack')::numeric - (s->>'stack_before')::numeric
     WHERE t.id=(s->>'seat_id')::uuid AND EXISTS (SELECT 1 FROM public.lightning_settlement_marker m WHERE m.txid=pg_current_xact_id() AND m.seat_id=t.id);
    IF NOT FOUND THEN RAISE EXCEPTION 'unmarked seat'; END IF;
  END LOOP;
  PERFORM pg_sleep(coalesce(current_setting('test.slow',true),'0')::numeric);
  RETURN jsonb_build_object('success',true,'atomic_hand_commit',true,'post_commit_obligations',true,'history_id',v_id);
END $$;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
"""
# seat, dealt, recorded fold, in at the fold, reported: contributed, won, stack after
PLAYERS = [(1, 290.95, 'normal', 0.5, 0.5, 0, 290.45), (2, 119.02, 'none', None, 89, 0, 30.02),
           (3, 135.75, 'fast', 0, 0, 0, 135.75), (4, 215.1, 'none', None, 88, 174.75, 301.85)]
RAKE, BBJ = 2.5, 0.25


def check(value, message):
    print(('PASS ' if value else 'FAIL ') + message, flush=True)
    if not value:
        raise SystemExit(1)


def main():
    with tempfile.TemporaryDirectory(prefix='kept-') as directory:
        c = base.Cluster(directory)
        try:
            c.start()
            c.psql(FIXTURE + 'SET check_function_bodies=off;' + PREIMAGES.read_text())
            c.psql(KEEPS.read_text())
            c.psql("INSERT INTO clubs VALUES('%s','chips'); INSERT INTO tables VALUES('%s','%s',NULL,0.5,1,200,'nlh','%s');"
                   "INSERT INTO cash_games VALUES('%s','lightning',now())" % (CLUSTER, TABLE, CLUSTER, CLUSTER, CLUSTER))
            check(c.val("SELECT md5(pg_get_functiondef('fn_lightning_settle_hand'::regproc))") == '7e0f57c0420f3ddc8d99ba854ab5b6c5'
                  and c.val("SELECT md5(pg_get_functiondef('fn_lightning_reap_formations'::regproc))") == '90a96498e8621f9a89809b7a8e21980e',
                  'the settlement and the reaper are the bodies production runs')

            def lease(engine, age=0):
                c.psql("INSERT INTO engine_table_leases VALUES('%s','%s',md5('%s')::uuid,2,now()-interval '%d s') ON CONFLICT(table_id) DO UPDATE"
                       " SET instance_id=excluded.instance_id,lease_generation=excluded.lease_generation,heartbeat_at=excluded.heartbeat_at"
                       % (TABLE, engine, engine, age))

            def frozen(on):
                c.psql('UPDATE platform SET frozen=%s' % on)

            def ident(n, part):
                return '%08d-0000-4000-8000-%012d' % (n, part)

            def hand(n, past=False):
                sql = ("INSERT INTO lightning_instance(id,cluster_id,cluster_epoch,state,hand_id,started_at,deadline_at) VALUES"
                       "('%s','%s',1,'dealing','%s',now()-interval '1 hour',now()+interval '%s');"
                       "INSERT INTO lightning_hand(hand_id,cluster_id,cluster_epoch,lightning_instance_id,hand_number,host_table_id)"
                       " VALUES('%s','%s',1,'%s',%d,'%s');"
                       % (ident(n, 900), CLUSTER, ident(n, 0), '-1 s' if past else '5 min', ident(n, 0), CLUSTER, ident(n, 900), n, TABLE))
                for seat, dealt, fold, put, *_ in PLAYERS:
                    p = ident(n, seat)
                    sql += ("INSERT INTO table_seats(id,table_id,user_id,stack) VALUES('%s','%s','%s',%s);" % (p, TABLE, p, dealt)
                            + "INSERT INTO lightning_pool_session(id,anchor_seat_id) VALUES('%s','%s');" % (p, p)
                            + "INSERT INTO lightning_pool_slot(id,pool_session_id) VALUES('%s','%s');" % (p, p)
                            + "INSERT INTO lightning_hand_player(hand_id,player_id,pool_slot_id,seat,stack_before,fold_type,folded_at,committed_at_fold)"
                              " VALUES('%s','%s','%s',%d,%s,'%s',%s,%s);" % (ident(n, 0), p, p, seat, dealt, fold,
                                                                             'NULL' if put is None else 'now()', 'NULL' if put is None else put)
                            + "INSERT INTO lightning_reservation VALUES('%s','%s','%s','%s',NULL,now(),NULL);"
                            % (p, CLUSTER, ident(n, 900), 'committed' if fold == 'none' else 'released'))
                c.psql(sql)
                return ident(n, 0)

            def request(n, fold4='none', won4=174.75):
                return {'p_results': [{'player_id': ident(n, s), 'stack_after': a if s != 4 else round(a + won4 - 174.75, 2), 'contributed': k,
                                       'won': w if s != 4 else won4, 'fold_type': f if s != 4 else fold4, 'showed': f == 'none'}
                                      for s, _, f, _, k, w, a in PLAYERS],
                        'p_rake': RAKE, 'p_bbj': BBJ, 'p_hand_row': {'pot_size': 177.5, 'big_blind': 1, 'small_blind': 0.5}}

            def keep(h, r):
                c.psql("SET ROLE service_role; SELECT fn_lightning_keep_unsettled_hand('%s','%s','%s','settlement_unknown:x','%s')"
                       % (h, h, TABLE, json.dumps(r)))

            def answer(sql):
                return json.loads(c.psql(sql).splitlines()[-1])

            def direct(h, r, engine, before=''):
                return answer("%sSET ROLE service_role; SELECT fn_lightning_settle_hand('%s','%s','%s','%s',md5('%s')::uuid,'%s',%s,%s,'%s')"
                              % (before, h, h, TABLE, engine, engine, json.dumps(r['p_results']), RAKE, BBJ, json.dumps(r['p_hand_row'])))

            def kept(h, before=''):
                return answer("%sSET ROLE service_role; SELECT fn_lightning_settle_kept_hand('%s')" % (before, h))

            def reap():
                return answer('SET ROLE service_role; SELECT fn_lightning_reap_formations()')

            def later(h, seconds=20):
                c.psql("UPDATE smarter_private.lightning_unsettled_hands SET offered_at=offered_at-interval '%d s' WHERE hand_id='%s'" % (seconds, h))

            def state(h):
                return c.val("SELECT i.state||':'||(l.settled_at IS NOT NULL)||':'||(l.voided_at IS NOT NULL) FROM lightning_hand l"
                             " JOIN lightning_instance i ON i.id=l.lightning_instance_id WHERE l.hand_id='%s'" % h)

            def stacks(n):
                return [float(x) for x in c.val("SELECT string_agg(trim_scale(stack)::text,' ' ORDER BY id) FROM table_seats WHERE id::text LIKE '%08d-%%'" % n).split()]

            def alerts(h):
                return int(c.val("SELECT count(*) FROM financial_alerts WHERE context->>'hand_id'='%s'" % h))

            DEALT, PLAYED = [p[1] for p in PLAYERS], [p[6] for p in PLAYERS]
            SETTLED, VOIDED = 'complete:true:false', 'abandoned:false:true'

            # As it was.
            h, r = hand(1, past=True), request(1)
            keep(h, r)
            lease('new-engine')
            reap()
            check(state(h) == VOIDED and stacks(1) == DEALT and alerts(h) == 1,
                  'BEFORE: a live engine holds the table, and the finished hand is voided and its winner unpaid')

            c.psql(MIGRATION.read_text())

            # Hand 63585729: the freeze, the cutover, the new engine.
            h, r = hand(2, past=True), request(2)
            lease('old-engine')
            frozen(True)
            try:
                direct(h, r, 'old-engine')
                check(False, 'the frozen platform refuses the settlement')
            except SystemExit:
                raise
            except Exception:
                pass
            keep(h, r)
            for _ in range(12):
                out = reap()
            check(out['kept_due'] == [] and state(h) == 'dealing:false:false', 'frozen: the hand waits past its deadline, is not asked for and is not voided')
            check(kept(h) == {'ok': False, 'again': True, 'reason': 'platform_frozen'}, 'frozen: nothing settles')
            frozen(False)
            lease('new-engine')
            out = reap()
            check(out['kept_due'] == [h] and out['instances_abandoned'] == 0, 'after the thaw the first pass names it')
            done = kept(h)
            check(done['ok'] is True and state(h) == SETTLED and alerts(h) == 0, 'the new engine settles it')
            check(stacks(2) == PLAYED and round(stacks(2)[3] - DEALT[3], 2) == 86.75, 'the winner is up 86.75, exactly as it was played')
            check(round(sum(DEALT) - sum(stacks(2)), 2) == RAKE + BBJ, 'chips are conserved: what left the seats is the rake and the jackpot drop')
            check(c.val("SELECT count(*) FROM lightning_reservation WHERE state='committed' AND lightning_instance_id='%s'" % ident(2, 900)) == '0', 'its players are free')
            check(done.keys() == {'ok', 'hand_id', 'hand_history_id', 'replay'}, 'the answer carries no lease and nothing of the hand')

            again = kept(h)
            check(again['ok'] is True and again['replay'] is True and again['hand_history_id'] == done['hand_history_id'] and stacks(2) == PLAYED,
                  'asked twice, one settlement')
            late = direct(h, r, 'old-engine')
            check(late.get('replay') is True and stacks(2) == PLAYED, 'the old engine asking late gets the same receipt, with a lease it no longer holds')
            check(reap()['kept_due'] == [], 'a settled hand is not named again')

            # Both at the same moment.
            for n, first in ((3, 'engine'), (4, 'kept')):
                h, r = hand(n), request(n)
                keep(h, r)
                answers = {}
                slow = "SET test.slow='1.2'; "
                doors = {'engine': lambda b='': direct(h, r, 'new-engine', b), 'kept': lambda b='': kept(h, b)}
                second = 'kept' if first == 'engine' else 'engine'
                t = threading.Thread(target=lambda: answers.__setitem__(first, doors[first](slow)))
                t.start()
                time.sleep(0.5)
                answers[second] = doors[second]()
                t.join()
                check(all(a['ok'] for a in answers.values()) and sorted(bool(a.get('replay')) for a in answers.values()) == [False, True]
                      and stacks(n) == PLAYED and state(h) == SETTLED, 'the %s first and the other at the same moment: settled once' % first)

            # A stale engine never commits under a lease it lost.
            h, r = hand(5), request(5)
            keep(h, r)
            check(direct(h, r, 'old-engine')['reason'] == 'hand_lease_lost' and stacks(5) == DEALT, 'an engine without the table settles nothing')

            # Never after a void.
            c.psql("UPDATE lightning_instance SET state='abandoned',abandon_reason='x' WHERE hand_id='%s'" % h)
            check(kept(h) == {'ok': False, 'again': False, 'reason': 'instance_abandoned'} and stacks(5) == DEALT and alerts(h) == 1,
                  'a voided hand is never settled, and is owed')

            # A void in flight and a settlement at the same moment.
            h, r = hand(6), request(6)
            keep(h, r)
            t = threading.Thread(target=lambda: c.psql("BEGIN; UPDATE lightning_instance SET state='abandoned' WHERE hand_id='%s'; SELECT pg_sleep(1.2); COMMIT" % h))
            t.start()
            time.sleep(0.5)
            check(kept(h)['reason'] == 'instance_abandoned' and stacks(6) == DEALT, 'a void in flight is waited for, and nothing is paid after it')
            t.join()

            # Refused for good: void at once, not at the deadline, and owed.
            h, r = hand(7), request(7, fold4='fast')
            c.psql("UPDATE lightning_hand_player SET fold_type='normal',folded_at=now(),committed_at_fold=88 WHERE player_id='%s'" % ident(7, 4))
            keep(h, r)
            reap()
            check(kept(h)['reason'] == 'fold_type_disagrees_with_the_recorded_fold', 'a definite refusal says so')
            out = reap()
            check(h not in out['kept_due'] and state(h) == VOIDED and stacks(7) == DEALT and alerts(h) == 1, 'and the hand is voided at the next pass, before its deadline, and owed')

            # No engine takes the table: about two minutes, not for ever.
            h, r = hand(8, past=True), request(8)
            keep(h, r)
            lease('gone', age=60)
            check(kept(h) == {'ok': False, 'again': True, 'reason': 'host_table_has_no_live_engine'}, 'a table with no live engine settles nothing yet')
            asks = 0
            while state(h) != VOIDED and asks < 20:
                asks += h in reap()['kept_due']
                reap()
                later(h)
            check(asks == 8 and stacks(8) == DEALT and alerts(h) == 1, 'eight asks at least ten seconds apart, then the void as before')
            lease('new-engine')

            # An impossible state is refused without stopping the game.
            h, r = hand(9), request(9, won4=200)
            keep(h, r)
            check(kept(h)['reason'] == 'settlement_invariant_failed:conservation' and stacks(9) == DEALT
                  and c.val('SELECT cluster_mode FROM cash_games') == 'lightning', 'a result that does not add up moves nothing and does not freeze the game')
            reap()

            # A frozen game is its operator's.
            h, r = hand(10), request(10)
            keep(h, r)
            c.psql("UPDATE cash_games SET cluster_mode='frozen'")
            check(reap()['kept_due'] == [] and state(h) == 'dealing:false:false' and kept(h)['reason'] == 'cluster_frozen', 'a frozen game settles nothing and voids nothing early')
            c.psql("UPDATE cash_games SET cluster_mode='lightning'")

            # The pass and the settlement never wait for each other on the kept row.
            t = threading.Thread(target=lambda: c.psql('BEGIN; SELECT fn_lightning_reap_formations(); SELECT pg_sleep(1.5); COMMIT'))
            t.start()
            time.sleep(0.5)
            began = time.time()
            got = kept(h)
            check(got['reason'] == 'already_being_settled' and time.time() - began < 0.9, 'a pass still open is not waited for')
            t.join()
            check(kept(h)['ok'] is True and stacks(10) == PLAYED, 'and the next ask settles it')

            h = hand(11, past=True)
            out = reap()
            check(state(h) == VOIDED and alerts(h) == 0, 'a hand with no result is voided at its deadline as before')

            for role in ('anon', 'authenticated'):
                try:
                    c.psql("SET ROLE %s; SELECT fn_lightning_settle_kept_hand('%s')" % (role, h))
                    check(False, role + ' cannot settle')
                except SystemExit:
                    raise
                except Exception:
                    check(True, role + ' cannot settle')
        finally:
            c.stop()


if __name__ == '__main__':
    main()
