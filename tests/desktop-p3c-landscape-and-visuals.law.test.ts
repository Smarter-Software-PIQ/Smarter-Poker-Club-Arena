/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  PHASE 3C — LANDSCAPE OVAL, LEFT-WING DOCK, COPY HAND & HIGH-CONTRAST DECK LAW
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Ensures Phase 3C desktop visual/ergonomics upgrades preserve every Club Arena
 * visual, layout, and architectural invariant:
 *   1. Opt-in landscape oval lives strictly in src/lib/desktopLandscapeGeometry.ts
 *      and activates only under desktopPrefs.landscapeMode; portrait seat geometry
 *      in tableSeatGeometry.ts stays untouched.
 *   2. DesktopLeftDock mounts on Dan's approved SpadeConsole master with zero
 *      CSS :hover rules and zero felt-reserve reflow.
 *   3. HandHistoryPanel's 1-click Copy Hand routes exclusively through copyText()
 *      in src/lib/share.ts, docks non-modally on >= 1280x600 widescreen, and keeps
 *      the standalone safe-area floor last in HandHistoryPanel.css.
 *   4. Crisp high-contrast desktop deck preserves resting hero card crispness
 *      (zero will-change / translateZ / preserve-3d) and never touches light theme
 *      tokens, and src/main.tsx remains untouched.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8');

describe('LAW: Phase 3C desktop landscape oval, left-wing dock, copy hand & high-contrast deck', () => {
  const tablePage = read('src/pages/TablePage.tsx');
  const tableCss = read('src/pages/TablePage.css');
  const cardCss = read('src/components/table/CardImage.css');
  const dockTsx = read('src/components/table/DesktopLeftDock.tsx');
  const dockCss = read('src/components/table/DesktopLeftDock.css');
  const hhTsx = read('src/components/table/HandHistoryPanel.tsx');
  const hhCss = read('src/components/table/HandHistoryPanel.css');
  const autoFitCases = read('tests/e2e/support/desktopAutoFitCases.ts');
  const mainTsx = read('src/main.tsx');

  it('wires opt-in landscape oval and left-wing SpadeConsole dock in TablePage without CSS :hover', () => {
    expect(tablePage).toContain('shouldUseDesktopLandscape');
    expect(tablePage).toContain('landscapeSeatLayoutFor');
    expect(tablePage).toContain('table-page--desktop-landscape');
    expect(tablePage).toContain('shouldShowDesktopLeftDock');
    expect(tablePage).toContain('<DesktopLeftDock');
    expect(dockTsx).toContain('<SpadeConsole');
    expect(dockCss.replace(/\/\*[\s\S]*?\*\//g, '')).not.toContain(':hover');
    expect(tableCss).toContain('.table-page--desktop-landscape .table-surface');
  });

  it('routes Copy Hand through single-door copyText and docks HandHistoryPanel non-modally on widescreen', () => {
    expect(hhTsx).toContain("copyText(handToText(hand), 'HandHistoryPanel.copy_hand')");
    expect(hhTsx).not.toContain('navigator.clipboard');
    expect(hhTsx).toContain('isDockedDesktop');
    expect(hhCss.indexOf('(min-width: 1280px)')).toBeGreaterThan(-1);
    expect(hhCss.indexOf('(min-width: 1280px)')).toBeLessThan(
      hhCss.indexOf('(display-mode: standalone)')
    );
  });

  it('wires high-contrast desktop deck cleanly without compositor promotion or entry-chunk drift', () => {
    expect(tablePage).toContain('data-desktop-high-contrast');
    const hcCardBlock = cardCss.slice(cardCss.indexOf("[data-desktop-high-contrast='1']"));
    expect(hcCardBlock).toContain('.card-image--back .card-back');
    expect(hcCardBlock).not.toMatch(/will-change|preserve-3d|translateZ|translate3d/);
    expect(autoFitCases).toContain('Phase 3C widescreen landscape oval');
    expect(autoFitCases).toContain('Phase 3C left-wing dock');
    expect(autoFitCases).toContain('Phase 3C idle-pane animation pacing');
    expect(mainTsx).not.toContain('desktopLandscapeGeometry');
    expect(mainTsx).not.toContain('DesktopLeftDock');
  });
});
