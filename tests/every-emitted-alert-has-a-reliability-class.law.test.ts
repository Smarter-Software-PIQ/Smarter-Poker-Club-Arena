/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW: EVERY EMITTED ALERT HAS A RELIABILITY CLASS
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Production audit on 2026-11-25 found active escalated and stale incidents
 * rotting in `unclassified` (OpponentHudDrift, PushZombieSubscriptions,
 * HostDiskNearlyFull, rakeback_settler_read_horizon_held, DailyDigest.*,
 * financial_attestation:🟢 Midway burn-in gate is GREEN) plus 13 Prometheus
 * rules and 4 server/src engine alerts lacking non-unclassified rules in
 * `smarter_private.reliability_alert_classes`.
 *
 * This law replays the migration corpus's `reliability_alert_classes` rules
 * in version order using PostgreSQL `reliability_classify` semantics
 * (`ILIKE`, ordered by `priority, id`) and enforces that EVERY alert emitted
 * by:
 *   1. `infra/monitoring/*.yml` (all non-quarantined Prometheus rules),
 *   2. `fn_sp_digest_attention` (`DailyDigest.*`) & `fn_sp_critical_scan`
 *      (`CriticalPage.*`), and
 *   3. Club Arena engine (`server/src/`) & SQL watches
 * resolves to an explicit non-`unclassified` `incident_class`, while the
 * global `priority = 1000` fallback stays `unclassified` for unknown alerts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CLUB_ARENA_WATCH_ALERTS,
  ROOT,
  classify,
  digestAndCriticalScanAlertsInRepo,
  prometheusAlertsInRepo,
  reliabilityAlertClassCorpus,
  replayReliabilityAlertClasses,
  serverEngineAlertsInRepo,
  splitStatements,
} from './helpers/reliabilityAlertClassReplay';
import { migrationCorpus } from './helpers/migrationCorpus';

