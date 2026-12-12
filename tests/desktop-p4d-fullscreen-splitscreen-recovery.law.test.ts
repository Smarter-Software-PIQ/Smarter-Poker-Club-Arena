/**
 * LAW: Desktop fullscreen -> split-screen and hidden-tab recovery never leaves
 * distorted seats, stale layout offsets, or collapsed narrow split-screen felts.
 *
 * Regression lock for the live desktop bug reported by "the rake" (2026-12-12):
 * entering browser Fullscreen and returning to split-screen (or returning to
 * previously working tabs) distorted the table and pushed seats over the board.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

function maxClassAttrSpecificity(css: string, selectorMatch: RegExp): number {
  let max = 0;
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleRe = /([^{}@]+)\{/g;
  let m: RegExpExecArray | null;
  while ((m = ruleRe.exec(stripped))) {
    for (const rawSel of m[1].split(',')) {
      const sel = rawSel.trim();
      if (!selectorMatch.test(sel)) continue;
      const withoutWhere = sel.replace(/:where\([^)]*\)/g, '');
      const count = (withoutWhere.match(/\.[A-Za-z_-][\w-]*|\[[^\]]+\]/g) ?? []).length;
      if (count > max) max = count;
    }
  }
  return max;
}

describe('LAW: PR 4D desktop fullscreen -> split-screen & tab-return recovery', () => {
  it('1. TablePage computes seats, pods, and board/tabled cards in stage width coordinates and reconciles scalerLayoutLeftPx post-commit', () => {
    const src = read('src/pages/TablePage.tsx');
    expect(src).toContain('useDesktopTableFit(pageRootRef, false, isVisible)');
    expect(src).toContain(
      'const seatStageWidth = desktopFit.fit.active ? desktopFit.fit.stageWidthPx : seatViewportWidth;'
    );
    expect(src).toContain('scalerLayoutLeftPx(tableScalerRef.current)');
    expect(src).toContain('setMeasuredScalerLeft');
    // Bet-chip loop must use seatStageWidth, not raw window.innerWidth
    expect(src).toMatch(/const seatPod = seatPodPx\(\s*seatStageWidth,/);
    // Board/tabled cards must use seatStageWidth and gate phone portrait flags off desktop stage
    expect(src).toMatch(/boardCardWidthPx\(\s*scalerSize\.w,\s*seatStageWidth,/);
    expect(src).toMatch(/tabledCardWidthPx\(\s*scalerSize\.w,\s*seatStageWidth,/);
  });

  it('2. useDesktopTableFit, TableTabBar, MultiTablePage, and useProtectedCardLayout re-sync on fullscreenchange and guard against hidden 0x0 tabs', () => {
    const fitHook = read('src/hooks/useDesktopTableFit.ts');
    const tabBar = read('src/components/table/TableTabBar.tsx');
    const multi = read('src/pages/MultiTablePage.tsx');
    const cardLayout = read('src/hooks/useProtectedCardLayout.ts');
    const oppLayout = read('src/components/table/opponentAvatarLayout.ts');
    const mobilePaint = read('src/components/table/mobileAvatarEnlargement.ts');

    expect(fitHook).toContain('isVisible = true');
    expect(fitHook).toContain("document.addEventListener('fullscreenchange'");
    expect(fitHook).toContain("document.addEventListener('visibilitychange'");
    expect(fitHook).toContain("window.addEventListener('pageshow'");
    expect(fitHook).toContain('hasMeasuredElementRef');

    expect(tabBar).toContain('isDesktopViewportEligible');
    expect(tabBar).toContain("document.addEventListener('fullscreenchange'");
    expect(tabBar).toContain("document.addEventListener('visibilitychange'");

    expect(multi).toContain("document.addEventListener('fullscreenchange'");
    expect(multi).toContain("document.addEventListener('visibilitychange'");

    expect(cardLayout).toContain('if (scalerRect.width <= 0 || scalerRect.height <= 0) return;');
    expect(cardLayout).toContain('Math.round(tableRenderScale(scaler) * 1000)');
    expect(cardLayout).toContain("document.addEventListener('fullscreenchange', schedule)");
    expect(cardLayout).toContain("window.addEventListener('resize', schedule)");
    expect(cardLayout).toContain("fan.style.removeProperty('--sp-fan-clear-x')");
    expect(cardLayout).toContain('if (!phoneMarkers && inwardFans) placeHiddenFans');

    expect(oppLayout).toContain('Math.round(tableRenderScale(scaler) * 1000)');
    expect(oppLayout).toContain("page.classList.contains('table-page--desktop-stage')");

    expect(mobilePaint).toContain(
      "if (page.classList.contains('table-page--desktop-stage')) return false;"
    );
    expect(mobilePaint).toContain(
      "if (page.classList.contains('table-page--desktop-stage')) return;"
    );
  });

  it('3. useTableEnvironment never calls screen.orientation.lock on desktop / 2-in-1 laptops', () => {
    const envHook = read('src/hooks/useTableEnvironment.ts');
    expect(envHook).toMatch(
      /if \(devicePortraitPhoneWidth\(\) !== null\) \{[\s\S]{0,220}lock\?\.\('portrait'\)/
    );
  });

  it('4. desktopTableFit requires finePointer + hoverCapable + screenWidth >= 1024 for narrow split-screen, preserving phones and tablets', () => {
    const fitLib = read('src/lib/desktopTableFit.ts');
    expect(fitLib).toContain('export const DESKTOP_SPLIT_SCREEN_MIN_VIEWPORT_W = 481;');
    expect(fitLib).toContain('export const DESKTOP_SPLIT_SCREEN_MIN_SCREEN_W = 1024;');
    expect(fitLib).toContain('export function isDesktopViewportEligible');
    expect(fitLib).toContain('input.finePointer === true');
    expect(fitLib).toContain('input.hoverCapable === true');
    expect(fitLib).toContain('DESKTOP_SPLIT_SCREEN_MIN_SCREEN_W');
  });

  it('5. TablePage.css and SeatSlot.css keep narrow split-screen desktop rules strictly under .table-page--desktop-stage with safe specificity and zero :hover', () => {
    const tableCss = read('src/pages/TablePage.css');
    const seatCss = read('src/components/table/SeatSlot.css');

    expect(tableCss).toContain('.table-page.table-page--desktop-stage .table-scaler');
    expect(tableCss).toContain(
      '.table-page--desktop-stage.table-page--tournament .table-container'
    );
    expect(maxClassAttrSpecificity(tableCss, /\.table-scaler\b/)).toBeLessThanOrEqual(4);
    expect(seatCss).toContain(
      '.table-page--desktop-stage .seat__cards--opponent:not(.seat__cards--revealed)'
    );
    expect(seatCss).toContain(
      '.table-page--desktop-stage .seat__wager-group:has(.seat__allin-puck)'
    );
    expect(tableCss.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/:hover\b/);
    expect(seatCss.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/:hover\b/);
  });
});
