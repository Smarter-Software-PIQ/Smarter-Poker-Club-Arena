#!/usr/bin/env python3
"""A Lightning game's host table keeps its engine, and a finished hand waits for that engine (real PostgreSQL 17).

Production's bodies run on stub tables in a throwaway cluster: first as they were on 2026-12-30, when hands 63836304 and
63836307 were voided and their winners not paid, then after the migration. Figures are those of hand 63836304.
"""
import importlib.util
import json
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, ROOT / 'scripts/ci' / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


base = load('foundation', 'test-multi-day-stage-foundation.py')
settles = load('settles', 'test-a-finished-lightning-hand-settles-from-its-kept-result.py')
check = settles.check
MIGRATION = next((ROOT / 'supabase/migrations').glob('*_a_lightning_host_table_keeps_its_engine.sql'))
LIVE = ROOT / 'scripts/ci/fixtures/lightning-host-table-preimages.sql'
GAME = 'f26f6efa-0000-4000-8000-000000000001'
FRONT = '160a17ed-0000-4000-8000-000000000001'
SEATED = '924d71d6-0000-4000-8000-000000000001'
EXTRA = """
ALTER TABLE tables ADD COLUMN status text DEFAULT 'running', ADD COLUMN role text DEFAULT 'main', ADD COLUMN main_index integer,
  ADD COLUMN lifecycle text DEFAULT 'live', ADD COLUMN is_deleted boolean DEFAULT false, ADD COLUMN created_at timestamptz DEFAULT now();
ALTER TABLE lightning_pool_session ADD COLUMN cluster_id uuid, ADD COLUMN exited_at timestamptz;
CREATE TABLE profiles(id uuid PRIMARY KEY, is_horse boolean);
"""
# dealt, recorded fold, in at the fold, reported: contributed, won, stack after
PLAYERS = [(213.15, 'none', None, 1, 3, 215.15), (397.71, 'fast', 2, 2, 0, 395.71), (410.55, 'fast', 0, 0, 0, 410.55)]
DEALT, PLAYED = [p[0] for p in PLAYERS], [p[5] for p in PLAYERS]


