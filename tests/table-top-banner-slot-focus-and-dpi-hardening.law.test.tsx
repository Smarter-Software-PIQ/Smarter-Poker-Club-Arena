import React from 'react';
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TournamentAnnouncementOverlay from '../src/components/table/TournamentAnnouncementOverlay';
import {
  _resetCardAssetPreloaderForTests,
  getDeckCardFaceUrls,
  isDeckAssetsPreloaded,
  preloadDeckCardAssets,
} from '../src/lib/cardAssetPreloader';
import {
  _resetDesktopTableFitStoreForTests,
  computeDesktopTableFit,
  DESKTOP_FIT_PREF_STORAGE_KEY,
  evaluateDesktopZoomHint,
  getDesktopFitPreferenceForDpr,
  normalizeDprBucket,
  setDesktopFitPreferenceForDpr,
  subscribeDesktopFitPreference,
} from '../src/lib/desktopTableFit';
import {
  ACTIVE_HERO_TURN_LEASE_KEY,
  ACTIVE_HERO_TURN_LEASE_TTL_MS,
  acquireActiveHeroTurnLease,
  isAnotherTabHoldingHeroTurn,
  readActiveHeroTurnLease,
  releaseActiveHeroTurnLease,
  resetPromptLaneForTests,
  usePromptTurn,
} from '../src/lib/promptLane';
import {
  _resetTopBannerSlotForTests,
  claimTopBannerSlot,
  getActiveTopBannerSlot,
  releaseTopBannerSlot,
  TOP_BANNER_PRIORITY,
  useActiveTopBannerSlot,
} from '../src/lib/topBannerSlot';
import {
  _resetUiFrictionTrackerForTests,
  getUiFrictionEvents,
  recordCtaClick,
  recordCtaSuccess,
  recordLiveHandModalDismiss,
} from '../src/lib/uiFrictionTracker';
import { sliceBetween } from './helpers/sourceWindow';

const src = (p: string) => readFileSync(p, 'utf8');

afterEach(() => {
  cleanup();
  _resetDesktopTableFitStoreForTests();
  _resetTopBannerSlotForTests();
  _resetCardAssetPreloaderForTests();
  resetPromptLaneForTests();
  _resetUiFrictionTrackerForTests();
  vi.restoreAllMocks();
});

describe('1. Persist Desktop Display Fit Preference Per Monitor Scale', () => {
  it('normalizes DPR buckets and persists per-DPR fit preference in localStorage', () => {
    expect(normalizeDprBucket(1)).toBe('100');
    expect(normalizeDprBucket(1.25)).toBe('125');
    expect(normalizeDprBucket(1.5)).toBe('150');
    expect(normalizeDprBucket(2)).toBe('200');

    setDesktopFitPreferenceForDpr('auto-fit', 1.25);
    setDesktopFitPreferenceForDpr('fullscreen', 1.5);

    expect(getDesktopFitPreferenceForDpr(1.25)).toBe('auto-fit');
    expect(getDesktopFitPreferenceForDpr(1.5)).toBe('fullscreen');
    expect(getDesktopFitPreferenceForDpr(2)).toBeNull();

    const stored = JSON.parse(window.localStorage.getItem(DESKTOP_FIT_PREF_STORAGE_KEY) || '{}');
    expect(stored).toEqual({ '125': 'auto-fit', '150': 'fullscreen' });
  });

  it('syncs per-DPR fit preferences across open multi-table tabs via window storage events', () => {
    const listener = vi.fn();
    const unsub = subscribeDesktopFitPreference(listener);
    try {
      window.localStorage.setItem(
        DESKTOP_FIT_PREF_STORAGE_KEY,
        JSON.stringify({ '150': 'native' })
      );
      window.dispatchEvent(new StorageEvent('storage', { key: DESKTOP_FIT_PREF_STORAGE_KEY }));
      expect(listener).toHaveBeenCalledTimes(1);
      expect(getDesktopFitPreferenceForDpr(1.5)).toBe('native');
    } finally {
      unsub();
    }
  });

  it('suppresses os_display_scale hint once a preference is saved for that DPR', () => {
    const fit = computeDesktopTableFit({
      viewportWidth: 1366,
      viewportHeight: 680,
      slotWidth: 1366,
      slotHeight: 680,
      mode: 'auto',
      finePointer: true,
      hoverCapable: true,
      screenWidth: 1366,
      devicePixelRatio: 1.25,
    });
    const before = evaluateDesktopZoomHint({
      fit,
      dismissed: false,
      savedPreference: null,
      devicePixelRatio: 1.25,
      outerWidth: 1366,
      innerWidth: 1366,
    });
    expect(before.showHint).toBe(true);
    expect(before.reason).toBe('os_display_scale');

    const after = evaluateDesktopZoomHint({
      fit,
      dismissed: false,
      savedPreference: 'auto-fit',
      devicePixelRatio: 1.25,
      outerWidth: 1366,
      innerWidth: 1366,
    });
    expect(after.showHint).toBe(false);
    expect(after.reason).toBeNull();
  });

  it('TablePage saves fit preference on Fix Display, Alt+0, and Fullscreen', () => {
    const page = src('src/pages/TablePage.tsx');
    const hintBar = sliceBetween(
      page,
      'className="desktop-fit-hint"',
      'aria-label="Dismiss Auto-Fit Tip"'
    );
    expect(hintBar).toContain("desktopFit.saveFitPreference('fullscreen')");
    expect(hintBar).toContain("desktopFit.saveFitPreference('auto-fit')");

    const hotkey = sliceBetween(page, 'onFixDisplay: () => {', 'onToggleTournamentDock:');
    expect(hotkey).toContain("desktopFit.saveFitPreference('auto-fit')");
  });
});

