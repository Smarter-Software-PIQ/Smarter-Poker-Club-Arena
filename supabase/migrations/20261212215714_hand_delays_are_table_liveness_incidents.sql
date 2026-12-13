-- 20261212215714_hand_delays_are_table_liveness_incidents
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-12 21:57:14 UTC.
--
-- Incident f7bb1e7e. The hand-gap detector measures excess time between
-- deals. Its financial-alerts and drift-incidents copies fell through to
-- the priority-400 money rules, so a critical table delay reached the daily
-- money summary. Classify the normalized detector before both fallbacks.
-- The rule uses ILIKE. Escape each underscore to match only this detector.
-- Keep the existing critical incident, runbook, budgets and investigation
-- path. Never update a historical incident, notification or financial row.
--
-- @rehearsal-schema-only-exempt: Requires the seeded hand_gap_classification v1 selector and the financial and drift classifier rules. An empty schema has neither. The native PostgreSQL runbook suite verifies rollback, replay and routing.
-- @live-proof: (SELECT (smarter_private.reliability_classify('financial-alerts-backfill','fn_ca_hand_gap_watch','critical',false,NULL::text)).incident_class = 'table_liveness' AND (smarter_private.reliability_classify('drift-incidents-updates',smarter_private.reliability_normalize_alertname('financial_alerts:fn_ca_hand_gap_watch'),'info',true)).incident_class = 'table_liveness' AND (smarter_private.reliability_classify('financial-alerts-backfill','fn_ca_ledger_replay','critical',false)).incident_class = 'money_integrity' AND EXISTS (SELECT 1 FROM smarter_private.reliability_runbooks WHERE key = 'hand_gap_classification' AND version = 1 AND eligibility->>'class' = 'table_liveness' AND eligibility->'alertnames' = '["fn_ca_hand_gap_watch"]'::jsonb))

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- Match the full catalog key. A narrower job rule does not cover all feeds.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, job_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, '%', 'fn\_ca\_hand\_gap\_watch', '%', '%', 'table_liveness',
       'critical', false, true, 'Excess delay between hands. Inspect the hand_gap_classification runbook.'
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'fn\_ca\_hand\_gap\_watch'
      AND severity_pattern = '%' AND job_pattern = '%');

-- Runbook selection matches both class and name. Move its exact existing
-- selector in this transaction. A different selector requires fresh review.
UPDATE smarter_private.reliability_runbooks
   SET eligibility = jsonb_set(eligibility, '{class}', '"table_liveness"')
 WHERE key = 'hand_gap_classification' AND version = 1
   AND eligibility = '{"class":"money_integrity","alertnames":["fn_ca_hand_gap_watch"]}'::jsonb;

DO $verify$
DECLARE
  feed text;
  cleared boolean;
  rule smarter_private.reliability_alert_classes;
  detector text := smarter_private.reliability_normalize_alertname('drift_incident:financial_alerts:fn_ca_hand_gap_watch');
  level_name text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM smarter_private.reliability_runbooks
     WHERE key = 'hand_gap_classification' AND version = 1
       AND eligibility = '{"class":"table_liveness","alertnames":["fn_ca_hand_gap_watch"]}'::jsonb
  ) THEN
    RAISE EXCEPTION 'Unexpected hand gap runbook selector';
  END IF;
  FOREACH feed IN ARRAY ARRAY['financial-alerts-backfill','financial-alerts-updates',
                              'drift-incidents-backfill','drift-incidents-updates']
  LOOP
    FOREACH cleared IN ARRAY ARRAY[false,true] LOOP
      level_name := CASE WHEN cleared THEN 'info' ELSE 'critical' END;
      rule := smarter_private.reliability_classify(feed, detector, level_name, cleared);
      IF rule.incident_class IS DISTINCT FROM 'table_liveness' OR rule.is_incident IS NOT TRUE
         OR rule.default_severity IS DISTINCT FROM 'critical'
         OR (smarter_private.reliability_classify(feed, detector, level_name, cleared, NULL::text)).id IS DISTINCT FROM rule.id
         OR (smarter_private.reliability_classify(feed, detector, level_name, cleared, detector)).id IS DISTINCT FROM rule.id THEN
        RAISE EXCEPTION 'Hand delay classification failed for %, resolved %', feed, cleared;
      END IF;
    END LOOP;
    IF (smarter_private.reliability_classify(feed, 'fn_ca_ledger_replay', 'critical', false)).incident_class
       IS DISTINCT FROM 'money_integrity' THEN
      RAISE EXCEPTION 'Ledger incident lost money classification for %', feed;
    END IF;
  END LOOP;
END
$verify$;
COMMIT;
