#!/usr/bin/env python3
"""The alert clean-up closes exactly the right rows, inside its time limit (2026-12-24).

Runs smarter_private.reconcile_stale_operational_alert_mirrors, exactly as migration
20261224043100 writes it, on a throwaway PostgreSQL. On 2026-12-24 its incident join
compared every open alert with every incident, timed out twice at install and held the
terms-of-service fix behind it. Every way a row can name its incident or its resolved
twin is seeded, each with a near miss that must stay open, at production-like volume.
"""
from pathlib import Path
import argparse, os, shutil, subprocess, sys, tempfile
R = Path(__file__).resolve().parents[2]
SQL = next((R / 'supabase/migrations').glob('20261224043100_*.sql')).read_text()
a = SQL.index('CREATE OR REPLACE FUNCTION smarter_private.reconcile_stale_operational_alert_mirrors(')
FN = SQL[a:SQL.index('$function$;', a) + 11]
SEED = r"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA smarter_private;
CREATE TABLE public.operational_alert_events(id bigint PRIMARY KEY, source text, event_key text, alertname text, status text,
  severity text DEFAULT 'warning', payload jsonb DEFAULT '{}', received_at timestamptz DEFAULT now(), last_received_at timestamptz DEFAULT now(),
  UNIQUE(source, event_key));
CREATE TABLE public.financial_alerts(id uuid PRIMARY KEY, resolved boolean);
CREATE TABLE public.ca_drift_incidents(id uuid PRIMARY KEY, status text, resolved_at timestamptz, closure_basis text);
INSERT INTO ca_drift_incidents SELECT md5('i'||g)::uuid, CASE WHEN g%5=0 THEN 'open' ELSE 'resolved' END, NULL,
  CASE WHEN g=7 THEN 'aged_out_unverified' END FROM generate_series(1,40000) g;
INSERT INTO financial_alerts VALUES (md5('f1')::uuid,true),(md5('f2')::uuid,false);
INSERT INTO operational_alert_events(id,source,event_key,alertname,status,payload)
  SELECT 100000+g,'filler','f'||g,'n'||g%50,'resolved',jsonb_build_object('text',repeat(md5(g::text),40)) FROM generate_series(1,40000) g;
INSERT INTO operational_alert_events(id,source,event_key,alertname,status,payload)
  SELECT 200000+g,'drift-incidents-backfill',md5('i'||g*5)::uuid||':x','d','firing',jsonb_build_object('text',repeat(md5(g::text),40)) FROM generate_series(1,1500) g;
-- Many open and many resolved rows of one name: the shape that made the twin step quadratic.
INSERT INTO operational_alert_events(id,source,event_key,alertname,status,payload)
  SELECT 300000+g,'busy','o'||g,'b','firing','{}' FROM generate_series(1,2000) g;
INSERT INTO operational_alert_events(id,source,event_key,alertname,status,payload)
  SELECT 400000+g,'busy','r'||g,'b','resolved',jsonb_build_object('text',repeat(md5(g::text),40)) FROM generate_series(1,6000) g;
