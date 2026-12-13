import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, renderHook } from '@testing-library/react';
import ActionPanel, { normalizeWheelDeltaPx } from '../../src/components/table/ActionPanel';
import DesktopShortcutSheet from '../../src/components/table/DesktopShortcutSheet';
import { TableChat } from '../../src/components/table/TableChat';
import { useTableKeyboard } from '../../src/hooks/useTableKeyboard';
import {
  _resetDesktopPreferencesStoreForTests,
  buildBucketedViewportTelemetry,
  DEFAULT_DESKTOP_HOTKEYS,
  DEFAULT_DESKTOP_PREFERENCES,
  getDesktopPreferences,
  recordDesktopViewportTelemetryOnce,
  resetAllDesktopPreferences,
  sanitizeCustomPresets,
  sanitizeHotkeys,
  updateDesktopPreferences,
} from '../../src/lib/desktopPreferences';
import {
  _resetDesktopTableFitStoreForTests,
  computeDesktopTableFit,
  dismissDesktopZoomHint,
  evaluateDesktopZoomHint,
  getDesktopTableSizeMode,
  isDesktopZoomHintDismissed,
  isDocumentFullscreen,
  setDesktopTableSizeMode,
} from '../../src/lib/desktopTableFit';
import {
  POPOUT_GEOMETRY_STORAGE_KEY,
  readStoredPopoutGeometry,
  saveStoredPopoutGeometry,
} from '../../src/lib/desktopMultiTable';

