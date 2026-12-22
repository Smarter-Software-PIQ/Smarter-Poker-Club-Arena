-- 20261221191500_classify_all_registered_alert_producers.sql
-- @live-proof: (SELECT (smarter_private.reliability_classify('worldhub.stripe-webhook', 'StripeVipPaymentUnconfirmed', 'critical', false)).incident_class = 'money_integrity' AND (smarter_private.reliability_classify('worldhub.stripe-webhook', 'StripePaidCheckoutUnconfirmed', 'critical', false)).incident_class = 'money_integrity' AND (smarter_private.reliability_classify('security-decoy', 'DecoyCredentialUsed', 'critical', false)).incident_class = 'security_access')
--
-- CLASSIFY EVERY REGISTERED WORLD HUB AND CLUB ARENA ALERT PRODUCER (2026-12-21).
--
-- WHAT THIS CHANGES:
--   11 of the 12 registered worldhub.* operational alert sources and 7 registered
--   Club Arena operational alert sources (plus active engine-alerts, certification,
--   Mac Studio SSD watch, and scraper-watchdog producers) fell through to the
--   priority-1000 'unclassified' fallback in smarter_private.reliability_alert_classes.
--   Every row below maps to one of the 21 existing owning-lane classes in
--   ops/ownership.json using the 9-column insert-if-absent + update idiom, and
--   reclassifies open 'unclassified' incidents when reliability_incidents is present.
--
-- Data only: zero DDL, no hot gameplay relation touched.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

-- 1. worldhub.stripe-webhook
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'worldhub.stripe-webhook', 'StripeVipPaymentUnconfirmed', '%', 'money_integrity',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.stripe-webhook' AND alertname_pattern = 'StripeVipPaymentUnconfirmed'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'money_integrity',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub Stripe VIP paid webhook settlement verification; resolves automatically when the paid VIP invoice settles (20261221191500)'
 WHERE source_pattern = 'worldhub.stripe-webhook' AND alertname_pattern = 'StripeVipPaymentUnconfirmed'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'worldhub.stripe-webhook', 'StripePaidCheckoutUnconfirmed', '%', 'money_integrity',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.stripe-webhook' AND alertname_pattern = 'StripePaidCheckoutUnconfirmed'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'money_integrity',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub paid non-VIP Stripe checkout settlement verification; resolves automatically when the order/purchase settles (20261221191500)'
 WHERE source_pattern = 'worldhub.stripe-webhook' AND alertname_pattern = 'StripePaidCheckoutUnconfirmed'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 145, 'worldhub.stripe-webhook', 'Stripe%Dispute%', 'info', 'development_notification',
       'info', false, false, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.stripe-webhook' AND alertname_pattern = 'Stripe%Dispute%'
      AND severity_pattern = 'info');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 145,
       incident_class = 'development_notification',
       default_severity = 'info',
       escalate_immediately = false,
       is_incident = false,
       note = 'World Hub informational Stripe dispute closure receipts (won/warning_closed) are audit records, not open incidents (20261221191500)'
 WHERE source_pattern = 'worldhub.stripe-webhook' AND alertname_pattern = 'Stripe%Dispute%'
   AND severity_pattern = 'info';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'worldhub.stripe-webhook', 'Stripe%Dispute%', '%', 'money_integrity',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.stripe-webhook' AND alertname_pattern = 'Stripe%Dispute%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'money_integrity',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub Stripe chargeback and dispute review alerts (StripeVipDisputeReview, StripeChargeDisputeCreated, StripeChargeDisputeUpdated) (20261221191500)'
 WHERE source_pattern = 'worldhub.stripe-webhook' AND alertname_pattern = 'Stripe%Dispute%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 220, 'worldhub.stripe-webhook', '%', '%', 'money_integrity',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.stripe-webhook' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 220,
       incident_class = 'money_integrity',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub Stripe webhook catch-all routes to money-and-accounting (20261221191500)'
 WHERE source_pattern = 'worldhub.stripe-webhook' AND alertname_pattern = '%'
   AND severity_pattern = '%';

