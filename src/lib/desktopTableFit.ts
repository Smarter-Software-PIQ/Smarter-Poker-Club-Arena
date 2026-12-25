/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  DESKTOP TABLE AUTO-FIT & DISPLAY CONTROLS — pure geometry + shared store
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Phones already render the poker table at a canonical 600px reference layout
 * and let the browser scale it smoothly to fit any phone screen
 * (useTableEnvironment.ts). Desktop browsers ignore `<meta name="viewport">`
 * scaling, so on short or Windows-scaled viewports (1366x768 laptops, 1080p at
 * 125%–150% Windows Display Scale, zoomed Chrome, or split-screen windows),
 * subtracting ~345px of vertical chrome starved `.table-scaler` down to its
 * 200px floor while desktop seat pods stayed at hard pixel floors (72x125px)
 * and piled on top of each other, the board, and opponents' face-down cards.
 *
 * This module gives desktop (>= 769px wide, > 500px tall — independent of
 * touch capability so 2-in-1 Windows laptops stay on the desktop path) the
 * same guarantee:
 *   1. Auto-Fit (default): whenever the real slot height is below the healthy
 *      canonical 9-max height (1000px), render the table stage at the canonical
 *      height and scale it uniformly to fit the exact slot with zero overlap.
 *      When the monitor is already tall enough (>= 1000px slot height), scale
 *      is 1 with no transform at all.
 *   2. User-controlled presets (Auto / Compact 85% / Regular 100% / Large 115%
 *      / Max 125%) persisted per device in localStorage and broadcast across
 *      all mounted MultiTablePage tabs via useSyncExternalStore.
 *   3. Pure-CSS preset classes carry the canonical `--sp-page-h` constants so
 *      JavaScript never writes any CSS variable in the felt's static reserve
 *      graph (tests/unit/feltReserveIsStatic.test.ts).
 */

export type DesktopTableSizeMode = 'auto' | 'compact' | 'regular' | 'large' | 'max';

export interface DesktopTableSizePreset {
  readonly mode: DesktopTableSizeMode;
  readonly label: string;
  readonly badge: string;
  readonly canonicalHeightPx: number;
  readonly minStageWidthPx: number;
  readonly maxScale: number;
  readonly stageClass: string;
}

export const DESKTOP_STAGE_MIN_VIEWPORT_W = 769;
export const DESKTOP_STAGE_MIN_VIEWPORT_H = 501;
/** Fine-pointer desktop/laptop floor (e.g. 1366x768 @ 150% or 1280x720 @ 125–150%
 *  Windows Display Scale where innerHeight drops to ~390–460px). Touch phones in
 *  landscape remain gated at DESKTOP_STAGE_MIN_VIEWPORT_H (501px). */
export const DESKTOP_STAGE_MIN_FINE_POINTER_H = 360;
/** Narrow desktop split-screen width floor (Windows 1080p @ 150% half-screen is
 *  640px, 768p laptop half-screen is 683px, 1080p @ 125% half-screen is 768px).
 *  Activated ONLY when the host display is genuinely desktop-sized
 *  (`screen.width >= 1024`) with fine pointer + hover capability so phones,
 *  iPads, and mobile/tablet emulations remain strictly untouched. */
export const DESKTOP_SPLIT_SCREEN_MIN_VIEWPORT_W = 481;
export const DESKTOP_SPLIT_SCREEN_MIN_SCREEN_W = 1024;
export const DESKTOP_ZOOM_HINT_SCALE_THRESHOLD = 0.78;
export const DESKTOP_STAGE_MIN_SCALE = 0.35;
/** Compact multi-table grid tiles (2x2 on 1280x720 / 1366x768) can be ~260–325px
 *  tall; a 0.24 floor keeps canonical 1000px stage scaling exact without
 *  overflowing or clipping the bottom ActionPanel inside `overflow: hidden`. */
export const DESKTOP_TILE_MIN_SCALE = 0.24;

export const DESKTOP_SIZE_MODE_ORDER: readonly DesktopTableSizeMode[] = [
  'auto',
  'compact',
  'regular',
  'large',
  'max',
];

export const DESKTOP_TABLE_SIZE_PRESETS: Readonly<
  Record<DesktopTableSizeMode, DesktopTableSizePreset>
> = {
  auto: {
    mode: 'auto',
    label: 'Auto Fit',
    badge: 'Auto',
    canonicalHeightPx: 1000,
    minStageWidthPx: 760,
    maxScale: 1,
    stageClass: 'table-page--desktop-stage',
  },
  compact: {
    mode: 'compact',
    label: 'Compact',
    badge: '85%',
    canonicalHeightPx: 1180,
    minStageWidthPx: 760,
    maxScale: 0.85,
    stageClass: 'table-page--desktop-stage table-page--desktop-compact',
  },
  regular: {
    mode: 'regular',
    label: 'Regular',
    badge: '100%',
    canonicalHeightPx: 1000,
    minStageWidthPx: 760,
    maxScale: 1,
    stageClass: 'table-page--desktop-stage',
  },
  large: {
    mode: 'large',
    label: 'Large',
    badge: '115%',
    canonicalHeightPx: 870,
    minStageWidthPx: 680,
    maxScale: 1.15,
    stageClass: 'table-page--desktop-stage table-page--desktop-large',
  },
  max: {
    mode: 'max',
    label: 'Max',
    badge: '125%',
    canonicalHeightPx: 800,
    minStageWidthPx: 640,
    maxScale: 1.25,
    stageClass: 'table-page--desktop-stage table-page--desktop-max',
  },
};

