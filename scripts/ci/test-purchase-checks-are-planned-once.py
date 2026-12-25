#!/usr/bin/env python3
"""The three checks a chip purchase asks most answer the same in plpgsql as in SQL, and faster (real PostgreSQL)."""
import importlib.util
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('foundation', ROOT / 'scripts/ci/test-multi-day-stage-foundation.py')
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
MIGRATION = next((ROOT / 'supabase/migrations').glob('20261225031801_*.sql'))
BEFORE = [
    ('20261224210848_a_promo_unlocks_a_quarter_at_a_time_and_an_entry_fee_counts_.sql', 'fn_ca_promo_fee_state_signature', 'club,usr'),
    ('20260909014534_non_satellite_terminal_settlement_commits_one_stored_receipt.sql', 'fn_ca_has_committed_tournament_receipt', 'event'),
    ('20261002030942_every_chip_store_balances_with_its_ledger_row.sql', 'fn_ca_tournament_counts', 'event'),
]
FIXTURE = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.clubs(id uuid PRIMARY KEY, asset text);
CREATE TABLE public.tournaments(id uuid PRIMARY KEY, club_id uuid, status text, started_at timestamptz);
CREATE FUNCTION public.fn_ca_declare_guard_redefinition(text, text) RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE TABLE public.tournament_refund_entitlements(id uuid PRIMARY KEY, tournament_id uuid);
CREATE TABLE public.ca_promo_unlock_receipts(grant_id uuid);
CREATE INDEX ON public.ca_promo_unlock_receipts(grant_id);
CREATE TABLE public.ca_promo_event_fee_consumption_receipts(club_id uuid, player_id uuid, entitlement_id uuid, earned_at timestamptz);
CREATE INDEX ON public.ca_promo_event_fee_consumption_receipts(club_id, player_id);
CREATE TABLE public.tournament_terminal_settlements(tournament_id uuid PRIMARY KEY);
CREATE TABLE public.tournament_satellite_settlements(tournament_id uuid PRIMARY KEY);
CREATE TABLE public.tournament_cancellation_receipts(tournament_id uuid PRIMARY KEY);
CREATE TABLE public.ca_promo_play_through_grants(id uuid PRIMARY KEY, club_id uuid, user_id uuid, amount numeric, fee_target numeric, closed_at timestamptz, close_reason text, expires_at timestamptz);
CREATE INDEX ON public.ca_promo_play_through_grants(club_id, user_id);
CREATE TABLE public.ca_promo_profit_gates(grant_id uuid PRIMARY KEY, unlocked_at timestamptz);
CREATE TABLE public.ca_promo_profit_overrides(grant_id uuid PRIMARY KEY, overridden_at timestamptz);
CREATE TABLE public.ca_promo_profit_fee_phases(id uuid PRIMARY KEY, grant_id uuid, source_kind text, activated_at timestamptz, closed_at timestamptz);
CREATE INDEX ON public.ca_promo_profit_fee_phases(grant_id);
CREATE TABLE public.ca_promo_profit_custody(grant_id uuid, club_id uuid, user_id uuid, amount numeric);
CREATE INDEX ON public.ca_promo_profit_custody(club_id, user_id); CREATE INDEX ON public.ca_promo_profit_custody(grant_id);
CREATE TABLE public.people AS SELECT gen_random_uuid() AS club, gen_random_uuid() AS usr, n FROM generate_series(1,300) n;
INSERT INTO public.ca_promo_play_through_grants SELECT gen_random_uuid(),club,usr,25,100,
  CASE WHEN k%4=0 THEN now() END,CASE WHEN k%4=0 THEN 'met' END,now()+make_interval(days=>k-3) FROM public.people, generate_series(1,8) k WHERE n%10<>0;
