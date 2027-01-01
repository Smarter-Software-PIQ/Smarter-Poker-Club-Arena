/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  THE APP SHELL DOES NOT CARRY OPERATOR CODE (2026-09-01)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two modules are mounted eagerly, so everything they statically import lands
 * in the entry chunk that EVERY player downloads before first paint:
 *
 *   TournamentStartingTicker  mounts at the app root, outside <Routes>
 *   TableService              reached from App via TournamentRankingHost (until 2026-12-23)
 *
 * Table Management shipped with a static import in each, and the measured
 * cost was +11kB gzipped on the initial load: a 1,482-line lobby view-model
 * and its dependency tree pulled in for one function, and the whole operator
 * command gateway pulled in for four administrative methods. Neither is
 * needed to render a table for a player. Both were made lazy; the entry cost
 * of the feature fell to +3kB.
 *
 * These pins are cheap and the regression is not: nothing else in CI notices
 * a module quietly moving from a route chunk into the entry, because the
 * bundle gate measures a total, not who pays it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sliceBlockAfter } from '../helpers/sourceWindow';

const ROOT = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('the eager app shell stays free of lazy-only code', () => {
  it('initializes lazyWithRetry before module-level loaders in the Vite dev shell', () => {
    // Module-level lazy loaders in App.tsx must evaluate after their loader
    // binding is imported so Vite dev mode cannot hit a TDZ ReferenceError
    // before the helper (and its top-of-file React.lazy import) is initialized.
    const app = read('src/App.tsx');
    const loaderImport = app.match(
      /import\s*\{[^}]*\blazyWithRetry\b[^}]*\}\s*from\s*['"]\.\/utils\/lazyWithRetry['"]/
    );
    expect(loaderImport).not.toBeNull();
    const loader = app.indexOf('const LightningSessionSummaryHost = lazyWithRetry(');
    expect(loader).toBeGreaterThan(-1);
    expect(loaderImport!.index).toBeLessThan(loader);
    expect(app).toContain("import('./components/lightning/LightningSessionSummary')");
  });

  it('measures web vitals in development only, so no player downloads the library', () => {
    // Its one reader is the development console. A static import put it in every
    // first download and left main on its size gate (2026-12-22, 321kB of 320kB).
    const vitals = read('src/core/WebVitals.ts');
    expect(vitals).not.toMatch(/^import\s+(?!type\b)[^;]*['"]web-vitals['"]/m);
    const init = sliceBlockAfter(vitals, 'export function initWebVitals()');
    expect(init.indexOf('if (!isDev) return;')).toBeGreaterThan(-1);
    expect(init.indexOf('if (!isDev) return;')).toBeLessThan(init.indexOf("import('web-vitals')"));
  });

  it('the ranking host loads the next-game finder and its receipts only when they are used', () => {
    const host = read('src/components/tournament/TournamentRankingHost.tsx');
    for (const lazy of [
      'tournamentPresentation',
      'nextOpenGame',
      'playAgain',
      'resultCardReceipts',
      'tournamentSeatExitReport',
    ]) {
      expect(host).not.toMatch(new RegExp(`\\bfrom\\s+['"][^'"]*/${lazy}['"]`));
      expect(host).not.toMatch(new RegExp(`\\bimport\\s*['"][^'"]*/${lazy}['"]`));
    }
    const action = sliceBlockAfter(host, 'const playAgain = useCallback');
    expect(sliceBlockAfter(action, 'try')).toContain("await import('../../services/playAgain')");
    expect(host).toContain("import('../../services/resultCardReceipts')");
    expect(action).toContain('play_again_lookup_failed');
    expect(action).toContain('playAgainBusyRef.current = false');
  });

  it('nothing in the first load imports the table service statically', () => {
    // The two paths that put the 27kB module there: the root-mounted ranking host (one use, in
    // Play Again) and useTableStore, which MasterBus imports. Main was over its size gate again
    // (2026-12-23, 321kB of 320kB).
    const host = read('src/components/tournament/TournamentRankingHost.tsx');
    const store = read('src/stores/useTableStore.ts');
    for (const source of [host, store])
      expect(source).not.toMatch(/^import\s+(?!type\b)[^;]*TableService['"]/m);
    // The host reaches it only through services/playAgain, which is loaded on the tap.
    expect(host).not.toContain('TableService');
    expect(read('src/services/playAgain.ts')).toContain("from './TableService'");
    expect(store).toContain("await import('../services/TableService')");
  });

  it('keeps the complete Daily Challenges fallback graph behind its route', () => {
    const app = read('src/App.tsx');
    const route = read('src/components/challenges/DailyChallengesRoute.tsx');

    expect(app).toContain("import('./components/challenges/DailyChallengesRoute')");
    expect(app).not.toContain("from './components/challenges/DailyChallengesRouteFallback'");
    expect(app).not.toContain("import('./pages/DailyChallengesPage')");
    expect(route).toContain("from './DailyChallengesRouteFallback'");
    expect(route).toContain("lazyWithRetry(() => import('../../pages/DailyChallengesPage'))");
  });

  it('the root-mounted ticker reads the late-reg window without the lobby view-model', () => {
    const ticker = read('src/components/tournament/TournamentStartingTicker.tsx');

    // The value import must come from the small extracted module.
    expect(ticker).toContain("import { lateRegEndMs } from '../lobby/lateRegWindow';");

    // Any remaining reference to lobbyEntries must be type-only, which
    // TypeScript erases, so no runtime edge is created.
    const lobbyImports = ticker
      .split('\n')
      .filter((line) => line.includes("'../lobby/lobbyEntries'"));
    expect(lobbyImports.length).toBeGreaterThan(0);
    for (const line of lobbyImports) {
      expect(line.startsWith('import type ')).toBe(true);
    }
  });

  it('the extracted late-reg module does not drag the lobby back in at runtime', () => {
    const extracted = read('src/components/lobby/lateRegWindow.ts');
    const valueImports = extracted
      .split('\n')
      .filter((line) => line.startsWith('import ') && !line.startsWith('import type '));

    // Keep both pure display helpers explicit. Neither may import the lobby or
    // another runtime dependency into the eagerly mounted ticker.
    expect(valueImports).toEqual([
      "import { tournamentEntryWindow } from '../../utils/tournamentEntryWindow';",
      "import { blindLevelMinutes, parseBlindStructure } from './tournamentFigures';",
    ]);
    const entryWindow = read('src/utils/tournamentEntryWindow.ts');
    expect(entryWindow).not.toMatch(/^import\s+(?!type\b)/m);
    expect(entryWindow).not.toMatch(/\b(?:import|require)\s*\(/);
  });

  it('lobbyEntries still exports lateRegEndMs, so no existing caller changed', () => {
    const lobby = read('src/components/lobby/lobbyEntries.ts');
    expect(lobby).toContain("import { lateRegEndMs } from './lateRegWindow';");
    expect(lobby).toContain('export { lateRegEndMs };');
  });

  it('the eager table service loads the operator command gateway on demand', () => {
    const service = read('src/services/TableService.ts');

    expect(service).not.toContain(
      "import { gameManagementService } from './GameManagementService';"
    );
    expect(service).toContain("await import('./GameManagementService')");

    // The governed routing itself is unchanged: every operator action still
    // goes through the command gateway rather than touching the database.
    expect(service).toContain("gameManagementService.close('table', tableId)");
    expect(service).toContain('gameManagementService.pause(tableId)');
    expect(service).toContain('gameManagementService.resume(tableId)');
  });
});
