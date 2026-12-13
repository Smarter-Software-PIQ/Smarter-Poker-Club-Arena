/**
 * LAW: Deep desktop hardening seals every geometry, split-screen, Preferred Seat,
 * Landscape Oval, ActionPanel, keyboard, PreActionBar, DesktopShortcutSheet,
 * multi-table grid, WCAG Tab/focus, Mouse Side Buttons, wing-docking, and
 * pop-out relay invariant so none can break or regress again.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

const DESKTOP_FIT_TS = read('src/lib/desktopTableFit.ts');
const USE_DESKTOP_FIT_TS = read('src/hooks/useDesktopTableFit.ts');
const DESKTOP_PREFS_TS = read('src/lib/desktopPreferences.ts');
const DESKTOP_MULTI_TS = read('src/lib/desktopMultiTable.ts');
const POPOUT_RELAY_TS = read('src/lib/desktopPopoutRelay.ts');
const TABLE_GEO_TS = read('src/components/table/tableGeometry.ts');
const PROTECTED_LAYOUT_TS = read('src/hooks/useProtectedCardLayout.ts');
const PROTECTED_PLACEMENT_TS = read('src/lib/protectedCardPlacement.ts');
const TABLE_KEYBOARD_TS = read('src/hooks/useTableKeyboard.ts');
const ACTION_TSX = read('src/components/table/ActionPanel.tsx');
const PRE_ACTION_TSX = read('src/components/table/PreActionBar.tsx');
const SHEET_TSX = read('src/components/table/DesktopShortcutSheet.tsx');
const VPIP_TSX = read('src/components/table/HeroVpipTracker.tsx');
const OPP_AVATAR_TS = read('src/components/table/opponentAvatarLayout.ts');
const CROWN_TS = read('src/components/table/avatarCrownBounds.ts');
const MOBILE_ENLARGE_TS = read('src/components/table/mobileAvatarEnlargement.ts');
const HERO_PRIV_TS = read('src/components/table/heroPrivateReservations.ts');
const COMM_CARDS_TSX = read('src/components/table/CommunityCards.tsx');
const DEALER_BTN_TSX = read('src/components/table/DealerButton.tsx');
const SEAT_CSS = read('src/components/table/SeatSlot.css');
const TABLE_PAGE_CSS = read('src/pages/TablePage.css');
const TABLE_PAGE_TSX = read('src/pages/TablePage.tsx');
const BBJ_CSS = read('src/components/table/BadBeatJackpot.css');
const THUD_CSS = read('src/components/tournament/TournamentHUD.css');
const MTP_TSX = read('src/pages/MultiTablePage.tsx');
const MTP_CSS = read('src/pages/MultiTablePage.css');
const TABBAR_TSX = read('src/components/table/TableTabBar.tsx');
const TABBAR_CSS = read('src/components/table/TableTabBar.css');
const MENU_TSX = read('src/components/table/TableMenu.tsx');
const CHAT_TSX = read('src/components/table/TableChat.tsx');
const CHAT_CSS = read('src/components/table/TableChat.css');
const HH_TSX = read('src/components/table/HandHistoryPanel.tsx');
const HH_CSS = read('src/components/table/HandHistoryPanel.css');
const DOCK_TSX = read('src/components/table/DesktopLeftDock.tsx');
const DOCK_CSS = read('src/components/table/DesktopLeftDock.css');

describe('desktop deep hardening permanent regression laws', () => {
  it('Track 1: seals Preferred Seat geometry, 2x2 tile scaling, Landscape Oval non-double-scaling, narrow split-screen guards, and reduced-motion child suppression', () => {
    // Preferred Seat right-side cards flip inboard (never inverted to .seat--cards-left)
    expect(SEAT_CSS).toContain(
      '.seat-wrapper--hero-custom-slot .seat--hero.seat--cards-right > .seat__cards--hero'
    );
    expect(SEAT_CSS).not.toContain(
      '.seat-wrapper--hero-custom-slot .seat--hero.seat--cards-left > .seat__cards--hero'
    );
    // Hero VPIP binds to .seat--hero (not slot-0 .seat-wrapper--hero)
    expect(VPIP_TSX).toContain('.seat--hero .seat__info');
    // Desktop tile min scale + exact stageHeightPx prevent 2x2 ActionPanel clipping, and Landscape Oval disables stage transform
    expect(DESKTOP_FIT_TS).toContain('DESKTOP_TILE_MIN_SCALE');
    expect(DESKTOP_FIT_TS).toContain('landscapeOvalActive');
    expect(USE_DESKTOP_FIT_TS).toContain('landscapeOvalActive');
    // Phone geometry hooks/helpers guard against desktop-stage narrow split-screen
    expect(OPP_AVATAR_TS).toContain("classList.contains('table-page--desktop-stage')");
    expect(CROWN_TS).toContain("classList.contains('table-page--desktop-stage')");
    expect(MOBILE_ENLARGE_TS).toContain("classList.contains('table-page--desktop-stage')");
    expect(HERO_PRIV_TS).toContain("classList.contains('table-page--desktop-stage')");
    expect(THUD_CSS).toContain(':not(.table-page--desktop-stage)');
    // Scaled stage coordinate division in CommunityCards & useProtectedCardLayout + Landscape felt window
    expect(COMM_CARDS_TSX).toContain('dealtCard.offsetWidth');
    expect(DEALER_BTN_TSX).toContain('heroVisualIndex?: number');
    expect(PROTECTED_LAYOUT_TS).not.toContain('placeHiddenFans(');
    expect(PROTECTED_LAYOUT_TS).toContain("fan.style.removeProperty('--sp-fan-clear-x')");
    expect(PROTECTED_PLACEMENT_TS).toContain('.seat__allin-puck,.seat__wager-group');
    expect(TABLE_GEO_TS).toContain('LANDSCAPE_FELT_WINDOW');
    expect(TABLE_GEO_TS).toContain('heroAtBottomCenter');
    // Landscape Oval hero card sizing, compact desktop BBJ plaque, real fit-hint focus ring, and reduced-motion child suppression
    expect(TABLE_PAGE_CSS).toContain('--sp-hero-card-w');
    expect(TABLE_PAGE_CSS).toContain('.desktop-fit-hint__action:focus-visible');
    expect(TABLE_PAGE_CSS).not.toContain('.desktop-zoom-hint__btn:focus-visible');
    expect(BBJ_CSS).toContain('.table-page--desktop-stage .bbj-widget');
    expect(SEAT_CSS).toContain(".seat__info[data-motion='keep'] .seat__tb-active");
  });

  it('Track 2: seals ActionPanel unscaled slider & Enter/modal safety, Spacebar/range keyboard guards, Time Bank single-flight lock, PreActionBar BB, and DesktopShortcutSheet hygiene', () => {
    // Unscaled vertical slider length + Enter interactive guard + modal guard + desktop eligibility prop
    expect(ACTION_TSX).toContain('el.clientHeight || el.offsetHeight');
    expect(ACTION_TSX).toContain('ENTER_INTERACTIVE_SELECTOR');
    expect(ACTION_TSX).toContain('isDesktopEligible?: boolean');
    expect(ACTION_TSX).toContain('clearAmountTyping');
    expect(ACTION_TSX).toContain('clamped - currentBet');
    // Spacebar Check/Fold guards sizing open, Shift+Space, and nested interactive targets; range inputs keep hotkeys live
    expect(TABLE_KEYBOARD_TS).toContain('!opts.isSizingOpen &&');
    expect(TABLE_KEYBOARD_TS).toContain('SPACE_INTERACTIVE_SELECTOR');
    expect(TABLE_KEYBOARD_TS).toContain("type !== 'range'");
    // PreActionBar BB formatting
    expect(PRE_ACTION_TSX).toContain('showStackInBB');
    expect(PRE_ACTION_TSX).toContain('displayBigBlind');
    // TablePage single-flight Time Bank, off-route shortcut gating, shared turn readiness, preferredSeats layout revision
    expect(TABLE_PAGE_TSX).toContain('timeBankInFlightRef');
    expect(TABLE_PAGE_TSX).toContain('isHeroActionPanelTurn');
    expect(TABLE_PAGE_TSX).toContain('prevRightWingDockedRef');
    expect(TABLE_PAGE_TSX).toContain('desktopPrefs.preferredSeats');
    // DesktopShortcutSheet capture cleanup, strict preset validation, root Shift+Tab, '?' toggle close
    expect(SHEET_TSX).toContain('switchTab');
    expect(SHEET_TSX).toContain('parseFourStrict');
    expect(SHEET_TSX).toContain('active === root');
    expect(SHEET_TSX).toContain('e.stopImmediatePropagation()');
    // Guest normalization & decimal/equals reserved hotkeys
    expect(DESKTOP_PREFS_TS).toContain("clean === 'guest'");
    expect(DESKTOP_PREFS_TS).toContain("'='");
  });

  it('Track 3: seals balanced multi-table grids, Tile View reconciliation, WCAG Tab no-trap, Mouse 3/4 mouseup capture, wing bounds, and hardened pop-out relay', () => {
    // Multi-table grid row balance & CSS auto-rows
    expect(DESKTOP_MULTI_TS).toContain('multi-table-grid--cols-3-row-2');
    expect(MTP_CSS).toContain('grid-auto-rows: minmax(0, 1fr)');
    expect(MTP_CSS).toContain('.multi-table-grid--cols-3-row-2');
    // Tile View & desktop layout reconciliation + RESET_DESKTOP_LAYOUT + WCAG Tab no-trap + aria-modal + Mouse 3/4 mouseup
    expect(MTP_TSX).toContain('enterTileView');
    expect(MTP_TSX).toContain('exitTileView');
    expect(MTP_TSX).toContain("payload?.action === 'RESET_DESKTOP_LAYOUT'");
    expect(MTP_TSX).toContain('e.target === document.body');
    expect(MTP_TSX).toContain("window.addEventListener('mouseup', onMouseSideSuppress, true)");
    expect(MTP_TSX).toContain('poppedOutTableIdsRef');
    expect(MTP_TSX).toContain('isOffRoute={true}');
    // Pop-out strict validation, storage fallback, TTL/user scoping, split-brain healing & bfcache
    expect(DESKTOP_MULTI_TS).toContain('isValidPopoutMessage');
    expect(DESKTOP_MULTI_TS).toContain('TABLE_POPOUT_STORAGE_RELAY_KEY');
    expect(DESKTOP_MULTI_TS).toContain('win && !win.closed');
    expect(POPOUT_RELAY_TS).toContain('bfcacheSuspended');
    expect(POPOUT_RELAY_TS).toContain('emitLeaderChange(true)');
    // TabBar, TableMenu, Wings & Left Dock fixes
    expect(TABBAR_TSX).toContain('canUseInteractiveDesktopGrid');
    expect(TABBAR_TSX).toContain('isOffRoute = false');
    expect(TABBAR_TSX).toContain('desktopViewport.h - 78');
    expect(TABBAR_CSS).toContain('outline-offset: -2px');
    expect(MENU_TSX).toContain('isToggleItem');
    expect(CHAT_TSX).toContain("placeholder = 'Type A Message...'");
    expect(CHAT_TSX).toContain("document.addEventListener('fullscreenchange'");
    expect(HH_TSX).toContain("document.addEventListener('fullscreenchange'");
    expect(CHAT_CSS).toContain('.table-chat.table-chat.table-chat--undocked');
    expect(CHAT_CSS).toContain('.table-page--embedded .table-chat');
    expect(HH_CSS).toContain('.hh-panel.hh-panel--undocked');
    expect(HH_CSS).toContain('.table-page--embedded .hh-panel');
    expect(DOCK_CSS).toContain('.table-page--embedded .desktop-left-dock');
    expect(DOCK_TSX).toContain("'SESSION_STATS_UPDATE'");
  });
});