-- 2. worldhub.trivia-money-watch & worldhub.trivia-questions
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'worldhub.trivia-money-watch', '%', '%', 'money_integrity',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.trivia-money-watch' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'money_integrity',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub Trivia escrow, PvP sweep/rating, and tournament money watch (src/lib/trivia/moneyWatch.mjs) (20261221191500)'
 WHERE source_pattern = 'worldhub.trivia-money-watch' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'worldhub.trivia-questions', '%', '%', 'product_health',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.trivia-questions' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'product_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub Trivia pool runway, review queue, and question health checks (pages/api/cron/trivia-pool-guard.js) (20261221191500)'
 WHERE source_pattern = 'worldhub.trivia-questions' AND alertname_pattern = '%'
   AND severity_pattern = '%';

-- 3. worldhub.auth-anomaly, worldhub.csp-report, worldhub.provider-account-watch
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'worldhub.auth-anomaly', '%', '%', 'security_access',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.auth-anomaly' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'security_access',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub auth anomaly spikes (2FA failure, sign-out-everywhere burst, multi-account device) (20261221191500)'
 WHERE source_pattern = 'worldhub.auth-anomaly' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'worldhub.csp-report', '%', '%', 'security_access',
       'warning', false, false, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.csp-report' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'security_access',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = false,
       note = 'World Hub point-in-time CSP violation spike telemetry (src/lib/security/cspReports.mjs); informational in alert-producer-resolution.json (20261221191500)'
 WHERE source_pattern = 'worldhub.csp-report' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'worldhub.provider-account-watch', '%', '%', 'security_access',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.provider-account-watch' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'security_access',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub provider account coverage gap and token expiry watch (src/lib/security/providerAccountWatch.mjs) (20261221191500)'
 WHERE source_pattern = 'worldhub.provider-account-watch' AND alertname_pattern = '%'
   AND severity_pattern = '%';

-- 4. Remaining worldhub.* operational monitors (cron-health, hetzner-silence, scheduled-job-watch, text-channel, push-health, deploy-monitor)
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'worldhub.cron-health', '%', '%', 'monitoring_self',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.cron-health' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'monitoring_self',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub scheduled job failure alerts (src/lib/ops/cronFailureAlerts.mjs) (20261221191500)'
 WHERE source_pattern = 'worldhub.cron-health' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'worldhub.hetzner-silence', '%', '%', 'monitoring_self',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.hetzner-silence' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'monitoring_self',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub Hetzner scheduled job silence detector (src/lib/ops/hetznerSilence.mjs) (20261221191500)'
 WHERE source_pattern = 'worldhub.hetzner-silence' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 190, 'worldhub.scheduled-job-watch', 'Database%', '%', 'database',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.scheduled-job-watch' AND alertname_pattern = 'Database%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 190,
       incident_class = 'database',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub DatabaseCallNearItsTimeLimit watch (src/lib/ops/scheduledJobWatch.mjs) (20261221191500)'
 WHERE source_pattern = 'worldhub.scheduled-job-watch' AND alertname_pattern = 'Database%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'worldhub.scheduled-job-watch', '%', '%', 'monitoring_self',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.scheduled-job-watch' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'monitoring_self',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub HetznerJobFailing scheduled job watch (src/lib/ops/scheduledJobWatch.mjs) (20261221191500)'
 WHERE source_pattern = 'worldhub.scheduled-job-watch' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'worldhub.text-channel', '%', '%', 'monitoring_self',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.text-channel' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'monitoring_self',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub SMS/text delivery channel health check (src/lib/ops/textChannel.mjs) (20261221191500)'
 WHERE source_pattern = 'worldhub.text-channel' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'worldhub.push-health', '%', '%', 'monitoring_self',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.push-health' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'monitoring_self',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub push channel health including OwnerAccountPushNotificationsOff (src/lib/push/pushHealthOperationalAlerts.mjs) (20261221191500)'
 WHERE source_pattern = 'worldhub.push-health' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'worldhub.deploy-monitor', '%', '%', 'release',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.deploy-monitor' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'release',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub Vercel deployment monitor (pages/api/deploy-monitor.js) (20261221191500)'
 WHERE source_pattern = 'worldhub.deploy-monitor' AND alertname_pattern = '%'
   AND severity_pattern = '%';