describe('PR 3A — desktop preferences, hotkeys, wheel normalization, bet typing & docked chat', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    _resetDesktopPreferencesStoreForTests();
    _resetDesktopTableFitStoreForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('scopes preferences per account, discards corrupted storage safely, and resets all desktop state', () => {
    window.localStorage.setItem('sp_desktop_prefs_v1:user-a', '{bad-json');
    expect(getDesktopPreferences('user-a')).toEqual(DEFAULT_DESKTOP_PREFERENCES);

    updateDesktopPreferences(
      {
        hotkeys: { fold: 'z', call: 'x', raise: 'v', allIn: 'n', cheatSheet: '/' },
        customPreflopPresets: [2.2, 2.5, 3, 3.5],
        customPostflopPresets: [33, 50, 75, 100],
        showPotOddsAndSpr: true,
        landscapeMode: true,
      },
      'user-a'
    );

    expect(getDesktopPreferences('user-a').hotkeys.fold).toBe('z');
    expect(getDesktopPreferences('user-a').customPreflopPresets).toEqual([2.2, 2.5, 3, 3.5]);
    expect(getDesktopPreferences('user-a').customPostflopPresets).toEqual([33, 50, 75, 100]);
    // Account B stays completely isolated on shared desktop browsers.
    expect(getDesktopPreferences('user-b')).toEqual(DEFAULT_DESKTOP_PREFERENCES);

    // Colliding or reserved hotkey values safely fall back to defaults.
    expect(
      sanitizeHotkeys({ fold: 'x', call: 'x', raise: 'r', allIn: 'a', cheatSheet: '?' })
    ).toEqual(DEFAULT_DESKTOP_HOTKEYS);
    expect(sanitizeCustomPresets([0.5, 2, 3, 4], 'preflop')).toBeNull();
    // Legacy 3-slot fractional postflop presets migrate cleanly to 4-slot actionController percentages.
    expect(sanitizeCustomPresets([0.33, 0.5, 0.75], 'postflop')).toEqual([33, 50, 75, 100]);
    expect(sanitizeCustomPresets([2.2, 2.5, 3], 'preflop')).toEqual([2.2, 2.5, 3, 3.5]);

    // 1-click Reset Desktop Layout clears size preset, zoom hint dismissal, popout coords & prefs.
    setDesktopTableSizeMode('large');
    dismissDesktopZoomHint();
    saveStoredPopoutGeometry('table-1', { left: 120, top: 80, width: 620, height: 900 });
    expect(readStoredPopoutGeometry('table-1')).toEqual({
      left: 120,
      top: 80,
      width: 620,
      height: 900,
    });

    resetAllDesktopPreferences('user-a');
    expect(getDesktopTableSizeMode()).toBe('auto');
    expect(isDesktopZoomHintDismissed()).toBe(false);
    expect(window.localStorage.getItem(POPOUT_GEOMETRY_STORAGE_KEY)).toBeNull();
    expect(getDesktopPreferences('user-a')).toEqual(DEFAULT_DESKTOP_PREFERENCES);
  });

  it('distinguishes browser zoom from Windows OS DPI display scale and detects F11 fullscreen', () => {
    const crushed = computeDesktopTableFit({
      viewportWidth: 1280,
      viewportHeight: 570,
      slotWidth: 1280,
      slotHeight: 521,
      mode: 'auto',
    });

    // Chrome zoomed to 150%: outerWidth (~1920) / innerWidth (1280) = 1.5
    const chromeZoom = evaluateDesktopZoomHint({
      fit: crushed,
      dismissed: false,
      devicePixelRatio: 1.5,
      outerWidth: 1920,
      innerWidth: 1280,
      visualViewportScale: 1,
      isFullscreen: false,
    });
    expect(chromeZoom.showHint).toBe(true);
    expect(chromeZoom.reason).toBe('browser_zoom');

    // Windows 150% OS DPI scale (100% Chrome zoom): outerWidth ≈ innerWidth
    const osScale = evaluateDesktopZoomHint({
      fit: crushed,
      dismissed: false,
      devicePixelRatio: 1.5,
      outerWidth: 1280,
      innerWidth: 1280,
      visualViewportScale: 1,
      isFullscreen: false,
    });
    expect(osScale.showHint).toBe(true);
    expect(osScale.reason).toBe('os_display_scale');

    // F11 display-mode: fullscreen detection
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((q: string) => ({
      matches: q === '(display-mode: fullscreen)',
      media: q,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    expect(isDocumentFullscreen()).toBe(true);
    window.matchMedia = origMatchMedia;
  });

  it('normalizes Firefox DOM_DELTA_LINE and trackpad micro-deltas without bursting steps', () => {
    expect(normalizeWheelDeltaPx(-3, 0, 1, false)).toBe(-48);
    expect(normalizeWheelDeltaPx(0, -100, 0, true)).toBe(-100);
    expect(normalizeWheelDeltaPx(0, -100, 0, false)).toBe(0);

    const onAction = vi.fn();
    const { container, getByRole } = render(
      <ActionPanel
        canFold
        canCheck={false}
        canCall
        canRaise
        canAllIn
        callAmount={20}
        currentBet={20}
        minRaise={40}
        maxRaise={500}
        allInTo={500}
        pot={100}
        bigBlind={10}
        smallBlind={5}
        heroStack={480}
        showPotOdds
        hotkeyLabels={{ fold: 'z', call: 'x', raise: 'v', allIn: 'n' }}
        onAction={onAction}
        isMyTurn
      />
    );

    // Custom hotkey labels (exposed via aria-keyshortcuts/title without cluttering
    // button faces with boxed letters) + Pot Odds % + SPR readout
    const foldBtn = container.querySelector('.action-btn--fold');
    expect(foldBtn?.getAttribute('aria-keyshortcuts')).toBe('Z');
    expect(foldBtn?.querySelector('.action-btn__shortcut')).toBeNull();
    expect(container.querySelector('.action-btn--call .action-btn__odds')?.textContent).toContain(
      '17%'
    );
    expect(container.querySelector('.action-btn--call .action-btn__odds')?.textContent).toContain(
      'SPR 4.8'
    );

    fireEvent.click(getByRole('button', { name: /Open Raise Panel/i }));
    const raiseLayout = container.querySelector('.raise-layout') as HTMLElement;
    expect(raiseLayout).not.toBeNull();

    // Small 8px trackpad jitter below 24px threshold does not jump the amount
    fireEvent.wheel(raiseLayout, { deltaY: -8, deltaMode: 0 });
    expect(container.querySelector('.raise-value__amount')?.textContent).toBe('40');

    // Firefox DOM_DELTA_LINE (-3 lines = -48px) steps cleanly by 1 slider step (1)
    fireEvent.wheel(raiseLayout, { deltaY: -3, deltaMode: 1 });
    expect(container.querySelector('.raise-value__amount')?.textContent).toBe('41');

    // Direct keyboard bet typing: typing '7' while raise overlay is open enters exact draft editor
    fireEvent.keyDown(document, { key: '7', code: 'Digit7' });
    const draftInput = container.querySelector('.raise-value__input') as HTMLInputElement;
    expect(draftInput).not.toBeNull();
    expect(draftInput.value).toBe('7');
    fireEvent.change(draftInput, { target: { value: '125' } });
    fireEvent.keyDown(draftInput, { key: 'Enter' });
    expect(container.querySelector('.raise-value__amount')?.textContent).toBe('125');

    // Pressing Enter while not typing confirms standard non-all-in raise
    fireEvent.keyDown(document, { key: 'Enter' });
    expect(onAction).toHaveBeenCalledWith('raise', 125);
  });

  it('supports custom hotkeys, ? cheat sheet toggle, and 250ms focus guard in useTableKeyboard', () => {
    const onFold = vi.fn();
    const onToggleCheatSheet = vi.fn();
    let guarded = true;

    renderHook(() =>
      useTableKeyboard({
        isActive: true,
        isHeroTurn: true,
        isSpectator: false,
        isModalOpen: false,
        isSizingOpen: false,
        hotkeys: { fold: 'z', call: 'x', raise: 'v', allIn: 'n', cheatSheet: '?' },
        onFold,
        onToggleCheatSheet,
        shouldBlockAction: () => guarded,
      })
    );

    // '?' opens shortcut cheat sheet (even though '?' requires Shift on US keyboards)
    fireEvent.keyDown(window, { key: '?', shiftKey: true });
    expect(onToggleCheatSheet).toHaveBeenCalledTimes(1);

    // Action key absorbed while focus guard is active
    fireEvent.keyDown(window, { key: 'z' });
    expect(onFold).not.toHaveBeenCalled();

    // Once focus guard lapses, custom fold hotkey fires cleanly
    guarded = false;
    fireEvent.keyDown(window, { key: 'z' });
    expect(onFold).toHaveBeenCalledTimes(1);
  });

  it('keeps docked widescreen TableChat non-modal and blurs chat input on Escape without closing dock', () => {
    const origW = window.innerWidth;
    const origH = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });

    const onToggleCollapse = vi.fn();
    const { container } = render(
      <TableChat
        messages={[]}
        onSendMessage={vi.fn()}
        myPlayerId="hero"
        tableId="t1"
        isCollapsed={false}
        onToggleCollapse={onToggleCollapse}
      />
    );

    const dialog = container.querySelector('.table-chat') as HTMLElement;
    expect(dialog.getAttribute('aria-modal')).toBeNull();

    // Clicking outside docked chat on widescreen does not dismiss the wing
    fireEvent.mouseDown(document.body);
    expect(onToggleCollapse).not.toHaveBeenCalled();

    // Pressing Escape inside chat input blurs back to the live table without closing chat
    const input = container.querySelector('.table-chat__input') as HTMLInputElement;
    input.focus();
    const blurSpy = vi.spyOn(input, 'blur');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(blurSpy).toHaveBeenCalled();
    expect(onToggleCollapse).not.toHaveBeenCalled();

    Object.defineProperty(window, 'innerWidth', { value: origW, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: origH, configurable: true });
  });

  it('renders DesktopShortcutSheet tabs, remaps hotkeys, and emits anonymous bucketed telemetry once', () => {
    const onClose = vi.fn();
    const { getByRole, getByText } = render(
      <DesktopShortcutSheet isOpen onClose={onClose} userId="user-a" />
    );
    expect(getByText('Desktop Shortcuts And Controls')).toBeTruthy();

    fireEvent.click(getByRole('tab', { name: 'Controls And Presets' }));
    const potSwitch = getByRole('switch', { name: /Inline Pot Odds And SPR/i });
    fireEvent.click(potSwitch);
    expect(getDesktopPreferences('user-a').showPotOddsAndSpr).toBe(true);

    const fit = computeDesktopTableFit({
      viewportWidth: 1280,
      viewportHeight: 570,
      slotWidth: 1280,
      slotHeight: 521,
      mode: 'auto',
    });
    const first = recordDesktopViewportTelemetryOnce({
      viewportWidth: 1280,
      viewportHeight: 570,
      dpr: 1.5,
      fit,
      hintReason: 'os_display_scale',
    });
    expect(first).toEqual(
      buildBucketedViewportTelemetry({
        viewportWidth: 1280,
        viewportHeight: 570,
        dpr: 1.5,
        fit,
        hintReason: 'os_display_scale',
      })
    );
    // Strict one-shot per session guard
    expect(
      recordDesktopViewportTelemetryOnce({
        viewportWidth: 1280,
        viewportHeight: 570,
        dpr: 1.5,
        fit,
        hintReason: 'os_display_scale',
      })
    ).toBeNull();
  });
});
