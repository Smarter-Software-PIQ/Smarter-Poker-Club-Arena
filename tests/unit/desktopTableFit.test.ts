import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetDesktopTableFitStoreForTests,
  buildDesktopDisplayDiagnostics,
  canInstallDesktopPwa,
  computeDesktopTableFit,
  cycleDesktopTableSizeMode,
  DESKTOP_SIZE_MODE_ORDER,
  DESKTOP_TABLE_SIZE_PRESETS,
  dismissDesktopZoomHint,
  evaluateDesktopZoomHint,
  formatDesktopDisplayDiagnostics,
  getDesktopTableSizeMode,
  isDesktopZoomHintDismissed,
  nextDesktopTableSizeMode,
  promptDesktopPwaInstall,
  resetDesktopTableSizeMode,
  setDesktopTableSizeMode,
  subscribeDesktopPwaInstall,
  subscribeDesktopTableSizeMode,
  type BeforeInstallPromptEvent,
} from '../../src/lib/desktopTableFit';

describe('desktopTableFit — canonical desktop auto-fit across real viewports', () => {
  beforeEach(() => {
    window.localStorage.clear();
    _resetDesktopTableFitStoreForTests();
  });

  it('auto-fits constrained desktop viewports (768p, 1080p@125%, 1080p@150%, half-screen) to canonical proportions', () => {
    const matrix = [
      { label: '1080p @ 150% Windows scale', vw: 1280, vh: 570, sw: 1280, sh: 521 },
      { label: '1366x768 laptop', vw: 1366, vh: 618, sw: 1366, sh: 569 },
      { label: '1080p @ 125% Windows scale', vw: 1536, vh: 714, sw: 1536, sh: 665 },
      { label: 'half-screen desktop window', vw: 900, vh: 700, sw: 900, sh: 651 },
      { label: '1080p @ 100% browser tab', vw: 1920, vh: 930, sw: 1920, sh: 881 },
    ];

    for (const c of matrix) {
      const fit = computeDesktopTableFit({
        viewportWidth: c.vw,
        viewportHeight: c.vh,
        slotWidth: c.sw,
        slotHeight: c.sh,
        mode: 'auto',
      });
      expect(fit.eligible, c.label).toBe(true);
      expect(fit.active, c.label).toBe(true);
      expect(fit.stageClass, c.label).toBe('table-page--desktop-stage');
      expect(fit.stageHeightPx, c.label).toBe(1000);
      // Rendered height after transform fills the slot cleanly without clipping.
      expect(Math.round(fit.stageHeightPx * fit.scale), c.label).toBeCloseTo(c.sh, -1);
      // Rendered width fills the full desktop slot edge-to-edge.
      expect(Math.round(fit.stageWidthPx * fit.scale), c.label).toBeCloseTo(c.sw, -1);
      expect(fit.scale, c.label).toBeGreaterThanOrEqual(0.5);
      expect(fit.scale, c.label).toBeLessThan(1);
    }
  });

  it('keeps native 1:1 unscaled rendering on tall desktop monitors in Auto mode', () => {
    const fit = computeDesktopTableFit({
      viewportWidth: 2560,
      viewportHeight: 1320,
      slotWidth: 2560,
      slotHeight: 1271,
      mode: 'auto',
    });
    expect(fit.eligible).toBe(true);
    expect(fit.active).toBe(false);
    expect(fit.scale).toBe(1);
    expect(fit.stageClass).toBe('');
  });

  it('never activates on phones, portrait tablets, phone landscape, or tile-view cells', () => {
    const cases = [
      { label: 'iPhone 14', vw: 390, vh: 844, sw: 390, sh: 801, disabled: false },
      { label: 'iPhone SE', vw: 375, vh: 667, sw: 375, sh: 624, disabled: false },
      { label: 'phone reference 600px', vw: 600, vh: 1000, sw: 600, sh: 951, disabled: false },
      { label: 'iPad portrait 768px', vw: 768, vh: 1024, sw: 768, sh: 975, disabled: false },
      { label: 'phone landscape <=500px', vw: 844, vh: 390, sw: 844, sh: 341, disabled: false },
      { label: 'multi-table tile cell', vw: 1920, vh: 930, sw: 960, sh: 440, disabled: true },
    ];
    for (const c of cases) {
      const fit = computeDesktopTableFit({
        viewportWidth: c.vw,
        viewportHeight: c.vh,
        slotWidth: c.sw,
        slotHeight: c.sh,
        mode: 'auto',
        disabled: c.disabled,
      });
      expect(fit.active, c.label).toBe(false);
      expect(fit.scale, c.label).toBe(1);
      expect(fit.stageClass, c.label).toBe('');
    }
  });

  it('applies manual desktop presets (Compact / Regular / Large / Max) deterministically', () => {
    const auto = computeDesktopTableFit({
      viewportWidth: 1366,
      viewportHeight: 618,
      slotWidth: 1366,
      slotHeight: 569,
      mode: 'auto',
    });
    const compact = computeDesktopTableFit({
      viewportWidth: 1366,
      viewportHeight: 618,
      slotWidth: 1366,
      slotHeight: 569,
      mode: 'compact',
    });
    const large = computeDesktopTableFit({
      viewportWidth: 1366,
      viewportHeight: 618,
      slotWidth: 1366,
      slotHeight: 569,
      mode: 'large',
    });
    const max = computeDesktopTableFit({
      viewportWidth: 1366,
      viewportHeight: 618,
      slotWidth: 1366,
      slotHeight: 569,
      mode: 'max',
    });

    expect(compact.scale).toBeLessThan(auto.scale);
    expect(large.scale).toBeGreaterThan(auto.scale);
    expect(max.scale).toBeGreaterThan(large.scale);
    expect(compact.stageClass).toContain('table-page--desktop-compact');
    expect(large.stageClass).toContain('table-page--desktop-large');
    expect(max.stageClass).toContain('table-page--desktop-max');
  });

  it('persists desktop size mode and notifies subscribers across tabs', () => {
    let calls = 0;
    const unsub = subscribeDesktopTableSizeMode(() => {
      calls += 1;
    });
    expect(getDesktopTableSizeMode()).toBe('auto');
    expect(nextDesktopTableSizeMode('auto')).toBe('compact');
    expect(nextDesktopTableSizeMode('max')).toBe('auto');

    const cycled: string[] = [];
    for (let i = 0; i < DESKTOP_SIZE_MODE_ORDER.length; i++) {
      cycled.push(cycleDesktopTableSizeMode());
    }
    expect(cycled).toEqual(['compact', 'regular', 'large', 'max', 'auto']);
    expect(calls).toBe(DESKTOP_SIZE_MODE_ORDER.length);

    setDesktopTableSizeMode('large');
    expect(getDesktopTableSizeMode()).toBe('large');
    expect(DESKTOP_TABLE_SIZE_PRESETS.large.badge).toBe('115%');
    resetDesktopTableSizeMode();
    expect(getDesktopTableSizeMode()).toBe('auto');
    unsub();
  });

  it('surfaces the browser-zoom / short-viewport hint only when heavily scaled and not dismissed', () => {
    const crushed = computeDesktopTableFit({
      viewportWidth: 1280,
      viewportHeight: 570,
      slotWidth: 1280,
      slotHeight: 521,
      mode: 'auto',
    });
    const zoomedHint = evaluateDesktopZoomHint({
      fit: crushed,
      dismissed: false,
      devicePixelRatio: 1.5,
    });
    expect(zoomedHint.showHint).toBe(true);
    expect(zoomedHint.reason).toBe('browser_zoom');
    expect(zoomedHint.scalePct).toBe(52);

    const shortHint = evaluateDesktopZoomHint({
      fit: crushed,
      dismissed: false,
      devicePixelRatio: 1,
    });
    expect(shortHint.showHint).toBe(true);
    expect(shortHint.reason).toBe('short_viewport');

    dismissDesktopZoomHint();
    expect(isDesktopZoomHintDismissed()).toBe(true);
    expect(
      evaluateDesktopZoomHint({
        fit: crushed,
        dismissed: isDesktopZoomHintDismissed(),
        devicePixelRatio: 1.5,
      }).showHint
    ).toBe(false);
  });

  it('formats copyable desktop display diagnostics cleanly for player support', () => {
    const fit = computeDesktopTableFit({
      viewportWidth: 1366,
      viewportHeight: 618,
      slotWidth: 1366,
      slotHeight: 569,
      mode: 'auto',
    });
    const diag = buildDesktopDisplayDiagnostics({
      viewportWidth: 1366,
      viewportHeight: 618,
      screenWidth: 1366,
      screenHeight: 768,
      dpr: 1.25,
      visualViewportScale: 1,
      isStandalonePwa: false,
      isFullscreen: false,
      slotWidth: 1366,
      slotHeight: 569,
      scalerWidth: 239,
      scalerHeight: 395,
      fit,
      seats: 9,
      isTournament: true,
      platform: 'Win32',
      now: new Date('2026-12-11T20:00:00.000Z'),
    });
    const text = formatDesktopDisplayDiagnostics(diag);
    expect(text).toContain('Viewport: 1366x618 (Slot: 1366x569)');
    expect(text).toContain('DPR: 1.25');
    expect(text).toContain('Table Scaler: 239x395 | Seats: 9 | Type: Tournament');
    expect(text).toContain('Desktop Fit: auto (scaled 57%)');
  });

  it.each(['accepted', 'dismissed', 'throw'] as const)(
    'consumes the one-shot PWA install prompt and notifies listeners on %s',
    async (mode) => {
      const promptEvent = {
        prompt:
          mode === 'throw'
            ? vi.fn().mockRejectedValue(new Error('User gesture required'))
            : vi.fn().mockResolvedValue(undefined),
        userChoice: Promise.resolve({
          outcome: mode === 'accepted' ? 'accepted' : 'dismissed',
          platform: 'web',
        }),
      } as unknown as BeforeInstallPromptEvent;

      const bootWindow = window as Window & {
        __spDeferredInstallPrompt?: BeforeInstallPromptEvent | null;
      };
      bootWindow.__spDeferredInstallPrompt = promptEvent;

      const listener = vi.fn();
      const unsub = subscribeDesktopPwaInstall(listener);
      expect(canInstallDesktopPwa()).toBe(true);

      const outcome = await promptDesktopPwaInstall();
      expect(outcome).toBe(mode === 'throw' ? 'unavailable' : mode);
      expect(canInstallDesktopPwa()).toBe(false);
      expect(bootWindow.__spDeferredInstallPrompt).toBeNull();
      expect(listener).toHaveBeenCalledTimes(1);
      expect(await promptDesktopPwaInstall()).toBe('unavailable');
      unsub();
    }
  );
});
