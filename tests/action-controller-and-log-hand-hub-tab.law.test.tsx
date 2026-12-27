/**
 * LAW (Dan 2026-12-13):
 * 1. The Fold / Call / Raise action bar must NOT render boxed shortcut letters
 *    (.action-btn__shortcut) underneath button labels, and must suppress the
 *    generic rectangular control overlay (::after) while clipping the painted
 *    octagonal art cleanly so no box appears behind the buttons.
 * 2. The painted Action Controller (.action-panel[data-controller-color]) owns
 *    its exact chassis.webp geometry: full-box clickable +/- buttons with dead-
 *    center large symbols, no half-button disabled shadow box, dead-center
 *    preset & confirm buttons with readable sizing, and desktop rules in
 *    TablePage.css must NEVER override .raise-* inside a painted controller.
 * 3. Clicking "Open" after logging a hand emits OPEN_HUB_TAB so the review
 *    opens as an in-app "+" page tab rather than a new browser tab, and
 *    MultiTablePage enforces MAX_TABLES (4) with a clear page-cap popup notice.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, fireEvent } from '@testing-library/react';
import ActionPanel from '../src/components/table/ActionPanel';
import LogThisHandControl from '../src/components/handdetail/LogThisHandControl';
import { masterBus } from '../src/core/MasterBus';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('action controller geometry and logged-hand hub-tab law (2026-12-13)', () => {
  it('ActionPanel never renders boxed .action-btn__shortcut letters on Fold/Call/Raise/All-In buttons', () => {
    const src = read('src/components/table/ActionPanel.tsx');
    expect(src).not.toContain('className="action-btn__shortcut"');

    const { container } = render(
      <ActionPanel
        canFold
        canCheck={false}
        canCall
        canRaise
        canAllIn
        callAmount={5}
        currentBet={5}
        minRaise={10}
        maxRaise={200}
        allInTo={200}
        pot={15}
        bigBlind={2}
        smallBlind={1}
        isDesktopEligible
        hotkeyLabels={{ fold: 'f', call: 'c', raise: 'r', allIn: 'a' }}
        onAction={() => {}}
        isMyTurn
      />
    );

    expect(container.querySelectorAll('.action-btn__shortcut')).toHaveLength(0);
    expect(container.querySelector('.action-btn--fold')?.getAttribute('aria-keyshortcuts')).toBe(
      'F'
    );
    expect(container.querySelector('.action-btn--call')?.getAttribute('aria-keyshortcuts')).toBe(
      'C'
    );
    expect(container.querySelector('.action-btn--raise')?.getAttribute('aria-keyshortcuts')).toBe(
      'R'
    );
  });

  it('ActionController.css removes rectangular overlay/corner boxes behind action buttons and centers full-box +/- and presets', () => {
    const css = read('src/components/table/ActionController.css');

    // No generic rectangular glass overlay on top of rounded action buttons
    expect(css).toMatch(
      /\.action-panel\[data-controller-color\] \.action-btn::after\s*\{\s*display:\s*none;\s*\}/
    );
    expect(css).toMatch(
      /\.action-panel\[data-controller-color\] \.action-btn\s*\{[\s\S]*?border-radius:\s*0;/
    );
    expect(css).toMatch(
      /\.action-panel\[data-controller-color\] \.action-btn::before\s*\{[^}]*box-shadow:\s*inset 0 0 0 1px #3586c9;[^}]*border-radius:\s*8px;/
    );

    // Full-box clickable +/- buttons with dead-center large typography and no dark shadow box on disabled
    expect(css).toMatch(
      /\.action-panel\[data-controller-color\] \.raise-adjust\s*\{[\s\S]*?display:\s*flex;[\s\S]*?align-items:\s*center;[\s\S]*?justify-content:\s*center;/
    );
    expect(css).toMatch(
      /\.action-panel\[data-controller-color\] \.raise-preset\s*\{[\s\S]*?display:\s*flex;[\s\S]*?align-items:\s*center;[\s\S]*?justify-content:\s*center;/
    );
    expect(css).toMatch(
      /\.action-panel\[data-controller-color\] \.raise-confirm\s*\{[\s\S]*?display:\s*flex;[\s\S]*?align-items:\s*center;[\s\S]*?justify-content:\s*center;/
    );
    expect(css).toMatch(
      /\.action-panel\[data-controller-color\] \.raise-adjust:disabled\s*\{[\s\S]*?background:\s*transparent;/
    );
    expect(css).not.toContain('background: rgb(0 0 0 / 55%);');
  });

  it('TablePage.css desktop sizing rules never override painted Action Controller .raise-* geometry', () => {
    const tableCss = read('src/pages/TablePage.css');

    // Every desktop override for raise-layout/raise-adjust/raise-preset/raise-value/raise-confirm
    // must exclude the painted controller via :not([data-controller-color]).
    const badSelectors = [
      /\.table-page(?:\.table-page--desktop-stage)?\s+\.action-panel\s+\.raise-layout\b/,
      /\.table-page(?:\.table-page--desktop-stage)?\s+\.action-panel\s+\.raise-adjust\b/,
      /\.table-page(?:\.table-page--desktop-stage)?\s+\.action-panel\s+\.raise-preset\b/,
      /\.table-page(?:\.table-page--desktop-stage)?\s+\.action-panel\s+\.raise-value\b/,
      /\.table-page(?:\.table-page--desktop-stage)?\s+\.action-panel\s+\.raise-value__amount\b/,
      /\.table-page(?:\.table-page--desktop-stage)?\s+\.action-panel\s+\.raise-value__input\b/,
      /\.table-page(?:\.table-page--desktop-stage)?\s+\.action-panel\s+\.raise-confirm\b/,
    ];
    for (const re of badSelectors) {
      expect(tableCss).not.toMatch(re);
    }
  });

  it('clicking Open after logging a hand emits OPEN_HUB_TAB (never target=_blank) and MultiTablePage enforces the 4-page cap notice', () => {
    const lthSrc = read('src/components/handdetail/LogThisHandControl.tsx');
    expect(lthSrc).not.toContain('target="_blank"');
    expect(lthSrc).toContain("masterBus.emit('OPEN_HUB_TAB'");

    const mtpSrc = read('src/pages/MultiTablePage.tsx');
    expect(mtpSrc).toContain("notifyCapReached('hub')");
    expect(mtpSrc).toMatch(
      /Too many pages are open \(\$\{MAX_TABLES\} max\)\. Close a page first\./
    );

    const emitSpy = vi.spyOn(masterBus, 'emit');
    emitSpy.mockClear();

    try {
      const handId = '11111111-1111-4111-8111-111111111111';
      const savedId = '22222222-2222-4222-8222-222222222222';
      const { getByRole } = render(
        <LogThisHandControl
          variant="hud"
          handId={handId}
          accountId="33333333-3333-4333-8333-333333333333"
          initialSavedHandId={savedId}
        />
      );

      const openLink = getByRole('link', { name: 'Open' });
      expect(openLink.getAttribute('target')).toBeNull();
      const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
      const preventSpy = vi.spyOn(clickEvent, 'preventDefault');
      fireEvent(openLink, clickEvent);
      expect(preventSpy).toHaveBeenCalled();
      expect(emitSpy).toHaveBeenCalledWith('OPEN_HUB_TAB', {
        path: `/hub/personal-assistant/review?hand=${savedId}`,
        requestedBy: '33333333-3333-4333-8333-333333333333',
      });
    } finally {
      emitSpy.mockRestore();
    }
  });
});