describe('2. Single Coordinated Top-Edge Notification Slot', () => {
  it('enforces strict priority ordering connection > maintenance-break > tournament-status > bounty > desktop-fit-hint', () => {
    expect(TOP_BANNER_PRIORITY.connection).toBe(100);
    expect(TOP_BANNER_PRIORITY['maintenance-break']).toBe(80);
    expect(TOP_BANNER_PRIORITY['tournament-status']).toBe(60);
    expect(TOP_BANNER_PRIORITY.bounty).toBe(40);
    expect(TOP_BANNER_PRIORITY['desktop-fit-hint']).toBe(20);

    const { result } = renderHook(() => useActiveTopBannerSlot());

    act(() => {
      claimTopBannerSlot('fit', 'desktop-fit-hint');
    });
    expect(result.current?.id).toBe('fit');

    act(() => {
      claimTopBannerSlot('bounty', 'bounty');
    });
    expect(result.current?.id).toBe('bounty');

    act(() => {
      claimTopBannerSlot('hfh', 'tournament-status');
    });
    expect(result.current?.id).toBe('hfh');

    act(() => {
      claimTopBannerSlot('maint', 'maintenance-break');
    });
    expect(result.current?.id).toBe('maint');

    act(() => {
      claimTopBannerSlot('conn', 'connection');
    });
    expect(result.current?.id).toBe('conn');

    act(() => {
      releaseTopBannerSlot('conn');
    });
    expect(result.current?.id).toBe('maint');
    expect(getActiveTopBannerSlot()?.id).toBe('maint');
  });

  it('TournamentAnnouncementOverlay yields when a higher-priority slot is held and renders once released', () => {
    claimTopBannerSlot('maint-hold', 'maintenance-break');
    const { container } = render(
      <TournamentAnnouncementOverlay type="hand_for_hand" data={{}} onDismiss={vi.fn()} />
    );
    expect(container.querySelector('.tournamentAnnouncement')).toBeNull();

    act(() => {
      releaseTopBannerSlot('maint-hold');
    });
    const root = container.querySelector('.tournamentAnnouncement');
    expect(root).not.toBeNull();
    expect(root?.classList.contains('compact')).toBe(true);
  });

  it('TablePage wires boundary-hold-banner and desktop-fit-hint through topBannerSlot', () => {
    const page = src('src/pages/TablePage.tsx');
    expect(page).toContain('desktopFitHintOwnsTopSlot = useTopBannerSlotClaim(');
    expect(page).toContain('boundaryHoldOwnsTopSlot = useTopBannerSlotClaim(');
    expect(page).toContain('{desktopFitHintVisible && desktopFitHintOwnsTopSlot && (');
    expect(page).toContain('if (!holdBanner || !boundaryHoldOwnsTopSlot) return null;');
  });
});

