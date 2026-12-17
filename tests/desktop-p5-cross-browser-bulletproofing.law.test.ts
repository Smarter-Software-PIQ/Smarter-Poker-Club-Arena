/**
 * UNIVERSAL CROSS-BROWSER DESKTOP BULLETPROOFING LAW (Phase 5, 2026-12-13).
 *
 * Pins every permanent cross-browser invariant across Chrome, Edge, Safari,
 * Firefox, Brave, Opera, PWAs, and embedded World Hub frames so none can
 * silently regress back to browser-specific fragility.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');

describe('universal cross-browser desktop bulletproofing law', () => {
  it('supports Safari webkit fullscreen + capability gating and Escape exit grace', () => {
    const fitLib = read('src/lib/desktopTableFit.ts');
    const fitHook = read('src/hooks/useDesktopTableFit.ts');
    const tabBar = read('src/components/table/TableTabBar.tsx');
    const tablePage = read('src/pages/TablePage.tsx');
    const keyboard = read('src/hooks/useTableKeyboard.ts');

    expect(fitLib).toContain('webkitFullscreenElement');
    expect(fitLib).toContain('webkitFullscreenEnabled');
    expect(fitLib).toContain('webkitRequestFullscreen');
    expect(fitLib).toContain('webkitExitFullscreen');
    expect(fitLib).toContain('export function isFullscreenSupported');
    expect(fitLib).toContain('export function markFullscreenExitNow');
    expect(fitLib).toContain('export function wasRecentFullscreenExit');

    expect(fitHook).toContain('webkitfullscreenchange');
    expect(fitHook).toContain('markFullscreenExitNow');
    expect(fitHook).toContain('fullscreenSupported');

    expect(tabBar).toContain('webkitfullscreenchange');
    expect(tabBar).toContain('if (isFullscreenSupported())');
    expect(tablePage).toContain('!desktopFit.isFullscreen && desktopFit.fullscreenSupported');
    expect(keyboard).toContain('!wasRecentFullscreenExit()');
  });

  it('uses native non-passive wheel listeners, pointer capture, and blur cleanup in ActionPanel', () => {
    const actionPanel = read('src/components/table/ActionPanel.tsx');

    expect(actionPanel).toContain(
      "el.addEventListener('wheel', handleRaiseWheel, { passive: false })"
    );
    expect(actionPanel).not.toContain('onWheel={handleRaiseWheel}');
    expect(actionPanel).toContain('setPointerCapture');
    expect(actionPanel).toContain('releasePointerCapture');
    expect(actionPanel).toContain("window.addEventListener('blur', onWindowBlur)");
    expect(actionPanel).toContain('translate="no"');
    expect(actionPanel).toContain('data-1p-ignore=""');
    expect(actionPanel).toContain('data-lpignore="true"');
    expect(actionPanel).toContain('data-bwignore="true"');
    expect(actionPanel).toContain('data-gramm="false"');
  });

  it('provides DPR-quantized scale, Firefox zoom detection, legacy MediaQueryList, software-GPU throttle, and layout health check', () => {
    const fitLib = read('src/lib/desktopTableFit.ts');
    const fitHook = read('src/hooks/useDesktopTableFit.ts');
    const prefs = read('src/lib/desktopPreferences.ts');
    const tablePage = read('src/pages/TablePage.tsx');
    const tableCss = read('src/pages/TablePage.css');

    expect(fitLib).toContain('export function quantizeDesktopScale');
    expect(fitLib).toContain('export function subscribeMediaQuery');
    expect(fitLib).toContain('legacy.addListener');
    expect(fitLib).toContain('export function shouldEnableReducedDesktopEffects');
    expect(fitLib).toContain('swiftshader|llvmpipe|softpipe|microsoft basic render');
    expect(fitLib).toContain('export function inspectDesktopTableLayoutHealth');
    expect(fitLib).toContain('export function triggerDesktopDisplayRepair');

    expect(fitHook).toContain('subscribeMediaQuery');
    expect(fitHook).toContain('DESKTOP_DISPLAY_REPAIR_EVENT');
    expect(fitHook).toContain('devicePixelRatio: viewport.dpr');
    expect(prefs).toContain('export function recordDesktopLayoutAnomalyOnce');

    expect(tablePage).toContain('shouldEnableReducedDesktopEffects');
    expect(tablePage).toContain('table-page--reduced-effects');
    expect(tablePage).toContain('inspectDesktopTableLayoutHealth');
    expect(tablePage).toContain('recordDesktopLayoutAnomalyOnce');
    expect(tableCss).toContain('.table-page--reduced-effects .seat__info');
  });

  it('wires Alt+0 and Fix Display across MasterBus, keyboard, TableTabBar, TablePage, CardImage, and ProtectedCardLayout', () => {
    const bus = read('src/core/MasterBus.ts');
    const keyboard = read('src/hooks/useTableKeyboard.ts');
    const tabBar = read('src/components/table/TableTabBar.tsx');
    const sheet = read('src/components/table/DesktopShortcutSheet.tsx');
    const tablePage = read('src/pages/TablePage.tsx');
    const cardImage = read('src/components/table/CardImage.tsx');
    const deckWarmer = read('src/utils/deckWarmer.ts');
    const protectedLayout = read('src/hooks/useProtectedCardLayout.ts');

    expect(bus).toContain("'FIX_DISPLAY'");
    expect(keyboard).toContain('onFixDisplay');
    expect(keyboard).toContain("e.code === 'Digit0'");
    expect(tabBar).toContain("id: 'desktop-fix-display'");
    expect(tabBar).toContain("action: 'FIX_DISPLAY'");
    expect(sheet).toContain("keys: 'Alt+0'");
    expect(tablePage).toContain("case 'FIX_DISPLAY':");
    expect(tablePage).toContain('onFixDisplay:');
    expect(tablePage).toContain('Fix Display');

    expect(deckWarmer).toContain('forceRedraw = false');
    expect(cardImage).toContain('DESKTOP_DISPLAY_REPAIR_EVENT');
    expect(cardImage).toContain('subscribeMediaQuery');
    expect(cardImage).toContain('translate="no"');
    expect(protectedLayout).toContain('webkitfullscreenchange');
    expect(protectedLayout).toContain('DESKTOP_DISPLAY_REPAIR_EVENT');
    expect(protectedLayout).toContain('subscribeMediaQuery');
  });

  it('keeps progressive CSS fallbacks, forced-colors, overscroll, and deterministic non-:has() hooks intact', () => {
    const tableCss = read('src/pages/TablePage.css');
    const mtpCss = read('src/pages/MultiTablePage.css');
    const seatCss = read('src/components/table/SeatSlot.css');
    const actionCss = read('src/components/table/ActionPanel.css');
    const chatCss = read('src/components/table/TableChat.css');
    const seatTsx = read('src/components/table/SeatSlot.tsx');
    const preAction = read('src/components/table/PreActionBar.tsx');
    const pot = read('src/components/table/PotDisplay.tsx');

    expect(tableCss).toContain('height: 100vh;');
    expect(tableCss).toContain('height: 100dvh;');
    expect(tableCss).toContain('@supports not (height: 100dvh)');
    expect(tableCss).toContain('color-scheme: dark;');
    expect(tableCss).toContain('overscroll-behavior-x: none;');
    expect(tableCss).toContain('forced-color-adjust: none;');
    expect(tableCss).toContain('@media (forced-colors: active)');

    expect(mtpCss).toContain('color-scheme: dark;');
    expect(mtpCss).toContain('overscroll-behavior-x: none;');
    expect(mtpCss).toContain('.multi-table-page__audio-unlock-bar');

    expect(seatCss).toContain('.seat__wager-group--allin');
    expect(seatCss).toContain('-webkit-user-drag: none;');
    expect(actionCss).toContain('overscroll-behavior-x: none;');
    expect(chatCss).toContain('overscroll-behavior-x: none;');

    expect(seatTsx).toContain('seat__wager-group seat__wager-group--allin');
    expect(seatTsx).toContain('hoverInspectRef');
    expect(seatTsx).toContain("window.addEventListener('blur', dismiss)");
    expect(seatTsx).toContain("window.addEventListener('scroll', dismiss, true)");
    expect(seatTsx).toContain('translate="no"');
    expect(preAction).toContain('translate="no"');
    expect(pot).toContain('translate="no"');
  });

  it('hardens multi-table pop-out sync (3rd postMessage tier, ghost-monitor clamp, closed reclaim, audio unlock) and IME/modal guards', () => {
    const multiLib = read('src/lib/desktopMultiTable.ts');
    const mtp = read('src/pages/MultiTablePage.tsx');
    const audio = read('src/lib/audioContexts.ts');
    const chat = read('src/components/table/TableChat.tsx');
    const hh = read('src/components/table/HandHistoryPanel.tsx');
    const pwConfig = read('playwright.config.ts');

    expect(multiLib).toContain('TABLE_POPOUT_POSTMESSAGE_KIND');
    expect(multiLib).toContain('bounds.isExtended === false');
    expect(multiLib).toContain('export function sweepClosedPopoutWindows');
    expect(multiLib).toContain("window.addEventListener('message', onWindowMessage)");
    expect(multiLib).toContain('event.origin !== expectedOrigin');

    expect(audio).toContain('export function hasSuspendedAudioContext');
    expect(mtp).toContain('sweepClosedPopoutWindows');
    expect(mtp).toContain('hasSuspendedAudioContext');
    expect(mtp).toContain('multi-table-page__audio-unlock-bar');
    expect(mtp).toContain('Click To Enable Audio');
    expect(mtp).toContain('if (e.isComposing) return;');
    expect(mtp).toContain("window.addEventListener('blur', clearHoverFocus)");

    expect(chat).toContain('webkitfullscreenchange');
    expect(chat).toContain('subscribeMediaQuery');
    expect(hh).toContain('webkitfullscreenchange');
    expect(hh).toContain('subscribeMediaQuery');

    expect(pwConfig).toContain("name: 'firefox-desktop'");
    expect(pwConfig).toContain("devices['Desktop Firefox']");
  });

  it('enlarges desktop bet, pot, seat, action, pre-action, and tournament typography with stage compensation and user Text Size preference without touching mobile', () => {
    const tableCss = read('src/pages/TablePage.css');
    const seatCss = read('src/components/table/SeatSlot.css');
    const dockCss = read('src/components/tournament/TournamentHUD.css');
    const prefs = read('src/lib/desktopPreferences.ts');
    const tablePage = read('src/pages/TablePage.tsx');
    const tabBar = read('src/components/table/TableTabBar.tsx');
    const sheet = read('src/components/table/DesktopShortcutSheet.tsx');

    expect(prefs).toContain("export type DesktopFontScale = 'standard' | 'large' | 'xlarge'");
    expect(prefs).toContain('export function cycleDesktopFontScale');
    expect(tablePage).toContain('table-page--desktop-ui');
    expect(tablePage).toContain('data-desktop-stage-compact=');
    expect(tablePage).toContain('data-desktop-font-scale=');
    expect(tabBar).toContain("id: 'desktop-text-size'");
    expect(sheet).toContain('Desktop Text Size');

    expect(tableCss).toContain('--sp-desktop-text-mult');
    expect(tableCss).toContain("data-desktop-stage-compact='1'");
    expect(tableCss).toContain("data-desktop-font-scale='large'");
    expect(tableCss).toContain("data-desktop-font-scale='xlarge'");
    expect(tableCss).toContain('.table-page.table-page--desktop-ui .seat');
    expect(tableCss).toContain('--sp-card2-w: clamp(74px');
    expect(tableCss).not.toContain('--vh-card-h: max(38px');
    expect(tableCss).not.toContain('--vh-card-h: max(46px');
    expect(tableCss).toContain('.table-page.table-page--desktop-ui .table-scaler');
    expect(tableCss).toContain('--cp-chip-size: clamp(20px');
    expect(tableCss).toContain('--dealer-btn-size: clamp(38px');
    expect(tableCss).toContain('.table-page.table-page .cp--compact .cp-amount');
    expect(tableCss).toContain('.table-page .pot-display__amount');
    expect(tableCss).toContain('.table-page .pre-action-btn');
    expect(tableCss).toContain('max-width: min(780px, calc(100% - 140px))');
    expect(tableCss).toContain('pointer-events: none;');
    expect(seatCss).toContain('calc(1.14rem * var(--sp-dt-scale, 1))');
    expect(seatCss).toContain('calc(1.28rem * var(--sp-dt-scale, 1))');
    // Dan's 2026-12-15 compact tracker keeps one action-button height.
    // HUD owns the complete painted frame; desktop Text Size enlarges its
    // figures only within that fixed body, without reviving TablePage's old
    // wide/narrow dock overrides or changing the action/reserve geometry.
    const tableCssNoComments = tableCss.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(tableCssNoComments).not.toMatch(/\.tournament-dock\b/);
    expect(dockCss).toContain('width: min(calc(100% - 12px), 760px)');
    expect(dockCss).toContain(
      '--sp-tdock-expanded: calc(var(--sp-action-btn-h, 70px) + var(--sp-tdock-safe))'
    );
    expect(dockCss).toContain(
      'height: calc(var(--sp-tdock-now, 70px) - var(--sp-tdock-safe, 0px))'
    );
    expect(dockCss).toContain('.table-page--tournament.table-page--desktop-ui .tournament-dock');
    expect(dockCss).toContain('.table-page--tournament.table-page--desktop-stage .tournament-dock');
    expect(dockCss).toMatch(
      /--dock-number-size:\s*min\(\s*calc\(23px \* var\(--sp-desktop-user-text-mult, 1\)\),\s*calc\(\s*var\(--sp-action-btn-h, 70px\) - 2 \* var\(--dock-inset-y\) - var\(--dock-heading-h\) -\s*var\(--dock-footer-h\) - var\(--dock-label-size\) - 1px\s*\)\s*\)/
    );
    expect(dockCss).toMatch(
      /--dock-clock-size:\s*clamp\(\s*20px,\s*calc\(var\(--sp-action-btn-h, 70px\) \* 0\.36 \* var\(--sp-desktop-user-text-mult, 1\)\),\s*calc\(var\(--sp-action-btn-h, 70px\) \* 0\.52\)\s*\)/
    );
    expect(dockCss).toContain(".tournament-dock__value--clock[data-word-clock='true']");
    expect(dockCss).toContain(
      'font-size: min(var(--dock-clock-size), calc(var(--sp-action-btn-h, 70px) * 0.4))'
    );

    expect(read('src/components/table/ChipAnimation.module.css')).toContain(
      'clamp(42px, 3.4vw, 56px)'
    );
    expect(read('src/components/table/DealAnimation.css')).toContain('clamp(38px, 3.2vw, 54px)');
    expect(read('src/components/table/ThrowAnimation.css')).toContain('scale: clamp(1.18');
    expect(read('src/components/table/ChatBubble.css')).toContain('--chat-bubble-max-width, 240px');
    expect(read('src/components/table/HandReveal.css')).toContain('width: min(380px, 86vw)');
    expect(read('src/components/table/BombPotOverlay.css')).toContain('scale: clamp(1.18');
    expect(read('src/components/table/BBJCelebration.css')).toContain('width: min(460px, 86vw)');
    expect(read('src/components/table/TournamentAnnouncementOverlay.css')).toContain(
      'scale: clamp(1.15'
    );
    expect(read('src/components/table/TableReactions.css')).toContain(
      'clamp(2.8rem, 2.8vw, 3.8rem)'
    );
  });
});
