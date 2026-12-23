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
    const compactIdx = css.indexOf('.tournamentAnnouncement.compact {');
    expect(compactIdx).toBeGreaterThan(-1);
    const block = css.slice(compactIdx, css.indexOf('}', compactIdx));
    expect(block).toContain('align-items: flex-start');
    expect(block).toContain('background: none');
    expect(block).toContain('backdrop-filter: none');
  });
});

describe('Fix Display button works and never leaves the Auto-Fit bar stuck open', () => {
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

  it('TablePage Fix Display button repairs, dismisses the hint, and resyncs with toast feedback', () => {
    const page = src('src/pages/TablePage.tsx');
    const idx = page.indexOf('Fix Display');
    expect(idx).toBeGreaterThan(-1);
    const snippet = page.slice(Math.max(0, idx - 320), idx + 40);
    expect(snippet).toContain('desktopFit.repairDisplay()');
    expect(snippet).toContain('desktopFit.dismissZoomHint()');
    expect(snippet).toContain("handleResyncTable({ toastMessage: 'Display Refreshed' })");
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

  it('boundary-hold banner sits at the top edge, not 18% down over the seats', () => {
    const page = src('src/pages/TablePage.tsx');
    const idx = page.indexOf('data-testid={`boundary-hold-banner-${holdBanner.kind}`}');
    expect(idx).toBeGreaterThan(-1);
    const block = page.slice(idx, idx + 300);
    expect(block).toContain("top: 'max(10px, env(safe-area-inset-top))'");
    expect(block).not.toContain("top: '18%'");
  });
});
