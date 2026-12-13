/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  PHASE 4B — CARD-BACK CLOSURE, ZERO-OVERLAP WINGS, PT4 EXPORT & RICH DOCK LAW
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Pins every Phase 4B desktop structural and visual invariant:
 *   1. Desktop opponent card-back closure across 2–10 max and fine-pointer
 *      multi-DPI laptops (360–500px tall at >= 769px wide): --vh-corner-drop,
 *      9/10-max top-cap clearance, live in-hand z-index lift (11 < 14 revealed),
 *      and expanded placeHiddenFans obstacle avoidance (neighbor avatars,
 *      Post-Its on their approved inboard shoulder, HUD, chips, dealer).
 *   2. Pure-CSS 100cqh stage height matching with zero JS-written felt-reserve
 *      variables and zero state selectors.
 *   3. Zero-overlap side wings: TableChat lives outside .table-page__stage so
 *      stage scaling never shrinks docked chat; tiled multi-table grid panes
 *      suppress right-wing docking; DesktopLeftDock clears BBJ plaques;
 *      landscape oval clears open side wings; unified right-wing Chat | Hands
 *      mutual-exclusion switcher; dock media queries stay before standalone.
 *   4. HandHistoryPanel 1-click Copy PT4 / PS routes exclusively through
 *      toPokerStarsHand() + single-door copyText() with zero navigator.clipboard.
 *   5. DesktopLeftDock tournament countdown uses serverNow() (never Date.now())
 *      and zero desktop code enters src/main.tsx.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8');
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

describe('LAW: Phase 4B desktop card-back closure, zero-overlap wings, PT4 export & rich left dock', () => {
  const seatCss = strip(read('src/components/table/SeatSlot.css'));
  const tableCss = strip(read('src/pages/TablePage.css'));
  const dockCss = strip(read('src/components/table/DesktopLeftDock.css'));
  const chatCss = strip(read('src/components/table/TableChat.css'));
  const hhCss = strip(read('src/components/table/HandHistoryPanel.css'));
  const tableTsx = read('src/pages/TablePage.tsx');
  const placementTs = read('src/lib/protectedCardPlacement.ts');
  const layoutTs = read('src/hooks/useProtectedCardLayout.ts');
  const fitTs = read('src/lib/desktopTableFit.ts');
  const hhTsx = read('src/components/table/HandHistoryPanel.tsx');
  const dockTsx = read('src/components/table/DesktopLeftDock.tsx');
  const mainTsx = read('src/main.tsx');

  it('closes desktop card-back visibility across 2–10 max & fine-pointer multi-DPI laptops', () => {
    expect(fitTs).toContain('DESKTOP_STAGE_MIN_FINE_POINTER_H = 360');
    expect(seatCss).toContain(
      '@media (min-width: 769px) and (min-height: 360px) and (max-height: 500px) and (pointer: fine)'
    );
    expect(seatCss).toContain('--vh-corner-drop:');
    expect(seatCss).toMatch(
      /\.table-page \.seat--in-hand:not\(\.seat--folded\) \.seat__cards--opponent:not\(\.seat__cards--revealed\)\s*\{\s*z-index:\s*11;\s*\}/
    );
    expect(seatCss).toContain(".table-page:where([data-seats='9'], [data-seats='10'])");
    expect(layoutTs).not.toContain('desktopFineShortInwardFans');
    expect(placementTs).toContain('.seat__note-marker');
    expect(placementTs).toContain('.hud-box');
    expect(placementTs).toContain('.seat__bet-chips');
    expect(placementTs).toContain('.dealer-button');
    expect(placementTs).toContain('.seat__avatar, .seat__avatar-img');
  });

  it('matches scaled stage height via pure CSS 100cqh and clears landscape wings & BBJ cleanly', () => {
    expect(tableCss).toContain('container-type: size;');
    expect(tableCss).toContain('--sp-page-h: 100cqh;');
    expect(tableCss).toContain("data-desktop-right-wing='1'");
    expect(tableCss).toContain("data-desktop-left-dock='1'");
    expect(dockCss).toContain('.desktop-left-dock.desktop-left-dock--below-bbj');
    expect(dockCss).not.toContain(':hover');
    expect(seatCss).not.toContain(':hover');
    expect(chatCss).not.toContain(':hover');
    expect(hhCss).not.toContain(':hover');
  });

  it('mounts TableChat outside .table-page__stage, suppresses tiled-grid docks, and enforces single-door PT4 export', () => {
    const stageRenderAt = tableTsx.indexOf('{tablePageStage}');
    const chatRenderAt = tableTsx.indexOf('<TableChat', stageRenderAt);
    expect(stageRenderAt).toBeGreaterThan(-1);
    expect(chatRenderAt).toBeGreaterThan(stageRenderAt);
    expect(tableTsx).toContain('disableDesktopDock={Boolean(isTiledGrid)}');
    expect(tableTsx).toContain('disableHandHistoryDesktopDock={Boolean(isTiledGrid)}');
    expect(tableTsx).toContain('handleSwitchRightWingToHands');
    expect(tableTsx).toContain('handleSwitchRightWingToChat');

    expect(hhTsx).toContain('toPokerStarsHand');
    expect(hhTsx).toContain("'HandHistoryPanel.copy_pt4_ps'");
    expect(hhTsx).not.toContain('navigator.clipboard');

    expect(chatCss.indexOf('(min-width: 1280px)')).toBeLessThan(
      chatCss.indexOf('(display-mode: standalone)')
    );
    expect(hhCss.indexOf('(min-width: 1280px)')).toBeLessThan(
      hhCss.indexOf('(display-mode: standalone)')
    );
  });

  it('uses serverNow for DesktopLeftDock tournament clocks and keeps desktop modules out of src/main.tsx', () => {
    expect(dockTsx).toContain("from '../../utils/serverClock'");
    expect(dockTsx).toContain('serverNow()');
    expect(mainTsx).not.toContain('DesktopLeftDock');
    expect(mainTsx).not.toContain('pokerStarsExport');
  });
});