describe('every emitted alert has an explicit non-unclassified reliability class', () => {
  const rules = replayReliabilityAlertClasses();
  const preHardeningRules = replayReliabilityAlertClasses('20261125022248');

  it('proves RED-before: prior to 20261125022248 the audited alerts fell into unclassified', () => {
    const previouslyUnclassified: Array<[string, string]> = [
      ['alertmanager', 'ClassicCashFloorDark'],
      ['alertmanager', 'HandMemoryDomainMissingOnCashShowdown'],
      ['alertmanager', 'EventDbBulkheadSaturated'],
      ['alertmanager', 'EventDbBulkheadOpen'],
      ['host-heartbeat', 'HostDiskNearlyFull'],
      ['engine-alerts-backfill', 'OpponentHudDrift'],
      ['engine-alerts-backfill', 'ClubArenaHorseFleetLoopStopped'],
      ['worldhub.push-health', 'PushZombieSubscriptions'],
      ['sp-daily-digest', 'DailyDigest.phone_verification_low'],
      ['sp-daily-digest', 'DailyDigest.client_crash'],
      ['owner-operational-notifications', 'financial_attestation:🟢 Midway burn-in gate is GREEN'],
    ];
    for (const [source, alertname] of previouslyUnclassified) {
      const cls = classify(preHardeningRules, source, alertname);
      expect(cls?.incident_class, `${source}/${alertname} before 20261125022248`).toBe(
        'unclassified'
      );
    }
  });

  it('classifies 100% of non-quarantined Prometheus alerts in infra/monitoring/*.yml out of unclassified', () => {
    const prom = prometheusAlertsInRepo();
    expect(prom.length).toBeGreaterThan(150);
    const unclassified = prom.filter(({ alertname }) => {
      const cls = classify(rules, 'alertmanager', alertname, 'warning', false);
      return !cls || cls.incident_class === 'unclassified';
    });
    expect(
      unclassified.map((u) => `${u.file}: ${u.alertname}`),
      'Add an explicit reliability_alert_classes migration mapping for every new Prometheus alert so it never rots in unclassified.'
    ).toEqual([]);
  });

  it('classifies 100% of DailyDigest.* and CriticalPage.* rules out of unclassified', () => {
    const items = digestAndCriticalScanAlertsInRepo();
    expect(items.length).toBeGreaterThanOrEqual(25);
    const unclassified = items.filter(({ source, alertname }) => {
      const cls = classify(rules, source, alertname, 'warning', false);
      return !cls || cls.incident_class === 'unclassified';
    });
    expect(
      unclassified.map((u) => `${u.source}/${u.alertname}`),
      'Add an explicit priority-150 reliability_alert_classes mapping for every DailyDigest.* / CriticalPage.* rule.'
    ).toEqual([]);
  });

  it('classifies 100% of server/src engine alerts and Club Arena SQL watches out of unclassified', () => {
    const serverAlerts = serverEngineAlertsInRepo();
    expect(serverAlerts).toContain('OpponentHudDrift');
    const allWatchPairs = [
      ...serverAlerts.map((alertname) => ({
        source: 'engine-alerts-backfill',
        alertname,
        severity: 'warning',
      })),
      ...CLUB_ARENA_WATCH_ALERTS,
    ];
    const unclassified = allWatchPairs.filter(({ source, alertname, severity }) => {
      const cls = classify(rules, source, alertname, severity ?? 'warning', false);
      return !cls || cls.incident_class === 'unclassified';
    });
    expect(
      unclassified.map((u) => `${u.source}/${u.alertname}`),
      'Add an explicit reliability_alert_classes mapping for every engine/SQL watch alert.'
    ).toEqual([]);
  });

  it('preserves the global priority-1000 unclassified fallback and non-incident receipts', () => {
    const unknown = classify(rules, 'alertmanager', 'SomethingNobodyClassified', 'warning', false);
    expect(unknown?.incident_class).toBe('unclassified');
    expect(unknown?.escalate_immediately).toBe(true);

    const warming = classify(
      rules,
      'alertmanager',
      'HorseFleetThroughputBaselineWarming',
      'warning',
      false
    );
    expect(warming?.incident_class).toBe('horse_fleet_throughput');
    expect(warming?.is_incident).toBe(false);

    const exposure = classify(
      rules,
      'horse-exposure-watch',
      'PersonBeatsHorsesBeyondTwoSE',
      'warning',
      false
    );
    expect(exposure?.incident_class).toBe('horse_exposure_analysis');
    expect(exposure?.is_incident).toBe(false);

    const greenGate = classify(
      rules,
      'owner-operational-notifications',
      'financial_attestation:🟢 Midway burn-in gate is GREEN',
      'warning',
      false
    );
    expect(greenGate?.incident_class).toBe('development_notification');
    expect(greenGate?.is_incident).toBe(false);

    const chipAttention = classify(
      rules,
      'owner-operational-notifications',
      'financial_attestation:📋 Chip integrity: attention needed',
      'warning',
      false
    );
    expect(chipAttention?.incident_class).toBe('money_integrity');
    expect(chipAttention?.is_incident).toBe(true);
  });

  it('hardening migration stays pure DML (zero function or cron.job collisions) with a live proof', () => {
    const mig = migrationCorpus().find((m) =>
      m.name.endsWith('_classify_remaining_alerts_and_backfill_unclassified_incident.sql')
    );
    expect(mig, 'Track 3 alert-classification migration must exist').toBeDefined();
    expect(mig!.sql).toContain('-- @live-proof:');
    expect(mig!.sql).not.toMatch(/\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\b/i);
    expect(mig!.sql).not.toMatch(/\bcron\.(?:schedule|alter_job|unschedule)\b/i);
  });

  it('classifies 100% of registered alert producers in alert-producer-resolution.json (RED-before / GREEN-after *_classify_all_registered_alert_producers.sql)', () => {
    const phase2Mig = reliabilityAlertClassCorpus().find((m) =>
      m.name.endsWith('_classify_all_registered_alert_producers.sql')
    );
    expect(phase2Mig, 'Phase 2 alert-producer classification migration must exist').toBeDefined();
    expect(phase2Mig!.sql).toContain('-- @live-proof:');
    expect(phase2Mig!.sql).not.toMatch(/\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\b/i);
    expect(phase2Mig!.sql).not.toMatch(/\bcron\.(?:schedule|alter_job|unschedule)\b/i);

    const prePhase2Rules = replayReliabilityAlertClasses(phase2Mig!.name.slice(0, 14));
    const redBeforePairs: Array<[string, string]> = [
      ['worldhub.stripe-webhook', 'StripeVipPaymentUnconfirmed'],
      ['worldhub.stripe-webhook', 'StripePaidCheckoutUnconfirmed'],
      ['worldhub.trivia-money-watch', 'EscrowSettlementDrift'],
      ['worldhub.trivia-questions', 'QuestionPoolRunwayLow'],
      ['worldhub.auth-anomaly', 'AuthCredentialStuffingBurst'],
      ['worldhub.csp-report', 'CspViolationSpike'],
      ['worldhub.provider-account-watch', 'ProviderAccountWatchCoverageGap'],
      ['worldhub.cron-health', 'ScheduledJobFailing'],
      ['worldhub.hetzner-silence', 'HetznerHeartbeatSilent'],
      ['worldhub.scheduled-job-watch', 'ScheduledJobMissed'],
      ['worldhub.text-channel', 'TextsNotWorking'],
      ['worldhub.push-health', 'OwnerAccountPushNotificationsOff'],
      ['club-invite-notifications', 'ClubInviteNotificationStalled'],
      ['notification-producers', 'NotificationProducerError'],
      ['security-decoy', 'DecoyCanaryTouched'],
      ['provider-account-watch', 'ProviderAccountTokenExpiringSoon'],
      ['home-games-ops', 'HomeGamesCronFailed'],
      ['home-games-safety', 'HomeGamesSafetyReport'],
      ['weekly-payout', 'MondayCloseBlockerFoundEarly'],
    ];
    for (const [source, alertname] of redBeforePairs) {
      const beforeCls = classify(prePhase2Rules, source, alertname, 'warning', false);
      expect(
        beforeCls?.incident_class,
        `${source}/${alertname} before ${phase2Mig!.name.slice(0, 14)}`
      ).toBe('unclassified');

      const afterCls = classify(rules, source, alertname, 'warning', false);
      expect(afterCls, `${source}/${alertname} must match a rule`).toBeDefined();
      expect(afterCls!.incident_class, `${source}/${alertname} after ${phase2Mig!.name}`).not.toBe(
        'unclassified'
      );
    }

    expect(
      classify(rules, 'worldhub.stripe-webhook', 'StripeVipPaymentUnconfirmed', 'critical', false)
        ?.incident_class
    ).toBe('money_integrity');
    expect(
      classify(rules, 'worldhub.stripe-webhook', 'StripePaidCheckoutUnconfirmed', 'critical', false)
        ?.incident_class
    ).toBe('money_integrity');

    // Every registered source in docs/reliability-controller/alert-producer-resolution.json
    // (tested with a generic unknown alertname when the source has source-level coverage, or
    // its representative alertname) must classify out of `unclassified`.
    const registryPath = join(
      ROOT,
      'docs',
      'reliability-controller',
      'alert-producer-resolution.json'
    );
    const registrySources = JSON.parse(readFileSync(registryPath, 'utf8')).sources as Record<
      string,
      { kind: string }
    >;
    const representativeAlertBySource: Record<string, string> = {
      alertmanager: 'ClassicCashFloorDark',
      'engine-alerts-backfill': 'OpponentHudDrift',
      'financial-alerts-backfill': 'vip_signup_promo_diamonds',
      'financial-alerts-updates': 'vip_signup_promo_diamonds',
      'drift-incidents-backfill': 'chip_conservation_drift',
      'drift-incidents-updates': 'chip_conservation_drift',
      'host-heartbeat': 'HostDiskNearlyFull',
      'sp-critical-pager': 'CriticalPage.hub_health',
      'sp-daily-digest': 'DailyDigest.phone_verification_low',
      'owner-operational-notifications':
        'financial_attestation:📋 Chip integrity: attention needed',
      'weekly-payout': 'MondayCloseBlockerFoundEarly',
      'worldhub.push-health': 'OwnerAccountPushNotificationsOff',
      'horse-exposure-watch': 'PersonBeatsHorsesBeyondTwoSE',
      'money-tripwire': 'MoneyTripwireAccountCredit',
      'ledger-fingerprint': 'LedgerFingerprintMismatch',
      'player-timeout-watch': 'ConnectedPlayerForcedOut',
      'local.tour-scraper-runtime': 'DailyDigest.tour_sources_stale',
    };
    const unclassifiedRegisteredSources: string[] = [];
    for (const source of Object.keys(registrySources)) {
      const sampleAlert = representativeAlertBySource[source] ?? 'RegisteredProducerSampleAlert';
      const cls = classify(rules, source, sampleAlert, 'warning', false);
      if (!cls || cls.incident_class === 'unclassified') {
        unclassifiedRegisteredSources.push(`${source}/${sampleAlert}`);
      }
    }
    expect(
      unclassifiedRegisteredSources,
      'Every registered source in alert-producer-resolution.json must classify out of unclassified.'
    ).toEqual([]);

    // Phase 3 RED-before / GREEN-after proof for *_classify_and_resolve_all_remaining_operational_alert_sources.sql
    const phase3Mig = reliabilityAlertClassCorpus().find((m) =>
      m.name.endsWith('_classify_and_resolve_all_remaining_operational_alert_sources.sql')
    );
    expect(
      phase3Mig,
      'Phase 3 operational alert classification migration must exist'
    ).toBeDefined();
    expect(phase3Mig!.sql).toContain('-- @live-proof:');
    const prePhase3Rules = replayReliabilityAlertClasses(phase3Mig!.name.slice(0, 14));
    const phase3Pairs: Array<[string, string, string]> = [
      ['worldhub.revenuecat-webhook', 'RevenueCatIapSettlementUnconfirmed', 'money_integrity'],
      ['kings-club-ad-offers', 'KingsClubAdOfferAutoPayoutStalled', 'money_integrity'],
      ['kings-club-ad-offers', 'MidwayUnionPromoWalletLow', 'money_integrity'],
      ['meta-oauth-canary', 'MetaOAuthCanaryFailed', 'product_health'],
      ['charity-scraper', 'ScraperFailure', 'product_health'],
      ['tour-scraper', 'ScraperFailure', 'product_health'],
      ['club-arena.heads-up-rematch-certification', 'ProductionCertificationFailing', 'release'],
      ['promo-leak-watch', 'PromoUntrackedLeakDetected', 'money_integrity'],
      ['host-heartbeat', 'HostVolumeNotMounted', 'host_capacity'],
      ['host-heartbeat', 'HostHeartbeatFutureCheck', 'host_capacity'],
    ];
    for (const [source, alertname, expectedClass] of phase3Pairs) {
      expect(
        classify(prePhase3Rules, source, alertname, 'critical', false)?.incident_class,
        `${source}/${alertname} before ${phase3Mig!.name}`
      ).toBe('unclassified');
      expect(
        classify(rules, source, alertname, 'critical', false)?.incident_class,
        `${source}/${alertname} after ${phase3Mig!.name}`
      ).toBe(expectedClass);
    }
    expect(
      classify(rules, 'host-heartbeat', 'HostEnvCredentialRejected', 'critical', false)
        ?.incident_class
    ).toBe('security_access');
  });

  it('replays INSERT SELECT FROM (VALUES ...), job_pattern filters, dollar-quoted DO blocks, and DELETE rules accurately', () => {
    // 20261206195814 uses INSERT ... SELECT ... FROM (VALUES (...), (...)) AS v(alertname, hint)
    expect(
      classify(rules, 'player-timeout-watch', 'ConnectedPlayerForcedOut', 'warning', false)
        ?.incident_class
    ).toBe('client_health');
    expect(
      classify(rules, 'player-timeout-watch', 'PlayerLateActionRefused', 'warning', false)
        ?.incident_class
    ).toBe('client_health');

    // Dollar-quoted DO block splitting must never cut function bodies or drop multiple DML statements
    const stmts = splitStatements(`
      CREATE OR REPLACE FUNCTION public.sample_fn() RETURNS void LANGUAGE plpgsql AS $fn$
      BEGIN
        INSERT INTO smarter_private.reliability_alert_classes (priority) VALUES (1);
      END;
      $fn$;
      DO $classes$
      BEGIN
        IF to_regclass('smarter_private.reliability_alert_classes') IS NOT NULL THEN
          INSERT INTO smarter_private.reliability_alert_classes (priority, source_pattern, alertname_pattern, severity_pattern, job_pattern, incident_class, default_severity, escalate_immediately, is_incident)
          VALUES (120, 'job-scoped-src', 'JobAlert', '%', 'nightly-job', 'monitoring_self', 'warning', false, true);
          DELETE FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'obsolete-src';
        END IF;
      END
      $classes$;
    `);
    expect(stmts.some((s) => s.startsWith('CREATE OR REPLACE FUNCTION'))).toBe(true);
    expect(
      stmts.some((s) => /^INSERT\s+INTO\s+smarter_private\.reliability_alert_classes/i.test(s))
    ).toBe(true);
    expect(
      stmts.some((s) => /^DELETE\s+FROM\s+smarter_private\.reliability_alert_classes/i.test(s))
    ).toBe(true);

    // 4-arg classify requires job_pattern === '%', while 5-arg classify matches explicit job_pattern
    const syntheticRules = [
      ...rules,
      {
        id: 99991,
        priority: 50,
        source_pattern: 'job-scoped-src',
        alertname_pattern: 'JobAlert',
        severity_pattern: '%',
        job_pattern: 'nightly-job',
        incident_class: 'monitoring_self',
        default_severity: 'warning',
        escalate_immediately: false,
        is_incident: true,
      },
    ];
    expect(
      classify(syntheticRules, 'job-scoped-src', 'JobAlert', 'warning', false)?.incident_class
    ).toBe('unclassified');
    expect(
      classify(syntheticRules, 'job-scoped-src', 'JobAlert', 'warning', false, 'nightly-job')
        ?.incident_class
    ).toBe('monitoring_self');
  });
});
