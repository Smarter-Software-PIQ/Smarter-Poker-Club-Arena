-- ═══════════════════════════════════════════════════════════════════════════
-- TIER:         3
-- AUTHOR:       Antigravity (money-and-accounting / reliability-controller / alarms-and-watches)
-- AFFECTS:      smarter_private.reliability_alert_classes,
--               smarter_private.reliability_incidents (reclassify any unclassified rows),
--               smarter_private.record_host_heartbeat(text, jsonb),
--               smarter_private.host_heartbeat_check(),
--               public.fn_ca_promo_run_scheduled_leak_audit(integer)
-- IRREVERSIBLE: no (explicit paste-able ROLLBACK block included below)
-- @live-proof: (SELECT (smarter_private.reliability_classify('worldhub.revenuecat-webhook', 'RevenueCatIapSettlementUnconfirmed', 'critical', false, '')).incident_class = 'money_integrity' AND (smarter_private.reliability_classify('kings-club-ad-offers', 'KingsClubAdOfferAutoPayoutStalled', 'warning', false, '')).incident_class = 'money_integrity' AND (smarter_private.reliability_classify('host-heartbeat', 'HostVolumeNotMounted', 'critical', false, '')).incident_class = 'host_capacity' AND (smarter_private.reliability_classify('promo-leak-watch', 'PromoUntrackedLeakDetected', 'critical', false, '')).incident_class = 'money_integrity')
--
-- WHY:
--   1. Newly audited World Hub, Ops Mac, scraper, certification, and notification-mirror
--      operational alert producers (`worldhub.revenuecat-webhook`, `kings-club-ad-offers`,
--      `meta-oauth-canary`, `charity-scraper`, `tour-scraper`, `local.tour-scraper-runtime`,
--      `club-arena.heads-up-rematch-certification`, `promo-leak-watch`,
--      `host-heartbeat` `HostVolumeNotMounted` / `HostEnvCredentialRejected` / `%`,
--      `sp-daily-digest` `%`, `owner-operational-push`, and `owner-operational-notifications` `%`)
--      lacked explicit `smarter_private.reliability_alert_classes` rules and fell through
--      to the priority-1000 `unclassified` bucket.
--   2. `smarter_private.record_host_heartbeat` and `smarter_private.host_heartbeat_check`
--      auto-resolved `HostHeartbeatMissing` and `HostDiskNearlyFull` when healthy,
--      but left `HostVolumeNotMounted` stuck at `status = 'firing'` even after subsequent
--      heartbeats proved the volume was mounted (`mounted: true` / numeric `free_pct`).
--   3. `public.fn_ca_promo_run_scheduled_leak_audit` emitted `financial_incident`
--      notifications (`incident_kind = 'promo_untracked_leak'`) when `v_count > 0`
--      without recording/resolving a deterministic `promo-leak-watch` operational alert
--      or resolving open `promo_untracked_leak` mirror alerts once `v_count = 0`.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $pre$
DECLARE
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('smarter_private.record_host_heartbeat(text,jsonb)', '377400aa87b7efb4e60487501586ccde'),
    ('smarter_private.host_heartbeat_check()', '41f049ebc41f6651cd471de183964018'),
    ('public.fn_ca_promo_run_scheduled_leak_audit(integer)', 'e0511ce9ad9400d6b95ed2ce8a46f4d7')
  ) v(sig, hash) LOOP
    IF md5(pg_get_functiondef(to_regprocedure(f.sig))) IS DISTINCT FROM f.hash THEN
      RAISE EXCEPTION 'pre-flight failed: % changed since review (got %)',
        f.sig, md5(pg_get_functiondef(to_regprocedure(f.sig)));
    END IF;
  END LOOP;
END
$pre$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. Complete smarter_private.reliability_alert_classes rules
-- ═══════════════════════════════════════════════════════════════════════════