export interface DesktopTableFitResult {
  readonly eligible: boolean;
  readonly active: boolean;
  readonly mode: DesktopTableSizeMode;
  readonly scale: number;
  readonly stageWidthPx: number;
  readonly stageHeightPx: number;
  readonly stageClass: string;
  readonly canonicalHeightPx: number;
}

export function isDesktopTableSizeMode(value: unknown): value is DesktopTableSizeMode {
  return (
    value === 'auto' ||
    value === 'compact' ||
    value === 'regular' ||
    value === 'large' ||
    value === 'max'
  );
}

export function nextDesktopTableSizeMode(current: DesktopTableSizeMode): DesktopTableSizeMode {
  const index = DESKTOP_SIZE_MODE_ORDER.indexOf(current);
  return DESKTOP_SIZE_MODE_ORDER[(index + 1) % DESKTOP_SIZE_MODE_ORDER.length];
}

/**
 * Return true when this viewport belongs to a desktop browser (either >= 769px
 * wide, or a narrow 481..768px Windows/Mac split-screen window on a real
 * >= 1024px desktop monitor with fine pointer + hover capability).
 */
export function isDesktopViewportEligible(input: {
  viewportWidth: number;
  viewportHeight?: number;
  finePointer?: boolean;
  hoverCapable?: boolean;
  screenWidth?: number;
}): boolean {
  const vw = Number.isFinite(input.viewportWidth) ? input.viewportWidth : 0;
  const vh =
    input.viewportHeight === undefined
      ? DESKTOP_STAGE_MIN_VIEWPORT_H
      : Number.isFinite(input.viewportHeight)
        ? input.viewportHeight
        : 0;
  if (vw >= DESKTOP_STAGE_MIN_VIEWPORT_W) {
    const minH = input.finePointer
      ? DESKTOP_STAGE_MIN_FINE_POINTER_H
      : DESKTOP_STAGE_MIN_VIEWPORT_H;
    return vh >= minH;
  }
  const sw = Number.isFinite(input.screenWidth ?? 0) ? (input.screenWidth ?? 0) : 0;
  return (
    vw >= DESKTOP_SPLIT_SCREEN_MIN_VIEWPORT_W &&
    vh >= DESKTOP_STAGE_MIN_FINE_POINTER_H &&
    input.finePointer === true &&
    input.hoverCapable === true &&
    sw >= DESKTOP_SPLIT_SCREEN_MIN_SCREEN_W
  );
}

/**
 * Compute whether the desktop canonical stage should wrap this table slot and
 * at what uniform scale.
 *
 * Never depends on hand state, action bar state, or touch capability.
 */
