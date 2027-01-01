#!/usr/bin/env python3
"""The cash pass answers as it did, and an empty Lightning game costs it nothing (real PostgreSQL).

The migration replaces two functions. The old body of each is read back from the migration itself (the drive: the new
text without the block it adds) or from the migration that last wrote it, both checked by the md5 production held on
2026-12-26. Old and new then run over the same 600 games: every mode, empty and seated, enabled and not, always on,
draining, with an "on" condition set, with and without people. Each answer and the row it leaves behind must match.
"""
import hashlib
import importlib.util
import re
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / 'supabase/migrations'
spec = importlib.util.spec_from_file_location('foundation', ROOT / 'scripts/ci/test-multi-day-stage-foundation.py')
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
MIGRATION = next(MIGRATIONS.glob('*_an_empty_lightning_game_costs_the_cash_pass_nothing.sql'))
DRIVE_MD5, TICK_MD5 = 'e60ad3a84ef87acffe086b718e4f75f1', 'e37acf63134a3d3d8a35107ca054a3aa'


def function_text(text, name):
    start = text.index(f'CREATE OR REPLACE FUNCTION public.{name}(')
    quote = re.search(r'\bAS\s+(\$\w*\$)', text[start:])
    body = start + quote.end()
    end = text.index(quote.group(1), body)
    return text[start:body], text[body:end], quote.group(1)


def named(head, body, quote, name, new_name):
    return head.replace(f'public.{name}(', f'public.{new_name}(', 1) + body + quote + ';\n'


def definition(version, name, md5):
    text = next(MIGRATIONS.glob(version + '_*.sql')).read_text()
    head, body, quote = function_text(text, name)
    assert hashlib.md5(body.encode()).hexdigest() == md5, f'{name} is not the pinned text'
    return head, body, quote


FIXTURE = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.clubs(id uuid PRIMARY KEY, lifecycle_status text);
CREATE TABLE public.cash_games(id uuid PRIMARY KEY, club_id uuid, cluster_mode text, cluster_epoch integer DEFAULT 1, lightning_enabled boolean,
  enabled boolean, must_move boolean, handedness integer DEFAULT 6, template_name text DEFAULT 'action', closed_at timestamptz,
  ruleset_snapshot jsonb, lightning_on_condition_since timestamptz, lightning_off_condition_since timestamptz, state text, created_at timestamptz);
-- Production: status defaults to 'waiting', is held to five values, and is null in none of 20,472 cluster tables.
CREATE TABLE public.tables(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cluster_id uuid, status text NOT NULL, lifecycle text, is_deleted boolean, role text, main_index integer, created_at timestamptz DEFAULT now());
CREATE INDEX idx_tables_cluster_active_open ON public.tables(cluster_id) WHERE cluster_id IS NOT NULL AND coalesce(is_deleted,false)=false AND coalesce(lifecycle,'')<>'closed';
CREATE INDEX idx_tables_cluster_closed_status_drift ON public.tables(cluster_id) WHERE lifecycle='closed' AND status<>'closed';
CREATE INDEX tables_cluster_id_idx ON public.tables(cluster_id) WHERE cluster_id IS NOT NULL;
CREATE TABLE public.table_seats(table_id uuid, user_id uuid, stack numeric, left_at timestamptz);
CREATE INDEX ON public.table_seats(table_id);
CREATE TABLE public.lightning_cluster_drain(cluster_id uuid, conversion_id uuid, completed_at timestamptz);
CREATE TABLE public.lightning_operator_request(cluster_id uuid, created_at timestamptz, action text, answer jsonb);
CREATE TABLE public.cash_cluster_conversion(id uuid, cluster_id uuid, conversion_request_id uuid, from_mode text, status text, opened_at timestamptz, closed_at timestamptz);
CREATE TABLE public.cash_cluster_events(game_id uuid, table_id uuid, kind text, payload jsonb);
CREATE TABLE public.people(cluster_id uuid PRIMARY KEY);
CREATE FUNCTION public.fn_cash_cluster_live_eligible(p uuid, p_now timestamptz DEFAULT now(), p_disconnected integer DEFAULT 0) RETURNS integer LANGUAGE sql STABLE AS
 $$ SELECT count(*)::integer FROM public.tables t JOIN public.table_seats s ON s.table_id=t.id AND s.left_at IS NULL AND s.stack>0 WHERE t.cluster_id=p AND t.lifecycle<>'closed' $$;