-- 1a. worldhub.revenuecat-webhook
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'worldhub.revenuecat-webhook', 'RevenueCatIapSettlementUnconfirmed', '%', 'money_integrity',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.revenuecat-webhook'
      AND alertname_pattern = 'RevenueCatIapSettlementUnconfirmed'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'money_integrity',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub RevenueCat mobile IAP paid event settlement verification; resolves automatically via resolveIapSettlementAlerts / fn_iap_settle_event (20261222)'
 WHERE source_pattern = 'worldhub.revenuecat-webhook'
   AND alertname_pattern = 'RevenueCatIapSettlementUnconfirmed'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 220, 'worldhub.revenuecat-webhook', '%', '%', 'money_integrity',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'worldhub.revenuecat-webhook'
      AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 220,
       incident_class = 'money_integrity',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub RevenueCat mobile IAP webhook catch-all routes to money-and-accounting (20261222)'
 WHERE source_pattern = 'worldhub.revenuecat-webhook'
   AND alertname_pattern = '%'
   AND severity_pattern = '%';

-- 1b. kings-club-ad-offers
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'kings-club-ad-offers', 'KingsClubAdOfferAutoPayoutStalled', '%', 'money_integrity',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'kings-club-ad-offers'
      AND alertname_pattern = 'KingsClubAdOfferAutoPayoutStalled'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'money_integrity',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Kings Club ad offer auto-payout retry stall canary; resolves automatically via resolveOpenKingsClubAlerts (20261222)'
 WHERE source_pattern = 'kings-club-ad-offers'
   AND alertname_pattern = 'KingsClubAdOfferAutoPayoutStalled'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'kings-club-ad-offers', 'MidwayUnionPromoWalletLow', '%', 'money_integrity',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'kings-club-ad-offers'
      AND alertname_pattern = 'MidwayUnionPromoWalletLow'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'money_integrity',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Midway Union promo wallet low-runway alert for Kings Club ad offers; resolves automatically once promo wallet is topped up (20261222)'
 WHERE source_pattern = 'kings-club-ad-offers'
   AND alertname_pattern = 'MidwayUnionPromoWalletLow'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'kings-club-ad-offers', 'KingsClubAdOfferNeedsReview', '%', 'product_health',
       'warning', false, false, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'kings-club-ad-offers'
      AND alertname_pattern = 'KingsClubAdOfferNeedsReview'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'product_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = false,
       note = 'Kings Club ad offer operator review queue notification; auto-resolves once queue clears (20261222)'
 WHERE source_pattern = 'kings-club-ad-offers'
   AND alertname_pattern = 'KingsClubAdOfferNeedsReview'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 220, 'kings-club-ad-offers', '%', '%', 'money_integrity',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'kings-club-ad-offers'
      AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 220,
       incident_class = 'money_integrity',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Kings Club ad offers catch-all routes to money-and-accounting (20261222)'
 WHERE source_pattern = 'kings-club-ad-offers'
   AND alertname_pattern = '%'
   AND severity_pattern = '%';

-- 1c. meta-oauth-canary
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'meta-oauth-canary', 'MetaOAuthCanaryFailed', '%', 'product_health',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'meta-oauth-canary'
      AND alertname_pattern = 'MetaOAuthCanaryFailed'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'product_health',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'Meta OAuth login canary failure; resolves automatically on next clean canary run (20261222)'
 WHERE source_pattern = 'meta-oauth-canary'
   AND alertname_pattern = 'MetaOAuthCanaryFailed'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'meta-oauth-canary', '%', '%', 'product_health',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'meta-oauth-canary'
      AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'product_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Meta OAuth canary warning and catch-all (20261222)'
 WHERE source_pattern = 'meta-oauth-canary'
   AND alertname_pattern = '%'
   AND severity_pattern = '%';