INSERT INTO public.ca_promo_profit_gates SELECT id,CASE WHEN random()<0.3 THEN now() END FROM public.ca_promo_play_through_grants;
INSERT INTO public.ca_promo_profit_overrides SELECT id,now() FROM public.ca_promo_play_through_grants WHERE random()<0.1;
INSERT INTO public.ca_promo_profit_fee_phases SELECT gen_random_uuid(),id,'gift',now()-make_interval(secs=>random()*1e6),NULL FROM public.ca_promo_play_through_grants, generate_series(1,2);
INSERT INTO public.ca_promo_profit_custody SELECT id,club_id,user_id,floor(random()*3) FROM public.ca_promo_play_through_grants;
INSERT INTO public.clubs SELECT gen_random_uuid(),CASE n%3 WHEN 0 THEN 'diamonds' WHEN 1 THEN 'chips' END FROM generate_series(1,30) n;
CREATE TABLE public.events AS SELECT gen_random_uuid() AS event,n FROM generate_series(1,400) n;
INSERT INTO public.tournaments SELECT event,(SELECT id FROM public.clubs ORDER BY md5(id::text||n) LIMIT 1),
  (ARRAY['RUNNING','completed','CANCELLED','canceled','COMPLETED',NULL])[1+n%6] FROM public.events WHERE n<=390;
UPDATE public.tournaments SET status='REGISTERING' WHERE id IN (SELECT event FROM public.events WHERE n%5=0);
INSERT INTO public.ca_promo_unlock_receipts SELECT id FROM public.ca_promo_play_through_grants, generate_series(1,3) WHERE random()<0.5;
INSERT INTO public.tournament_refund_entitlements SELECT gen_random_uuid(),event FROM public.events, generate_series(1,3);
INSERT INTO public.ca_promo_event_fee_consumption_receipts SELECT p.club,p.usr,e.id,now()-make_interval(days=>(random()*10)::int)
  FROM public.people p CROSS JOIN LATERAL (SELECT id FROM public.tournament_refund_entitlements ORDER BY md5(id::text||p.n) LIMIT 5) e;
INSERT INTO public.tournament_terminal_settlements SELECT event FROM public.events WHERE random()<0.4;
INSERT INTO public.tournament_satellite_settlements SELECT event FROM public.events WHERE random()<0.2;
INSERT INTO public.tournament_cancellation_receipts SELECT event FROM public.events WHERE random()<0.5;
ANALYZE;
"""


def check(value, message):
    print(('PASS ' if value else 'FAIL ') + message, flush=True)
    if not value:
        raise SystemExit(1)


def main():
    with tempfile.TemporaryDirectory(prefix='purchase-checks-') as directory:
        c = base.Cluster(directory)
        try:
            c.start()
            c.psql(FIXTURE)
            for file_name, name, _ in BEFORE:
                c.psql(base.function_source(file_name, name))
                print(name, c.val("SELECT md5(pg_get_functiondef(oid)) FROM pg_proc WHERE proname='%s'" % name), flush=True)
            answers, timed = {}, {}
            for phase in ('before', 'after'):
                for _, name, args in BEFORE:
                    rows = 'people' if 'usr' in args else 'events'
                    answers[phase, name] = c.val("SELECT md5(string_agg(public.%s(%s)::text,',' ORDER BY n)) FROM public.%s" % (name, args, rows))
                    timed[phase, name] = float(c.psql(
                        "CREATE TEMP TABLE t(ms float8); DO $$ DECLARE r record; a timestamptz; BEGIN FOR i IN 1..2 LOOP a:=clock_timestamp(); "
                        "FOR r IN SELECT * FROM public.%s LOOP PERFORM public.%s(%s); END LOOP; END LOOP; "
                        "INSERT INTO t SELECT extract(epoch FROM clock_timestamp()-a)*1000; END $$; SELECT ms FROM t"
                        % (rows, name, ','.join('r.' + a for a in args.split(',')))).splitlines()[-1])
                if phase == 'before':
                    c.psql(MIGRATION.read_text())
            for _, name, _ in BEFORE:
                check(answers['before', name] == answers['after', name], '%s gives the same answers' % name)
                old, new = timed['before', name], timed['after', name]
                check(new < old * 0.7, '%s: %.1f ms before, %.1f ms after for one pass' % (name, old, new))
        finally:
            c.stop()


if __name__ == '__main__':
    main()
