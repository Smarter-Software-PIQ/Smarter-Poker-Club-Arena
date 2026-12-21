/**
 * LAW - ATTENTION FOUR CLIENT AND VERIFICATION HARDENING (2026-12-21)
 *
 * Regression protection for the client error spike and live production
 * verification failures reported in the 2026-12-21 Daily Operations Digest:
 *
 * 1. Route club slugs (e.g. "kings-club", "deep-stack-society-11192") never
 *    reach UUID-typed Postgres RPCs (`fn_lightning_prime_time_lobby`,
 *    `fn_club_monthly_pnl`, `fn_my_agent_statements`, `fn_agent_roster_report`,
 *    `fn_agent_weekly_statement`) or `ClubHomePage.setupRealtime` /
 *    `AntiCheatPage` / `AgentDashboardPage` without UUID resolution and
 *    fail-closed `isUUID` guards.
 * 2. Every `ClubHomePage` mount and effect run uses a unique per-mount
 *    `club-tables-*` Realtime channel key so concurrent mounts (route +
 *    embedded MultiTablePage `+` lobby) can never attach duplicate
 *    `postgres_changes` bindings to one joined channel.
 * 3. `reportSlowLoadIfNeeded` stays silent on quiet background refreshes,
 *    hidden tabs, and within its per-surface cooldown window so background
 *    polling never floods `client_error_events` with false `SLOW_LOAD` alerts.
 * 4. `SeatSlot` marks CORS-capable portrait hosts (`*.googleusercontent.com`,
 *    `*.supabase.co`, `*.smarter.poker`) with `crossOrigin="anonymous"`, and
 *    `desktopLiveTableLayout.ts` decodes cross-origin portraits via anonymous
 *    CORS while honouring `.seat__avatar` circular clipping for non-bust photos.
 * 5. `post-deploy-e2e.yml` stands down with an explicit `NON-VERDICT` on
 *    `tournament_only` runs when `await-engine-gameplay.mjs` reports an engine
 *    cutover / superseded break (`RUNTIME_RESUMED != true`), while still
 *    enforcing fixture cleanup and failing any real continuity test failure.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  rpc: vi.fn(),
  resolveClubUUID: vi.fn(),
  resolveClubUUIDStrict: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc: (...args: unknown[]) => state.rpc(...args),
  },
}));

vi.mock('../src/utils/clubIdResolver', async () => {
  const actual = await vi.importActual<typeof import('../src/utils/clubIdResolver')>(
    '../src/utils/clubIdResolver'
  );
  return {
    ...actual,
    resolveClubUUID: (...args: unknown[]) => state.resolveClubUUID(...args),
  };
});

vi.mock('../src/utils/strictClubIdResolver', () => ({
  resolveClubUUIDStrict: (...args: unknown[]) => state.resolveClubUUIDStrict(...args),
}));

vi.mock('../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
  reportClientWarning: (...args: unknown[]) => state.warn(...args),
}));

import { fetchLightningPrimeTime, PRIME_TIME_CLOSED } from '../src/lightning/lightningPrimeTime';
import { MonthlyStatementsService } from '../src/services/MonthlyStatementsService';
import { UnionOpsService } from '../src/services/UnionOpsService';
import {
  reportSlowLoadIfNeeded,
  resetSlowLoadMonitorForTests,
  SLOW_LOAD_COOLDOWN_MS,
  SLOW_LOAD_WARNING_MESSAGE,
} from '../src/utils/slowLoadMonitor';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const KINGS_UUID = 'a1111111-2222-3333-4444-555555555555';
const DEEP_STACK_UUID = 'b2222222-3333-4444-5555-666666666666';

beforeEach(() => {
  vi.clearAllMocks();
  resetSlowLoadMonitorForTests();
});

describe('LAW: route club slugs never reach UUID-typed RPCs unvalidated', () => {
  it('fetchLightningPrimeTime resolves slugs to UUIDs and fails closed when unresolved', async () => {
    const { resolveKnownClubUUIDSync } = await import('../src/utils/clubIdResolver');
    const canonicalKingsUuid = resolveKnownClubUUIDSync('kings-club');
    expect(canonicalKingsUuid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    state.rpc.mockResolvedValueOnce({
      data: { in_window: false, games: [], ends_at: null, next_starts_at: null, alerts: false },
      error: null,
    });

    await fetchLightningPrimeTime('kings-club');
    expect(state.rpc).toHaveBeenCalledWith('fn_lightning_prime_time_lobby', {
      p_club_id: canonicalKingsUuid,
    });

    // Uncached numeric club codes resolve asynchronously via resolveClubUUID
    state.rpc.mockClear();
    state.resolveClubUUID.mockResolvedValueOnce(DEEP_STACK_UUID);
    state.rpc.mockResolvedValueOnce({
      data: { in_window: false, games: [], ends_at: null, next_starts_at: null, alerts: false },
      error: null,
    });
    await fetchLightningPrimeTime('285252');
    expect(state.resolveClubUUID).toHaveBeenCalledWith('285252');
    expect(state.rpc).toHaveBeenCalledWith('fn_lightning_prime_time_lobby', {
      p_club_id: DEEP_STACK_UUID,
    });

    // When resolveClubUUID falls back to the raw slug on network/missing-club failure,
    // fetchLightningPrimeTime must NOT call Postgres with a non-UUID string (22P02).
    state.rpc.mockClear();
    state.resolveClubUUID.mockResolvedValueOnce('unknown-club-slug');
    const closed = await fetchLightningPrimeTime('unknown-club-slug');
    expect(closed).toEqual(PRIME_TIME_CLOSED);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it('MonthlyStatementsService and UnionOpsService resolve club slugs via resolveClubUUIDStrict before RPC calls', async () => {
    state.resolveClubUUIDStrict.mockResolvedValue(DEEP_STACK_UUID);
    state.rpc.mockResolvedValueOnce({
      data: { success: true, months: [] },
      error: null,
    });
    await MonthlyStatementsService.getClubMonthlyPnl('deep-stack-society-11192', 6);
    expect(state.rpc).toHaveBeenCalledWith('fn_club_monthly_pnl', {
      p_club_id: DEEP_STACK_UUID,
      p_months: 6,
    });

    state.rpc.mockResolvedValueOnce({
      data: { success: true, balances: [], statements: [] },
      error: null,
    });
    await MonthlyStatementsService.getMyAgentStatements('deep-stack-society-11192', 26);
    expect(state.rpc).toHaveBeenCalledWith('fn_my_agent_statements', {
      p_club_id: DEEP_STACK_UUID,
      p_limit: 26,
    });

    state.rpc.mockResolvedValueOnce({ data: [], error: null });
    await UnionOpsService.getAgentRoster(
      'agent-1',
      undefined,
      undefined,
      'deep-stack-society-11192'
    );
    expect(state.rpc).toHaveBeenCalledWith('fn_agent_roster_report', {
      p_agent_user_id: 'agent-1',
      p_since: null,
      p_until: null,
      p_club_id: DEEP_STACK_UUID,
    });

    state.rpc.mockResolvedValueOnce({ data: null, error: null });
    await UnionOpsService.getAgentStatement(
      'agent-1',
      undefined,
      undefined,
      'deep-stack-society-11192'
    );
    expect(state.rpc).toHaveBeenCalledWith('fn_agent_weekly_statement', {
      p_agent_user_id: 'agent-1',
      p_period_start: null,
      p_period_end: null,
      p_club_id: DEEP_STACK_UUID,
    });
  });

  it('ClubHomePage, AgentDashboardPage, and AntiCheatPage guard UUID boundaries in source', () => {
    const clubHome = read('src/pages/ClubHomePage.tsx');
    expect(clubHome).toMatch(/<LightningPrimeTimeBanner\s+clubId=\{club\.id\}/);
    expect(clubHome).not.toMatch(/<LightningPrimeTimeBanner\s+clubId=\{clubId\}/);

    const agentDash = read('src/pages/AgentDashboardPage.tsx');
    expect(agentDash).toContain('if (!isUUID(uuid))');
    expect(agentDash).toContain('clubId={resolvedClubUuid ?? undefined}');
    expect(agentDash).toContain('clubId={resolvedClubUuid}');

    const antiCheat = read('src/pages/AntiCheatPage.tsx');
    expect(antiCheat).toContain('if (resolvedClub && isUUID(resolvedClub) && isMounted)');
  });
});

describe('LAW: ClubHomePage tables Realtime channel is isolated across concurrent mounts', () => {
  it('tracks active base channel keys across mounts so concurrent instances never collide', () => {
    const clubHome = read('src/pages/ClubHomePage.tsx');
    expect(clubHome).toContain('const activeClubHomeTableChannelKeys = new Set<string>();');
    expect(clubHome).toContain('const baseChannelKey = `club-tables-${clubId}`;');
    expect(clubHome).toContain('activeClubHomeTableChannelKeys.has(baseChannelKey)');
    expect(clubHome).toContain(
      '`${baseChannelKey}-${clubHomeMountUidRef.current}-${mountInstanceId}`'
    );
    expect(clubHome).toContain('activeClubHomeTableChannelKeys.add(channelKey);');
    expect(clubHome).toContain('activeClubHomeTableChannelKeys.delete(channelKey);');
    expect(clubHome).toContain('masterBus.removeChannelFactory(channelKey);');
    expect(clubHome).toContain('masterBus.removeRegisteredChannel(channelKey, activeChannel);');
  });
});

describe('LAW: slowLoadMonitor suppresses background polls, hidden tabs, and duplicate bursts', () => {
  const origVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');

  afterEach(() => {
    if (origVisibility) Object.defineProperty(document, 'visibilityState', origVisibility);
    vi.useRealTimers();
  });

  it('ignores quiet/background refreshes, hidden tabs, and repeat warnings inside cooldown', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });

    // Quiet background poll -> silent
    expect(
      reportSlowLoadIfNeeded('TournamentDetails.loadTournament', 1_000_000 - 6_000, 4_000, {
        tournamentId: 't-1',
        quiet: true,
      })
    ).toBe(false);
    expect(state.warn).not.toHaveBeenCalled();

    // Hidden tab -> silent
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    expect(
      reportSlowLoadIfNeeded('ClubHomePage.loadClubData', 1_000_000 - 6_000, 4_000, {
        clubId: KINGS_UUID,
        quiet: false,
      })
    ).toBe(false);
    expect(state.warn).not.toHaveBeenCalled();

    // Foreground initial load -> emits once, then deduplicates within cooldown
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    expect(
      reportSlowLoadIfNeeded('ClubHomePage.loadClubData', 1_000_000 - 6_000, 4_000, {
        clubId: KINGS_UUID,
        quiet: false,
      })
    ).toBe(true);
    expect(state.warn).toHaveBeenCalledTimes(1);
    expect(state.warn.mock.calls[0][0]).toBe(SLOW_LOAD_WARNING_MESSAGE);

    vi.advanceTimersByTime(SLOW_LOAD_COOLDOWN_MS - 1_000);
    expect(
      reportSlowLoadIfNeeded('ClubHomePage.loadClubData', Date.now() - 6_000, 4_000, {
        clubId: KINGS_UUID,
        quiet: false,
      })
    ).toBe(false);
    expect(state.warn).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2_000);
    expect(
      reportSlowLoadIfNeeded('ClubHomePage.loadClubData', Date.now() - 6_000, 4_000, {
        clubId: KINGS_UUID,
        quiet: false,
      })
    ).toBe(true);
    expect(state.warn).toHaveBeenCalledTimes(2);
  });
});

describe('LAW: desktop live table portrait inspection reads cross-origin avatars anonymously', () => {
  it('desktopLiveTableLayout delegates cross-origin portrait decoding to livePortraitSources with crossOrigin="anonymous"', () => {
    const sources = read('tests/e2e/support/livePortraitSources.ts');
    expect(sources).toContain("probe.crossOrigin = 'anonymous'");
    expect(sources).toContain('(image.currentSrc || image.src) === probe.src');

    const layout = read('tests/e2e/support/desktopLiveTableLayout.ts');
    expect(layout).toContain('await livePortraitSources(page)');
    expect(layout).toContain('context.drawImage(source(avatar), 0, 0)');
  });
});

describe('LAW: tournament-only post-deploy proof treats superseded engine maintenance breaks as NON-VERDICT', () => {
  it('stands down cleanly when RUNTIME_RESUMED is false while still enforcing fixture cleanup and real continuity failures', () => {
    const workflow = parse(read('.github/workflows/post-deploy-e2e.yml')) as any;
    const gateStep = workflow.jobs['live-table-e2e'].steps.find(
      (s: any) => s.name === 'Require exact tournament continuity release and fixture cleanup'
    );
    const verdictStep = workflow.jobs['tournament-only-verdict'].steps[0];
    expect(gateStep.id).toBe('tournament_gate');

    const dir = mkdtempSync(join(tmpdir(), 'tournament-non-verdict-'));
    try {
      // 1. Engine superseded during maintenance break (RUNTIME_RESUMED=false), cleanup succeeded -> exit 0, certified=false
      const out1 = join(dir, 'out1');
      const sum1 = join(dir, 'sum1');
      const r1 = spawnSync('bash', ['-c', gateStep.run], {
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_LIVE_SHA: 'a'.repeat(40),
          RUNTIME_RESUMED: 'false',
          CLEANUP_OUTCOME: 'success',
          CASE_OUTCOME: 'skipped',
          GITHUB_OUTPUT: out1,
          GITHUB_STEP_SUMMARY: sum1,
        },
      });
      expect(r1.status, r1.stderr).toBe(0);
      expect(readFileSync(out1, 'utf8')).toContain('certified=false');
      expect(readFileSync(sum1, 'utf8')).toContain('NON-VERDICT:');

      // 2. Cleanup failure still fails hard even when RUNTIME_RESUMED=false
      const r2 = spawnSync('bash', ['-c', gateStep.run], {
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_LIVE_SHA: 'a'.repeat(40),
          RUNTIME_RESUMED: 'false',
          CLEANUP_OUTCOME: 'failure',
          CASE_OUTCOME: 'skipped',
          GITHUB_OUTPUT: join(dir, 'out2'),
          GITHUB_STEP_SUMMARY: join(dir, 'sum2'),
        },
      });
      expect(r2.status).not.toBe(0);

      // 3. Engine resumed (RUNTIME_RESUMED=true), continuity failed -> fails hard
      const r3 = spawnSync('bash', ['-c', gateStep.run], {
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_LIVE_SHA: 'a'.repeat(40),
          RUNTIME_RESUMED: 'true',
          CLEANUP_OUTCOME: 'success',
          CASE_OUTCOME: 'failure',
          GITHUB_OUTPUT: join(dir, 'out3'),
          GITHUB_STEP_SUMMARY: join(dir, 'sum3'),
        },
      });
      expect(r3.status).not.toBe(0);

      // 4. tournament-only-verdict records NON-VERDICT when LIVE_TOURNAMENT_CERTIFIED=false
      const vSum = join(dir, 'vsum');
      const r4 = spawnSync('bash', ['-c', verdictStep.run], {
        encoding: 'utf8',
        env: {
          ...process.env,
          CLIENT_RESULT: 'success',
          LIVE_RESULT: 'success',
          CLIENT_SHA: 'a'.repeat(40),
          LIVE_SHA: 'a'.repeat(40),
          LIVE_TOURNAMENT_CERTIFIED: 'false',
          GITHUB_STEP_SUMMARY: vSum,
        },
      });
      expect(r4.status, r4.stderr).toBe(0);
      expect(readFileSync(vSum, 'utf8')).toContain('NON-VERDICT:');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