-- 1d. charity-scraper, tour-scraper, local.tour-scraper-runtime
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'charity-scraper', '%', '%', 'product_health',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'charity-scraper'
      AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'product_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub charity poker scraper alert; auto-resolves via resolve_scraper_alerts (20261222)'
 WHERE source_pattern = 'charity-scraper'
   AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'tour-scraper', '%', '%', 'product_health',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'tour-scraper'
      AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'product_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub poker tour scraper alert; auto-resolves via resolve_scraper_alerts (20261222)'
 WHERE source_pattern = 'tour-scraper'
   AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'local.tour-scraper-runtime', '%', '%', 'product_health',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'local.tour-scraper-runtime'
      AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 240,
       incident_class = 'product_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'World Hub local tour stealth scraper runtime alert; auto-resolves via resolve_local_runtime_alert (20261222)'
 WHERE source_pattern = 'local.tour-scraper-runtime'
   AND alertname_pattern = '%'
   AND severity_pattern = '%';

-- 1e. club-arena.heads-up-rematch-certification & promo-leak-watch
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'club-arena.heads-up-rematch-certification', '%', '%', 'release',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'club-arena.heads-up-rematch-certification'
      AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 200,
       incident_class = 'release',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Club Arena heads-up rematch post-deploy certification verdict (20261222)'
 WHERE source_pattern = 'club-arena.heads-up-rematch-certification'
   AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'promo-leak-watch', '%', '%', 'money_integrity',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'promo-leak-watch'
      AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'money_integrity',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'Scheduled promo untracked leak watchdog; auto-resolves in fn_ca_promo_run_scheduled_leak_audit when leak_count returns to 0 (20261222)'
 WHERE source_pattern = 'promo-leak-watch'
   AND alertname_pattern = '%'
   AND severity_pattern = '%';

-- 1f. host-heartbeat & sp-daily-digest fallbacks
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'host-heartbeat', 'HostVolumeNotMounted', '%', 'host_capacity',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'host-heartbeat'
      AND alertname_pattern = 'HostVolumeNotMounted'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'host_capacity',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'External SSD work/archive volume unmounted on Ops host; resolves automatically when heartbeat reports mounted (20261222)'
 WHERE source_pattern = 'host-heartbeat'
   AND alertname_pattern = 'HostVolumeNotMounted'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'host-heartbeat', 'HostEnvCredentialRejected', '%', 'security_access',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'host-heartbeat'
      AND alertname_pattern = 'HostEnvCredentialRejected'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'security_access',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'Ops host environment credential rejected; resolves automatically once heartbeat authenticates cleanly (20261222)'
 WHERE source_pattern = 'host-heartbeat'
   AND alertname_pattern = 'HostEnvCredentialRejected'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 240, 'host-heartbeat', '%', '%', 'host_capacity',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'host-heartbeat'
      AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 240,
       incident_class = 'host_capacity',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Host heartbeat catch-all routes to database-and-hosts (20261222)'
 WHERE source_pattern = 'host-heartbeat'
   AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 250, 'sp-daily-digest', '%', '%', 'product_health',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'sp-daily-digest'
      AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 250,
       incident_class = 'product_health',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Smarter.Poker daily digest catch-all routes to daily-digest (20261222)'
 WHERE source_pattern = 'sp-daily-digest'
   AND alertname_pattern = '%'
   AND severity_pattern = '%';

