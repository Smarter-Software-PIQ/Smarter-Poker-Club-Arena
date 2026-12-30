-- The last page of recovered alerts has not transitioned out of verifying yet.
-- Two tables share a drift mirror. Each has its own measured delay and one
-- table has a duplicate notification. The promo watcher has six players.
TRUNCATE smarter_private.reliability_notifications, smarter_private.reliability_notification_incidents;
INSERT INTO smarter_private.reliability_incidents
  (id, fingerprint, incident_class, title, severity, status, source, alertname, group_key,
   opened_at, last_firing_received_at, last_resolved_at, scope, latest_evidence)
SELECT md5('recovery' || n)::uuid, 'recovery' || n, 'money_integrity',
       CASE WHEN n=3 THEN 'promo_job:unlock_recount' ELSE 'Post-commit lag' END,
       'critical', CASE WHEN n=1 THEN 'recovered' ELSE 'verifying' END,
       CASE WHEN n=3 THEN 'drift-incidents' ELSE 'financial-alerts' END,
       CASE WHEN n=3 THEN 'promo_job:unlock_recount' ELSE 'fn_ca_post_commit_lag_watch' END,
       CASE WHEN n=3 THEN 'money_integrity|promo_job:unlock_recount' ELSE 'money_integrity|fn_ca_post_commit_lag_watch' END,
       '2026-12-30 01:00Z'::timestamptz + make_interval(hours=>n),
       '2026-12-30 07:00Z', '2026-12-30 07:10Z',
       CASE WHEN n=3 THEN '{}' ELSE jsonb_build_object('table_id',md5('table'||n)::uuid) END,
       jsonb_build_object('drift_incident_id',md5(CASE WHEN n=3 THEN 'discrepancy6' ELSE 'mirror' END)::uuid)
  FROM generate_series(1,3) n;

INSERT INTO public.tables(id,name)
SELECT md5('table'||n)::uuid, CASE WHEN n=1 THEN 'PLO4 Lightning' ELSE 'NLH Lightning' END
  FROM generate_series(1,2) n;
INSERT INTO public.financial_alerts(id,source,severity,message,context)
SELECT md5('alert'||n)::uuid,'fn_ca_post_commit_lag_watch','critical',repeat('long message ',40),
       jsonb_build_object('table_id',md5('table'||n)::uuid,'p95_s',CASE n WHEN 1 THEN 18.713 ELSE 19.8 END)
  FROM generate_series(1,2) n;
INSERT INTO smarter_private.reliability_alert_members(member_key,fingerprint,status,last_firing_at)
SELECT 'financial-alert:'||md5('alert'||n)::uuid,'recovery'||n,'resolved','2026-12-30 07:00Z'
  FROM generate_series(1,2) n;

INSERT INTO public.profiles(id,display_name)
SELECT md5('person'||n)::uuid, 'Player '||n FROM generate_series(1,7) n;
INSERT INTO public.ca_drift_incidents(id,source,classification,severity,entity_type,entity_id,discrepancy_amount,metadata)
SELECT md5('discrepancy'||n)::uuid,'promo_job:unlock_recount','ledger_imbalance','critical',
       'player',md5('person'||n)::uuid,n, jsonb_build_object('user_id',md5('person'||n)::uuid)
  FROM generate_series(1,7) n;
INSERT INTO smarter_private.reliability_alert_members(member_key,fingerprint,status,last_firing_at)
SELECT 'drift-incidents:promo_job:unlock_recount:'||md5('discrepancy'||n)::uuid,
       'recovery3','resolved',CASE WHEN n=7 THEN '2026-12-28 07:00Z' ELSE '2026-12-30 07:00Z' END::timestamptz
  FROM generate_series(1,7) n;

INSERT INTO smarter_private.reliability_notifications(id,incident_id,kind,state)
SELECT 900000+n, md5('recovery'||least(n,3))::uuid,'escalation','queued' FROM generate_series(1,4) n;
INSERT INTO smarter_private.reliability_notification_incidents(notification_id,incident_id)
SELECT id, incident_id FROM smarter_private.reliability_notifications;