-- 5. Unclassified Club Arena registered sources (alert-producer-resolution.json)
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'club-invite-notifications', '%', '%', 'product_health',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'club-invite-notifications' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'product_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Club invite agent/super-agent join notification delivery (20261211142400, classified 20261221191500)'
 WHERE source_pattern = 'club-invite-notifications' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'notification-producers', '%', '%', 'product_health',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'notification-producers' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'product_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Player notification durable receipt failure monitor (20261211142826, classified 20261221191500)'
 WHERE source_pattern = 'notification-producers' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 100, 'security-decoy', '%', '%', 'security_access',
       'critical', true, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'security-decoy' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 100,
       incident_class = 'security_access',
       default_severity = 'critical',
       escalate_immediately = true,
       is_incident = true,
       note = 'Decoy credential tripwire alerts (DecoyCredentialUsed, DecoyCredentialFlood; 20261211234233, classified 20261221191500)'
 WHERE source_pattern = 'security-decoy' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'provider-account-watch', '%', '%', 'security_access',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'provider-account-watch' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'security_access',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'Provider account change and event detector (20261212000543, classified 20261221191500)'
 WHERE source_pattern = 'provider-account-watch' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'home-games-ops', '%', '%', 'product_health',
       'warning', false, false, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'home-games-ops' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'product_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = false,
       note = 'Home Games operational signals (seat claim, push rate, stuck game; 20261217183242 specifies non-paging operational signal, classified 20261221191500)'
 WHERE source_pattern = 'home-games-ops' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'home-games-safety', '%', '%', 'security_access',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'home-games-safety' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'security_access',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Home Games safety and minor-age protection signals (20261218041100, classified 20261221191500)'
 WHERE source_pattern = 'home-games-safety' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'weekly-payout', 'MondayCloseBlockerFoundEarly', '%', 'money_integrity',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'weekly-payout' AND alertname_pattern = 'MondayCloseBlockerFoundEarly'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'money_integrity',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Weekly payout readiness early blocker check (weekly_payout_readiness_check, classified 20261221191500)'
 WHERE source_pattern = 'weekly-payout' AND alertname_pattern = 'MondayCloseBlockerFoundEarly'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 220, 'weekly-payout', '%', '%', 'money_integrity',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'weekly-payout' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 220,
       incident_class = 'money_integrity',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Weekly payout source fallback routes to money-and-accounting (20261221191500)'
 WHERE source_pattern = 'weekly-payout' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 250, 'owner-accounting-notifications', '%', '%', 'money_integrity',
       'info', false, false, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'owner-accounting-notifications' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 250,
       incident_class = 'money_integrity',
       default_severity = 'info',
       escalate_immediately = false,
       is_incident = false,
       note = 'Owner accounting document issuance info receipts (status info only; non-incident, money-and-accounting lane, 20261221191500)'
 WHERE source_pattern = 'owner-accounting-notifications' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 250, 'midway-weekly-payout-followup', '%', '%', 'money_integrity',
       'info', false, false, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'midway-weekly-payout-followup' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 250,
       incident_class = 'money_integrity',
       default_severity = 'info',
       escalate_immediately = false,
       is_incident = false,
       note = 'Historical single-shot Midway weekly payout follow-up receipt (non-incident, money-and-accounting lane, 20261221191500)'
 WHERE source_pattern = 'midway-weekly-payout-followup' AND alertname_pattern = '%'
   AND severity_pattern = '%';

