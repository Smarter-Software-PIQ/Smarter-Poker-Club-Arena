import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const warnSpy = vi.fn();
vi.mock('../../src/utils/errorReporter', () => ({
  reportClientWarning: (...args: unknown[]) => warnSpy(...args),
}));

import { reportSlowLoadIfNeeded, SLOW_LOAD_WARNING_MESSAGE } from '../../src/utils/slowLoadMonitor';

const readSrc = (rel: string) => readFileSync(resolve(import.meta.dirname, '../..', rel), 'utf8');

describe('Wave 17A: non-blocking union member count, slow-load telemetry, and ResizeObserver noise filter', () => {
  it('reportSlowLoadIfNeeded stays silent below threshold and warns above threshold', () => {
    warnSpy.mockClear();
    const now = Date.now();
    expect(reportSlowLoadIfNeeded('ClubHomePage.loadClubData', now - 500, 4_000)).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled();

    expect(reportSlowLoadIfNeeded('ClubHomePage.loadClubData', now - 4_500, 4_000)).toBe(true);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toBe(SLOW_LOAD_WARNING_MESSAGE);
    expect(warnSpy.mock.calls[0][1]).toBe('ClubHomePage.loadClubData.slow_load');
    expect(warnSpy.mock.calls[0][2]).toMatchObject({ code: 'SLOW_LOAD', thresholdMs: 4_000 });
  });

  it('ClubHomePage.tsx runs fn_batch_club_realtime_member_counts in parallel inside Promise.all and wires slowLoadMonitor', () => {
    const src = readSrc('src/pages/ClubHomePage.tsx');
    expect(src).toContain('unionMemberCountPromise = supabase');
    expect(src).toMatch(
      /const \[\s*tableResult,\s*clubTournamentResult,\s*bbjResult,\s*unionMemberCountRes,?\s*\]\s*=\s*await Promise\.all\(\s*\[/
    );
    expect(src).toContain("reportSlowLoadIfNeeded('ClubHomePage.loadClubData'");
  });

  it('src/main.tsx filters benign ResizeObserver loop notifications from window.onerror', () => {
    const src = readSrc('src/main.tsx');
    expect(src).toContain('isBenignResizeObserverMessage(msg)');
    expect(src).toContain(
      "event.message || String((event.error as { message?: unknown })?.message ?? '')"
    );
  });
});
