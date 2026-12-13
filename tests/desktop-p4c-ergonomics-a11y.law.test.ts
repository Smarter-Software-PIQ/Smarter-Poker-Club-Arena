/**
 * LAW: Desktop Phase 4C delivers pro ergonomics, Preferred Seat Auto-Rotation,
 * explicit multi-table layout modes with advisory priority badges (never auto-
 * switching), WCAG 2.1 AA focus traps / live announcers / focus-visible rings,
 * and keeps zero :hover selectors and zero entry-chunk bleed.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

const ACTION_TSX = read('src/components/table/ActionPanel.tsx');
const ACTION_CSS = read('src/components/table/ActionPanel.css');
const KEYBOARD_TS = read('src/hooks/useTableKeyboard.ts');
const SHEET_TSX = read('src/components/table/DesktopShortcutSheet.tsx');
const SHEET_CSS = read('src/components/table/DesktopShortcutSheet.css');
const SEAT_TSX = read('src/components/table/SeatSlot.tsx');
const SEAT_CSS = read('src/components/table/SeatSlot.css');
const TABLE_TSX = read('src/pages/TablePage.tsx');
const MTP_TSX = read('src/pages/MultiTablePage.tsx');
const MTP_CSS = read('src/pages/MultiTablePage.css');
const TABBAR_TSX = read('src/components/table/TableTabBar.tsx');
const TABBAR_CSS = read('src/components/table/TableTabBar.css');
const E2E_CASES = read('tests/e2e/support/desktopAutoFitCases.ts');

describe('desktop Phase 4C ergonomics, preferred seat, multi-table layout & WCAG 2.1 AA invariants', () => {
  it('provides live Pot-% / BB typing preview & clamp badges in ActionPanel while keeping exact 2 all-in sites', () => {
    expect(ACTION_TSX).toContain('data-testid="raise-typing-preview"');
    expect(ACTION_TSX).toContain('data-testid="raise-clamp-badge"');
    expect(ACTION_TSX.match(/onAction\('allin'/g)?.length).toBe(2);
    expect(ACTION_CSS).toContain('.raise-value__live-preview');
  });

  it('wires safe pre-action hotkeys (never callAny), Time Bank (T), Shift+B, and opt-in Spacebar Check/Fold', () => {
    expect(KEYBOARD_TS).toContain('onPreActionFold');
    expect(KEYBOARD_TS).toContain('onPreActionCallCheck');
    expect(KEYBOARD_TS).toContain('onActivateTimeBank');
    expect(KEYBOARD_TS).toContain('onToggleDisplayBB');
    expect(KEYBOARD_TS).toContain('spacebarCheckFold');
    expect(TABLE_TSX).toContain("const safeChoice = canCheckPreActionNow ? 'check' : 'call'");
    expect(TABLE_TSX).toContain(
      'rotateSeatsForHero(baseSeatPositions, tableState.heroSeat, preferredVisualSlot)'
    );
  });

  it('wires explicit multi-table layout switcher in hamburger View menu, advisory #1/#2/#3 badges, mouse side buttons, and WCAG focus/live regions', () => {
    expect(TABBAR_TSX).toContain("id: 'desktop-grid-layout'");
    expect(MTP_TSX).toContain('handleCycleDesktopLayoutMode');
    expect(MTP_TSX).toContain('data-testid="pane-urgent-rank"');
    expect(MTP_TSX).toContain('mouseSideButtonSwitch');
    expect(MTP_TSX).toContain('isInteractiveTabFocusTarget');
    expect(MTP_TSX).toContain('data-testid="multitable-urgent-announcer"');
    expect(TABLE_TSX).toContain('data-testid="table-turn-announcer"');
    expect(SHEET_TSX).toContain('role="tabpanel"');
    expect(SHEET_TSX).toContain('previouslyFocusedRef');
    expect(SEAT_TSX).toContain('setPlateFocused(true)');
    expect(E2E_CASES).toContain('TableVisualHotfix.css');
    expect(E2E_CASES).toContain('reducedMotion.css');
  });

  it('provides high-contrast :focus-visible rings across desktop controls with zero :hover selectors', () => {
    for (const css of [ACTION_CSS, SHEET_CSS, SEAT_CSS, MTP_CSS, TABBAR_CSS]) {
      expect(css).toContain(':focus-visible');
      expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toContain(':hover');
    }
  });
});
