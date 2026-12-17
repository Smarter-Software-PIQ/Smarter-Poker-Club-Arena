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
import { describe, expect, it } from 'vitest';
import {
  CLUB_ARENA_WATCH_ALERTS,
  classify,
  digestAndCriticalScanAlertsInRepo,
  prometheusAlertsInRepo,
  replayReliabilityAlertClasses,
  serverEngineAlertsInRepo,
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
});