export function computeDesktopTableFit(input: {
  viewportWidth: number;
  viewportHeight: number;
  slotWidth: number;
  slotHeight: number;
  mode: DesktopTableSizeMode;
  disabled?: boolean;
  /** True inside desktop interactive multi-table panes (1x2, 1x3, 2x2) whose
   *  individual pane width can be narrower than 769px while the browser window
   *  is full desktop width. */
  allowCompactSlot?: boolean;
  /** True when the host browser reports a fine pointer (`(pointer: fine)` —
   *  desktop/laptop mouse or trackpad), lowering the height floor to 360px so
   *  1366x768 @ 150% and 1280x720 @ 125–150% Windows laptops stay on Auto-Fit
   *  while landscape touch phones stay strictly untouched. */
  finePointer?: boolean;
  /** True when the host browser supports pointer hover (`(hover: hover)` or
   *  `(any-hover: hover)`). Combined with `finePointer` and `screenWidth >= 1024`
   *  to keep narrow Windows/Mac split-screen windows (481..768px) on desktop
   *  Auto-Fit without ever touching iPads or phones. */
  hoverCapable?: boolean;
  /** Host monitor width (`window.screen.width`). Used exclusively alongside
   *  `finePointer` and `hoverCapable` to recognize narrow desktop split-screen. */
  screenWidth?: number;
  /** Host devicePixelRatio (used for device-pixel scale quantization on non-Retina
   *  Windows displays so fractional transforms stay razor-sharp). */
  devicePixelRatio?: number;
  /** True when the opt-in 16:10 Widescreen Landscape Oval is active on a
   *  single-table widescreen monitor (>= 1100x600). Because the horizontal oval
   *  natively fills >= 1100x600 at 1:1 without needing the 1000px portrait
   *  stage, disabling portrait stage scaling prevents double-shrinking `vw`
   *  widths and keeps unscaled side-wing margins aligned 1:1. */
  landscapeOvalActive?: boolean;
}): DesktopTableFitResult {
  const mode = isDesktopTableSizeMode(input.mode) ? input.mode : 'auto';
  const preset = DESKTOP_TABLE_SIZE_PRESETS[mode];
  const vw = Number.isFinite(input.viewportWidth) ? input.viewportWidth : 0;
  const vh = Number.isFinite(input.viewportHeight) ? input.viewportHeight : 0;
  const sw = Number.isFinite(input.slotWidth) ? input.slotWidth : 0;
  const sh = Number.isFinite(input.slotHeight) ? input.slotHeight : 0;
  const screenW = Number.isFinite(input.screenWidth ?? 0) ? (input.screenWidth ?? 0) : 0;

  // Narrow desktop split-screen (481..768px wide, e.g. Windows half-screen snap
  // on 1080p @ 150% = 640px, 768p = 683px, 1080p @ 125% = 768px). Requires a
  // genuine desktop screen (>= 1024px) plus fine pointer + hover so phones,
  // iPads (<= 768px screen, coarse pointer), and mobile/tablet tests stay untouched.
  const isNarrowDesktopSplit =
    vw >= DESKTOP_SPLIT_SCREEN_MIN_VIEWPORT_W &&
    vw < DESKTOP_STAGE_MIN_VIEWPORT_W &&
    vh >= DESKTOP_STAGE_MIN_FINE_POINTER_H &&
    input.finePointer === true &&
    input.hoverCapable === true &&
    screenW >= DESKTOP_SPLIT_SCREEN_MIN_SCREEN_W;

  // Never alter phones, portrait tablets (<=768px), coarse-pointer phone landscape
  // (<=500px tall), or legacy mobile tile-view cells (which apply scale(0.5)).
  const minSlotW = input.allowCompactSlot
    ? 300
    : isNarrowDesktopSplit
      ? DESKTOP_SPLIT_SCREEN_MIN_VIEWPORT_W
      : DESKTOP_STAGE_MIN_VIEWPORT_W;
  const minViewportH = input.finePointer
    ? DESKTOP_STAGE_MIN_FINE_POINTER_H
    : DESKTOP_STAGE_MIN_VIEWPORT_H;
  const eligible =
    !input.disabled &&
    (vw >= DESKTOP_STAGE_MIN_VIEWPORT_W || isNarrowDesktopSplit) &&
    vh >= minViewportH &&
    sw >= minSlotW &&
    sh > 0;

  if (!eligible) {
    return {
      eligible: false,
      active: false,
      mode,
      scale: 1,
      stageWidthPx: sw,
      stageHeightPx: sh,
      stageClass: '',
      canonicalHeightPx: preset.canonicalHeightPx,
    };
  }

  if (input.landscapeOvalActive && !input.allowCompactSlot) {
    return {
      eligible: true,
      active: false,
      mode,
      scale: 1,
      stageWidthPx: sw,
      stageHeightPx: sh,
      stageClass: '',
      canonicalHeightPx: preset.canonicalHeightPx,
    };
  }

  const effectiveMinStageW = isNarrowDesktopSplit
    ? Math.max(preset.minStageWidthPx, DESKTOP_STAGE_MIN_VIEWPORT_W)
    : preset.minStageWidthPx;
  const minScale = input.allowCompactSlot ? DESKTOP_TILE_MIN_SCALE : DESKTOP_STAGE_MIN_SCALE;
  const rawScale = Math.min(
    preset.maxScale,
    sh / preset.canonicalHeightPx,
    sw / effectiveMinStageW
  );
  const clampedScale = Math.max(minScale, Math.min(preset.maxScale, rawScale));
  const scale = quantizeDesktopScale(
    clampedScale,
    preset.canonicalHeightPx,
    input.devicePixelRatio ?? 1,
    minScale,
    preset.maxScale
  );

  // On tall monitors in Auto/Regular where native 1:1 layout already has full
  // canonical height and width, keep native unscaled rendering (zero transform).
  // Narrow desktop split-screen windows (481..768px) always engage the canonical
  // desktop stage so <=768px mobile media queries cannot deform the table.
  const needsTransform =
    isNarrowDesktopSplit ||
    mode === 'compact' ||
    mode === 'large' ||
    mode === 'max' ||
    sh < preset.canonicalHeightPx ||
    sw < effectiveMinStageW ||
    Math.abs(scale - 1) > 0.005;

  if (!needsTransform) {
    return {
      eligible: true,
      active: false,
      mode,
      scale: 1,
      stageWidthPx: sw,
      stageHeightPx: sh,
      stageClass: '',
      canonicalHeightPx: preset.canonicalHeightPx,
    };
  }

  // Size the unscaled stage box to the exact slot divided by scale so
  // `stageHeightPx * scale <= sh` and `stageWidthPx * scale <= sw` ALWAYS hold
  // (preventing bottom ActionPanel/Hero clipping inside `overflow: hidden` 2x2
  // grid tiles or ultra-short 360px windows when clamped at `minScale`).
  const stageWidthPx = Math.max(1, Math.round(sw / scale));
  const stageHeightPx = Math.max(1, Math.round(sh / scale));

  return {
    eligible: true,
    active: true,
    mode,
    scale,
    stageWidthPx,
    stageHeightPx,
    stageClass: preset.stageClass,
    canonicalHeightPx: preset.canonicalHeightPx,
  };
}

export interface DesktopZoomHintState {
  readonly showHint: boolean;
  readonly reason: 'browser_zoom' | 'os_display_scale' | 'short_viewport' | null;
  readonly scalePct: number;
}

/**
 * Surface a one-time dismissible tip when desktop Auto-Fit is compressing
 * heavily (typically Windows 125%–150% DPI scaling, a 768p laptop, or a
 * player who previously pressed Ctrl+ trying to read cards).
 *
 * Distinguishes actual browser zoom (outerWidth / innerWidth ratio or
 * visualViewportScale) from Windows/Linux OS DPI display scaling so Windows
 * 150% DPI users are not given Ctrl+0 advice that does not apply to OS scaling.
 */
