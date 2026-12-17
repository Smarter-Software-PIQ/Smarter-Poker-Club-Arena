/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW: EVERY ALERT HAS EXACTLY ONE OWNING LANE (2026-12-17)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * On 2026-12-16 two agent chats built the same fix for the hand-gap alert
 * ("Unintended Delay Between Hands"): #13500 merged and #13507 was thrown
 * away. #13507 declared `Lane: club-arena-engine`, a lane ops/ownership.json
 * does not have. Nothing in the repo said which lane owns an alert: every
 * operational alert goes to the whole fleet with one shared target task, and
 * infra/monitoring/alert-owners.json names a repository and source paths,
 * never a lane.
 *
 * The fix routes by the one thing every alert already has exactly one of: its
 * Reliability Controller incident class. reliability_classify picks the first
 * matching row of smarter_private.reliability_alert_classes by priority then
 * id, so an alert never has two classes, and the incident row carries it.
 * ops/ownership.json `alertOwners.byIncidentClass` names one lane per class.
 *
 * This law fails when:
 *   1. a class that any migration writes into reliability_alert_classes has
 *      no lane (a new alert in a new class with no owner);
 *   2. an alert the repo emits (Prometheus rules, DailyDigest and
 *      CriticalPage rules, engine alerts, the Club Arena watches) resolves to
 *      a class with no lane, or resolves to no class at all;
 *   3. a class names something other than exactly one known lane (a list, an
 *      unknown lane), or is listed twice in the file (JSON.parse would keep
 *      the last and hide the second owner);
 *   4. the map names a class no migration writes (a misspelling would leave
 *      the real class unowned while looking owned).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CLUB_ARENA_WATCH_ALERTS,
  ROOT,
  classify,
  digestAndCriticalScanAlertsInRepo,
  prometheusAlertsInRepo,
  replayReliabilityAlertClasses,
  serverEngineAlertsInRepo,
  type ClassRule,
} from './helpers/reliabilityAlertClassReplay';

const OWNERSHIP_PATH = join(ROOT, 'ops', 'ownership.json');
const ownershipText = readFileSync(OWNERSHIP_PATH, 'utf8');
const ownership = JSON.parse(ownershipText) as {
  lanes: Record<string, unknown>;
  alertOwners?: { byIncidentClass?: Record<string, unknown> };
};
const byIncidentClass = ownership.alertOwners?.byIncidentClass ?? {};

/** Classes in `rules` with no single known lane, with the reason. */
function unownedClasses(
  rules: ClassRule[],
  owners: Record<string, unknown>,
  lanes: Record<string, unknown>
): string[] {
  const out: string[] = [];
  for (const cls of [...new Set(rules.map((r) => r.incident_class))].sort()) {
    const lane = owners[cls];
    if (lane === undefined) out.push(`${cls}: no lane`);
    else if (typeof lane !== 'string') out.push(`${cls}: ${JSON.stringify(lane)} is not exactly one lane`);
    else if (!lanes[lane]) out.push(`${cls}: unknown lane ${lane}`);
  }
  return out;
}

/** Every alert the repo can emit, with the source the controller sees it under. */
function everyEmittedAlert(): Array<{ source: string; alertname: string; severity?: string }> {
  return [
    ...prometheusAlertsInRepo().map((a) => ({ source: 'alertmanager', alertname: a.alertname })),
    ...digestAndCriticalScanAlertsInRepo(),
    ...serverEngineAlertsInRepo().map((alertname) => ({ source: 'engine-alerts', alertname })),
    ...CLUB_ARENA_WATCH_ALERTS,
  ];
}

describe('every alert has exactly one owning lane', () => {
  const rules = replayReliabilityAlertClasses();

  it('every incident class any migration writes names exactly one known lane', () => {
    expect(unownedClasses(rules, byIncidentClass, ownership.lanes)).toEqual([]);
    // The controller's own fallback is owned too: an alert nobody classified
    // still has one lane to classify it.
    expect(byIncidentClass.unclassified).toBe('reliability-controller');
  });

  it('every alert the repo emits resolves to one class and so to one lane', () => {
    const alerts = everyEmittedAlert();
    expect(alerts.length).toBeGreaterThan(200);
    const problems: string[] = [];
    const perLane = new Map<string, number>();
    for (const a of alerts) {
      const rule = classify(rules, a.source, a.alertname, a.severity ?? 'warning');
      if (!rule) {
        problems.push(`${a.source} ${a.alertname}: no class`);
        continue;
      }
      const lane = byIncidentClass[rule.incident_class];
      if (typeof lane !== 'string' || !ownership.lanes[lane]) {
        problems.push(`${a.source} ${a.alertname}: class ${rule.incident_class} has no single known lane`);
        continue;
      }
      perLane.set(lane, (perLane.get(lane) ?? 0) + 1);
    }
    expect(problems).toEqual([]);
    expect(perLane.size).toBeGreaterThan(5);
  });

  it('an alert nobody classified is still owned: the fallback is the controller lane', () => {
    const rule = classify(rules, 'alertmanager', 'SomethingNobodyClassified');
    expect(rule?.incident_class).toBe('unclassified');
    expect(byIncidentClass[rule!.incident_class]).toBe('reliability-controller');
  });

  it('no class is listed twice and no value is a list (raw file, not JSON.parse)', () => {
    const start = ownershipText.indexOf('"byIncidentClass"');
    expect(start).toBeGreaterThan(0);
    const open = ownershipText.indexOf('{', start);
    const close = ownershipText.indexOf('}', open);
    const block = ownershipText.slice(open + 1, close);
    expect(block).not.toContain('[');
    const keys = [...block.matchAll(/"([^"]+)"\s*:/g)].map((m) => m[1]);
    const seen = new Set<string>();
    const twice = keys.filter((k) => (seen.has(k) ? true : (seen.add(k), false)));
    expect(twice).toEqual([]);
    expect(keys.length).toBe(Object.keys(byIncidentClass).length);
  });

  it('every class the map names is one a migration writes (no misspelled owner)', () => {
    const written = new Set(rules.map((r) => r.incident_class));
    expect(Object.keys(byIncidentClass).filter((c) => !written.has(c))).toEqual([]);
  });

  it('RED: a new alert in a new class with no lane, a list owner or an unknown lane is caught', () => {
    const extra: ClassRule = {
      ...rules[0],
      id: 99_999,
      priority: 1,
      source_pattern: '%',
      alertname_pattern: 'BrandNewAlert',
      severity_pattern: '%',
      incident_class: 'brand_new_class',
    };
    expect(unownedClasses([...rules, extra], byIncidentClass, ownership.lanes)).toEqual([
      'brand_new_class: no lane',
    ]);
    expect(
      unownedClasses(rules, { ...byIncidentClass, table_liveness: ['table-engine', 'tournaments'] }, ownership.lanes)
    ).toEqual(['table_liveness: ["table-engine","tournaments"] is not exactly one lane']);
    expect(
      unownedClasses(rules, { ...byIncidentClass, table_liveness: 'club-arena-engine' }, ownership.lanes)
    ).toEqual(['table_liveness: unknown lane club-arena-engine']);
  });

  it('the Ownership map check reads the same map and warns on a second owner', () => {
    const check = readFileSync(join(ROOT, 'scripts', 'ci', 'ownership-check.mjs'), 'utf8');
    expect(check).toContain('export function alertOwnerLane');
    expect(check).toContain("kind: 'open-pr-alert'");
    expect(check).toContain("kind: 'alert-owner'");
    expect(check).toContain('alertOwners.byIncidentClass must map each incident class to one lane');
  });
});