describe('3. Pointer-Events Click-Through Safety Audit', () => {
  it('sets pointer-events: none on outer wrappers and pointer-events: auto only on interactive controls', () => {
    const announcementCss = src('src/components/table/TournamentAnnouncementOverlay.css');
    const announcementCompact = sliceBetween(
      announcementCss,
      '.tournamentAnnouncement.compact {',
      '}'
    );
    expect(announcementCompact).toContain('pointer-events: none;');
    const announcementDismiss = sliceBetween(
      announcementCss,
      '.tournamentAnnouncement.compact .announcementDismiss {',
      '}'
    );
    expect(announcementDismiss).toContain('pointer-events: auto;');

    const tableCss = src('src/pages/TablePage.css');
    const fitHint = sliceBetween(tableCss, '.desktop-fit-hint {', '}');
    expect(fitHint).toContain('pointer-events: none;');
    const fitAction = sliceBetween(tableCss, '.desktop-fit-hint__action {', '}');
    expect(fitAction).toContain('pointer-events: auto;');
    const fitDismiss = sliceBetween(tableCss, '.desktop-fit-hint__dismiss {', '}');
    expect(fitDismiss).toContain('pointer-events: auto;');

    const pushCss = src('src/components/notifications/FirstRunPushPrompt.css');
    const pushRoot = sliceBetween(pushCss, '.ca-push-prompt {', '}');
    expect(pushRoot).toContain('pointer-events: none;');
    const pushSheet = sliceBetween(pushCss, '.ca-push-prompt__sheet {', '}');
    expect(pushSheet).toContain('pointer-events: auto;');

    const consentCss = src('src/components/legal/ConsentPrompt.css');
    const consentRoot = sliceBetween(consentCss, '.ca-consent {', '}');
    expect(consentRoot).toContain('pointer-events: none;');
    const consentCard = sliceBetween(consentCss, '.ca-consent__card {', '}');
    expect(consentCard).toContain('pointer-events: auto;');

    const achCss = src('src/pages/AchievementsPage.css');
    const unlockRoot = sliceBetween(achCss, '.unlock-popup {', '}');
    expect(unlockRoot).toContain('pointer-events: none;');
    const unlockDismiss = sliceBetween(achCss, '.unlock-dismiss {', '}');
    expect(unlockDismiss).toContain('pointer-events: auto;');
  });

  it('preserves .ca-tutorial-popup bottom anchor in PageHelp.css', () => {
    const helpCss = src('src/components/help/PageHelp.css');
    const tutorialBlock = sliceBetween(helpCss, '.ca-tutorial-popup {', '}');
    expect(tutorialBlock).toContain('bottom:');
  });
});