INSERT INTO operational_alert_events(id,source,event_key,alertname,status,payload) VALUES
 -- close (ids under 50)
 (1,'drift-incidents-backfill',md5('i1')::uuid||':created','d','firing','{}'),
 (2,'drift-incidents-updates','k2','d','firing',jsonb_build_object('incident_id',md5('i2')::uuid)),
 (3,'drift-incident-events-backfill','k3','d','firing',jsonb_build_object('original_event',jsonb_build_object('incident_id',md5('i3')::uuid))),
 (4,'owner-operational-notifications','k4','d','firing',jsonb_build_object('original_notification',jsonb_build_object('data',jsonb_build_object('incident_id',md5('i4')::uuid)))),
 (9,'financial-alerts-updates',md5('f1')::uuid||':x','f','firing','{}'),(5,'t','k5','a','firing','{}'),(6,'t','k6','a','firing','{}'),(7,'t','k7','a','firing','{}'),(8,'t','k8','a','firing','{}'),
 -- stay open (ids 50-99)
 (50,'drift-incidents-backfill','not-a-uuid:created','d','firing','{}'),
 (51,'drift-incidents-backfill',md5('i7')::uuid||':created','d','firing','{}'),
 (52,'drift-incidents-backfill',md5('i5')::uuid||':created','d','firing','{}'),
 (53,'drift-incidents-updates','k53','d','firing',jsonb_build_object('original_notification',jsonb_build_object('data',jsonb_build_object('incident_id',md5('i4')::uuid)))),
 (56,'financial-alerts-updates',md5('f2')::uuid||':x','f','firing','{}'),(57,'financial-alerts-backfill','nope:x','f','firing','{}'),(54,'t','k54','a','firing','{}'),(55,'t','k55','a','firing','{}'),
 (90005,'t','k5:resolved','a','resolved','{}'),(90006,'t','r6','a','resolved','{"resolves":"k6"}'),
 (90007,'t','r7','a','resolved','{"resolves_event_ids":[7,"x"]}'),(90008,'t','r8','a','resolved','{"resolves_event_ids":["8"]}'),
 (90054,'t','k54:resolved','other','resolved','{}'),(90055,'elsewhere','r55','a','resolved','{"resolves_event_ids":[55],"resolves":"k55"}');
ANALYZE;
"""
CHECK = r"""
SET statement_timeout='4s';
DO $$ DECLARE v jsonb; ids bigint[]; BEGIN
  v := smarter_private.reconcile_stale_operational_alert_mirrors(500);
  SELECT array_agg(id ORDER BY id) INTO ids FROM operational_alert_events WHERE id < 100 AND status = 'resolved';
  IF ids IS DISTINCT FROM ARRAY[1,2,3,4,5,6,7,8,9]::bigint[] THEN RAISE EXCEPTION 'closed % (%)', ids, v; END IF;
  IF (v->>'total_resolved')::int <> 9 THEN RAISE EXCEPTION 'counted %', v; END IF;
  IF EXISTS(SELECT 1 FROM operational_alert_events WHERE id < 50 AND status = 'resolved' AND payload->'root_cause_verified' <> 'false') THEN RAISE EXCEPTION 'cause marked verified'; END IF;
  v := smarter_private.reconcile_stale_operational_alert_mirrors(500);
  IF (v->>'total_resolved')::int <> 0 THEN RAISE EXCEPTION 'a second pass closed %', v; END IF;
END $$;
"""
p = argparse.ArgumentParser(); p.add_argument('--pg-bin', default='/usr/lib/postgresql/17/bin'); p.add_argument('--port', default='55493')
o = p.parse_args(); d = tempfile.mkdtemp(prefix='alert-mirror-'); env = {**os.environ, 'PGHOST': d, 'PGPORT': o.port, 'PGUSER': 'proof', 'PGDATABASE': 'postgres'}
def pg(n, *x, **k): return subprocess.run([f'{o.pg_bin}/{n}', *x], env=env, text=True, capture_output=True, **k)
try:
    r = pg('initdb', '-D', d + '/d', '-U', 'proof', '-A', 'trust')
    if r.returncode == 0: r = subprocess.run([f'{o.pg_bin}/pg_ctl', '-D', d + '/d', '-w', '-l', d + '/log', '-o', f"-k {d} -p {o.port} -c listen_addresses=''", 'start'], stdout=subprocess.DEVNULL)
    if r.returncode: sys.exit('COULD NOT TELL: PostgreSQL did not start')
    r = pg('psql', '-Xqv', 'ON_ERROR_STOP=1', input=SEED + FN + CHECK)
    if r.returncode: sys.exit('FAIL  ' + r.stderr[-1500:])
    print('PASS  the alert clean-up closes only named rows, inside four seconds')
finally:
    pg('pg_ctl', '-D', d + '/d', '-m', 'immediate', 'stop'); shutil.rmtree(d, ignore_errors=True)