export function evaluateDesktopZoomHint(input: {
  fit: DesktopTableFitResult;
  dismissed: boolean;
  savedPreference?: DesktopFitDisplayPreference | null;
  devicePixelRatio?: number;
  screenHeight?: number;
  viewportHeight?: number;
  outerWidth?: number;
  innerWidth?: number;
  visualViewportScale?: number;
  isFullscreen?: boolean;
  /** Optional browser userAgent so Firefox (Gecko) Ctrl+ zoom — which scales
   *  devicePixelRatio without shrinking innerWidth relative to outerWidth — is
   *  classified accurately alongside Chromium/WebKit. */
  userAgent?: string;
}): DesktopZoomHintState {
  const scalePct = Math.round(input.fit.scale * 100);
  if (
    input.dismissed ||
    !input.fit.active ||
    input.fit.mode !== 'auto' ||
    input.fit.scale > DESKTOP_ZOOM_HINT_SCALE_THRESHOLD
  ) {
    return { showHint: false, reason: null, scalePct };
  }
  const dpr = input.devicePixelRatio ?? 1;
  const vvs = input.visualViewportScale ?? 1;
  const ua = input.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');
  const isFirefoxGecko = /Firefox\//i.test(ua) && !/Seamonkey\//i.test(ua);
  const hasWindowWidths =
    typeof input.outerWidth === 'number' &&
    typeof input.innerWidth === 'number' &&
    input.outerWidth > 0 &&
    input.innerWidth > 0;

  if (hasWindowWidths) {
    const ratio = input.outerWidth! / input.innerWidth!;
    // A docked browser sidebar / bookmarks panel / DevTools narrows innerWidth
    // relative to outerWidth even at 100% browser zoom (dpr <= 1.05, or exact 2x
    // Retina display with ratio < 1.75). Only classify ratio > 1.08 as browser
    // zoom when DPR corroborates zoom-in; zoomed-out ratio < 0.92 stays zoom.
    const retinaSidebar = Math.abs(dpr - 2) <= 0.05 && ratio < 1.75;
    const zoomedInByRatio = ratio > 1.08 && dpr > 1.05 && !retinaSidebar;
    // Firefox scales devicePixelRatio on Ctrl+ zoom while keeping outerWidth /
    // innerWidth near 1.0. Standard Windows OS scales are 1.25 / 1.5 / 1.75 / 2;
    // non-standard fractional DPR steps (1.1, 1.2, 1.33, 1.67, 1.8, 2.2, 2.4, etc.)
    // on Gecko strongly indicate Firefox page zoom rather than OS DPI scaling.
    const standardOsDpr =
      Math.abs(dpr - 1) <= 0.03 ||
      Math.abs(dpr - 1.25) <= 0.03 ||
      Math.abs(dpr - 1.5) <= 0.03 ||
      Math.abs(dpr - 1.75) <= 0.03 ||
      Math.abs(dpr - 2) <= 0.03 ||
      Math.abs(dpr - 2.5) <= 0.03 ||
      Math.abs(dpr - 3) <= 0.03;
    const firefoxPageZoom = isFirefoxGecko && dpr > 1.05 && !standardOsDpr;
    const browserZoomed =
      vvs > 1.05 || firefoxPageZoom || (!input.isFullscreen && (zoomedInByRatio || ratio < 0.92));
    if (browserZoomed) {
      return { showHint: true, reason: 'browser_zoom', scalePct };
    }
    const fractionalOsDpr = dpr > 1.05 && Math.abs(dpr - 2) > 0.05 && Math.abs(dpr - 3) > 0.05;
    const reason = fractionalOsDpr ? 'os_display_scale' : 'short_viewport';
    if (input.savedPreference != null) {
      return { showHint: false, reason: null, scalePct };
    }
    return {
      showHint: true,
      reason,
      scalePct,
    };
  }

  // Fallback when caller does not supply outerWidth/innerWidth: fractional DPR
  // strongly indicates browser zoom or OS scaling.
  const likelyZoomed =
    vvs > 1.05 || (dpr > 1.05 && Math.abs(dpr - 2) > 0.05 && Math.abs(dpr - 3) > 0.05);
  if (!likelyZoomed && input.savedPreference != null) {
    return { showHint: false, reason: null, scalePct };
  }
  return {
    showHint: true,
    reason: likelyZoomed ? 'browser_zoom' : 'short_viewport',
    scalePct,
  };
}

export interface DesktopDisplayDiagnostics {
  readonly viewport: string;
  readonly screen: string;
  readonly dpr: number;
  readonly visualViewportScale: number;
  readonly displayMode: 'pwa-standalone' | 'fullscreen' | 'browser-tab';
  readonly slot: string;
  readonly tableScaler: string;
  readonly desktopFitMode: DesktopTableSizeMode;
  readonly desktopFitActive: boolean;
  readonly desktopFitScale: number;
  readonly seats: number | null;
  readonly isTournament: boolean;
  readonly platform: string;
  readonly capturedAt: string;
}