-- 1g. owner-operational-push & owner-operational-notifications mirrors
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'owner-operational-push', 'financial_incident%', '%', 'money_integrity',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'owner-operational-push'
      AND alertname_pattern = 'financial_incident%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'money_integrity',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'Owner operational push financial incident mirror (20261222)'
 WHERE source_pattern = 'owner-operational-push'
   AND alertname_pattern = 'financial_incident%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'owner-operational-push', 'guarantee_bank_%', '%', 'money_integrity',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'owner-operational-push'
      AND alertname_pattern = 'guarantee_bank_%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'money_integrity',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Owner operational push guarantee bank mirror (20261222)'
 WHERE source_pattern = 'owner-operational-push'
   AND alertname_pattern = 'guarantee_bank_%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 180, 'owner-operational-push', 'engine_break_%', '%', 'release',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'owner-operational-push'
      AND alertname_pattern = 'engine_break_%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 180,
       incident_class = 'release',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Owner operational push engine break mirror (20261222)'
 WHERE source_pattern = 'owner-operational-push'
   AND alertname_pattern = 'engine_break_%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 180, 'owner-operational-push', 'system:Horse Fleet%', '%', 'horse_fleet_throughput',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'owner-operational-push'
      AND alertname_pattern = 'system:Horse Fleet%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 180,
       incident_class = 'horse_fleet_throughput',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Owner operational push Horse Fleet mirror (20261222)'
 WHERE source_pattern = 'owner-operational-push'
   AND alertname_pattern = 'system:Horse Fleet%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 250, 'owner-operational-push', '%', '%', 'development_notification',
       'info', false, false, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'owner-operational-push'
      AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 250,
       incident_class = 'development_notification',
       default_severity = 'info',
       escalate_immediately = false,
       is_incident = false,
       note = 'Owner operational push informational mirror fallback (20261222)'
 WHERE source_pattern = 'owner-operational-push'
   AND alertname_pattern = '%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'owner-operational-notifications', 'financial_incident%', '%', 'money_integrity',
       'critical', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'owner-operational-notifications'
      AND alertname_pattern = 'financial_incident%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'money_integrity',
       default_severity = 'critical',
       escalate_immediately = false,
       is_incident = true,
       note = 'Owner operational notification financial incident mirror (20261222)'
 WHERE source_pattern = 'owner-operational-notifications'
   AND alertname_pattern = 'financial_incident%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'owner-operational-notifications', 'guarantee_bank_%', '%', 'money_integrity',
       'warning', false, true, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'owner-operational-notifications'
      AND alertname_pattern = 'guarantee_bank_%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 150,
       incident_class = 'money_integrity',
       default_severity = 'warning',
       escalate_immediately = false,
       is_incident = true,
       note = 'Owner operational notification guarantee bank mirror (20261222)'
 WHERE source_pattern = 'owner-operational-notifications'
   AND alertname_pattern = 'guarantee_bank_%'
   AND severity_pattern = '%';

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 250, 'owner-operational-notifications', '%', '%', 'development_notification',
       'info', false, false, ''
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'owner-operational-notifications'
      AND alertname_pattern = '%'
      AND severity_pattern = '%');

