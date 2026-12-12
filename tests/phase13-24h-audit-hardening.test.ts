import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildInfraMetricDaysQuery,
  computeHeadroomDelta,
  isValidCalendarIsoDate,
  parseArgs,
} from '../scripts/ops/db-2xl-headroom-delta.mjs';

const ROOT = resolve(__dirname, '..');
const readRepoFile = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('Phase 13 Club Arena 24h Forensic Audit & Hardening', () => {
  it('1. ClubHomePage gates ShareInviteSheet mount on showShareSheet so qrcode.react only loads on open', () => {
    const src = readRepoFile('src/pages/ClubHomePage.tsx');
    expect(src).toMatch(
      /<Suspense fallback=\{null\}>\s*\{showShareSheet && \(\s*<>\s*\{club && !isAutomaticArena && \(\s*<ShareInviteSheet/
    );
  });

  it('2. AdminDashboardPage PlatformHeadroomCard aligns header badge with ready_for_2xl_compute and shows full telemetry', () => {
    const src = readRepoFile('src/pages/AdminDashboardPage.tsx');
    expect(src).toContain(
      'headroom.ready_for_2xl_connections && headroom.ready_for_2xl_compute === true'
    );
    expect(src).toContain('Awaiting 24h Telemetry');
    expect(src).toContain('headroom.infra_day');
    expect(src).toContain('headroom.swap_used_peak_mb');
    expect(src).toContain('headroom.fs_avail_gb_min');
  });

  it('3. db-2xl-headroom-delta refuses PASS when explicit splitDate has zero post-split rows', () => {
    const res = computeHeadroomDelta(
      [
        { day: '2026-12-08', mem_used_peak_pct: 35, read_iops_peak: 3000, connections_peak: 60 },
        { day: '2026-12-09', mem_used_peak_pct: 36, read_iops_peak: 3100, connections_peak: 62 },
      ],
      { splitDate: '2026-12-12', windowDays: 7 }
    );
    expect(res.afterDays).toEqual([]);
    expect(res.readyFor2xlCompute).toBe(false);
    expect(res.readiness.blockers[0]).toContain('no post-split days recorded');
  });

  it('4. db-2xl-headroom-delta validates real calendar dates, strict integer args, and deduplicates by day', () => {
    expect(isValidCalendarIsoDate('2026-02-28')).toBe(true);
    expect(isValidCalendarIsoDate('2026-02-31')).toBe(false);
    expect(isValidCalendarIsoDate('2026-99-99')).toBe(false);
    expect(() => buildInfraMetricDaysQuery({ splitDate: '2026-02-31' })).toThrow();
    expect(() => parseArgs(['--split-date', '2026-02-31'])).toThrow();
    expect(() => parseArgs(['--window-days', '7abc'])).toThrow();
    expect(() => parseArgs(['--days', '14.5'])).toThrow();

    const deduped = computeHeadroomDelta(
      [
        { day: '2026-12-10', mem_used_peak_pct: 50, read_iops_peak: 4000, connections_peak: 70 },
        { day: '2026-12-10', mem_used_peak_pct: 30, read_iops_peak: 2000, connections_peak: 50 },
        { day: '2026-12-11', mem_used_peak_pct: 32, read_iops_peak: 2100, connections_peak: 52 },
      ],
      { splitDate: '2026-12-11', windowDays: 7 }
    );
    expect(deduped.beforeDays).toEqual(['2026-12-10']);
    expect(deduped.metrics.mem_used_peak_pct.before.avg).toBe(30);
  });

  it('5. gameWaitlistWatch skips broadcast-triggered loads while tab is hidden', () => {
    const src = readRepoFile('src/lib/gameWaitlistWatch.ts');
    expect(src).toMatch(
      /window\.setTimeout\(\(\) => \{\s*pending = null;\s*if \(typeof document !== 'undefined' && document\.visibilityState === 'hidden'\) return;\s*load\(\);/
    );
  });

  it('6. BlacklistManagerPage projects explicit blacklists columns instead of select(*)', () => {
    const src = readRepoFile('src/pages/BlacklistManagerPage.tsx');
    expect(src).not.toMatch(/\.from\('blacklists'\)\s*\.select\('\*'\)/);
    expect(src).toContain(
      ".select('id, club_id, union_id, user_id, reason, banned_by, banned_at, expires_at')"
    );
  });
});