export function buildDesktopDisplayDiagnostics(input: {
  viewportWidth: number;
  viewportHeight: number;
  screenWidth: number;
  screenHeight: number;
  dpr: number;
  visualViewportScale: number;
  isStandalonePwa: boolean;
  isFullscreen: boolean;
  slotWidth: number;
  slotHeight: number;
  scalerWidth: number;
  scalerHeight: number;
  fit: DesktopTableFitResult;
  seats: number | null;
  isTournament: boolean;
  platform: string;
  now?: Date;
}): DesktopDisplayDiagnostics {
  return {
    viewport: `${Math.round(input.viewportWidth)}x${Math.round(input.viewportHeight)}`,
    screen: `${Math.round(input.screenWidth)}x${Math.round(input.screenHeight)}`,
    dpr: Math.round(input.dpr * 100) / 100,
    visualViewportScale: Math.round(input.visualViewportScale * 100) / 100,
    displayMode: input.isFullscreen
      ? 'fullscreen'
      : input.isStandalonePwa
        ? 'pwa-standalone'
        : 'browser-tab',
    slot: `${Math.round(input.slotWidth)}x${Math.round(input.slotHeight)}`,
    tableScaler: `${Math.round(input.scalerWidth)}x${Math.round(input.scalerHeight)}`,
    desktopFitMode: input.fit.mode,
    desktopFitActive: input.fit.active,
    desktopFitScale: Math.round(input.fit.scale * 1000) / 1000,
    seats: input.seats,
    isTournament: input.isTournament,
    platform: input.platform || 'unknown',
    capturedAt: (input.now ?? new Date()).toISOString(),
  };
}

export function formatDesktopDisplayDiagnostics(d: DesktopDisplayDiagnostics): string {
  return [
    'Smarter.Poker Display Diagnostics',
    `Viewport: ${d.viewport} (Slot: ${d.slot})`,
    `Screen: ${d.screen} | DPR: ${d.dpr} | VisualScale: ${d.visualViewportScale}`,
    `Mode: ${d.displayMode} | Platform: ${d.platform}`,
    `Table Scaler: ${d.tableScaler} | Seats: ${d.seats ?? 'unknown'} | Type: ${d.isTournament ? 'Tournament' : 'Cash'}`,
    `Desktop Fit: ${d.desktopFitMode} (${d.desktopFitActive ? `scaled ${Math.round(d.desktopFitScale * 100)}%` : 'native 100%'})`,
    `Captured: ${d.capturedAt}`,
  ].join('\n');
}

// ─── SHARED DESKTOP SIZE PREFERENCE STORE ─────────────────────────────────────

const MODE_STORAGE_KEY = 'sp_desktop_table_size_v1';
const ZOOM_HINT_DISMISSED_KEY = 'sp_desktop_zoom_hint_dismissed_v1';
export const DESKTOP_FIT_PREF_STORAGE_KEY = 'ca_desktop_fit_pref_v1';

export type DesktopFitDisplayPreference = 'auto-fit' | 'native' | 'fullscreen';

const STANDARD_DPR_BUCKETS = [100, 125, 150, 175, 200, 225, 250, 300] as const;

export function isDesktopFitDisplayPreference(
  value: unknown
): value is DesktopFitDisplayPreference {
  return value === 'auto-fit' || value === 'native' || value === 'fullscreen';
}

/**
 * Normalize a devicePixelRatio into a stable percentage bucket string
 * (e.g. `1` -> `'100'`, `1.25` -> `'125'`, `1.5` -> `'150'`, `2` -> `'200'`).
 */
export function normalizeDprBucket(dpr?: number): string {
  const raw =
    typeof dpr === 'number'
      ? dpr
      : typeof window !== 'undefined'
        ? window.devicePixelRatio || 1
        : 1;
  if (!Number.isFinite(raw) || raw <= 0) return '100';
  const pct = raw * 100;
  for (const bucket of STANDARD_DPR_BUCKETS) {
    if (Math.abs(pct - bucket) <= 3) return String(bucket);
  }
  return String(Math.round(pct));
}

const modeListeners = new Set<() => void>();
const hintListeners = new Set<() => void>();
const fitPrefListeners = new Set<() => void>();

let cachedMode: DesktopTableSizeMode | null = null;
let cachedHintDismissed: boolean | null = null;
let cachedFitPrefs: Record<string, DesktopFitDisplayPreference> | null = null;
let fitPrefStorageListenerAttached = false;

function readStoredFitPrefs(): Record<string, DesktopFitDisplayPreference> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(DESKTOP_FIT_PREF_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, DesktopFitDisplayPreference> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (isDesktopFitDisplayPreference(v)) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function ensureFitPrefStorageListener(): void {
  if (fitPrefStorageListenerAttached || typeof window === 'undefined') return;
  fitPrefStorageListenerAttached = true;
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key === null || event.key === DESKTOP_FIT_PREF_STORAGE_KEY) {
      cachedFitPrefs = readStoredFitPrefs();
      for (const listener of fitPrefListeners) listener();
    }
    if (event.key === null || event.key === MODE_STORAGE_KEY) {
      cachedMode = readStoredMode();
      for (const listener of modeListeners) listener();
    }
    if (event.key === null || event.key === ZOOM_HINT_DISMISSED_KEY) {
      cachedHintDismissed = null;
      for (const listener of hintListeners) listener();
    }
  });
}

export function getDesktopFitPreferenceForDpr(dpr?: number): DesktopFitDisplayPreference | null {
  ensureFitPrefStorageListener();
  if (cachedFitPrefs === null) cachedFitPrefs = readStoredFitPrefs();
  const bucket = normalizeDprBucket(dpr);
  return cachedFitPrefs[bucket] ?? null;
}