UPDATE smarter_private.reliability_alert_classes
   SET priority = 250,
       incident_class = 'development_notification',
       default_severity = 'info',
       escalate_immediately = false,
       is_incident = false,
       note = 'Owner operational notification informational mirror fallback (20261222)'
 WHERE source_pattern = 'owner-operational-notifications'
   AND alertname_pattern = '%'
   AND severity_pattern = '%';

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. Auto-resolve HostVolumeNotMounted in record_host_heartbeat & host_heartbeat_check
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION smarter_private.record_host_heartbeat(p_host text, p_details jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  prior smarter_private.host_heartbeats%ROWTYPE;
  n timestamptz := clock_timestamp();
BEGIN
  IF p_host IS NULL OR p_host !~ '^[a-z0-9-]{3,64}$' THEN
    RAISE EXCEPTION 'host_heartbeat_host_invalid' USING ERRCODE = '22023';
  END IF;
  IF p_details IS NULL OR jsonb_typeof(p_details) <> 'object' THEN
    RAISE EXCEPTION 'host_heartbeat_details_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO prior FROM smarter_private.host_heartbeats h WHERE h.host = p_host FOR UPDATE;
  INSERT INTO smarter_private.host_heartbeats AS h (host, beat_at, details)
  VALUES (p_host, n, p_details)
  ON CONFLICT (host) DO UPDATE
    SET beat_at = EXCLUDED.beat_at,
        details = EXCLUDED.details,
        silent_since = NULL,
        silence_event_key = NULL;
  IF prior.silence_event_key IS NOT NULL THEN
    UPDATE public.operational_alert_events e
       SET status = 'resolved',
           payload = e.payload || jsonb_build_object('resolved_at', n, 'resolution', 'heartbeat resumed')
     WHERE e.source = 'host-heartbeat'
       AND e.event_key = prior.silence_event_key
       AND e.status = 'firing';
    PERFORM public.fn_record_operational_alert(
      'host-heartbeat',
      prior.silence_event_key || ':resumed',
      'HostHeartbeatResumed',
      'info',
      'info',
      jsonb_build_object(
        'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
        'host', p_host,
        'outage_event_key', prior.silence_event_key,
        'silent_since', prior.silent_since,
        'resumed_at', n,
        'silence', (n - prior.beat_at)::text
      )
    );
  END IF;
  IF jsonb_typeof(p_details -> 'disks') = 'object' THEN
    UPDATE public.operational_alert_events e
       SET status = 'resolved',
           payload = e.payload || jsonb_build_object('resolved_at', n, 'resolution', 'volume mounted in host heartbeat')
     WHERE e.source = 'host-heartbeat'
       AND e.alertname = 'HostVolumeNotMounted'
       AND e.status = 'firing'
       AND e.payload ->> 'host' = p_host
       AND (e.payload ->> 'volume') IS NOT NULL
       AND jsonb_typeof(p_details -> 'disks' -> (e.payload ->> 'volume')) = 'object'
       AND (
         (p_details -> 'disks' -> (e.payload ->> 'volume') ->> 'mounted') = 'true'
         OR jsonb_typeof(p_details -> 'disks' -> (e.payload ->> 'volume') -> 'free_pct') = 'number'
       );
  END IF;
  RETURN jsonb_build_object('host', p_host, 'beat_at', n, 'resolved_silence', prior.silence_event_key IS NOT NULL);
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.record_host_heartbeat(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION smarter_private.host_heartbeat_check()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  h record;
  d record;
  n timestamptz := clock_timestamp();
  fired int := 0;
  disks int := 0;
  k text;
BEGIN
  FOR h IN
    SELECT *
      FROM smarter_private.host_heartbeats
     WHERE expected
       AND silence_event_key IS NULL
       AND beat_at < n - max_silence
     FOR UPDATE
  LOOP
    k := 'missing:' || h.host || ':' || to_char(h.beat_at AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISS');
    PERFORM public.fn_record_operational_alert(
      'host-heartbeat',
      k,
      'HostHeartbeatMissing',
      'firing',
      'critical',
      jsonb_build_object(
        'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
        'host', h.host,
        'last_beat', h.beat_at,
        'silence', (n - h.beat_at)::text,
        'allowed', h.max_silence::text,
        'last_details', h.details
      )
    );
    UPDATE smarter_private.host_heartbeats
       SET silent_since = n,
           silence_event_key = k
     WHERE host = h.host;
    fired := fired + 1;
  END LOOP;

  FOR d IN
    SELECT hb.host, v.key AS volume, (v.value ->> 'free_pct')::numeric AS free_pct, v.value AS info
      FROM smarter_private.host_heartbeats hb,
           jsonb_each(CASE WHEN jsonb_typeof(hb.details -> 'disks') = 'object' THEN hb.details -> 'disks' ELSE '{}'::jsonb END) v
     WHERE hb.expected
       AND jsonb_typeof(v.value -> 'free_pct') = 'number'
       AND (v.value ->> 'free_pct')::numeric < 5
  LOOP
    PERFORM public.fn_record_operational_alert(
      'host-heartbeat',
      'disk:' || d.host || ':' || d.volume || ':' || to_char(n AT TIME ZONE 'America/Chicago', 'YYYYMMDD'),
      'HostDiskNearlyFull',
      'firing',
      'warning',
      jsonb_build_object(
        'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
        'host', d.host,
        'volume', d.volume,
        'free_pct', d.free_pct,
        'disk', d.info
      )
    );
    disks := disks + 1;
  END LOOP;

  -- A disk warning resolves once its volume is back above 5% free (2026-11-24).
  UPDATE public.operational_alert_events e
     SET status = 'resolved',
         payload = e.payload || jsonb_build_object('resolved_at', n, 'resolution', 'free space is back above 5%')
   WHERE e.source = 'host-heartbeat'
     AND e.alertname = 'HostDiskNearlyFull'
     AND e.status = 'firing'
     AND EXISTS (
       SELECT 1
         FROM smarter_private.host_heartbeats hb
        WHERE hb.host = e.payload ->> 'host'
          AND hb.expected
          AND jsonb_typeof(hb.details -> 'disks' -> (e.payload ->> 'volume') -> 'free_pct') = 'number'
     )
     AND NOT EXISTS (
       SELECT 1
         FROM smarter_private.host_heartbeats hb
        WHERE hb.host = e.payload ->> 'host'
          AND hb.expected
          AND jsonb_typeof(hb.details -> 'disks' -> (e.payload ->> 'volume') -> 'free_pct') = 'number'
          AND (hb.details -> 'disks' -> (e.payload ->> 'volume') ->> 'free_pct')::numeric < 5
     );

  -- An unmounted volume alert resolves once its host reports the volume mounted again (2026-12-22).
  UPDATE public.operational_alert_events e
     SET status = 'resolved',
         payload = e.payload || jsonb_build_object('resolved_at', n, 'resolution', 'volume is mounted in host_heartbeats')
   WHERE e.source = 'host-heartbeat'
     AND e.alertname = 'HostVolumeNotMounted'
     AND e.status = 'firing'
     AND EXISTS (
       SELECT 1
         FROM smarter_private.host_heartbeats hb
        WHERE hb.host = e.payload ->> 'host'
          AND hb.expected
          AND jsonb_typeof(hb.details -> 'disks' -> (e.payload ->> 'volume')) = 'object'
          AND (
            (hb.details -> 'disks' -> (e.payload ->> 'volume') ->> 'mounted') = 'true'
            OR jsonb_typeof(hb.details -> 'disks' -> (e.payload ->> 'volume') -> 'free_pct') = 'number'
          )
     );

  RETURN jsonb_build_object('checked_at', n, 'silences_fired', fired, 'disk_warnings', disks);
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.host_heartbeat_check() FROM PUBLIC, anon, authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 3. Auto-resolve promo_untracked_leak alerts in fn_ca_promo_run_scheduled_leak_audit
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.fn_ca_promo_run_scheduled_leak_audit(p_lookback_hours integer DEFAULT 2)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_P2_20261221
  -- PROMO_LEAK_ALERT_AUTORESOLVE_20261222
  v_hours       integer := GREATEST(1, LEAST(COALESCE(p_lookback_hours, 2), 168));
  v_since       timestamptz := clock_timestamp() - make_interval(hours => v_hours);
  v_report      jsonb;
  v_count       integer := 0;
  v_total       numeric := 0;
  v_sample      jsonb := '[]'::jsonb;
  v_run_id      uuid;
  v_status      text;
  v_owner_id    uuid;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-promo-scheduled-leak-audit', 0)) THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'already_running');
  END IF;

  v_report := public.fn_ca_promo_untracked_leak_check(v_since);
  v_count := COALESCE((v_report ->> 'leak_count')::integer, 0);
  v_sample := COALESCE(v_report -> 'leaks', '[]'::jsonb);

  SELECT COALESCE(SUM(COALESCE((elem ->> 'amount')::numeric, 0)), 0)::numeric
    INTO v_total
    FROM jsonb_array_elements(v_sample) elem;

  v_status := CASE WHEN v_count > 0 THEN 'alert' ELSE 'ok' END;

  INSERT INTO public.ca_promo_leak_audit_runs (
    window_since, leak_count, total_leak_amount, status, sample
  ) VALUES (
    v_since, v_count, v_total, v_status, v_sample
  )
  RETURNING id INTO v_run_id;

  IF v_count > 0 THEN
    IF to_regprocedure('public.fn_record_operational_alert(text,text,text,text,text,jsonb)') IS NOT NULL THEN
      PERFORM public.fn_record_operational_alert(
        'promo-leak-watch',
        'promo_untracked_leak:active',
        'PromoUntrackedLeakDetected',
        'firing',
        'critical',
        jsonb_build_object(
          'audit_run_id', v_run_id,
          'leak_count', v_count,
          'total_leak_amount', round(v_total, 2),
          'window_since', v_since
        )
      );
    END IF;

    -- Emit a single deduplicated financial_incident alert to affected club/union owners.
    FOR v_owner_id IN
      SELECT DISTINCT u.owner_id
        FROM (
          SELECT c.owner_id
            FROM public.clubs c
           WHERE c.id IN (
             SELECT DISTINCT (elem ->> 'club_id')::uuid
               FROM jsonb_array_elements(v_sample) elem
              WHERE elem ->> 'club_id' IS NOT NULL
           )
          UNION
          SELECT un.owner_id
            FROM public.unions un
            JOIN public.clubs c ON c.union_id = un.id
           WHERE c.id IN (
             SELECT DISTINCT (elem ->> 'club_id')::uuid
               FROM jsonb_array_elements(v_sample) elem
              WHERE elem ->> 'club_id' IS NOT NULL
           )
        ) u
        JOIN public.profiles p ON p.id = u.owner_id
       WHERE u.owner_id IS NOT NULL
         AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false
    LOOP
      IF NOT EXISTS (
        SELECT 1 FROM public.notifications n
         WHERE n.user_id = v_owner_id
           AND n.type = 'financial_incident'
           AND n.data ->> 'incident_kind' = 'promo_untracked_leak'
           AND n.created_at >= clock_timestamp() - interval '1 hour'
      ) THEN
        INSERT INTO public.notifications (
          user_id, type, title, message, link, action_url, data
        ) VALUES (
          v_owner_id,
          'financial_incident',
          'Untracked Promo Credit Detected',
          format(
            'Promo Leak Watchdog Detected %s Untracked Credit(s) Totaling %s Chips In The Last %s Hours.',
            v_count,
            trim(to_char(round(v_total, 2), 'FM999,999,990.00')),
            v_hours
          ),
          '/hub/club-arena',
          '/hub/club-arena',
          jsonb_build_object(
            'incident_kind', 'promo_untracked_leak',
            'audit_run_id', v_run_id,
            'leak_count', v_count,
            'total_leak_amount', round(v_total, 2),
            'window_since', v_since
          )
        );
      END IF;
    END LOOP;
  ELSE
    IF to_regclass('public.operational_alert_events') IS NOT NULL THEN
      IF to_regprocedure('public.fn_record_operational_alert(text,text,text,text,text,jsonb)') IS NOT NULL
         AND EXISTS (
           SELECT 1
             FROM public.operational_alert_events e
            WHERE e.source = 'promo-leak-watch'
              AND e.status = 'firing'
         ) THEN
        PERFORM public.fn_record_operational_alert(
          'promo-leak-watch',
          'promo_untracked_leak:active:resolved',
          'PromoUntrackedLeakDetected',
          'resolved',
          'info',
          jsonb_build_object(
            'resolves', 'promo_untracked_leak:active',
            'audit_run_id', v_run_id,
            'resolved_at', clock_timestamp(),
            'resolution', 'scheduled promo leak audit clean'
          )
        );
      END IF;

      UPDATE public.operational_alert_events e
         SET status = 'resolved',
             payload = e.payload || jsonb_build_object(
               'resolved_at', clock_timestamp(),
               'resolution', 'scheduled promo leak audit clean',
               'audit_run_id', v_run_id
             )
       WHERE e.source IN ('owner-operational-notifications', 'owner-operational-push')
         AND e.status = 'firing'
         AND (
           e.payload ->> 'incident_kind' = 'promo_untracked_leak'
           OR e.payload -> 'data' ->> 'incident_kind' = 'promo_untracked_leak'
         );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'run_id', v_run_id,
    'status', v_status,
    'leak_count', v_count,
    'total_leak_amount', round(v_total, 2),
    'window_since', v_since
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_run_scheduled_leak_audit(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_run_scheduled_leak_audit(integer) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 4. Reclassify any open or historical unclassified reliability_incidents & verify
-- ═══════════════════════════════════════════════════════════════════════════

DO $post$
DECLARE
  v_bad integer;
BEGIN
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
         AND (smarter_private.reliability_classify(i.source, i.alertname, i.severity, false, COALESCE(i.scope ->> 'job', ''))).incident_class <> 'unclassified'
    $reclass$;
  END IF;

  IF to_regprocedure('smarter_private.reliability_classify(text,text,text,boolean,text)') IS NOT NULL THEN
    SELECT count(*) INTO v_bad
      FROM (VALUES
        ('worldhub.revenuecat-webhook', 'RevenueCatIapSettlementUnconfirmed', 'critical', 'money_integrity'),
        ('kings-club-ad-offers', 'KingsClubAdOfferAutoPayoutStalled', 'warning', 'money_integrity'),
        ('kings-club-ad-offers', 'MidwayUnionPromoWalletLow', 'warning', 'money_integrity'),
        ('meta-oauth-canary', 'MetaOAuthCanaryFailed', 'critical', 'product_health'),
        ('charity-scraper', 'ScraperFailure', 'warning', 'product_health'),
        ('tour-scraper', 'ScraperFailure', 'warning', 'product_health'),
        ('local.tour-scraper-runtime', 'TourScraperRuntimeFailed', 'warning', 'product_health'),
        ('club-arena.heads-up-rematch-certification', 'HeadsUpRematchFailed', 'warning', 'release'),
        ('promo-leak-watch', 'PromoUntrackedLeakDetected', 'critical', 'money_integrity'),
        ('host-heartbeat', 'HostVolumeNotMounted', 'critical', 'host_capacity'),
        ('host-heartbeat', 'HostEnvCredentialRejected', 'critical', 'security_access'),
        ('sp-daily-digest', 'DailyDigestUnexpectedCheck', 'warning', 'product_health'),
        ('owner-operational-push', 'financial_incident:promo', 'critical', 'money_integrity')
      ) AS t(src, alert, sev, expected_class)
     WHERE (smarter_private.reliability_classify(t.src, t.alert, t.sev, false, '')).incident_class IS DISTINCT FROM t.expected_class;

    IF v_bad > 0 THEN
      RAISE EXCEPTION 'post-apply verification failed: % alert classifications mismatched', v_bad;
    END IF;
  END IF;

  IF has_function_privilege('service_role', 'smarter_private.record_host_heartbeat(text,jsonb)'::regprocedure, 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.record_host_heartbeat(text,jsonb)'::regprocedure, 'EXECUTE')
     OR has_function_privilege('anon', 'smarter_private.record_host_heartbeat(text,jsonb)'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply verification failed: smarter_private.record_host_heartbeat exposed';
  END IF;

  IF has_function_privilege('service_role', 'smarter_private.host_heartbeat_check()'::regprocedure, 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.host_heartbeat_check()'::regprocedure, 'EXECUTE')
     OR has_function_privilege('anon', 'smarter_private.host_heartbeat_check()'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply verification failed: smarter_private.host_heartbeat_check exposed';
  END IF;

  IF NOT has_function_privilege('service_role', 'public.fn_ca_promo_run_scheduled_leak_audit(integer)'::regprocedure, 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_ca_promo_run_scheduled_leak_audit(integer)'::regprocedure, 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_ca_promo_run_scheduled_leak_audit(integer)'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply verification failed: privileges drifted on fn_ca_promo_run_scheduled_leak_audit';
  END IF;
END
$post$;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK (Tier 3 - paste as a new forward revert migration if needed)
-- ═══════════════════════════════════════════════════════════════════════════
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '30s';
-- -- Re-apply predecessor definitions of record_host_heartbeat, host_heartbeat_check,
-- -- and fn_ca_promo_run_scheduled_leak_audit pinned in $pre$.
-- COMMIT;