-- Priority-240 source-level catch-alls for the remaining registered sources in
-- docs/reliability-controller/alert-producer-resolution.json (placed below specific
-- priority 100..220 alertname rules so exact overrides always win while zero
-- registered sources can ever fall through to priority-1000 unclassified).
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'bug-report-routing', '%', '%', 'product_health', 'warning', false, true, 'Source fallback for bug-report-routing (20261221191500)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'bug-report-routing' AND alertname_pattern = '%' AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'cash-pot-conservation-measurement', '%', '%', 'money_integrity', 'critical', false, true, 'Source fallback for cash-pot-conservation-measurement (20261221191500)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'cash-pot-conservation-measurement' AND alertname_pattern = '%' AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'daily-window', '%', '%', 'release', 'warning', false, true, 'Source fallback for daily-window custody alerts (20261221191500)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'daily-window' AND alertname_pattern = '%' AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'engine-crash-alarm', '%', '%', 'table_liveness', 'critical', false, true, 'Source fallback for engine-crash-alarm (20261221191500)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'engine-crash-alarm' AND alertname_pattern = '%' AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'install-queue', '%', '%', 'release', 'warning', false, true, 'Source fallback for install-queue (20261221191500)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'install-queue' AND alertname_pattern = '%' AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'local.pokeratlas-runtime', '%', '%', 'product_health', 'warning', false, true, 'Source fallback for local.pokeratlas-runtime scraper (20261221191500)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'local.pokeratlas-runtime' AND alertname_pattern = '%' AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'local.series-runtime', '%', '%', 'product_health', 'warning', false, true, 'Source fallback for local.series-runtime scraper (20261221191500)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'local.series-runtime' AND alertname_pattern = '%' AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'local.tournaments-runtime', '%', '%', 'product_health', 'warning', false, true, 'Source fallback for local.tournaments-runtime scraper (20261221191500)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'local.tournaments-runtime' AND alertname_pattern = '%' AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'local.tours-runtime', '%', '%', 'product_health', 'warning', false, true, 'Source fallback for local.tours-runtime scraper (20261221191500)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'local.tours-runtime' AND alertname_pattern = '%' AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'hetzner-network-watch', '%', '%', 'host_capacity', 'warning', false, true, 'Source fallback for hetzner-network-watch (20261221191500)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'hetzner-network-watch' AND alertname_pattern = '%' AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'migration-install-watch', '%', '%', 'release', 'warning', false, true, 'Source fallback for migration-install-watch (20261221191500)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'migration-install-watch' AND alertname_pattern = '%' AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'openclaw', '%', '%', 'monitoring_self', 'warning', false, true, 'Source fallback for openclaw job staleness watch (20261221191500)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'openclaw' AND alertname_pattern = '%' AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'rakeback-settler-read-horizon', '%', '%', 'money_integrity', 'warning', false, true, 'Source fallback for rakeback-settler-read-horizon (20261221191500)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'rakeback-settler-read-horizon' AND alertname_pattern = '%' AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'sp-critical-pager', '%', '%', 'monitoring_self', 'critical', false, true, 'Source fallback for sp-critical-pager after specific CriticalPage.* rules (20261221191500)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'sp-critical-pager' AND alertname_pattern = '%' AND severity_pattern = '%');

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'workers.deploy-error-poll', '%', '%', 'release', 'warning', false, true, 'Source fallback for workers.deploy-error-poll (20261221191500)'
 WHERE NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'workers.deploy-error-poll' AND alertname_pattern = '%' AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 240,
       incident_class = 'release',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Source fallback for workers.deploy-error-poll (20261221191500)'
 WHERE source_pattern = 'workers.deploy-error-poll' AND alertname_pattern = '%'
   AND severity_pattern = '%';

