import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  msOfNormalPlayLeft,
  msUntilNextAnnouncement,
} from '../../scripts/ci/await-engine-gameplay.mjs';
import { requirePlayableTables, ROSTER_LEAD_MS } from '../e2e/support/servingTableReadiness';

const health = (phase: string, done: number, sha = 'a') =>
  JSON.stringify({
    running: true,
    liveness: 'ok',
    releaseSha: sha.repeat(40),
    maintenance: {
      active: phase !== 'idle',
      phase,
      schedule: {
        timeZone: 'America/Chicago',
        frequency: 'three-hourly',
        startHours: [1, 4, 7, 10, 13, 16, 19, 22],
        policyId: 'three-hourly-01Gw7aDs',
        startHour: 4,
        startMinute: 0,
        durationMs: 300000,
        hourlyCashFreeze: false,
      },
      resumeWaves: { done, total: 2 },
    },
  });

const normal = () => Date.parse('2026-12-20T21:15:00Z');
describe('published table proof readiness', () => {
  it('admits each Players case only when the full roster budget fits before maintenance', async () => {
    const spec = readFileSync('tests/e2e/production-club-members.spec.ts', 'utf8');
    const fixture = spec.slice(
      spec.indexOf('const test = base.extend'),
      spec.indexOf('test.describe(')
    );
    expect(fixture).toContain('auto: true, timeout: ROSTER_READINESS_TIMEOUT');
    expect(fixture).toMatch(/await requirePlayableTables\([^)]*ROSTER_LEAD_MS\);\s*await use\(\)/);
    const read = vi
      .fn()
      .mockResolvedValueOnce(health('idle', 2))
      .mockRejectedValueOnce(new Error('engine restarting'))
      .mockResolvedValueOnce(health('idle', 1, 'b'))
      .mockResolvedValue(health('idle', 2, 'b'));
    const wall = vi
      .fn()
      .mockReturnValueOnce(Date.parse('2026-12-29T03:53:00Z'))
      .mockReturnValue(Date.parse('2026-12-29T04:06:00Z'));
    await requirePlayableTables(read, async () => {}, wall, ROSTER_LEAD_MS);
    expect(read).toHaveBeenCalledTimes(4);
  });
  it('waits through the Dec 27 lobby freeze, restart and partial resumption', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(health('idle', 2))
      .mockRejectedValueOnce(new Error('Table readiness returned HTTP 503'))
      .mockResolvedValueOnce(health('idle', 1))
      .mockResolvedValueOnce(health('idle', 2));
    const clock = vi
      .fn()
      .mockReturnValueOnce(Date.parse('2026-12-27T03:58:35Z'))
      .mockReturnValue(Date.parse('2026-12-27T04:06:00Z'));
    const sleep = vi.fn();
    await requirePlayableTables(read, sleep, clock);
    expect(read).toHaveBeenCalledTimes(4);
    expect(sleep).toHaveBeenCalledTimes(3);
  });

  it('qualifies each live cash journey before opening the lobby, keeping its own time budget', () => {
    const spec = readFileSync('tests/e2e/production-mobile-lobby-chrome.spec.ts', 'utf8');
    const gate = spec.slice(
      spec.indexOf('async function awaitPlayableLobby('),
      spec.indexOf('async function openLobby(')
    );
    expect(gate).toContain('await requirePlayableTables();');
    expect(gate).toContain('testInfo.setTimeout(original + TABLE_READINESS_TIMEOUT)');
    expect(gate).toContain('testInfo.setTimeout(original + Math.ceil(performance.now() - start))');
    for (const title of [
      'View Game opens four',
      'clustered cash admission',
      'tournament Details stays inside',
    ]) {
      const start = spec.indexOf("test('" + title);
      expect(start).toBeGreaterThan(0);
      const journey = spec.slice(start, spec.indexOf("\n  test('", start));
      const ready = journey.indexOf('await awaitPlayableLobby(testInfo)');
      expect(ready).toBeGreaterThan(0);
      expect(journey.indexOf('await openLobby(')).toBeGreaterThan(ready);
    }
  });

  it('starts immediately when tables are already playing', async () => {
    const sleep = vi.fn();
    await requirePlayableTables(async () => health('idle', 2), sleep, normal);
    expect(sleep).not.toHaveBeenCalled();
  });
  it('requires the last resume wave even when the serving release changed during maintenance', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(health('last_hand', 0))
      .mockResolvedValueOnce(health('counting_down', 0))
      .mockRejectedValueOnce(new Error('gateway'))
      .mockResolvedValueOnce(health('idle', 1, 'b'))
      .mockResolvedValueOnce(health('idle', 2, 'b'));
    await requirePlayableTables(read, async () => {}, normal);
    expect(read).toHaveBeenCalledTimes(5);
  });
  it.each([
    ['unreadable', '{}'],
    ['exhausted', health('finalizing', 0)],
  ])('fails closed when %s', async (outcome, body) => {
    await expect(
      requirePlayableTables(
        async () => body,
        async () => {}
      )
    ).rejects.toThrow(outcome);
  });
  it('does not admit idle tables eight seconds before last hand, or before the last wave', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(health('idle', 2))
      .mockResolvedValueOnce(health('last_hand', 0))
      .mockResolvedValueOnce(health('idle', 1, 'b'))
      .mockResolvedValue(health('idle', 2, 'b'));
    const wall = vi
      .fn()
      .mockReturnValueOnce(Date.parse('2026-12-20T21:57:52Z'))
      .mockReturnValue(Date.parse('2026-12-20T22:05:30Z'));
    await requirePlayableTables(read, async () => {}, wall);
    expect(read).toHaveBeenCalledTimes(4);
  });
  it('does not pass an idle answer crossing the last-hand boundary before the engine parks', async () => {
    // 156459016299 selected no dealing tables one second into the announcement.
    const read = vi.fn().mockResolvedValue(health('idle', 2));
    const wall = vi
      .fn()
      .mockReturnValueOnce(Date.parse('2026-12-21T00:57:59.990Z'))
      .mockReturnValueOnce(Date.parse('2026-12-21T00:58:00Z'))
      .mockReturnValueOnce(Date.parse('2026-12-21T00:58:01.653Z'))
      .mockReturnValueOnce(Date.parse('2026-12-21T01:04:59.999Z'))
      .mockReturnValue(Date.parse('2026-12-21T01:05:00Z'));
    await requirePlayableTables(read, async () => {}, wall);
    expect(read).toHaveBeenCalledTimes(5);
  });
  it('keeps release planning strictly future and admits play at the repeated Chicago hour', () => {
    const { schedule } = JSON.parse(health('idle', 2)).maintenance;
    const announcement = Date.parse('2026-11-01T05:58:00Z');
    expect(msOfNormalPlayLeft(announcement - 1, schedule)).toBe(1);
    expect(msOfNormalPlayLeft(announcement, schedule)).toBe(0);
    expect(msUntilNextAnnouncement(announcement, schedule)).toBe(4 * 3_600_000);
    expect(msOfNormalPlayLeft(announcement + 3_600_000, schedule)).toBe(3 * 3_600_000);
    expect(() => msOfNormalPlayLeft(announcement, { ...schedule, durationMs: 0 })).toThrow(
      'unproved'
    );
  });
  it('admits both Cashier amount checks only after the maintenance refusal clears', () => {
    const spec = readFileSync(join(__dirname, '../e2e/production-cashier.spec.ts'), 'utf8');
    const cases = spec.split(/^ {2}test[(]/m).filter((body) => body.includes(".fill('10.005')"));
    expect(cases).toHaveLength(2);
    for (const body of cases) {
      expect(body.split('await page.goto(')[0]).toContain('await beginCashierAmountProof()');
      expect(body).toContain('toHaveAccessibleDescription');
      expect(body).toContain('Up To Two Decimals');
    }
    expect(spec).toMatch(
      /function beginCashierAmountProof[(][)][\s\S]*await requirePlayableTables[(][)]/
    );
  });
  it('runs the isolated notice inside the initial gameplay lead, before long hand observations', () => {
    const steps = parse(readFileSync('.github/workflows/post-deploy-e2e.yml', 'utf8')).jobs[
      'live-table-e2e'
    ].steps;
    const ids = steps.map((step: { id?: string }) => step.id);
    expect(ids.indexOf('spectator')).toBeGreaterThan(ids.indexOf('gameplay'));
    expect(ids.indexOf('seat_move_notice')).toBeGreaterThan(ids.indexOf('spectator'));
    expect(ids.indexOf('seat_move_notice')).toBeLessThan(ids.indexOf('continuity'));
    expect(steps[ids.indexOf('continuity')].if).toContain('always()');
  });
  it.each([
    'production-desktop-table-layout',
    'production-phone-table-layout',
    'gameplay-customization-runtime',
    'production-row-channel-owners',
    'production-freeze-entry-door',
    'production-lightning-operator',
    'production-lightning-lobby-join',
  ])('gates %s before the first test', (name) => {
    const spec = readFileSync(join(__dirname, '../e2e', name + '.spec.ts'), 'utf8');
    expect(spec.split(/^\s*test(?:[.]describe)?[(]/m)[0]).toMatch(
      /test\.beforeAll\([\s\S]*await requirePlayableTables\(\)/
    );
  });
});