export function setDesktopFitPreferenceForDpr(
  preference: DesktopFitDisplayPreference,
  dpr?: number
): void {
  if (!isDesktopFitDisplayPreference(preference)) return;
  ensureFitPrefStorageListener();
  const bucket = normalizeDprBucket(dpr);
  const current = cachedFitPrefs === null ? readStoredFitPrefs() : cachedFitPrefs;
  const next: Record<string, DesktopFitDisplayPreference> = {
    ...current,
    [bucket]: preference,
  };
  cachedFitPrefs = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(DESKTOP_FIT_PREF_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota / private-mode failures.
    }
  }
  for (const listener of fitPrefListeners) listener();
}

export function subscribeDesktopFitPreference(listener: () => void): () => void {
  ensureFitPrefStorageListener();
  fitPrefListeners.add(listener);
  return () => {
    fitPrefListeners.delete(listener);
  };
}

function readStoredMode(): DesktopTableSizeMode {
  if (typeof window === 'undefined') return 'auto';
  try {
    const raw = window.localStorage.getItem(MODE_STORAGE_KEY);
    return isDesktopTableSizeMode(raw) ? raw : 'auto';
  } catch {
    return 'auto';
  }
}

export function getDesktopTableSizeMode(): DesktopTableSizeMode {
  if (cachedMode === null) cachedMode = readStoredMode();
  return cachedMode;
}

export function setDesktopTableSizeMode(mode: DesktopTableSizeMode): void {
  const next = isDesktopTableSizeMode(mode) ? mode : 'auto';
  cachedMode = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(MODE_STORAGE_KEY, next);
    } catch {
      // Ignore storage quota / private-mode failures.
    }
  }
  for (const listener of modeListeners) listener();
}

export function cycleDesktopTableSizeMode(): DesktopTableSizeMode {
  const next = nextDesktopTableSizeMode(getDesktopTableSizeMode());
  setDesktopTableSizeMode(next);
  return next;
}

export function resetDesktopTableSizeMode(): void {
  setDesktopTableSizeMode('auto');
}

export function subscribeDesktopTableSizeMode(listener: () => void): () => void {
  modeListeners.add(listener);
  return () => {
    modeListeners.delete(listener);
  };
}

export function isDesktopZoomHintDismissed(): boolean {
  if (cachedHintDismissed !== null) return cachedHintDismissed;
  if (typeof window === 'undefined') return false;
  try {
    cachedHintDismissed = window.localStorage.getItem(ZOOM_HINT_DISMISSED_KEY) === '1';
  } catch {
    cachedHintDismissed = false;
  }
  return cachedHintDismissed;
}

export function dismissDesktopZoomHint(): void {
  cachedHintDismissed = true;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(ZOOM_HINT_DISMISSED_KEY, '1');
    } catch {
      // Ignore storage failures.
    }
  }
  for (const listener of hintListeners) listener();
}

export function resetDesktopZoomHintDismissed(): void {
  cachedHintDismissed = false;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(ZOOM_HINT_DISMISSED_KEY);
    } catch {
      // Ignore storage failures.
    }
  }
  for (const listener of hintListeners) listener();
}

export function subscribeDesktopZoomHintDismissed(listener: () => void): () => void {
  hintListeners.add(listener);
  return () => {
    hintListeners.delete(listener);
  };
}

/** Test-only reset for in-memory caches between Vitest cases. */
export function _resetDesktopTableFitStoreForTests(): void {
  cachedMode = null;
  cachedHintDismissed = null;
  cachedFitPrefs = null;
  deferredInstallPrompt = null;
  writeBootInstallPrompt(null);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(DESKTOP_FIT_PREF_STORAGE_KEY);
    } catch {
      // Ignore storage errors in tests.
    }
  }
}

// ─── DESKTOP PWA INSTALL PROMPT STORE ─────────────────────────────────────────

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
let installListenerAttached = false;
const installListeners = new Set<() => void>();

function notifyInstallListeners(): void {
  for (const listener of installListeners) listener();
}

type PwaBootWindow = Window & { __spDeferredInstallPrompt?: BeforeInstallPromptEvent | null };

function readBootInstallPrompt(): BeforeInstallPromptEvent | null {
  if (typeof window === 'undefined') return null;
  return (window as PwaBootWindow).__spDeferredInstallPrompt ?? null;
}

function writeBootInstallPrompt(value: BeforeInstallPromptEvent | null): void {
  if (typeof window === 'undefined') return;
  (window as PwaBootWindow).__spDeferredInstallPrompt = value;
}

export function ensureDesktopPwaInstallListener(): void {
  if (installListenerAttached || typeof window === 'undefined') return;
  installListenerAttached = true;
  const bootPrompt = readBootInstallPrompt();
  if (bootPrompt && !deferredInstallPrompt) {
    deferredInstallPrompt = bootPrompt;
  }
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event as BeforeInstallPromptEvent;
    writeBootInstallPrompt(deferredInstallPrompt);
    notifyInstallListeners();
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    writeBootInstallPrompt(null);
    notifyInstallListeners();
  });
}

export function isStandaloneDisplayMode(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function canInstallDesktopPwa(): boolean {
  if (!deferredInstallPrompt) {
    const bootPrompt = readBootInstallPrompt();
    if (bootPrompt) deferredInstallPrompt = bootPrompt;
  }
  return deferredInstallPrompt !== null && !isStandaloneDisplayMode();
}

export function subscribeDesktopPwaInstall(listener: () => void): () => void {
  ensureDesktopPwaInstallListener();
  installListeners.add(listener);
  return () => {
    installListeners.delete(listener);
  };
}

export async function promptDesktopPwaInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredInstallPrompt) {
    const bootPrompt = readBootInstallPrompt();
    if (bootPrompt) deferredInstallPrompt = bootPrompt;
  }
  const promptEvent = deferredInstallPrompt;
  if (!promptEvent) return 'unavailable';
  try {
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    return choice.outcome;
  } catch {
    return 'unavailable';
  } finally {
    if (deferredInstallPrompt === promptEvent) {
      deferredInstallPrompt = null;
    }
    if (readBootInstallPrompt() === promptEvent) {
      writeBootInstallPrompt(null);
    }
    notifyInstallListeners();
  }
}