-- 6. Active previously unclassified live operational producers
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'owner-operational-notifications', 'engine_break_failed:%', '%', 'release',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'owner-operational-notifications' AND alertname_pattern = 'engine_break_failed:%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'release',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Engine break window notification routed to release-custody (20261221191500)'
 WHERE source_pattern = 'owner-operational-notifications' AND alertname_pattern = 'engine_break_failed:%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'club-arena.club-create-certification', '%', '%', 'release',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'club-arena.club-create-certification' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'release',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Production club-create certification workflow alerts (20261221191500)'
 WHERE source_pattern = 'club-arena.club-create-certification' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'club-arena.rabbit-hunt-certification', '%', '%', 'release',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'club-arena.rabbit-hunt-certification' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'release',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Production rabbit-hunt certification workflow alerts (20261221191500)'
 WHERE source_pattern = 'club-arena.rabbit-hunt-certification' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'club-arena.migration-merge-window', '%', '%', 'release',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'club-arena.migration-merge-window' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'release',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Migration merge window custody monitor (20261221191500)'
 WHERE source_pattern = 'club-arena.migration-merge-window' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'mac-studio.ssd-watch', '%', '%', 'host_capacity',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'mac-studio.ssd-watch' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'host_capacity',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Mac Studio external SSD capacity and mount health watch (Ssd2LowFreeSpace, SsdVolumeUnusable) (20261221191500)'
 WHERE source_pattern = 'mac-studio.ssd-watch' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'news-scraper', '%', '%', 'product_health',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'news-scraper' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'product_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Poker news scraper story health check (20261221191500)'
 WHERE source_pattern = 'news-scraper' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'workers.scraper-watchdog', '%', '%', 'product_health',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'workers.scraper-watchdog' AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'product_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'External scraper worker liveness/staleness watchdog (ScraperDead, ScraperStale) (20261221191500)'
 WHERE source_pattern = 'workers.scraper-watchdog' AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, '%', 'CashWaitlistStuckOverThreshold', '%', 'table_liveness',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'CashWaitlistStuckOverThreshold'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'table_liveness',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Cash game waitlist progression SLA alert (20261221191500)'
 WHERE source_pattern = '%' AND alertname_pattern = 'CashWaitlistStuckOverThreshold'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, '%', 'WaitlistDeliverySlaDegraded', '%', 'table_liveness',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'WaitlistDeliverySlaDegraded'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'table_liveness',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Cash waitlist seat-offer delivery SLA degradation alert (20261221191500)'
 WHERE source_pattern = '%' AND alertname_pattern = 'WaitlistDeliverySlaDegraded'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, '%', 'ClubArenaEngineConnectionFlood', '%', 'table_liveness',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'ClubArenaEngineConnectionFlood'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'table_liveness',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Engine WebSocket connection flood protection alert (20261221191500)'
 WHERE source_pattern = '%' AND alertname_pattern = 'ClubArenaEngineConnectionFlood'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, '%', 'DailyDigest.midway_free_buy_wrong_settings', '%', 'product_health',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'DailyDigest.midway_free_buy_wrong_settings'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'product_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'DailyDigest Midway free-buy tournament settings drift (20261221191500)'
 WHERE source_pattern = '%' AND alertname_pattern = 'DailyDigest.midway_free_buy_wrong_settings'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, '%', 'DailyDigest.midway_promo_runway_low', '%', 'money_integrity',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'DailyDigest.midway_promo_runway_low'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'money_integrity',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'DailyDigest Midway Union promo wallet runway warning (20261221191500)'
 WHERE source_pattern = '%' AND alertname_pattern = 'DailyDigest.midway_promo_runway_low'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, '%', 'HandProjectionOutboxBacklog%', '%', 'database',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'HandProjectionOutboxBacklog%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'database',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Hand projection outbox backlog warning and critical alerts (20261221191500)'
 WHERE source_pattern = '%' AND alertname_pattern = 'HandProjectionOutboxBacklog%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, '%', 'ClientErrorSpike', '%', 'client_health',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = '%' AND alertname_pattern = 'ClientErrorSpike'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'client_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Alertmanager client runtime error spike alert (20261221191500)'
 WHERE source_pattern = '%' AND alertname_pattern = 'ClientErrorSpike'
   AND severity_pattern = '%';

