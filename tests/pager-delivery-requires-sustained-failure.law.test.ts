/**
 * LAW: PagerDeliveryFailing and CriticalEmailDeliveryFailing require sustained
 * delivery failure — a single transient blip that Alertmanager retries and
 * heals within seconds must never page the owner (incident 0f8762c7,
 * 2026-12-13).
 *
 * Root cause on 2026-12-13:
 *   `sum(increase(alertmanager_notifications_failed_total{integration="webhook"}[15m])) > 0`
 *   with `for: 5m` had a lookback window (15m) three times longer than its
 *   `for:` clause (5m). One HTTP 503 during a 2m29s Postgres restart (which
 *   healed 25s later with zero further failures) kept the expression true for
 *   15 straight minutes, mathematically defeating `for: 5m`, emailing the
 *   owner 5 minutes AFTER recovery, and staying stuck firing for 10 more
 *   minutes.
 *
 * Invariants pinned here:
 *   1. Both rules require >= 2 failures in [15m] AND an active failure inside
 *      a recent window strictly shorter than their `for:` duration
 *      (recentWindow < forDuration), so no isolated blip or single short burst
 *      can satisfy `for:`.
 *   2. Every Alertmanager webhook route (`codex-inbox`, `pager-sms`) uses a
 *      `group_interval` strictly shorter than PagerDeliveryFailing's recent
 *      window, so a real sustained outage cannot dip to zero between retries.
 *   3. `CriticalEmailDeliveryFailing`'s recent window is strictly longer than
 *      the root `group_interval` inherited by `email-critical`, and strictly
 *      shorter than its `for:` duration.
 *   4. `tests/monitoring/pager-delivery-failing.test.yml` exists and is
 *      executed by `scripts/ci/test-fleet-throughput.sh` in CI.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const RULES = readFileSync(join(ROOT, 'infra/monitoring/alert-rules.yml'), 'utf8');
const AM = readFileSync(join(ROOT, 'infra/monitoring/alertmanager.yml'), 'utf8');
const CI_SCRIPT = readFileSync(join(ROOT, 'scripts/ci/test-fleet-throughput.sh'), 'utf8');
const PROMTOOL_TEST = join(ROOT, 'tests/monitoring/pager-delivery-failing.test.yml');

function parseMinutes(duration: string): number {
  const m = /^(\d+)m$/.exec(duration.trim());
  if (!m) throw new Error(`Expected minute duration (e.g. 5m), got: ${duration}`);
  return Number(m[1]);
}

function alertBlock(alertname: string): string {
  const start = RULES.indexOf(`- alert: ${alertname}\n`);
  if (start < 0) throw new Error(`Missing alert ${alertname} in infra/monitoring/alert-rules.yml`);
  const next = RULES.indexOf('\n      - alert:', start + 1);
  return next < 0 ? RULES.slice(start) : RULES.slice(start, next);
}

describe('PagerDeliveryFailing and CriticalEmailDeliveryFailing require sustained failure (2026-12-13)', () => {
  it('PagerDeliveryFailing requires >= 2 failures in 15m AND a recent window strictly shorter than for:', () => {
    const block = alertBlock('PagerDeliveryFailing');
    expect(block).toContain(
      'sum(increase(alertmanager_notifications_failed_total{integration="webhook"}[15m])) >= 2'
    );
    const recentMatch =
      /and\s+sum\(increase\(alertmanager_notifications_failed_total\{integration="webhook"\}\[(\d+m)\]\)\)\s*>\s*0/.exec(
        block
      );
    const forMatch = /^\s*for:\s*(\d+m)\s*$/m.exec(block);
    expect(
      recentMatch,
      'PagerDeliveryFailing must gate on a recent-window > 0 clause'
    ).not.toBeNull();
    expect(forMatch, 'PagerDeliveryFailing must declare a for: duration').not.toBeNull();
    const recentMins = parseMinutes(recentMatch![1]);
    const forMins = parseMinutes(forMatch![1]);
    expect(recentMins).toBeLessThan(forMins);
    expect(recentMins).toBeGreaterThanOrEqual(2);
  });

  it('every Alertmanager webhook route retries faster than PagerDeliveryFailing recent window', () => {
    const block = alertBlock('PagerDeliveryFailing');
    const recentMins = parseMinutes(
      /and\s+sum\(increase\(alertmanager_notifications_failed_total\{integration="webhook"\}\[(\d+m)\]\)\)\s*>\s*0/.exec(
        block
      )![1]
    );
    const routeSection = AM.slice(AM.indexOf('\nroute:'), AM.indexOf('\nreceivers:'));
    const routeBlocks = routeSection.split(/\n {4}- matchers:\n/).slice(1);
    const webhookRoutes = routeBlocks.filter((b) =>
      /receiver:\s*(codex-inbox|pager-sms)\b/.test(b)
    );
    expect(webhookRoutes.length).toBeGreaterThanOrEqual(5);
    for (const r of webhookRoutes) {
      const gi = /group_interval:\s*(\d+m)/.exec(r);
      expect(gi, `webhook route must set explicit group_interval:\n${r}`).not.toBeNull();
      expect(parseMinutes(gi![1])).toBeLessThan(recentMins);
    }
  });

  it('CriticalEmailDeliveryFailing requires >= 2 failures in 15m AND recent window between email group_interval and for:', () => {
    const block = alertBlock('CriticalEmailDeliveryFailing');
    expect(block).toContain(
      'sum(increase(alertmanager_notifications_failed_total{integration="email"}[15m])) >= 2'
    );
    const recentMatch =
      /and\s+sum\(increase\(alertmanager_notifications_failed_total\{integration="email"\}\[(\d+m)\]\)\)\s*>\s*0/.exec(
        block
      );
    const forMatch = /^\s*for:\s*(\d+m)\s*$/m.exec(block);
    expect(recentMatch).not.toBeNull();
    expect(forMatch).not.toBeNull();
    const rootGiMatch = /\nroute:\n[\s\S]*?\n {2}group_interval:\s*(\d+m)/.exec(AM);
    expect(rootGiMatch).not.toBeNull();
    const emailGroupIntervalMins = parseMinutes(rootGiMatch![1]);
    const recentMins = parseMinutes(recentMatch![1]);
    const forMins = parseMinutes(forMatch![1]);
    expect(recentMins).toBeGreaterThan(emailGroupIntervalMins);
    expect(recentMins).toBeLessThan(forMins);
  });

  it('wires the promtool regression fixture suite into CI', () => {
    expect(existsSync(PROMTOOL_TEST)).toBe(true);
    expect(CI_SCRIPT).toContain('pager-delivery-failing.test.yml');
    const fixture = readFileSync(PROMTOOL_TEST, 'utf8');
    expect(fixture).toContain('PagerDeliveryFailing');
    expect(fixture).toContain('CriticalEmailDeliveryFailing');
  });
});