// ─── CROSS-BROWSER SCALE QUANTIZATION, MEDIA QUERIES & HARDWARE THROTTLE ──────

/**
 * Quantizes the stage CSS transform scale to integer physical device pixels
 * along the canonical height axis on non-Retina / fractional-DPI monitors
 * (never exceeding `rawScale`, so `stageHeightPx * scale <= slotHeight` holds
 * strictly). Reduces DirectWrite / Skia subpixel blur on Windows Chrome/Edge/Firefox.
 */
export function quantizeDesktopScale(
  rawScale: number,
  canonicalHeightPx: number,
  devicePixelRatio = 1,
  minScale = DESKTOP_STAGE_MIN_SCALE,
  maxScale = 1.25
): number {
  const bounded = Math.max(minScale, Math.min(maxScale, rawScale));
  if (Math.abs(bounded - 1) <= 0.004) return 1;
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const denom = Math.max(1, canonicalHeightPx * dpr);
  // Floor to the nearest whole physical pixel so the scaled stage never grows
  // even 0.5px past the available slot height.
  const quantized = Math.floor(bounded * denom) / denom;
  const safe = Math.max(minScale, Math.min(maxScale, quantized));
  return Math.round(safe * 10000) / 10000;
}

type LegacyMediaQueryList = MediaQueryList & {
  addListener?: (listener: (ev: MediaQueryListEvent) => void) => void;
  removeListener?: (listener: (ev: MediaQueryListEvent) => void) => void;
};

/**
 * Cross-browser MediaQueryList subscription supporting modern `addEventListener`
 * and legacy `addListener` (Safari < 14 and older embedded WebViews).
 */
export function subscribeMediaQuery(
  mql: MediaQueryList | null | undefined,
  listener: () => void
): () => void {
  if (!mql) return () => {};
  const legacy = mql as LegacyMediaQueryList;
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', listener);
    return () => mql.removeEventListener('change', listener);
  }
  if (typeof legacy.addListener === 'function') {
    legacy.addListener(listener);
    return () => legacy.removeListener?.(listener);
  }
  return () => {};
}

export const DESKTOP_DISPLAY_REPAIR_EVENT = 'sp:desktop-display-repair';

/**
 * Broadcasts a 1-click zero-reload display repair event so useDesktopTableFit,
 * useProtectedCardLayout, and eager CardImage canvases re-measure and repaint
 * cleanly without reloading or interrupting the table WebSocket.
 */
export function triggerDesktopDisplayRepair(): void {
  resetDesktopTableSizeMode();
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(DESKTOP_DISPLAY_REPAIR_EVENT));
    } catch {
      // Ignore constrained environment failures.
    }
  }
}

let cachedSoftwareRenderer: boolean | null = null;

function detectSoftwareWebGLRenderer(): boolean {
  if (cachedSoftwareRenderer !== null) return cachedSoftwareRenderer;
  if (typeof document === 'undefined') {
    cachedSoftwareRenderer = false;
    return false;
  }
  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl) {
      cachedSoftwareRenderer = false;
      return false;
    }
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '')
      : String(gl.getParameter(gl.RENDERER) || '');
    cachedSoftwareRenderer =
      /swiftshader|llvmpipe|softpipe|microsoft basic render|mesa offscreen/i.test(renderer);
  } catch {
    cachedSoftwareRenderer = false;
  }
  return cachedSoftwareRenderer;
}

/**
 * Returns true when running in a multi-table tiled grid on a software renderer,
 * low-core/low-RAM host, or reduced-transparency OS preference so per-seat
 * backdrop-filter blurs auto-throttle to keep 60fps interaction responsiveness.
 */
export function shouldEnableReducedDesktopEffects(input?: {
  isTiledGrid?: boolean;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  prefersReducedTransparency?: boolean;
  softwareRenderer?: boolean;
}): boolean {
  const prefersReduced =
    input?.prefersReducedTransparency ??
    (typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-transparency: reduce)').matches === true);
  if (prefersReduced) return true;
  if (input?.softwareRenderer === true) return true;
  if (
    input?.softwareRenderer === undefined &&
    input?.isTiledGrid &&
    detectSoftwareWebGLRenderer()
  ) {
    return true;
  }
  if (!input?.isTiledGrid) return false;
  const cores =
    input.hardwareConcurrency ??
    (typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined);
  const mem =
    input.deviceMemory ??
    (typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory
      : undefined);
  return (
    (typeof cores === 'number' && cores > 0 && cores <= 2) ||
    (typeof mem === 'number' && mem > 0 && mem <= 4)
  );
}

// ─── ZERO-PII CLIENT LAYOUT HEALTH INSPECTOR ──────────────────────────────────

export interface DesktopLayoutHealthReport {
  readonly anomalyCount: number;
  readonly anomalies: readonly string[];
  readonly viewport: string;
  readonly dpr: number;
  readonly scale: number;
  readonly isFullscreen: boolean;
  readonly mode: DesktopTableSizeMode;
}

