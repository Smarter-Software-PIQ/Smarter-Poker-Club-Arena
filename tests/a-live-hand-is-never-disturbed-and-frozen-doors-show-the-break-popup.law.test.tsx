import React from 'react';
import { readFileSync } from 'node:fs';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TournamentAnnouncementOverlay from '../src/components/table/TournamentAnnouncementOverlay';
import { resetPromptLaneForTests, useHoldPromptLane, usePromptTurn } from '../src/lib/promptLane';
import { sliceBetween } from './helpers/sourceWindow';

// 2026-12-23 hardening suite:
// 1. Frequent PKO / 7-2 bounty announcements render as compact top-of-page
//    banners so they never blur or cover active tables, while once-per-event
//    cinematics (bubble_burst, final_table) retain their treatment.
// 2. Non-essential prompts (FirstRunPushPrompt, ConsentPrompt, etc.) defer
//    automatically via promptLane's 'live-hand' gate while hero has live cards.
// 3. Cash buy-in (BuyInModal), Add-On (AddOnModal), and Lightning
//    (LightningEntryPage) all open the maintenance break countdown popup on
//    PLATFORM_FROZEN.
// 4. Desktop scaled laptops auto-dismiss os_display_scale Auto-Fit hints after
//    6s and hide verbose rules lines on the felt watermark so they never
//    collide with chips or hero's plate.

const src = (p: string) => readFileSync(p, 'utf8');

afterEach(() => {
  cleanup();
  resetPromptLaneForTests();
});

describe('bounty and 7-2 knockout announcements never cover live hands', () => {
  it.each(['bounty_collected', 'seven_deuce_bounty'] as const)(
    '%s renders as a compact top-of-page banner',
    (type) => {
      const { container } = render(
        <TournamentAnnouncementOverlay
          type={type}
          data={{ knockerName: 'Hero', amount: 50 }}
          onDismiss={vi.fn()}
        />
      );
      const root = container.querySelector('.tournamentAnnouncement');
      expect(root).not.toBeNull();
      expect(root?.classList.contains('compact')).toBe(true);
    }
  );

  it('once-per-tournament cinematics keep their full-bleed treatment', () => {
    const { container } = render(
      <TournamentAnnouncementOverlay type="final_table" data={{}} onDismiss={vi.fn()} />
    );
    const root = container.querySelector('.tournamentAnnouncement');
    expect(root).not.toBeNull();
    expect(root?.classList.contains('compact')).toBe(false);
  });
});

describe('non-essential prompts defer while hero has a live hand', () => {
  it('holding live-hand in promptLane suppresses push and consent asks until released', () => {
    const { result, rerender } = renderHook(
      ({ live }: { live: boolean }) => {
        useHoldPromptLane('live-hand', live);
        const push = usePromptTurn('push', true);
        const consent = usePromptTurn('analytics-consent', true);
        return { push, consent };
      },
      { initialProps: { live: true } }
    );

    expect(result.current.push.onScreen).toBe(false);
    expect(result.current.consent.onScreen).toBe(false);

    act(() => {
      rerender({ live: false });
    });

    // Once the hand ends / hero folds, the first waiting ask takes the lane.
    expect(result.current.consent.onScreen).toBe(true);
  });

  it('TablePage holds the live-hand prompt gate while isActive && heroHasLiveHand', () => {
    const page = src('src/pages/TablePage.tsx');
    expect(page).toContain("useHoldPromptLane('live-hand', isActive && heroHasLiveHand);");
  });
});

describe('maintenance break countdown popup parity across cash, add-on, and Lightning doors', () => {
  it.each([
    'src/components/table/BuyInModal.tsx',
    'src/components/table/AddOnModal.tsx',
    'src/pages/LightningEntryPage.tsx',
  ])('%s opens showMaintenanceBreakDialog on PLATFORM_FROZEN', (path) => {
    const code = src(path);
    expect(code).toContain('showMaintenanceBreakDialog(');
  });
});

describe('scaled desktop laptops keep top seats and felt clear', () => {
  it('TablePage auto-dismisses the os_display_scale Auto-Fit hint after 6 seconds', () => {
    const page = src('src/pages/TablePage.tsx');
    const block = sliceBetween(
      page,
      'const showOsScaleZoomHint =',
      '[showOsScaleZoomHint, autoDismissZoomHint]);'
    );
    expect(block).toContain("desktopFit.zoomHint.reason === 'os_display_scale'");
    expect(block).toContain('setTimeout(() => autoDismissZoomHint(), 6000)');
  });

  it('TablePage.css compacts desktop-stage felt watermark and hides verbose rules line', () => {
    const css = src('src/pages/TablePage.css');
    const block = sliceBetween(
      css,
      '.table-page.table-page--desktop-stage .table-brand__line {',
      '.table-page.table-page--desktop-stage .lth--hud'
    );
    expect(block).toContain('.table-page.table-page--desktop-stage .table-brand__line--rules');
    expect(block).toContain('display: none;');
  });
});
