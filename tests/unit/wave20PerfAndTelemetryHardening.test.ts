import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HEALTH_SQL } from '../../scripts/ops/db-perf-health-check.mjs';
import { isTransientBackgroundTransportError } from '../../src/utils/errorReporter';

const readSrc = (rel: string) => readFileSync(resolve(import.meta.dirname, '../..', rel), 'utf8');

describe('Wave 20A: transient offline/background transport filtering, TableService rpc_empty precision, slow-load coverage, and DB SLO metrics', () => {
  const origVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  const origOnLine = Object.getOwnPropertyDescriptor(navigator, 'onLine');

  const setEnv = (visibility: 'visible' | 'hidden', onLine: boolean) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => onLine,
    });
  };

  afterEach(() => {
    if (origVisibility) Object.defineProperty(document, 'visibilityState', origVisibility);
    if (origOnLine) Object.defineProperty(navigator, 'onLine', origOnLine);
  });

  it('isTransientBackgroundTransportError suppresses code-less transport failures only when offline or hidden, never foreground or server-coded errors', () => {
    setEnv('visible', true);
    expect(isTransientBackgroundTransportError(new TypeError('Failed to fetch'))).toBe(false);
    expect(isTransientBackgroundTransportError(new TypeError('Load failed'))).toBe(false);

    setEnv('hidden', true);
    expect(isTransientBackgroundTransportError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isTransientBackgroundTransportError(new TypeError('Load failed'))).toBe(true);
    expect(
      isTransientBackgroundTransportError({ code: 'PGRST200', message: 'Failed to fetch' })
    ).toBe(false);
    expect(
      isTransientBackgroundTransportError(new Error('Cannot read properties of undefined'))
    ).toBe(false);

    setEnv('visible', false);
    expect(isTransientBackgroundTransportError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isTransientBackgroundTransportError({ code: '42501', message: 'Load failed' })).toBe(
      false
    );
  });

  it('TableService.ts only fires resolveTournamentLiveTable_rpc_empty when fallback actually finds a non-closed table', () => {
    const src = readSrc('src/services/TableService.ts');
    const fallbackIdx = src.indexOf('const fallbackId =');
    const reportIdx = src.indexOf("'TableService.resolveTournamentLiveTable_rpc_empty'");
    expect(fallbackIdx).toBeGreaterThan(-1);
    expect(reportIdx).toBeGreaterThan(fallbackIdx);
    expect(src).toContain('if (!error && fallbackId && !electedNothingReported.has(tournamentId))');
  });

  it('all 6 critical club/member/tournament pages wire reportSlowLoadIfNeeded', () => {
    const surfaces: Array<[string, string]> = [
      ['src/pages/ClubHomePage.tsx', "reportSlowLoadIfNeeded('ClubHomePage.loadClubData'"],
      [
        'src/components/admin/ClubMemberManagement.tsx',
        "reportSlowLoadIfNeeded('ClubMemberManagement.loadMembers'",
      ],
      ['src/pages/ClubMembersPage.tsx', "reportSlowLoadIfNeeded('ClubMembersPage.loadFirstPage'"],
      [
        'src/pages/MemberManagementPage.tsx',
        "reportSlowLoadIfNeeded('MemberManagementPage.loadDetail'",
      ],
      [
        'src/pages/tournament/TournamentDetails.tsx',
        "reportSlowLoadIfNeeded('TournamentDetails.loadTournament'",
      ],
      [
        'src/pages/tournament/TournamentLobbyPage.tsx',
        "reportSlowLoadIfNeeded('TournamentLobbyPage.loadTournaments'",
      ],
    ];
    for (const [file, marker] of surfaces) {
      expect(readSrc(file), `${file} must wire ${marker}`).toContain(marker);
    }
  });

  it('db-perf-health-check.mjs collects slow_load_warnings_1h and pg_stat_database SLO metrics', () => {
    expect(HEALTH_SQL).toContain("'slow_load_warnings_1h'");
    expect(HEALTH_SQL).toContain("'db_stats'");
    expect(HEALTH_SQL).toContain('temp_bytes_mb');
    expect(HEALTH_SQL).toContain('rollback_pct');
  });

  it('critical club/tournament pages keep bounded .limit(...) on hot-table reads', () => {
    expect(readSrc('src/components/admin/ClubMemberManagement.tsx')).toContain('.limit(500)');
    expect(readSrc('src/pages/tournament/TournamentDetails.tsx')).toContain('.limit(200)');
    expect(readSrc('src/pages/tournament/TournamentLobbyPage.tsx')).toContain('.limit(');
  });
});