function rectIntersectionArea(a: DOMRect, b: DOMRect): number {
  const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return x * y;
}

/**
 * Lightweight, zero-PII DOM geometry sanity check for settled desktop tables:
 * detects clipped ActionPanel bottoms or hidden/severely-occluded in-hand
 * opponent card backs so unusual browser/OS/GPU regressions surface automatically.
 */
export function inspectDesktopTableLayoutHealth(
  pageRoot: HTMLElement | null,
  meta: {
    viewportWidth: number;
    viewportHeight: number;
    dpr: number;
    scale: number;
    isFullscreen: boolean;
    mode: DesktopTableSizeMode;
  }
): DesktopLayoutHealthReport {
  const anomalies: string[] = [];
  if (pageRoot && meta.viewportWidth > 0 && meta.viewportHeight > 0) {
    const actionPanel = pageRoot.querySelector<HTMLElement>('.action-panel');
    if (actionPanel) {
      const apRect = actionPanel.getBoundingClientRect();
      if (apRect.width > 0 && apRect.height > 0 && apRect.bottom > meta.viewportHeight + 6) {
        anomalies.push('action_panel_clipped_bottom');
      }
    }
    const obstacles = Array.from(
      pageRoot.querySelectorAll<HTMLElement>('.seat__info,.seat__bounty')
    )
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    const opponentFans = pageRoot.querySelectorAll<HTMLElement>(
      '.seat--in-hand .seat__cards--opponent:not(.seat__cards--revealed)'
    );
    for (const fan of opponentFans) {
      const rect = fan.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        anomalies.push('opponent_cards_collapsed');
        break;
      }
      if (
        rect.right < 2 ||
        rect.bottom < 2 ||
        rect.left > meta.viewportWidth - 2 ||
        rect.top > meta.viewportHeight - 2
      ) {
        anomalies.push('opponent_cards_offscreen');
        break;
      }
      const area = rect.width * rect.height;
      if (area > 0) {
        let maxOverlap = 0;
        for (const obs of obstacles) {
          const hit = rectIntersectionArea(rect, obs);
          if (hit > maxOverlap) maxOverlap = hit;
        }
        if (maxOverlap / area > 0.6) {
          anomalies.push('opponent_cards_occluded');
          break;
        }
      }
    }
  }
  return {
    anomalyCount: anomalies.length,
    anomalies,
    viewport: `${Math.round(meta.viewportWidth)}x${Math.round(meta.viewportHeight)}`,
    dpr: Math.round(meta.dpr * 100) / 100,
    scale: Math.round(meta.scale * 1000) / 1000,
    isFullscreen: meta.isFullscreen,
    mode: meta.mode,
  };
}

// ─── FULLSCREEN HELPERS (STANDARD + SAFARI WEBKIT + F11 DISPLAY-MODE) ─────────

type WebkitFullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type WebkitFullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

const FULLSCREEN_EXIT_ESC_GRACE_MS = 180;
let lastFullscreenExitAtMs = 0;

export function markFullscreenExitNow(nowMs = Date.now()): void {
  lastFullscreenExitAtMs = nowMs;
}

export function wasRecentFullscreenExit(nowMs = Date.now()): boolean {
  const delta = nowMs - lastFullscreenExitAtMs;
  return lastFullscreenExitAtMs > 0 && delta >= 0 && delta <= FULLSCREEN_EXIT_ESC_GRACE_MS;
}

export function _resetCrossBrowserFitStateForTests(): void {
  cachedSoftwareRenderer = null;
  lastFullscreenExitAtMs = 0;
}

export function isFullscreenSupported(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as WebkitFullscreenDocument;
  const root = document.documentElement as WebkitFullscreenElement | null;
  if (!root) return false;
  const hasApi =
    typeof root.requestFullscreen === 'function' ||
    typeof root.webkitRequestFullscreen === 'function';
  if (!hasApi) return false;
  // Respect Permissions-Policy / sandboxed iframe / iOS Safari restrictions.
  if (typeof doc.fullscreenEnabled === 'boolean') return doc.fullscreenEnabled;
  if (typeof doc.webkitFullscreenEnabled === 'boolean') return doc.webkitFullscreenEnabled;
  return true;
}

export function isDocumentFullscreen(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as WebkitFullscreenDocument;
  if (doc.fullscreenElement || doc.webkitFullscreenElement) return true;
  if (typeof window !== 'undefined' && window.matchMedia?.('(display-mode: fullscreen)').matches) {
    return true;
  }
  return false;
}

export async function toggleDocumentFullscreen(): Promise<boolean> {
  if (typeof document === 'undefined') return false;
  const doc = document as WebkitFullscreenDocument;
  const root = document.documentElement as WebkitFullscreenElement | null;
  try {
    if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') {
      await doc.exitFullscreen();
      return false;
    }
    if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === 'function') {
      await Promise.resolve(doc.webkitExitFullscreen());
      return false;
    }
    if (!isFullscreenSupported() || !root) return isDocumentFullscreen();
    if (typeof root.requestFullscreen === 'function') {
      await root.requestFullscreen();
      return true;
    }
    if (typeof root.webkitRequestFullscreen === 'function') {
      await Promise.resolve(root.webkitRequestFullscreen());
      return true;
    }
  } catch {
    // Fullscreen can be declined by sandboxed iframe or browser gesture rules.
  }
  return isDocumentFullscreen();
}