CREATE FUNCTION public.fn_cash_cluster_lightning_thresholds(p uuid) RETURNS jsonb LANGUAGE sql STABLE AS
 $$ SELECT jsonb_build_object('on', coalesce((ruleset_snapshot#>>'{lightning,on}')::integer,4), 'off', 2) FROM public.cash_games WHERE id=p $$;
-- The part of production's reading that the drive uses; the person check is the slow one.
CREATE FUNCTION public.fn_cash_cluster_human_demand(p uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT 1 FROM public.people WHERE cluster_id=p) $$;
CREATE FUNCTION public.fn_cash_cluster_lightning_state(p uuid) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE g record; v integer; th jsonb; here boolean; BEGIN
 SELECT * INTO g FROM public.cash_games WHERE id=p; v:=public.fn_cash_cluster_live_eligible(p); th:=public.fn_cash_cluster_lightning_thresholds(p);
 here:=public.fn_cash_cluster_human_demand(p); PERFORM pg_sleep(0.004);
 RETURN jsonb_build_object('thresholds',th,'verdict',jsonb_build_object(
  'would_turn_on', g.lightning_enabled AND g.cluster_mode IN ('must_move','pending_on') AND g.enabled AND v>=(th->>'on')::integer AND here,
  'would_turn_off', g.cluster_mode IN ('lightning','pending_off') AND (v<=(th->>'off')::integer OR NOT here),
  'live_eligible', v, 'human_present', here, 'human_demand', here)); END $$;
CREATE FUNCTION public.fn_lightning_config_number(jsonb,text,numeric,numeric,numeric,boolean) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$ SELECT jsonb_build_object('value', coalesce(($1->>$2)::integer,$3::integer)) $$;
CREATE FUNCTION public.moved(p uuid, m text) RETURNS jsonb LANGUAGE sql AS $$ UPDATE public.cash_games SET cluster_mode=m WHERE id=p; SELECT jsonb_build_object('ok',true,'to',m) $$;
CREATE FUNCTION public.fn_cash_cluster_begin_pending_on(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.moved($1,'pending_on') $$;
CREATE FUNCTION public.fn_cash_cluster_abort_pending_on(uuid,uuid,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.moved($1,'must_move') $$;
CREATE FUNCTION public.fn_cash_cluster_commit_lightning(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.moved($1,'lightning') $$;
CREATE FUNCTION public.fn_cash_cluster_begin_pending_off(uuid,uuid,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.moved($1,'pending_off') $$;
CREATE FUNCTION public.fn_cash_cluster_abort_pending_off(uuid,uuid,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.moved($1,'lightning') $$;
CREATE FUNCTION public.fn_cash_cluster_commit_must_move(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.moved($1,'must_move') $$;
CREATE FUNCTION public.fn_lightning_drain_advance(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"drained":true}'::jsonb $$;
CREATE FUNCTION public.fn_cash_cluster_front_table(p uuid) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.tables WHERE cluster_id=p AND lifecycle<>'closed' ORDER BY created_at,id LIMIT 1 $$;

SELECT setseed(0.42);
INSERT INTO public.clubs SELECT gen_random_uuid(), (ARRAY['active','retired','active'])[n] FROM generate_series(1,3) n;
INSERT INTO public.cash_games(id,club_id,cluster_mode,lightning_enabled,enabled,must_move,ruleset_snapshot,lightning_on_condition_since,state,created_at)
SELECT gen_random_uuid(), (SELECT id FROM public.clubs ORDER BY md5(id::text||n) LIMIT 1),
  (ARRAY['must_move','must_move','must_move','lightning','pending_on','pending_off','draining','standard'])[1+(random()*7)::integer], random()<0.85, random()<0.7, random()<0.9,
  CASE (random()*4)::integer WHEN 0 THEN '{"lightning":{"always_on":true}}' WHEN 1 THEN '{"lightning":{"on":0}}' WHEN 2 THEN NULL WHEN 3 THEN '{"lightning":{"pending_on_dwell_ms":0,"min_mode_dwell_ms":0}}' ELSE '{}' END::jsonb,
  CASE WHEN random()<0.2 THEN now()-interval '2 hours' END, 'dormant', now()-make_interval(mins=>n) FROM generate_series(1,600) n;
INSERT INTO public.tables(cluster_id,status,lifecycle,is_deleted,role,main_index,created_at)
SELECT g.id, (ARRAY['waiting','running','closed','closed','paused'])[1+(random()*4)::integer], (ARRAY['live','closed','closed','breaking',NULL])[1+(random()*4)::integer], (ARRAY[false,false,true,NULL])[1+(random()*3)::integer], 'main', k, now()-make_interval(mins=>k)
FROM public.cash_games g, generate_series(1,4) k WHERE random()<0.6;
INSERT INTO public.table_seats SELECT t.id, gen_random_uuid(), (random()*3)::integer*50, CASE WHEN random()<0.3 THEN now() END FROM public.tables t, generate_series(1,4) k WHERE hashtext(t.cluster_id::text)%2=0;
INSERT INTO public.people SELECT id FROM public.cash_games WHERE random()<0.6;
INSERT INTO public.lightning_cluster_drain SELECT id, NULL, CASE WHEN random()<0.5 THEN now() END FROM public.cash_games WHERE random()<0.1;
INSERT INTO public.cash_cluster_conversion SELECT gen_random_uuid(), id, gen_random_uuid(), 'must_move', (ARRAY['pending','committed'])[1+(random())::integer], now()-interval '1 hour', now()-interval '50 minutes' FROM public.cash_games WHERE random()<0.4;
ANALYZE;
"""

COMPARE = """
CREATE TABLE public.answers(which text, id uuid, r jsonb, row_after jsonb, PRIMARY KEY(which,id));
DO $$ DECLARE g uuid; w text; r jsonb; a jsonb; BEGIN
 FOR g IN SELECT id FROM public.cash_games ORDER BY id LOOP FOREACH w IN ARRAY ARRAY['old','new'] LOOP
  BEGIN
   EXECUTE format('SELECT public.%s($1)', CASE w WHEN 'old' THEN 'old_drive' ELSE 'fn_cash_cluster_lightning_drive' END) INTO r USING g;
   SELECT to_jsonb(c) INTO a FROM public.cash_games c WHERE id=g;
   RAISE EXCEPTION 'undo';
  EXCEPTION WHEN raise_exception THEN INSERT INTO public.answers VALUES(w,g,r,a); END;
 END LOOP; END LOOP; END $$;
"""


def check(ok, what):
    print(('PASS ' if ok else 'FAIL ') + what)
    assert ok, what


def main():
    text = MIGRATION.read_text()
    head, body, quote = function_text(text, 'fn_cash_cluster_lightning_drive')
    start = body.index('\n  -- AN EMPTY GAME IS ANSWERED FROM ITS SEATS')
    end = body.index("    END IF;\n  END IF;\n", start) + len("    END IF;\n  END IF;\n")
    old_body = body[:start] + body[end:]
    check(hashlib.md5(old_body.encode()).hexdigest() == DRIVE_MD5, 'without its new block, the drive is the text production held')
    old_drive = named(head, old_body, quote, 'fn_cash_cluster_lightning_drive', 'old_drive')
    old_tick = named(*definition('20261113124849', 'fn_cash_clusters_to_tick', TICK_MD5), 'fn_cash_clusters_to_tick', 'old_to_tick')
    with tempfile.TemporaryDirectory(prefix='empty-lightning-') as directory:
        db = base.Cluster(directory)
        try:
            db.start()
            prove(db, old_drive + old_tick, text)
        finally:
            db.stop()


def prove(db, old, migration):
    db.psql(FIXTURE)
    db.psql(old)
    db.psql(migration)
    db.psql(COMPARE)
    q = lambda s: db.psql(s).strip()
    # A dwell reports the moment it was read.
    same = "(o.r #- '{dwell,first_seen_at}' #- '{dwell,until}') = (n.r #- '{dwell,first_seen_at}' #- '{dwell,until}') AND (o.row_after - 'lightning_on_condition_since' = n.row_after - 'lightning_on_condition_since') AND ((o.row_after->>'lightning_on_condition_since') IS NULL) = ((n.row_after->>'lightning_on_condition_since') IS NULL)"
    differ = q(f"SELECT count(*) FROM public.answers o JOIN public.answers n USING(id) WHERE o.which='old' AND n.which='new' AND NOT ({same})")
    check(differ == '0', f'600 games: every answer and the row it leaves match ({differ} differ)')
    kinds = int(q("SELECT count(DISTINCT r->>'action') FROM public.answers WHERE which='old'"))
    check(kinds >= 8, f'the games ask {kinds} different actions')
    check(q("SELECT count(*) FROM (SELECT game_id,main1_table_id,state,enabled FROM public.old_to_tick() EXCEPT SELECT game_id,main1_table_id,state,enabled FROM public.fn_cash_clusters_to_tick()) x") == '0'
          and q('SELECT count(*) FROM public.old_to_tick()') == q('SELECT count(*) FROM public.fn_cash_clusters_to_tick()'), 'the list of games to visit is the same')
    rows = int(q('SELECT count(*) FROM public.fn_cash_clusters_to_tick() WHERE NOT enabled'))
    check(rows > 20, f'{rows} of them are disabled games kept for an open table')
    ms = lambda f: float(q(f"""CREATE TEMP TABLE IF NOT EXISTS took(ms numeric); TRUNCATE took;
DO $$ DECLARE t timestamptz:=clock_timestamp(); BEGIN PERFORM public.{f}(id) FROM public.cash_games c WHERE cluster_mode='must_move' AND lightning_on_condition_since IS NULL AND public.fn_cash_cluster_live_eligible(id)=0
  AND coalesce(ruleset_snapshot#>>'{{lightning,always_on}}','')<>'true' AND coalesce(ruleset_snapshot#>>'{{lightning,on}}','4')<>'0' AND NOT EXISTS(SELECT 1 FROM public.lightning_cluster_drain d WHERE d.cluster_id=c.id AND d.completed_at IS NULL);
 INSERT INTO took VALUES(extract(epoch FROM clock_timestamp()-t)*1000); END $$; SELECT ms FROM took;""").splitlines()[-1])
    before, after = ms('old_drive'), ms('fn_cash_cluster_lightning_drive')
    check(after < before * 0.4, f'the empty games: {before:.0f} ms before, {after:.0f} ms after')


if __name__ == '__main__':
    main()
