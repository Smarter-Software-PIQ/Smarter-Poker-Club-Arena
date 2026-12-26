#!/usr/bin/env python3
"""A finished Lightning hand that could not settle keeps its result, privately, and says it is owed (real PostgreSQL)."""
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
MIGRATION = next((ROOT / 'supabase/migrations').glob('20261225163623_*.sql'))
FIXTURE = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA smarter_private;
GRANT USAGE ON SCHEMA smarter_private TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA smarter_private GRANT ALL ON TABLES TO service_role;
CREATE TABLE public.lightning_hand(hand_id uuid PRIMARY KEY, hand_number bigint, cluster_id uuid, host_table_id uuid,
  settled_at timestamptz, voided_at timestamptz, void_reason text);
CREATE TABLE public.lightning_instance(id uuid PRIMARY KEY, hand_id uuid, state text, abandon_reason text);
CREATE TABLE public.financial_alerts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), severity text, source text, message text, context jsonb);
CREATE FUNCTION public.fn_raise_server_financial_alert(p_severity text, p_source text, p_message text, p_context jsonb, p_dedupe_key text, p_entity_id text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v uuid;
BEGIN
  IF current_setting('test.alerts_broken', true) = 'on' THEN RAISE EXCEPTION 'the alert door is broken'; END IF;
  SELECT id INTO v FROM public.financial_alerts WHERE context ->> 'dedupe_key' = p_dedupe_key;
  IF v IS NULL THEN
    INSERT INTO public.financial_alerts(severity, source, message, context)
    VALUES (p_severity, p_source, p_message, p_context || jsonb_build_object('dedupe_key', p_dedupe_key)) RETURNING id INTO v;
  END IF;
  RETURN v;
END $$;
CREATE FUNCTION public.fn_lightning_abandoned_instance_voids_its_hand() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
CREATE TRIGGER t AFTER UPDATE OF state ON public.lightning_instance FOR EACH ROW
  WHEN (NEW.state = 'abandoned' AND OLD.state IS DISTINCT FROM 'abandoned') EXECUTE FUNCTION public.fn_lightning_abandoned_instance_voids_its_hand();
"""
TABLE = '121f80d2-5290-42e5-a32b-4d3a702e2772'
REQUEST = json.dumps({
    'p_results': [
        {'player_id': 'aaaaaaaa-0000-4000-8000-000000000001', 'contributed': 20, 'won': 38, 'stack_after': 118},
        {'player_id': 'aaaaaaaa-0000-4000-8000-000000000002', 'contributed': 20, 'won': 0, 'stack_after': 80},
    ],
    'p_rake': 2, 'p_bbj': 0, 'p_hand_row': {'hole_cards': {'aaaaaaaa-0000-4000-8000-000000000001': ['As', 'Kd']}},
})


def check(value, message):
    print(('PASS ' if value else 'FAIL ') + message, flush=True)
    if not value:
        raise SystemExit(1)


def main():
    with tempfile.TemporaryDirectory(prefix='kept-') as directory:
        c = base.Cluster(directory)
        try:
            c.start()
            c.psql(FIXTURE)
            c.psql(MIGRATION.read_text())

            def hand(n):
                h = '00000000-0000-4000-8000-%012d' % n
                c.psql("INSERT INTO public.lightning_hand(hand_id,hand_number,cluster_id,host_table_id) VALUES('%s',%d,gen_random_uuid(),'%s');"
                       "INSERT INTO public.lightning_instance VALUES(gen_random_uuid(),'%s','dealing')" % (h, 63000000 + n, TABLE, h))
                return h

            def keep(h, table=TABLE, role='service_role'):
                out = c.psql("SET ROLE %s; SELECT public.fn_lightning_keep_unsettled_hand('%s','%s','%s','settlement_refused:x','%s'::jsonb)"
                             % (role, h, h, table, REQUEST))
                return json.loads(out.splitlines()[-1])

            def void(h, before=''):
                c.psql("%sUPDATE public.lightning_instance SET state='abandoned', abandon_reason='reaped' WHERE hand_id='%s'" % (before, h))

            def alerts(h):
                return int(c.val("SELECT count(*) FROM public.financial_alerts WHERE context->>'hand_id'='%s'" % h))

            def refused(sql):
                try:
                    c.psql(sql)
                except Exception:
                    return True
                return False

            h = hand(1)
            check(keep(h) == {'ok': True, 'kept': True, 'first': True, 'voided': False} and alerts(h) == 0,
                  'a refused hand is kept, and is not owed while it may still settle')
            check(keep(h)['first'] is False, 'asked twice, one record')
            void(h)
            check(c.val("SELECT voided_at IS NOT NULL FROM public.lightning_hand WHERE hand_id='%s'" % h) == 't' and alerts(h) == 1,
                  'the reaper voids it, and it is owed')
            row = json.loads(c.val("SELECT to_jsonb(a) FROM public.financial_alerts a WHERE context->>'hand_id'='%s'" % h))
            check(row['source'] == 'lightning_settlement' and [w['won'] for w in row['context']['winners']] == [38],
                  'the alert names the winner and the amount')
            check(not any(word in json.dumps(row) for word in ('As', 'Kd', 'hole_cards')), 'the alert carries no card')
            check(json.loads(c.val("SELECT request FROM smarter_private.lightning_unsettled_hands WHERE hand_id='%s'" % h)) == json.loads(REQUEST),
                  'the record is exactly what the settlement was asked')

            h = hand(2)
            void(h)
            check(alerts(h) == 0, 'a hand voided with no result is not owed')
            check(keep(h)['voided'] is True and alerts(h) == 1, 'a record that arrives after the void says it is owed')
            keep(h)
            check(alerts(h) == 1, 'one alert a hand')

            h = hand(3)
            c.psql("UPDATE public.lightning_hand SET settled_at=now() WHERE hand_id='%s'" % h)
            check(keep(h) == {'ok': True, 'kept': False, 'reason': 'settled'}, 'a hand that settled after all keeps nothing')

            h = hand(4)
            keep(h)
            void(h, "SET test.alerts_broken='on'; ")
            check(c.val("SELECT voided_at IS NOT NULL FROM public.lightning_hand WHERE hand_id='%s'" % h) == 't',
                  'a broken alert never stops the void')
            check(keep(h, table='00000000-0000-4000-8000-0000000000ff')['reason'] == 'host_table_mismatch', 'another table cannot write it')

            # The void and the record at the same moment: whichever is second raises the one alert.
            h = hand(5)
            holder = threading.Thread(target=lambda: c.psql(
                "BEGIN; UPDATE public.lightning_instance SET state='abandoned' WHERE hand_id='%s'; SELECT pg_sleep(1.5); COMMIT" % h))
            holder.start()
            time.sleep(0.5)
            answer = keep(h)
            holder.join()
            check(answer['voided'] is True and alerts(h) == 1, 'a void still in flight is waited for, and the hand is owed once')

            for role in ('anon', 'authenticated', 'service_role'):
                check(refused("SET ROLE %s; SELECT request FROM smarter_private.lightning_unsettled_hands" % role), '%s cannot read a record' % role)
            for role in ('anon', 'authenticated'):
                check(refused("SET ROLE %s; SELECT public.fn_lightning_keep_unsettled_hand('%s','%s','%s','x','%s')" % (role, h, h, TABLE, REQUEST)),
                      '%s cannot write one' % role)
        finally:
            c.stop()


if __name__ == '__main__':
    main()
