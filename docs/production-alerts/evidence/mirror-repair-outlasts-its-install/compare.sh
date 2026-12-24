#!/usr/bin/env bash
# Runs the repair function of two versions of 20261224043100 on the same random
# rows in a throwaway local PostgreSQL and compares what each one closes.
# usage: compare.sh <old.sql> <new.sql>   (needs PostgreSQL binaries in $PGBIN)
set -euo pipefail
OLD=$1; NEW=$2; B=${PGBIN:-/usr/lib/postgresql/16/bin}; D=$(mktemp -d /tmp/pgcmpXXXX); trap '"${AS[@]}" "$B/pg_ctl" -D "$D/d" stop -m immediate >/dev/null 2>&1; rm -rf "$D"' EXIT
AS=(); if [ "$(id -u)" = 0 ]; then chown nobody "$D"; AS=(sudo -u nobody); fi
"${AS[@]}" "$B/initdb" -D "$D/d" -U postgres -A trust >/dev/null
"${AS[@]}" "$B/pg_ctl" -D "$D/d" -o "-k $D -c listen_addresses=''" -l "$D/log" -w start >/dev/null
q() { psql -h "$D" -U postgres -v ON_ERROR_STOP=1 -qAt "$@"; }
q <<'SQL'
CREATE SCHEMA smarter_private; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.operational_alert_events(id bigint PRIMARY KEY, source text, event_key text, alertname text, status text,
  payload jsonb, received_at timestamptz, last_received_at timestamptz, UNIQUE(source,event_key));
CREATE INDEX ON public.operational_alert_events(source,alertname,last_received_at DESC,id DESC);
CREATE TABLE public.financial_alerts(id uuid PRIMARY KEY, resolved boolean);
CREATE TABLE public.ca_drift_incidents(id uuid PRIMARY KEY, status text, resolved_at timestamptz, closure_basis text);
SELECT setseed(0.42);
INSERT INTO financial_alerts SELECT gen_random_uuid(), random()<0.7 FROM generate_series(1,3000);
INSERT INTO ca_drift_incidents SELECT gen_random_uuid(), CASE WHEN random()<0.5 THEN 'resolved' ELSE 'open' END,
  CASE WHEN random()<0.2 THEN now() END, CASE WHEN random()<0.2 THEN 'aged_out_unverified' END FROM generate_series(1,3000);
CREATE TABLE ids AS SELECT row_number() OVER () n, id::text FROM (SELECT id FROM financial_alerts UNION ALL SELECT id FROM ca_drift_incidents) x;
-- faults
INSERT INTO operational_alert_events
SELECT g, s, CASE WHEN random()<0.6 THEN i.id||':'||g WHEN random()<0.5 THEN 'not-a-uuid:'||g ELSE 'k'||g END, 'a'||(g%7), 'firing',
  CASE (g%5) WHEN 0 THEN jsonb_build_object('incident_id',i2.id) WHEN 1 THEN jsonb_build_object('original_event',jsonb_build_object('incident_id',i2.id))
   WHEN 2 THEN jsonb_build_object('original_notification',jsonb_build_object('data',jsonb_build_object('incident_id',i2.id)))
   WHEN 3 THEN '{}'::jsonb ELSE jsonb_build_object('alert',jsonb_build_object('fingerprint','f'||(g%50),'startsAt','2026-12-0'||(1+g%9))) END,
  now()-random()*interval '9 days', now()
FROM generate_series(1,6000) g CROSS JOIN LATERAL (SELECT (ARRAY['financial-alerts-backfill','financial-alerts-updates','drift-incidents-backfill',
  'drift-incidents-updates','drift-incident-events-backfill','owner-operational-notifications','alertmanager','openclaw','host-heartbeat','engine-alerts-backfill'])[1+g%10] s) z
JOIN ids i ON i.n=1+(g*37)%6000 JOIN ids i2 ON i2.n=1+(g*53)%6000;
-- recoveries: by key suffix, by 'resolves', by numeric and text ids, malformed, wrong name, and unrelated
INSERT INTO operational_alert_events
SELECT 100000+f.id, f.source, CASE WHEN f.id%11=0 THEN f.event_key||':resolved' ELSE 'r'||f.id END,
  CASE WHEN f.id%13=0 THEN 'other' ELSE f.alertname END, 'resolved',
  CASE WHEN f.id%11=1 THEN jsonb_build_object('resolves',f.event_key) WHEN f.id%11=2 THEN jsonb_build_object('resolves_event_ids',jsonb_build_array(f.id,f.id+10))
   WHEN f.id%11=3 THEN jsonb_build_object('resolves_event_ids',jsonb_build_array(f.id::text)) WHEN f.id%11=4 THEN jsonb_build_object('resolves_event_ids',f.id)
   WHEN f.id%11=5 THEN '["resolves"]'::jsonb WHEN f.id%11=6 THEN jsonb_build_object('resolves',null) ELSE '{}'::jsonb END,
  now()-interval '12 days', now()-interval '11 days' FROM operational_alert_events f WHERE f.id%3=0;
CREATE TABLE start_rows AS SELECT * FROM operational_alert_events; ANALYZE;
SQL
run() { # label file
  sed -n '/^CREATE OR REPLACE FUNCTION smarter_private.reconcile_stale_operational_alert_mirrors/,/^\$function\$;/p' "$2" | q
  q <<SQL
TRUNCATE operational_alert_events; INSERT INTO operational_alert_events SELECT * FROM start_rows; ANALYZE operational_alert_events;
DO \$x\$ DECLARE r jsonb; n int:=0; t timestamptz:=clock_timestamp(); BEGIN LOOP r:=smarter_private.reconcile_stale_operational_alert_mirrors(2000); n:=n+1;
 IF n=1 THEN RAISE NOTICE '$1 first pass % in % ms', r, round(extract(epoch from clock_timestamp()-t)*1000); END IF; EXIT WHEN (r->>'total_resolved')::int=0 OR n>20; END LOOP; END \$x\$;
CREATE TABLE closed_$1 AS SELECT id, status, payload FROM operational_alert_events;
SQL
}
run old "$OLD"; run new "$NEW"
q -c "SELECT 'closed by old '||(SELECT count(*) FROM closed_old o JOIN start_rows s USING(id) WHERE o.status<>s.status)||', by new '||(SELECT count(*) FROM closed_new o JOIN start_rows s USING(id) WHERE o.status<>s.status)||', rows that differ '||(SELECT count(*) FROM (TABLE closed_old EXCEPT TABLE closed_new) a)+(SELECT count(*) FROM (TABLE closed_new EXCEPT TABLE closed_old) b)"
