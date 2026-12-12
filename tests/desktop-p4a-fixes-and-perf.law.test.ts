/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  PHASE 4A — MULTI-TABLE SAFETY, LANDSCAPE VISUALS, REDUCED-MOTION & PERF LAW
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Permanently guards the root-cause fixes delivered in Phase 4A:
 *   1. ActionPanel gates global keydown listeners (Enter, direct typing, Escape)
 *      on isActive so unfocused tiled tables can never submit a mis-raise.
 *   2. Live Landscape Oval green felt and High-Contrast 2px card-back rims beat
 *      TableVisualHotfix.css via higher specificity + !important, with zero
 *      full-surface CSS filter compositing on .table-surface.
 *   3. All blanket prefers-reduced-motion rules exempt [data-motion='keep'] so
 *      turn-clock countdown rings never collapse to 0.01ms.
 *   4. TablePage is wrapped in React.memo, separates isTiledGrid from
 *      isMultiTable, docks HandHistory without blocking hotkeys/felt/Escape, and
 *      routes M to per-table mute with Shift+M global mute.
 *   5. DesktopPerf hygiene: CardImage skips ResizeObserver for non-eager cards,
 *      TablePerfMonitor skips prod keydown listeners, MultiTablePage gates its
 *      hidden-tab 1s timer on visibility + active turns and pauses idle panes.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8');

describe('LAW: Phase 4A desktop multi-table safety, landscape visuals, reduced-motion & perf', () => {
  const actionPanel = read('src/components/table/ActionPanel.tsx');
  const tablePage = read('src/pages/TablePage.tsx');
  const tableCss = read('src/pages/TablePage.css');
  const cardCss = read('src/components/table/CardImage.css');
  const cardTsx = read('src/components/table/CardImage.tsx');
  const globalsCss = read('src/styles/globals.css');
  const engineCss = read('src/styles/club-engine.css');
  const multiTableTsx = read('src/pages/MultiTablePage.tsx');
  const multiTableCss = read('src/pages/MultiTablePage.css');
  const perfMonitor = read('src/components/table/TablePerfMonitor.tsx');
  const popoutRelay = read('src/lib/desktopPopoutRelay.ts');
  const mainTsx = read('src/main.tsx');

  it('gates ActionPanel global keyboard capture on isActive and preserves exactly 2 allin sites', () => {
    expect(actionPanel).toContain('isActive?: boolean');
    expect(actionPanel).toContain('if (!isRaiseMode || !isMyTurn || !isActive) return;');
    expect(actionPanel).toContain(
      "if (isActive) {\n      document.addEventListener('keydown', onKey, true);"
    );
    expect(tablePage).toContain('isActive={isActive}');
    const allInCalls = actionPanel.match(/onAction\('allin'/g) ?? [];
    expect(allInCalls).toHaveLength(2);
  });

  it('preserves live landscape green felt, high-contrast 2px card-back rims, and zero felt filter', () => {
    expect(tableCss).toContain('.table-page.table-page--desktop-landscape .table-surface');
    expect(tableCss).toMatch(
      /\.table-page\.table-page--desktop-landscape \.pot-area\s*\{\s*top:\s*28%\s*!important;/
    );
    expect(tableCss).not.toMatch(
      /\[data-desktop-high-contrast='1'\]\s+\.table-surface\s*\{[^}]*filter:/
    );
    expect(cardCss).toContain(
      ".table-page[data-desktop-high-contrast='1'] .seat .card-image--back .card-back"
    );
    expect(cardCss).toContain('border: 2px solid rgba(255, 255, 255, 0.88) !important;');
  });

  it('exempts [data-motion="keep"] in every blanket prefers-reduced-motion rule', () => {
    for (const [label, css] of [
      ['globals.css', globalsCss],
      ['club-engine.css', engineCss],
      ['TablePage.css', tableCss],
    ]) {
      expect(css, `${label} exempts [data-motion='keep']`).toContain(
        ":not([data-motion='keep']):not([data-motion='keep'] *)"
      );
      expect(css, `${label} has no unexempted blanket universal reduced-motion rule`).not.toMatch(
        /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*(?:\.table-page\s+)?\*\s*,/
      );
    }
  });

  it('keeps TablePage memoized, separates isTiledGrid, and preserves perf & lifecycle hygiene', () => {
    expect(tablePage).toContain('const TablePage = memo(function TablePage');
    expect(tablePage).toContain('isTiledGrid?: boolean');
    expect(tablePage).toContain('(showHandHistory && !isRightWingDocked)');
    expect(multiTableTsx).toContain('isTiledGrid={true}');
    expect(multiTableTsx).toContain('isTiledGrid={false}');
    expect(multiTableTsx).toContain("document.visibilityState === 'hidden' && anyTurnLive");
    expect(multiTableCss).toContain('.reduced-effects .multi-table-grid__pane-bar');
    expect(cardTsx).toContain("if (loading !== 'eager' || imagePath === null)");
    expect(perfMonitor).toContain('if (!import.meta.env.DEV) return;');
    expect(popoutRelay).toContain("window.addEventListener('pagehide', onUnload)");
    expect(mainTsx).not.toContain('desktopPreferences');
  });
});