DO $prove$
BEGIN
  IF (smarter_private.reliability_classify('worldhub.stripe-webhook', 'StripeVipPaymentUnconfirmed', 'critical', false)).incident_class
       IS DISTINCT FROM 'money_integrity'
     OR (smarter_private.reliability_classify('worldhub.stripe-webhook', 'StripePaidCheckoutUnconfirmed', 'critical', false)).incident_class
       IS DISTINCT FROM 'money_integrity'
     OR (smarter_private.reliability_classify('worldhub.trivia-money-watch', 'TriviaEscrowHeldPastDue', 'critical', false)).incident_class
       IS DISTINCT FROM 'money_integrity'
     OR (smarter_private.reliability_classify('worldhub.trivia-questions', 'TriviaEligiblePoolThin', 'warning', false)).incident_class
       IS DISTINCT FROM 'product_health'
     OR (smarter_private.reliability_classify('security-decoy', 'DecoyCredentialUsed', 'critical', false)).incident_class
       IS DISTINCT FROM 'security_access'
     OR (smarter_private.reliability_classify('home-games-ops', 'HomeGamesStuckGame', 'warning', false)).incident_class
       IS DISTINCT FROM 'product_health'
     OR (smarter_private.reliability_classify('weekly-payout', 'MondayCloseBlockerFoundEarly', 'warning', false)).incident_class
       IS DISTINCT FROM 'money_integrity' THEN
    RAISE EXCEPTION 'registered alert producer classification proof failed';
  END IF;

  -- Reclassify any open 'unclassified' incidents on schemas that carry the
  -- 5-arg reliability_classify + reliability_incidents.class_rule_id columns.
  IF to_regclass('smarter_private.reliability_incidents') IS NOT NULL
     AND to_regprocedure('smarter_private.reliability_classify(text,text,text,boolean,text)') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'smarter_private'
          AND table_name = 'reliability_incidents'
          AND column_name = 'class_rule_id'
     ) THEN
    EXECUTE $reclass$
      UPDATE smarter_private.reliability_incidents i
         SET incident_class = (smarter_private.reliability_classify(i.source, i.alertname, i.severity, false, COALESCE(i.scope ->> 'job', ''))).incident_class,
             class_rule_id  = (smarter_private.reliability_classify(i.source, i.alertname, i.severity, false, COALESCE(i.scope ->> 'job', ''))).id,
             title          = regexp_replace(
                                i.title,
                                ' \(unclassified\)$',
                                ' (' || replace((smarter_private.reliability_classify(i.source, i.alertname, i.severity, false, COALESCE(i.scope ->> 'job', ''))).incident_class, '_', ' ') || ')'
                              ),
             updated_at     = clock_timestamp()
       WHERE i.incident_class = 'unclassified'
         AND i.status NOT IN ('recovered', 'closed')
         AND (smarter_private.reliability_classify(i.source, i.alertname, i.severity, false, COALESCE(i.scope ->> 'job', ''))).incident_class <> 'unclassified'
    $reclass$;
  END IF;

  -- Close any stale alertmanager firing rows matching active open reliability_incidents
  -- whose resolved Alertmanager twin (same alertname, fingerprint, startsAt) already arrived,
  -- firing zzz_reliability_intake_update authentically before bulk historical mirror cleanup.
  IF to_regclass('public.operational_alert_events') IS NOT NULL
     AND to_regclass('smarter_private.reliability_incidents') IS NOT NULL THEN
    EXECUTE $am_active$
      UPDATE public.operational_alert_events o
         SET status = 'resolved',
             payload = o.payload || jsonb_build_object(
               'resolved_at', twin.resolved_at,
               'resolved_by_twin', twin.twin_id
             )
        FROM (
          SELECT DISTINCT ON (f.id)
                 f.id AS firing_id,
                 r.id AS twin_id,
                 COALESCE(r.last_received_at, r.received_at) AS resolved_at
            FROM public.operational_alert_events f
            JOIN public.operational_alert_events r
              ON r.source = 'alertmanager'
             AND r.status = 'resolved'
             AND r.alertname = f.alertname
             AND (r.payload -> 'alert') ->> 'fingerprint' = (f.payload -> 'alert') ->> 'fingerprint'
             AND (r.payload -> 'alert') ->> 'startsAt' = (f.payload -> 'alert') ->> 'startsAt'
             AND r.id <> f.id
           WHERE f.source = 'alertmanager'
             AND f.status = 'firing'
             AND EXISTS (
               SELECT 1 FROM smarter_private.reliability_incidents i
                WHERE i.status NOT IN ('recovered', 'closed')
                  AND i.source = f.source
                  AND i.alertname = f.alertname
             )
           ORDER BY f.id, r.id ASC
        ) twin
       WHERE o.id = twin.firing_id
    $am_active$;
  END IF;
END;
$prove$;

COMMIT;
