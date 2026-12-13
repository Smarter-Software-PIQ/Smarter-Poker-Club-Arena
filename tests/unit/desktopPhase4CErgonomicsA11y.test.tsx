/**
 * Unit tests for Desktop Phase 4C:
 *  - ActionPanel live Pot-% + BB preview & Min/Max clamp badge while typing + comma decimal direct key
 *  - useTableKeyboard safe pre-action hotkeys (F/C, Esc disarm, never callAny), Time Bank (T),
 *    Chips/BB toggle (Shift+B & smart B), opt-in Spacebar Check/Fold
 *  - Preferred Seat Auto-Rotation in rotateSeatsForHero (6/8/9-max)
 *  - Explicit desktop multi-table layout modes & WCAG safe Tab target detection
 *  - DesktopShortcutSheet WCAG 2.1 AA focus trap, focus restoration, roving tabpanel & controls
 *  - SeatSlot keyboard focus/blur parity for opponent nameplate quick-inspect
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, act, cleanup } from '@testing-library/react';
import { ActionPanel } from '../../src/components/table/ActionPanel';
import { DesktopShortcutSheet } from '../../src/components/table/DesktopShortcutSheet';
import { SeatSlot } from '../../src/components/table/SeatSlot';
import { useTableKeyboard, type UseTableKeyboardOptions } from '../../src/hooks/useTableKeyboard';
import {
  computeDesktopGridLayout,
  cycleDesktopMultiTableLayoutMode,
  isInteractiveTabFocusTarget,
} from '../../src/lib/desktopMultiTable';
import {
  _resetDesktopPreferencesStoreForTests,
  getDesktopPreferences,
  updateDesktopPreferences,
} from '../../src/lib/desktopPreferences';
import { rotateSeatsForHero, seatLayoutFor } from '../../src/lib/tableSeatGeometry';

function KeyboardHarness(props: UseTableKeyboardOptions) {
  useTableKeyboard(props);
  return (
    <div>
      <button type="button" data-testid="focus-btn">
        Dummy Button
      </button>
    </div>
  );
}

describe('PR 4C — ActionPanel live typing Pot-% / BB preview, clamp badge & comma decimal key', () => {
  afterEach(() => cleanup());

  it('shows live Pot-% + BB preview and Min/Max clamp badges while typing and accepts comma direct key', () => {
    const onAction = vi.fn();
    const { getByTestId, queryByTestId, getByRole } = render(
      <ActionPanel
        canFold={true}
        canCheck={false}
        canCall={true}
        canRaise={true}
        callAmount={100}
        minRaise={200}
        maxRaise={1000}
        pot={300}
        playerStack={1000}
        bigBlind={100}
        isMyTurn={true}
        isActive={true}
        onAction={onAction}
      />
    );

    // Open the raise sizing panel cleanly like a real player
    fireEvent.click(getByRole('button', { name: /Open (Bet|Raise) Panel/i }));

    // Comma key in raise mode opens direct typing editor normalized to '.'
    fireEvent.keyDown(document, { key: ',', code: 'Comma' });
    const input = document.querySelector<HTMLInputElement>('.raise-value__input');
    expect(input).not.toBeNull();
    expect(input!.value).toBe('.');

    // Typing a valid mid-range bet (400 into 300+100=400 pot -> 100% Pot · 4 BB)
    fireEvent.change(input!, { target: { value: '400' } });
    const preview = getByTestId('raise-typing-preview');
    expect(preview.textContent).toContain('100% Pot');
    expect(preview.textContent).toContain('4 BB');
    expect(queryByTestId('raise-clamp-badge')).toBeNull();

    // Below minimum shows Min clamp badge
    fireEvent.change(input!, { target: { value: '50' } });
    expect(getByTestId('raise-clamp-badge').textContent).toContain('Min 200');

    // Above maximum shows Max clamp badge
    fireEvent.change(input!, { target: { value: '2500' } });
    expect(getByTestId('raise-clamp-badge').textContent).toContain('Max 1,000');

    // EU comma decimal input normalizes cleanly and renders live Pot-% + BB preview
    fireEvent.change(input!, { target: { value: '250,5' } });
    expect(input!.value).toBe('250.5');
    expect(getByTestId('raise-typing-preview').textContent).toContain('63% Pot');
    expect(getByTestId('raise-typing-preview').textContent).toContain('2.5 BB');
  });
});

describe('PR 4C — useTableKeyboard pre-action hotkeys, Time Bank (T), Shift+B/B, Spacebar Check/Fold', () => {
  afterEach(() => cleanup());

  it('toggles safe pre-action Check/Fold (F) and Check/Call-current (C) off-turn, disarms on Esc, and never fires when inactive', () => {
    const onFold = vi.fn();
    const onCallCheck = vi.fn();
    const onPreActionFold = vi.fn();
    const onPreActionCallCheck = vi.fn();
    const onDisarmPreAction = vi.fn();

    const { rerender } = render(
      <KeyboardHarness
        isActive={true}
        isHeroTurn={false}
        canPreAct={true}
        isSpectator={false}
        isModalOpen={false}
        isSizingOpen={false}
        onFold={onFold}
        onCallCheck={onCallCheck}
        onPreActionFold={onPreActionFold}
        onPreActionCallCheck={onPreActionCallCheck}
        onDisarmPreAction={onDisarmPreAction}
      />
    );

    fireEvent.keyDown(window, { key: 'f' });
    fireEvent.keyDown(window, { key: 'c' });
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(onPreActionFold).toHaveBeenCalledTimes(1);
    expect(onPreActionCallCheck).toHaveBeenCalledTimes(1);
    expect(onDisarmPreAction).toHaveBeenCalledTimes(1);
    expect(onFold).not.toHaveBeenCalled();
    expect(onCallCheck).not.toHaveBeenCalled();

    // Inactive table ignores all pre-action keys
    rerender(
      <KeyboardHarness
        isActive={false}
        isHeroTurn={false}
        canPreAct={true}
        isSpectator={false}
        isModalOpen={false}
        isSizingOpen={false}
        onPreActionFold={onPreActionFold}
        onPreActionCallCheck={onPreActionCallCheck}
      />
    );
    fireEvent.keyDown(window, { key: 'f' });
    fireEvent.keyDown(window, { key: 'c' });
    expect(onPreActionFold).toHaveBeenCalledTimes(1);
    expect(onPreActionCallCheck).toHaveBeenCalledTimes(1);
  });

  it('wires T (Time Bank), Shift+B / smart B (Rabbit Hunt wins when active), and opt-in Spacebar Check/Fold safely', () => {
    const onActivateTimeBank = vi.fn();
    const onToggleDisplayBB = vi.fn();
    const onSpacebarCheckFold = vi.fn();
    let rabbitActive = true;
    const onRabbitHunt = vi.fn(() => rabbitActive);

    const { getByTestId, rerender } = render(
      <KeyboardHarness
        isActive={true}
        isHeroTurn={true}
        isSpectator={false}
        isModalOpen={false}
        isSizingOpen={false}
        onActivateTimeBank={onActivateTimeBank}
        onToggleDisplayBB={onToggleDisplayBB}
        onRabbitHunt={onRabbitHunt}
        spacebarCheckFold={false}
        onSpacebarCheckFold={onSpacebarCheckFold}
      />
    );

    // T activates Time Bank on hero turn
    fireEvent.keyDown(window, { key: 't' });
    expect(onActivateTimeBank).toHaveBeenCalledTimes(1);

    // Shift+B always toggles BB/Chips
    fireEvent.keyDown(window, { key: 'B', shiftKey: true });
    expect(onToggleDisplayBB).toHaveBeenCalledTimes(1);

    // Bare B fires Rabbit Hunt when active (does NOT double-toggle BB)
    fireEvent.keyDown(window, { key: 'b' });
    expect(onRabbitHunt).toHaveBeenCalledTimes(1);
    expect(onToggleDisplayBB).toHaveBeenCalledTimes(1);

    // Bare B falls back to BB toggle when no Rabbit Hunt offer is active
    rabbitActive = false;
    fireEvent.keyDown(window, { key: 'b' });
    expect(onToggleDisplayBB).toHaveBeenCalledTimes(2);

    // Spacebar is OFF by default
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    expect(onSpacebarCheckFold).not.toHaveBeenCalled();

    // Enable opt-in Spacebar Check/Fold
    rerender(
      <KeyboardHarness
        isActive={true}
        isHeroTurn={true}
        isSpectator={false}
        isModalOpen={false}
        isSizingOpen={false}
        onActivateTimeBank={onActivateTimeBank}
        onToggleDisplayBB={onToggleDisplayBB}
        onRabbitHunt={onRabbitHunt}
        spacebarCheckFold={true}
        onSpacebarCheckFold={onSpacebarCheckFold}
      />
    );

    // Spacebar fires from document body
    fireEvent.keyDown(document.body, { key: ' ', code: 'Space' });
    expect(onSpacebarCheckFold).toHaveBeenCalledTimes(1);

    // Spacebar does NOT hijack native WCAG Space activation on a focused button
    const btn = getByTestId('focus-btn');
    btn.focus();
    fireEvent.keyDown(btn, { key: ' ', code: 'Space' });
    expect(onSpacebarCheckFold).toHaveBeenCalledTimes(1);
  });
});

describe('PR 4C — Preferred Seat Auto-Rotation & explicit desktop multi-table layout modes', () => {
  it('rotates hero cleanly to the chosen desktop preferred seat while preserving clockwise ring order', () => {
    for (const ringSize of [6, 8, 9] as const) {
      const ring = seatLayoutFor(ringSize);
      const rotated = rotateSeatsForHero(ring, 3, 2);
      expect(rotated[2].visualIndex).toBe(2); // physical seat 3 -> visual slot 2
      expect(rotated[3].visualIndex).toBe(3); // clockwise neighbor stays adjacent
      expect(new Set(rotated.map((r) => r.visualIndex)).size).toBe(ringSize);

      // Spectator (heroSeat = 0) stays in natural unrotated order even with preferredVisualIndex
      const spectator = rotateSeatsForHero(ring, 0, 2);
      expect(spectator.map((r) => r.visualIndex)).toEqual(ring.map((_, i) => i));
    }
  });

  it('supports explicit Auto / Single / 1x2 / 1x3 / 2x2 grid layouts and WCAG safe Tab detection', () => {
    expect(
      computeDesktopGridLayout({
        viewportWidth: 1920,
        viewportHeight: 1080,
        tableCount: 3,
        preferredMode: 'single',
      }).interactive
    ).toBe(false);
    expect(
      computeDesktopGridLayout({
        viewportWidth: 1920,
        viewportHeight: 1080,
        tableCount: 4,
        preferredMode: '1x2',
      }).columns
    ).toBe(2);
    expect(
      computeDesktopGridLayout({
        viewportWidth: 1920,
        viewportHeight: 1080,
        tableCount: 3,
        preferredMode: '2x2',
      }).rows
    ).toBe(2);
    expect(cycleDesktopMultiTableLayoutMode('1x2', 3, 1920)).toBe('1x3');
    expect(cycleDesktopMultiTableLayoutMode('1x2', 3, 1280)).toBe('2x2');

    // WCAG safe Tab focus target check
    const btn = document.createElement('button');
    expect(isInteractiveTabFocusTarget(btn)).toBe(true);
    expect(isInteractiveTabFocusTarget(document.body)).toBe(false);
  });
});

describe('PR 4C — DesktopShortcutSheet WCAG 2.1 AA focus trap, roving tabpanel & controls', () => {
  beforeEach(() => {
    localStorage.clear();
    _resetDesktopPreferencesStoreForTests();
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    _resetDesktopPreferencesStoreForTests();
  });

  it('traps Tab focus inside dialog, restores opener focus on close, switches tabs via ArrowRight, and persists controls', () => {
    const opener = document.createElement('button');
    opener.textContent = 'Open Sheet';
    document.body.appendChild(opener);
    opener.focus();

    const onClose = vi.fn();
    const { getByRole, getByLabelText, rerender } = render(
      <DesktopShortcutSheet isOpen={true} onClose={onClose} userId="user-p4c" />
    );

    const shortcutsTab = getByRole('tab', { name: 'Shortcuts' });
    const controlsTab = getByRole('tab', { name: 'Controls And Presets' });
    expect(shortcutsTab.getAttribute('aria-controls')).toBe('desktop-sheet-panel-shortcuts');

    // ArrowRight moves to Controls tabpanel
    shortcutsTab.focus();
    fireEvent.keyDown(shortcutsTab, { key: 'ArrowRight' });
    expect(controlsTab.getAttribute('aria-selected')).toBe('true');
    expect(getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(
      'desktop-sheet-tab-controls'
    );

    // Toggle opt-in Spacebar Check/Fold and Mouse Side Buttons
    fireEvent.click(getByRole('switch', { name: /Spacebar Check Or Fold/i }));
    fireEvent.click(getByRole('switch', { name: /Mouse Side Buttons Switch Tables/i }));
    fireEvent.change(getByLabelText('Preferred Seat For 9-Max'), { target: { value: '4' } });

    const saved = getDesktopPreferences('user-p4c');
    expect(saved.spacebarCheckFold).toBe(true);
    expect(saved.mouseSideButtonSwitch).toBe(true);
    expect(saved.preferredSeats[9]).toBe(4);

    // Focus trap wraps Tab from last focusable back to first focusable inside dialog
    const resetBtn = getByRole('button', { name: 'Reset Desktop Layout' });
    resetBtn.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).not.toBe(resetBtn);
    expect(getByRole('dialog').contains(document.activeElement)).toBe(true);

    // Closing dialog restores focus to opener button
    act(() => {
      rerender(<DesktopShortcutSheet isOpen={false} onClose={onClose} userId="user-p4c" />);
    });
    expect(document.activeElement).toBe(opener);
    opener.remove();

    // Update helper keeps partial preferredSeats merge intact
    updateDesktopPreferences({ preferredSeats: { 6: 2, 8: 0, 9: 4 } }, 'user-p4c');
    expect(getDesktopPreferences('user-p4c').preferredSeats[6]).toBe(2);
    expect(getDesktopPreferences('user-p4c').preferredSeats[9]).toBe(4);
  });
});

describe('PR 4C — SeatSlot keyboard focus/blur quick-inspect parity', () => {
  afterEach(() => cleanup());

  it('reveals and dismisses .seat__hover-inspect on opponent seat keyboard focus and blur without altering resting DOM', () => {
    const { container } = render(
      <SeatSlot
        seatNumber={3}
        player={{
          id: 'villain-a11y',
          name: 'KeyboardInspectVillain',
          avatar: '',
          stack: 9000,
          bet: 0,
          status: 'active',
          isHero: false,
          showCards: false,
        }}
        position="HJ"
        isActive={false}
        bigBlind={300}
        onAvatarClick={vi.fn()}
      />
    );

    const avatarBtn = container.querySelector('.seat__avatar[role="button"]') as HTMLElement;
    expect(avatarBtn.getAttribute('tabindex')).toBe('0');
    expect(container.querySelector('.seat__hover-inspect')).toBeNull();

    fireEvent.focus(avatarBtn);
    expect(container.querySelector('.seat__hover-inspect')?.textContent).toContain(
      'KeyboardInspectVillain'
    );

    fireEvent.blur(avatarBtn);
    expect(container.querySelector('.seat__hover-inspect')).toBeNull();
  });
});
