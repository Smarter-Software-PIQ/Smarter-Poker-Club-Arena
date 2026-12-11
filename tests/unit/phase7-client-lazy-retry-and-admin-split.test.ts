import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
}

const LAZY_RETRY_TARGETS: ReadonlyArray<{ file: string; expectedCalls: number }> = [
  { file: 'src/components/ads/HouseAdRotator.tsx', expectedCalls: 1 },
  { file: 'src/components/arena/DiamondArenaWallet.tsx', expectedCalls: 2 },
  { file: 'src/components/arena/DiamondBottomNav.tsx', expectedCalls: 2 },
  { file: 'src/components/common/PlayerNoteDialogHost.tsx', expectedCalls: 1 },
  { file: 'src/components/hud/HudHandsVsYou.tsx', expectedCalls: 1 },
  { file: 'src/components/hud/HudTableKey.tsx', expectedCalls: 1 },
  { file: 'src/components/legal/TOSGuard.tsx', expectedCalls: 1 },
  { file: 'src/components/table/ShareHand.tsx', expectedCalls: 1 },
  { file: 'src/components/table/TableMenu.tsx', expectedCalls: 1 },
  { file: 'src/pages/club/ClubDataSimplePage.tsx', expectedCalls: 1 },
  { file: 'src/pages/club/lightning/LightningClusterDetail.tsx', expectedCalls: 1 },
  { file: 'src/pages/stats/ClubScopeConsole.tsx', expectedCalls: 1 },
];

describe('Phase 7 Stream 1: stale-chunk lazyWithRetry adoption across client lazy sites', () => {
  it.each(LAZY_RETRY_TARGETS)(
    '$file uses lazyWithRetry ($expectedCalls call sites) and zero plain lazy(',
    ({ file, expectedCalls }) => {
      const code = stripComments(readFileSync(join(ROOT, file), 'utf8'));
      expect(code).toMatch(
        /import\s+\{\s*lazyWithRetry\s*\}\s+from\s+['"][^'"]*utils\/lazyWithRetry['"]/
      );
      expect(code).not.toMatch(/(?:React\.)?\blazy\s*\(/);
      const retryCalls = code.match(/\blazyWithRetry\s*\(/g) ?? [];
      expect(retryCalls).toHaveLength(expectedCalls);
    }
  );
});

describe('Phase 7 Stream 1: AdminDashboardPage lazy tab splitting', () => {
  const adminCode = stripComments(
    readFileSync(join(ROOT, 'src/pages/AdminDashboardPage.tsx'), 'utf8')
  );

  it('lazy-loads ArenaLedger, ClubWeeklyAccountingSummary, AdminTableHeatmap, and DiamondSceneHealth via lazyWithRetry', () => {
    expect(adminCode).toMatch(
      /import\s+\{\s*lazyWithRetry\s*\}\s+from\s+['"]\.\.\/utils\/lazyWithRetry['"]/
    );
    expect(adminCode).not.toMatch(/(?:React\.)?\blazy\s*\(/);

    expect(adminCode).not.toMatch(/import\s+ArenaLedger\s+from/);
    expect(adminCode).not.toMatch(/import\s+ClubWeeklyAccountingSummary\s+from/);
    expect(adminCode).not.toMatch(/import\s+AdminTableHeatmap\s+from/);
    expect(adminCode).not.toMatch(/import\s+\{\s*DiamondSceneHealth\s*\}\s+from/);

    expect(adminCode).toMatch(
      /const\s+ArenaLedger\s*=\s*lazyWithRetry\(\s*\(\)\s*=>\s*import\(\s*['"]\.\.\/components\/admin\/ArenaLedger['"]\s*\)\s*\)/
    );
    expect(adminCode).toMatch(
      /const\s+ClubWeeklyAccountingSummary\s*=\s*lazyWithRetry\(\s*\(\)\s*=>\s*import\(\s*['"]\.\.\/components\/accounting\/ClubWeeklyAccountingSummary['"]\s*\)\s*\)/
    );
    expect(adminCode).toMatch(
      /const\s+AdminTableHeatmap\s*=\s*lazyWithRetry\(\s*\(\)\s*=>\s*import\(\s*['"]\.\.\/components\/admin\/AdminTableHeatmap['"]\s*\)\s*\)/
    );
    expect(adminCode).toMatch(
      /const\s+DiamondSceneHealth\s*=\s*lazyWithRetry\(\s*\(\)\s*=>\s*import\(\s*['"]\.\.\/components\/admin\/DiamondSceneHealth['"]\s*\)\.then\(/
    );

    expect(adminCode).toMatch(
      /<Suspense\b[\s\S]*?<ClubWeeklyAccountingSummary\s+clubId=\{clubId\}\s*\/>/
    );
    expect(adminCode).toMatch(/<Suspense\b[\s\S]*?<DiamondSceneHealth\s*\/>/);
    expect(adminCode).toMatch(/<Suspense\b[\s\S]*?<ArenaLedger\b/);
    expect(adminCode).toMatch(/<Suspense\b[\s\S]*?<AdminTableHeatmap\b/);
  });

  it('keeps WalletCashierModal, StandardContentLayout, and SpadeConsole statically imported', () => {
    expect(adminCode).toMatch(
      /import\s+WalletCashierModal\s+from\s+['"]\.\.\/components\/wallet\/WalletCashierModal['"]/
    );
    expect(adminCode).toMatch(
      /import\s+StandardContentLayout\s+from\s+['"]\.\.\/components\/layouts\/StandardContentLayout['"]/
    );
    expect(adminCode).toMatch(
      /import\s+\{\s*SpadeConsole\s*\}\s+from\s+['"]\.\.\/components\/console\/SpadeConsole['"]/
    );
  });
});