describe('4. Pre-Decode Active Deck Card Assets On Table Mount', () => {
  it('resolves all 52 faces for 4color/2color, dedupes per deck, and calls img.decode()', async () => {
    expect(getDeckCardFaceUrls('4color')).toHaveLength(52);
    expect(getDeckCardFaceUrls('2color')).toHaveLength(52);
    expect(getDeckCardFaceUrls('colorblind')).toHaveLength(0);

    const decodeSpy = vi.fn().mockResolvedValue(undefined);
    let createdCount = 0;

    class MockImage {
      decoding = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = '';
      decode = decodeSpy;
      get src() {
        return this._src;
      }
      set src(val: string) {
        this._src = val;
        createdCount += 1;
        queueMicrotask(() => this.onload?.());
      }
    }

    vi.stubGlobal('Image', MockImage);
    try {
      const first = await preloadDeckCardAssets('4color', { idle: false, concurrency: 8 });
      expect(first.total).toBe(52);
      expect(first.decoded).toBe(52);
      expect(first.failed).toBe(0);
      expect(decodeSpy).toHaveBeenCalledTimes(52);
      expect(isDeckAssetsPreloaded('4color')).toBe(true);

      // Second call for same deck theme is strictly deduped.
      const second = await preloadDeckCardAssets('4color', { idle: false });
      expect(second.decoded).toBe(52);
      expect(createdCount).toBe(52);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('TablePage invokes preloadDeckCardAssets(activeDeckStyle) on mount', () => {
    const page = src('src/pages/TablePage.tsx');
    expect(page).toContain('preloadDeckCardAssets(activeDeckStyle');
  });
});

describe('5. Multi-Table Active-Turn Focus & Modal Guard', () => {
  it('defers soft asks across tabs while hero turn lease is active and auto-expires after 45s TTL', () => {
    const now = Date.now();
    window.localStorage.setItem(
      ACTIVE_HERO_TURN_LEASE_KEY,
      JSON.stringify({
        tabId: 'remote-tab-a',
        tableId: 'table-a',
        expiresAt: now + ACTIVE_HERO_TURN_LEASE_TTL_MS,
      })
    );

    expect(isAnotherTabHoldingHeroTurn(now, 'table-b')).toBe(true);

    const { result } = renderHook(() => usePromptTurn('push', true));
    expect(result.current.onScreen).toBe(false);
    expect(result.current.clear).toBe(false);

    // Crashed tab lease expires cleanly after TTL without leaking forever.
    expect(readActiveHeroTurnLease(now + ACTIVE_HERO_TURN_LEASE_TTL_MS + 1)).toBeNull();
    expect(window.localStorage.getItem(ACTIVE_HERO_TURN_LEASE_KEY)).toBeNull();

    // Local acquire & release round-trip.
    acquireActiveHeroTurnLease('table-a', now);
    expect(readActiveHeroTurnLease(now)?.tableId).toBe('table-a');
    releaseActiveHeroTurnLease('table-a');
    expect(readActiveHeroTurnLease(now)).toBeNull();
  });

  it('TablePage wires useActiveHeroTurnLease(tableId, isHeroTurnContext)', () => {
    const page = src('src/pages/TablePage.tsx');
    expect(page).toContain('useActiveHeroTurnLease(tableId, isHeroTurnContext);');
  });
});

describe('6. First-Party UI Friction Anomaly Counter', () => {
  it('warns on 3+ rage-clicks in 10s without success and on <1500ms live-hand modal dismiss', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t0 = 10_000;

    expect(recordCtaClick('fix-display', t0)).toBeNull();
    expect(recordCtaClick('fix-display', t0 + 1000)).toBeNull();
    const rage = recordCtaClick('fix-display', t0 + 2000);
    expect(rage?.kind).toBe('cta_rage_click');
    expect(rage?.count).toBe(3);

    // Success resets the window so the next click does not false-positive.
    recordCtaSuccess('fix-display');
    expect(recordCtaClick('fix-display', t0 + 2500)).toBeNull();

    // Slow dismiss (>1500ms) is normal; fast dismiss (<=1500ms) is recorded.
    expect(recordLiveHandModalDismiss('desktop-fit-hint', 2200, t0 + 3000)).toBeNull();
    const fast = recordLiveHandModalDismiss('desktop-fit-hint', 450, t0 + 3500);
    expect(fast?.kind).toBe('live_hand_fast_modal_dismiss');
    expect(fast?.elapsedMs).toBe(450);

    expect(getUiFrictionEvents()).toHaveLength(2);
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });
});

describe('7. Keyboard Focus & Hotkey Preservation During Live Hands', () => {
  it('TournamentAnnouncementOverlay compact dismiss stops propagation, blocks Enter/Space bubbling, and preserves active input focus', () => {
    const onDismiss = vi.fn();
    const parentClick = vi.fn();
    const parentKeyDown = vi.fn();

    const { container } = render(
      <div onClick={parentClick} onKeyDown={parentKeyDown}>
        <input data-testid="bet-input" defaultValue="100" />
        <TournamentAnnouncementOverlay type="hand_for_hand" data={{}} onDismiss={onDismiss} />
      </div>
    );

    const input = container.querySelector('input') as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    const dismissBtn = container.querySelector('.announcementDismiss') as HTMLButtonElement;
    expect(dismissBtn).not.toBeNull();

    fireEvent.mouseDown(dismissBtn);
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(dismissBtn, { key: 'Enter' });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(parentKeyDown).not.toHaveBeenCalled();

    fireEvent.click(dismissBtn);
    expect(parentClick).not.toHaveBeenCalled();
  });

  it('TablePage desktop-fit-hint buttons preserve input focus and stop Enter/Space bubbling', () => {
    const page = src('src/pages/TablePage.tsx');
    const hintBar = sliceBetween(page, 'className="desktop-fit-hint"', '<DesktopLeftDock');
    expect(hintBar).toContain('onMouseDown={(e) => {');
    expect(hintBar).toContain('e.preventDefault();');
    expect(hintBar).toContain('e.stopPropagation();');
    expect(hintBar).toContain("if (e.key === 'Enter' || e.key === ' ')");
  });
});
