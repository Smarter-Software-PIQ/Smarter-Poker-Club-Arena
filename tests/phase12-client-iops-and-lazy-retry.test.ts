import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    channel: vi.fn(() => {
      const ch = {
        on: vi.fn(() => ch),
        subscribe: vi.fn(() => ch),
      };
      return ch;
    }),
    removeChannel: vi.fn(),
  },
}));

const ROOT = resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), 'utf8');
}

describe('Phase 12 Club Arena client IOPS, visibility guards, and lazyWithRetry', () => {
  it('1. PlayerStatsPage uses lazyWithRetry for all 15 lazy components and drops raw React.lazy', () => {
    const src = readRepoFile('src/pages/PlayerStatsPage.tsx');
    expect(src).toContain("import { lazyWithRetry } from '../utils/lazyWithRetry';");
    expect(src).not.toMatch(/\blazy\s*\(\s*\(\)\s*=>\s*import\(/);
    const matches = src.match(/lazyWithRetry\(\(\) => import\(/g) ?? [];
    expect(matches.length).toBe(15);
    // Ensure raw `lazy` was removed from the React import block
    const reactImport = src.match(/import\s*\{[^}]*\}\s*from\s*'react';/);
    expect(reactImport?.[0]).not.toMatch(/\blazy\b/);
  });

  it('2. gameWaitlistWatch skips hidden-tab polls and triggers catch-up load on visibilitychange', async () => {
    const src = readRepoFile('src/lib/gameWaitlistWatch.ts');
    expect(src).toContain("document.visibilityState === 'hidden'");
    expect(src).toContain("document.addEventListener('visibilitychange'");
    expect(src).toContain("document.removeEventListener('visibilitychange'");

    // Behavioral check with fake timers and synthetic document
    vi.useFakeTimers();
    const listeners = new Map<string, Set<() => void>>();
    let visibilityState: 'visible' | 'hidden' = 'hidden';
    const fakeDoc = {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: (ev: string, fn: () => void) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        listeners.get(ev)?.delete(fn);
      },
    };
    const origDoc = (globalThis as any).document;
    const origWin = (globalThis as any).window;
    (globalThis as any).document = fakeDoc;
    (globalThis as any).window = globalThis;

    try {
      const { watchGameWaitlistCounts, GAME_WAITLIST_POLL_MS } =
        await import('../src/lib/gameWaitlistWatch');
      const load = vi.fn();
      const stop = watchGameWaitlistCounts(['g1'], load);

      // While hidden, poll ticks must be skipped
      vi.advanceTimersByTime(GAME_WAITLIST_POLL_MS * 3);
      expect(load).toHaveBeenCalledTimes(0);

      // Returning to visible triggers catch-up load
      visibilityState = 'visible';
      for (const fn of listeners.get('visibilitychange') ?? []) fn();
      expect(load).toHaveBeenCalledTimes(1);

      // Subsequent poll tick while visible fires normally
      vi.advanceTimersByTime(GAME_WAITLIST_POLL_MS);
      expect(load).toHaveBeenCalledTimes(2);

      // Cleanup removes visibilitychange listener and stops polling
      stop();
      expect(listeners.get('visibilitychange')?.size ?? 0).toBe(0);
      vi.advanceTimersByTime(GAME_WAITLIST_POLL_MS * 2);
      expect(load).toHaveBeenCalledTimes(2);
    } finally {
      (globalThis as any).document = origDoc;
      (globalThis as any).window = origWin;
      vi.useRealTimers();
    }
  });

  it('3. MultiTablePage guards QUICK_JOIN_SPIN_POLL_MS with visibilityState and catch-up listener', () => {
    const src = readRepoFile('src/pages/MultiTablePage.tsx');
    const pollIdx = src.lastIndexOf('QUICK_JOIN_SPIN_POLL_MS');
    expect(pollIdx).toBeGreaterThan(-1);
    const slice = src.slice(Math.max(0, pollIdx - 300), pollIdx + 600);
    expect(slice).toContain("document.visibilityState === 'hidden'");
    expect(slice).toContain("document.addEventListener('visibilitychange'");
    expect(slice).toContain("document.removeEventListener('visibilitychange'");
  });

  it('4. SessionSummaryHost guards 3s cashout reconciliation poll with visibilityState and cleanup', () => {
    const src = readRepoFile('src/components/session/SessionSummaryHost.tsx');
    const idx = src.indexOf('SEAT_CASHED_OUT');
    expect(idx).toBeGreaterThan(-1);
    const slice = src.slice(Math.max(0, idx - 600), idx + 900);
    expect(slice).toContain("document.visibilityState === 'hidden'");
    expect(slice).toContain("document.addEventListener('visibilitychange'");
    expect(slice).toContain("document.removeEventListener('visibilitychange'");
  });

  it('5. useNextDiamondFreeroll guards 60s poll with visibilityState and catch-up listener', () => {
    const src = readRepoFile('src/hooks/useNextDiamondFreeroll.ts');
    expect(src).toContain("document.visibilityState === 'hidden'");
    expect(src).toContain("document.addEventListener('visibilitychange'");
    expect(src).toContain("document.removeEventListener('visibilitychange'");
  });

  it('6. ClubHomePage lazy-loads ShareInviteSheet via lazyWithRetry inside Suspense', () => {
    const src = readRepoFile('src/pages/ClubHomePage.tsx');
    expect(src).not.toMatch(/import\s+\{\s*ShareInviteSheet\s*\}\s+from/);
    expect(src).toContain(
      "const ShareInviteSheet = lazyWithRetry(() => import('../components/club/ShareInviteSheet'));"
    );
    const renderIdx = src.indexOf('<ShareInviteSheet');
    expect(renderIdx).toBeGreaterThan(-1);
    const renderSlice = src.slice(Math.max(0, renderIdx - 120), renderIdx + 600);
    expect(renderSlice).toContain('<Suspense fallback={null}>');
    expect(renderSlice).toContain('</Suspense>');
  });

  it('7. ClubFinancialsPage lazy-loads ClubFinancialDashboard and FinancialChart inside Suspense', () => {
    const src = readRepoFile('src/pages/ClubFinancialsPage.tsx');
    expect(src).toContain("import { lazyWithRetry } from '../utils/lazyWithRetry';");
    expect(src).not.toMatch(/import\s+\{\s*ClubFinancialDashboard\s*\}\s+from/);
    expect(src).not.toMatch(/import\s+FinancialChart\s+from/);
    expect(src).toContain("import('../components/dashboard/ClubFinancialDashboard')");
    expect(src).toContain("import('../components/charts/FinancialChart')");

    const chartIdx = src.indexOf('<FinancialChart');
    expect(src.slice(Math.max(0, chartIdx - 80), chartIdx + 200)).toContain(
      '<Suspense fallback={null}>'
    );
    const dashIdx = src.indexOf('<ClubFinancialDashboard');
    expect(src.slice(Math.max(0, dashIdx - 80), dashIdx + 300)).toContain(
      '<Suspense fallback={null}>'
    );
  });

  it('8. BonusReplayPlayer lazy-loads PlinkoBoard, CrashCurve, and ChoiceScene inside Suspense', () => {
    const src = readRepoFile('src/components/games/BonusReplayPlayer.tsx');
    expect(src).toContain("import { lazyWithRetry } from '../../utils/lazyWithRetry';");
    expect(src).not.toMatch(/import\s+PlinkoBoard\s+from/);
    expect(src).not.toMatch(/import\s+CrashCurve\s+from/);
    expect(src).not.toMatch(/import\s+ChoiceScene\s+from/);
    expect(src).toContain(
      "const PlinkoBoard = lazyWithRetry(() => import('../plinko/PlinkoBoard'));"
    );
    expect(src).toContain("const CrashCurve = lazyWithRetry(() => import('../crash/CrashCurve'));");
    expect(src).toContain("const ChoiceScene = lazyWithRetry(() => import('./ChoiceScene'));");
    expect(src).toContain('<Suspense fallback={null}>');
    expect(src).toContain('</Suspense>');
  });

  it('9. UnionDashboardPage selects explicit union_clubs columns instead of wildcard *', () => {
    const src = readRepoFile('src/pages/UnionDashboardPage.tsx');
    expect(src).not.toContain('.select(`*, clubs:club_id(${UNION_DASHBOARD_CLUB_COLUMNS})`)');
    expect(src).toContain(
      '.select(`club_id, club_commission_rate, clubs:club_id(${UNION_DASHBOARD_CLUB_COLUMNS})`)'
    );
  });

  it('10. TransactionLedgerView selects explicit chip_ledger columns instead of wildcard *', () => {
    const src = readRepoFile('src/components/common/TransactionLedgerView.tsx');
    expect(src).not.toMatch(/\.from\('chip_ledger'\)\s*\.select\('\*'\)/);
    expect(src).toContain('const CHIP_LEDGER_COLUMNS =');
    for (const col of [
      'id',
      'performed_by',
      'from_type',
      'from_entity_id',
      'from_label',
      'to_type',
      'to_entity_id',
      'to_label',
      'amount',
      'category',
      'description',
      'created_at',
      'club_id',
      'union_id',
    ]) {
      expect(src).toContain(col);
    }
    expect(src).toContain('.select(CHIP_LEDGER_COLUMNS)');
  });
});
