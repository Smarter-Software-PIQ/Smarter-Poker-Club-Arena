import React from 'react';
import { readFileSync } from 'node:fs';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TournamentAnnouncementOverlay from '../src/components/table/TournamentAnnouncementOverlay';
import {
  DESKTOP_DISPLAY_REPAIR_EVENT,
  dismissDesktopZoomHint,
  isDesktopZoomHintDismissed,
  resetDesktopZoomHintDismissed,
  triggerDesktopDisplayRepair,
} from '../src/lib/desktopTableFit';
import { sliceBetween } from './helpers/sourceWindow';

// 2026-12-23 (TheRake report + owner direction):
// 1. Clicking "Fix Display" on the Auto-Fit bar appeared dead because it never
//    dismissed the bar, never resynced the table, never showed feedback, and
//    triggerDesktopDisplayRepair() actually un-dismissed the hint bar.
// 2. The Hand-For-Hand notification rendered as a full-screen blurred overlay
//    covering live hands instead of a compact top-of-page banner.
// 3. Pop-up notifications must ALWAYS anchor at the top of the page, never the
//    bottom.

const src = (p: string) => readFileSync(p, 'utf8');

afterEach(() => {
  cleanup();
  resetDesktopZoomHintDismissed();
});

describe('Hand-For-Hand announcement never covers a live hand', () => {
  it('renders hand_for_hand as a compact top-of-page banner, never full-screen', () => {
    const { container } = render(
      <TournamentAnnouncementOverlay type="hand_for_hand" data={{}} onDismiss={vi.fn()} />
    );
    const root = container.querySelector('.tournamentAnnouncement');
    expect(root).not.toBeNull();
    expect(root?.classList.contains('compact')).toBe(true);
    expect(root?.textContent).toContain('Hand For Hand');
  });

  it('compact overlay stays at the top with no backdrop blur or full-screen dim', () => {
    const css = src('src/components/table/TournamentAnnouncementOverlay.css');
    const block = sliceBetween(css, '.tournamentAnnouncement.compact {', '}');
    expect(block).toContain('align-items: flex-start');
    expect(block).toContain('background: none');
    expect(block).toContain('backdrop-filter: none');
  });

  it('Hand-For-Hand toast uses Title Case', () => {
    const page = src('src/pages/TablePage.tsx');
    expect(page).toContain("toast?.info?.('Hand-For-Hand Play Activated. Bubble Approaching.');");
    expect(page).not.toContain("'Hand-for-hand play activated - bubble approaching'");
  });
});

describe('Fix Display works from every entry point and never leaves the Auto-Fit bar stuck open', () => {
  it('triggerDesktopDisplayRepair dispatches repair without un-dismissing the zoom hint', () => {
    const spy = vi.fn();
    window.addEventListener(DESKTOP_DISPLAY_REPAIR_EVENT, spy);
    try {
      dismissDesktopZoomHint();
      expect(isDesktopZoomHintDismissed()).toBe(true);
      triggerDesktopDisplayRepair();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(isDesktopZoomHintDismissed()).toBe(true);
    } finally {
      window.removeEventListener(DESKTOP_DISPLAY_REPAIR_EVENT, spy);
    }
  });

  it('TablePage Fix Display button and Alt+0 hotkey both repair, dismiss the hint, and resync with toast feedback', () => {
    const page = src('src/pages/TablePage.tsx');
    const hintBar = sliceBetween(
      page,
      'className="desktop-fit-hint"',
      'aria-label="Dismiss Auto-Fit Tip"'
    );
    expect(hintBar).toContain('desktopFit.repairDisplay()');
    expect(hintBar).toContain('desktopFit.dismissZoomHint()');
    expect(hintBar).toContain("handleResyncTable({ toastMessage: 'Display Refreshed' })");

    const hotkey = sliceBetween(page, 'onFixDisplay: () => {', 'onToggleTournamentDock:');
    expect(hotkey).toContain('desktopFit.repairDisplay()');
    expect(hotkey).toContain('desktopFit.dismissZoomHint()');
    expect(hotkey).toContain("handleResyncTable({ toastMessage: 'Display Refreshed' })");
  });
});

describe('popup notifications always anchor at the top of the page, never the bottom', () => {
  it('Toast container stays anchored at top: var(--ca-notice-top)', () => {
    const css = src('src/components/common/Toast.css');
    expect(css).toContain('top: var(--ca-notice-top);');
    expect(css).not.toMatch(/\bbottom:\s/);
  });

  it('FirstRunPushPrompt anchors at the top of the page, never flex-end/bottom', () => {
    const css = src('src/components/notifications/FirstRunPushPrompt.css');
    expect(css).toContain('align-items: flex-start;');
    expect(css).not.toContain('align-items: flex-end');
  });

  it('ConsentPrompt anchors at the top of the page, never bottom', () => {
    const css = src('src/components/legal/ConsentPrompt.css');
    expect(css).toContain('top: var(--ca-notice-top');
    expect(css).not.toMatch(/\bbottom:\s/);
  });

  it('Achievements unlock popup anchors at the top of the page, never bottom', () => {
    const css = src('src/pages/AchievementsPage.css');
    const block = sliceBetween(css, '.unlock-popup {', '}');
    expect(block).toContain('top: var(--ca-notice-top');
    expect(block).not.toMatch(/(?<![a-z-])bottom:\s/);
  });

  it('PageHelp tutorial popup anchors at the top of the page, never bottom', () => {
    const css = src('src/components/help/PageHelp.css');
    const block = sliceBetween(css, '.ca-tutorial-popup {', '}');
    expect(block).toContain('top: var(--ca-notice-top');
    expect(block).not.toMatch(/(?<![a-z-])bottom:\s/);
  });

  it('boundary-hold banner sits at the top edge, not 18% down over the seats', () => {
    const page = src('src/pages/TablePage.tsx');
    const block = sliceBetween(
      page,
      'data-testid={`boundary-hold-banner-${holdBanner.kind}`}',
      '{holdBanner.title}'
    );
    expect(block).toContain("top: 'max(10px, env(safe-area-inset-top))'");
    expect(block).not.toContain("top: '18%'");
  });
});