def main():
    with tempfile.TemporaryDirectory(prefix='host-') as directory:
        c = base.Cluster(directory)
        try:
            c.start()
            c.psql(settles.FIXTURE + EXTRA + 'SET check_function_bodies=off;' + settles.PREIMAGES.read_text())
            c.psql(settles.KEEPS.read_text())
            c.psql(settles.MIGRATION.read_text())
            c.psql('SET check_function_bodies=off;' + LIVE.read_text())
            for signature, md5 in (('public.cash_tables_needing_engine(integer)', '1cbddfd86a63f3d78dc45b854858adde'),
                                   ('public.fn_cash_cluster_front_table(uuid)', 'bba02d8d999ba6c0bee0092054064b94'),
                                   ('smarter_private.lightning_kept_hands_due(uuid)', 'ef420b0985b48e20240b7d6a40845821'),
                                   ('public.fn_lightning_reap_formations(timestamptz,integer,uuid)', 'bbe218d24be3148f923e9b7ca003d746')):
                check(c.val("SELECT md5(pg_get_functiondef('%s'::regprocedure))" % signature) == md5, signature + ' is the body production ran')
            c.psql("INSERT INTO clubs VALUES('%s','chips'); INSERT INTO cash_games VALUES('%s','lightning',now());" % (GAME, GAME)
                   + ''.join("INSERT INTO tables(id,club_id,small_blind,big_blind,max_buy_in,game_variant,cluster_id,main_index)"
                             " VALUES('%s','%s',0.5,1,200,'plo4','%s',%d);" % (t, GAME, GAME, i) for i, t in ((1, FRONT), (2, SEATED))))

            def ident(n, part):
                return '%08d-0000-4000-8000-%012d' % (n, part)

            def hand(n):
                sql = ("INSERT INTO lightning_instance(id,cluster_id,cluster_epoch,state,hand_id,started_at,deadline_at) VALUES"
                       "('%s','%s',1,'dealing','%s',now()-interval '10 s',now()+interval '10 min');"
                       "INSERT INTO lightning_hand(hand_id,cluster_id,cluster_epoch,lightning_instance_id,hand_number,host_table_id)"
                       " VALUES('%s','%s',1,'%s',%d,'%s');" % (ident(n, 900), GAME, ident(n, 0), ident(n, 0), GAME, ident(n, 900), n, FRONT))
                for seat, (dealt, fold, put, *_) in enumerate(PLAYERS, 1):
                    p = ident(n, seat)
                    sql += ("INSERT INTO profiles VALUES('%s',%s);" % (p, seat != 2)
                            + "INSERT INTO table_seats(id,table_id,user_id,stack) VALUES('%s','%s','%s',%s);" % (p, SEATED, p, dealt)
                            + "INSERT INTO lightning_pool_session(id,anchor_seat_id,cluster_id) VALUES('%s','%s','%s');" % (p, p, GAME)
                            + "INSERT INTO lightning_pool_slot(id,pool_session_id) VALUES('%s','%s');" % (p, p)
                            + "INSERT INTO lightning_hand_player(hand_id,player_id,pool_slot_id,seat,stack_before,fold_type,folded_at,committed_at_fold)"
                              " VALUES('%s','%s','%s',%d,%s,'%s',%s,%s);" % (ident(n, 0), p, p, seat, dealt, fold,
                                                                             'NULL' if put is None else 'now()', 'NULL' if put is None else put))
                request = {'p_results': [{'player_id': ident(n, s), 'stack_after': a, 'contributed': k, 'won': w, 'fold_type': f, 'showed': False}
                                         for s, (_, f, _, k, w, a) in enumerate(PLAYERS, 1)],
                           'p_rake': 0, 'p_bbj': 0, 'p_hand_row': {'pot_size': 3, 'big_blind': 1, 'small_blind': 0.5}}
                c.psql(sql)
                c.psql("SET ROLE service_role; SELECT fn_lightning_keep_unsettled_hand('%s','%s','%s','host_lease_lost_before_settlement','%s')"
                       % (ident(n, 0), ident(n, 0), FRONT, json.dumps(request)))
                return ident(n, 0)

            def answer(sql):
                return json.loads(c.psql('SET ROLE service_role; ' + sql).splitlines()[-1])

            def reap():
                return answer('SELECT fn_lightning_reap_formations()')

            def later(h, kept='0 s', deadline='0 s'):
                c.psql("UPDATE smarter_private.lightning_unsettled_hands SET offered_at=offered_at-interval '20 s',kept_at=kept_at-interval '%s'"
                       " WHERE hand_id='%s'; UPDATE lightning_instance SET deadline_at=deadline_at-interval '%s' WHERE hand_id='%s'" % (kept, h, deadline, h))

            def offers(h):
                return int(c.val("SELECT offers FROM smarter_private.lightning_unsettled_hands WHERE hand_id='%s'" % h))

            def state(h):
                return c.val("SELECT i.state||':'||(l.settled_at IS NOT NULL)||':'||(l.voided_at IS NOT NULL) FROM lightning_hand l"
                             " JOIN lightning_instance i ON i.id=l.lightning_instance_id WHERE l.hand_id='%s'" % h)

            def stacks(n):
                return [float(x) for x in c.val("SELECT string_agg(trim_scale(stack)::text,' ' ORDER BY id) FROM table_seats WHERE id::text LIKE '%08d-%%'" % n).split()]

            def alerts(h):
                return int(c.val("SELECT count(*) FROM financial_alerts WHERE context->>'hand_id'='%s'" % h))

            def lease(age=0):
                c.psql("INSERT INTO engine_table_leases VALUES('%s','e',md5('e')::uuid,2,now()-interval '%d s') ON CONFLICT(table_id)"
                       " DO UPDATE SET heartbeat_at=excluded.heartbeat_at" % (FRONT, age))

            def listed():
                rows = c.val("SELECT string_agg(left(table_id::text,8)||':'||player_count||':'||human_count,' ' ORDER BY table_id) FROM cash_tables_needing_engine(2)")
                return rows.split() if rows else []

            WAITING, SETTLED, VOIDED = 'dealing:false:false', 'complete:true:false', 'abandoned:false:true'

            # As it was at 01:18 on 2026-12-30.
            h = hand(1)
            check(listed() == ['924d71d6:3:1'], 'BEFORE: the table every hand is dealt at is not listed, so its engine is retired as idle')
            asks = 0
            for _ in range(20):
                asks += h in reap()['kept_due']
                later(h)
            check(asks == 8 and state(h) == VOIDED and stacks(1) == DEALT and alerts(h) == 1,
                  'BEFORE: eight asks nobody could answer, then the finished hand is voided and its winner unpaid')
            c.psql("UPDATE table_seats SET left_at=now(); UPDATE lightning_pool_session SET exited_at=now()")

            c.psql(MIGRATION.read_text())

            # The host table.
            check(listed() == [], 'a game with nobody in it needs no engine')
            h = hand(2)
            check(listed() == ['160a17ed:1:0', '924d71d6:3:1'], 'the host table is listed with one player, below any deal threshold; a seated table answers as before')
            c.psql("UPDATE lightning_pool_session SET exited_at=now()")
            check('160a17ed:1:0' in listed(), 'it stays listed while a hand bound to it is unsettled, even with the pool closed')
            c.psql("UPDATE lightning_pool_session SET exited_at=NULL WHERE id::text LIKE '00000002-%'; UPDATE tables SET status='closed' WHERE id='" + FRONT + "'")
            check(listed() == ['924d71d6:3:1'], 'a closed table is never listed')
            c.psql("UPDATE tables SET status='running'; INSERT INTO table_seats(id,table_id,user_id,stack) VALUES('%s','%s','%s',5)" % (ident(9, 1), FRONT, ident(9, 1)))
            check(listed() == ['160a17ed:1:1', '924d71d6:3:1'], 'with a chair taken it is listed once, by its own seats')
            c.psql("DELETE FROM table_seats WHERE id='%s'" % ident(9, 1))

            # The kept hand.
            for _ in range(20):
                out = reap()
                later(h)
                if out['kept_due'] or out['instances_abandoned']:
                    break
            check(out['kept_due'] == [] and offers(h) == 0 and state(h) == WAITING, 'no engine: twenty passes ask for nothing, count nothing and void nothing')
            lease(age=60)
            check(reap()['kept_due'] == [] and offers(h) == 0, 'a stale lease is no engine')
            lease()
            check(reap()['kept_due'] == [h] and offers(h) == 1, 'the first pass after an engine takes the table asks for it')
            done = answer("SELECT fn_lightning_settle_kept_hand('%s')" % h)
            check(done['ok'] is True and state(h) == SETTLED and stacks(2) == PLAYED and alerts(h) == 0, 'it settles as it was played')
            check(round(stacks(2)[0] - DEALT[0], 2) == 2 and round(sum(DEALT) - sum(stacks(2)), 2) == 0, 'the winner is up 2.00 and chips are conserved')
            check(listed() == ['160a17ed:1:0', '924d71d6:3:1'], 'the host table stays listed while the pool is open')

            # An engine that is there and still cannot settle it: eight asks, as before.
            h = hand(3)
            asks = 0
            for _ in range(20):
                asks += h in reap()['kept_due']
                later(h)
            check(asks == 8 and state(h) == VOIDED and alerts(h) == 1, 'with a live engine the eight asks still end the wait')

            # No engine ever comes: not for ever.
            lease(age=60)
            h = hand(4)
            later(h, kept='16 min')
            reap()
            check(state(h) == WAITING, 'no engine, before the deadline of the hand: it waits')
            h2 = hand(5)
            later(h2, deadline='11 min')
            reap()
            check(state(h2) == WAITING, 'no engine, past the deadline and under fifteen minutes: it waits')
            c.psql('UPDATE platform SET frozen=true')
            later(h, deadline='11 min')
            reap()
            check(state(h) == WAITING, 'a frozen platform voids nothing, however long')
            c.psql('UPDATE platform SET frozen=false')
            reap()
            check(state(h) == VOIDED and stacks(4) == DEALT and alerts(h) == 1, 'past both, the hand is voided and owed, once')
            check(state(h2) == WAITING, 'and the other one still waits')
        finally:
            c.stop()


if __name__ == '__main__':
    main()
