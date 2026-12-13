/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  DESKTOP PREFERENCES, CUSTOM HOTKEYS, BET PRESETS & ANONYMOUS FIT TELEMETRY
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Account-scoped desktop table ergonomics persisted safely in localStorage
 * (corrupted/stale payloads are discarded silently without throwing, per
 * staleStorageIsReadSafelyOrDiscarded.test.ts; scoped per userId so shared
 * browsers never leak preferences across accounts).
 *
 * Kept strictly in the lazy table chunk (never imported from src/main.tsx) so
 * initial entry bundle size stays untouched.
 */

import analytics from './analytics';
import {
  DESKTOP_STAGE_MIN_VIEWPORT_W,
  resetDesktopTableSizeMode,
  resetDesktopZoomHintDismissed,
  type DesktopLayoutHealthReport,
  type DesktopTableFitResult,
  type DesktopZoomHintState,
} from './desktopTableFit';
import { clearStoredPopoutGeometries, type DesktopMultiTableLayoutMode } from './desktopMultiTable';

export interface DesktopHotkeys {
  readonly fold: string;
  readonly call: string;
  readonly raise: string;
  readonly allIn: string;
  readonly cheatSheet: string;
}

export interface DesktopPreferredSeats {
  /** Visual slot index (0 = Auto bottom-center, 1..5 = custom visual chair on 6-Max). */
  readonly 6: number;
  /** Visual slot index (0 = Auto bottom-center, 1..7 = custom visual chair on 8-Max). */
  readonly 8: number;
  /** Visual slot index (0 = Auto bottom-center, 1..8 = custom visual chair on 9-Max). */
  readonly 9: number;
}

export type DesktopFontScale = 'standard' | 'large' | 'xlarge';

export const DESKTOP_FONT_SCALE_LABELS: Readonly<Record<DesktopFontScale, string>> = {
  standard: 'Standard',
  large: 'Large',
  xlarge: 'Extra Large',
};

export interface DesktopPreferences {
  readonly hotkeys: DesktopHotkeys;
  /** Optional 4-element preflop BB multipliers (e.g. [2.5, 3, 3.5, 4]). Null uses controller defaults. */
  readonly customPreflopPresets: readonly number[] | null;
  /** Optional 4-element postflop pot percentages (e.g. [33, 50, 75, 100]). Null uses controller defaults. */
  readonly customPostflopPresets: readonly number[] | null;
  /** Show inline desktop Pot Odds % and SPR readout on ActionPanel. */
  readonly showPotOddsAndSpr: boolean;
  /** Focus an interactive multi-table pane automatically on desktop mouse hover. */
  readonly actOnHoveredTable: boolean;
  /** Opt-in horizontal landscape oval felt mode on wide desktop screens (>= 1100px). */
  readonly landscapeMode: boolean;
  /** Opt-in crisp high-contrast desktop deck and glare-safe felt styling. */
  readonly highContrastDeck: boolean;
  /** Collapsible widescreen (>= 1440px) left-wing tournament/session info dock. */
  readonly leftDockOpen: boolean;
  /** Opt-in safe Spacebar Check/Fold on hero turn (default false; never fires inside inputs/buttons). */
  readonly spacebarCheckFold: boolean;
  /** Opt-in Mouse Back/Forward side buttons (3/4) switch between open multi-table panes. */
  readonly mouseSideButtonSwitch: boolean;
  /** Explicit desktop multi-table grid layout override ('auto' | 'single' | '1x2' | '1x3' | '2x2'). */
  readonly multiTableLayoutMode: DesktopMultiTableLayoutMode;
  /** Preferred visual chair slot for desktop auto-rotation (0 = Auto bottom-center). */
  readonly preferredSeats: DesktopPreferredSeats;
  /** Desktop table typography scale ('standard' already applies crisp enlarged desktop sizing). */
  readonly desktopFontScale: DesktopFontScale;
}

export const DEFAULT_DESKTOP_HOTKEYS: DesktopHotkeys = {
  fold: 'f',
  call: 'c',
  raise: 'r',
  allIn: 'a',
  cheatSheet: '?',
};

export const DEFAULT_DESKTOP_PREFERRED_SEATS: DesktopPreferredSeats = {
  6: 0,
  8: 0,
  9: 0,
};

export const DEFAULT_DESKTOP_PREFERENCES: DesktopPreferences = {
  hotkeys: DEFAULT_DESKTOP_HOTKEYS,
  customPreflopPresets: null,
  customPostflopPresets: null,
  showPotOddsAndSpr: false,
  actOnHoveredTable: false,
  landscapeMode: false,
  highContrastDeck: false,
  leftDockOpen: false,
  spacebarCheckFold: false,
  mouseSideButtonSwitch: false,
  multiTableLayoutMode: 'auto',
  preferredSeats: DEFAULT_DESKTOP_PREFERRED_SEATS,
  desktopFontScale: 'standard',
};

const STORAGE_PREFIX = 'sp_desktop_prefs_v1';
const TELEMETRY_SESSION_KEY = 'sp_desktop_viewport_telemetry_sent_v1';

// Reserved keys that must never be bound as single-letter action hotkeys:
// Escape closes overlays; digits 1-4 own presets/table switch; m/b own mute/rabbit hunt;
// '.', ',', '=' own direct numeric bet typing while the raise panel is open.
const RESERVED_HOTKEYS = new Set([
  'escape',
  'enter',
  'tab',
  ' ',
  '1',
  '2',
  '3',
  '4',
  'm',
  'b',
  '.',
  ',',
  '=',
]);

function storageKeyFor(userId?: string | null): string {
  const clean = typeof userId === 'string' ? userId.trim() : '';
  if (!clean || clean === 'guest') return `${STORAGE_PREFIX}:anon`;
  return `${STORAGE_PREFIX}:${clean}`;
}

export function sanitizeHotkeyValue(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length !== 1) return fallback;
  if (RESERVED_HOTKEYS.has(trimmed)) return fallback;
  if (!/^[a-z?/;.,[\]-]$/.test(trimmed)) return fallback;
  return trimmed;
}

export function sanitizeHotkeys(raw: unknown): DesktopHotkeys {
  if (!raw || typeof raw !== 'object') return DEFAULT_DESKTOP_HOTKEYS;
  const rec = raw as Record<string, unknown>;
  const fold = sanitizeHotkeyValue(rec.fold, DEFAULT_DESKTOP_HOTKEYS.fold);
  const call = sanitizeHotkeyValue(rec.call, DEFAULT_DESKTOP_HOTKEYS.call);
  const raise = sanitizeHotkeyValue(rec.raise, DEFAULT_DESKTOP_HOTKEYS.raise);
  const allIn = sanitizeHotkeyValue(rec.allIn, DEFAULT_DESKTOP_HOTKEYS.allIn);
  const cheatSheet = sanitizeHotkeyValue(rec.cheatSheet, DEFAULT_DESKTOP_HOTKEYS.cheatSheet);
  // Guarantee uniqueness across all five bindings; any collision reverts to defaults.
  const unique = new Set([fold, call, raise, allIn, cheatSheet]);
  if (unique.size !== 5) return DEFAULT_DESKTOP_HOTKEYS;
  return { fold, call, raise, allIn, cheatSheet };
}

export function sanitizeCustomPresets(
  raw: unknown,
  kind: 'preflop' | 'postflop'
): readonly number[] | null {
  if (!Array.isArray(raw) || (raw.length !== 4 && raw.length !== 3)) return null;
  const max = kind === 'preflop' ? 100 : 1000;
  const parsed: number[] = [];
  for (const item of raw) {
    const n = Number(item);
    if (!Number.isFinite(n)) return null;
    parsed.push(n);
  }
  // Upgrade legacy Phase 3A fractional postflop arrays (e.g. [0.33, 0.5, 0.75])
  // into actionController.ts integer/decimal percentages ([33, 50, 75, 100]).
  let normalized = parsed;
  if (
    kind === 'postflop' &&
    parsed.every((n) => n >= 0.1 && n <= 2.5) &&
    parsed.some((n) => n < 1)
  ) {
    normalized = parsed.map((n) => Math.round(n * 100));
  }
  if (!normalized.every((n) => n >= 1 && n <= max)) return null;
  const rounded = normalized.map((n) => Math.round(n * 100) / 100);
  if (rounded.length === 4) return rounded;
  // Migrate legacy 3-slot stored presets to 4 slots so ActionPanel's
  // normalizeActionController (validBetPresets requires length === 4) accepts them.
  const last = rounded[rounded.length - 1];
  const fourth =
    kind === 'preflop'
      ? Math.min(max, Math.round((last + 0.5) * 100) / 100)
      : last < 100
        ? 100
        : Math.min(max, Math.round(last * 1.25 * 100) / 100);
  return [...rounded, fourth];
}

export function sanitizeMultiTableLayoutMode(raw: unknown): DesktopMultiTableLayoutMode {
  if (raw === 'auto' || raw === 'single' || raw === '1x2' || raw === '1x3' || raw === '2x2') {
    return raw;
  }
  return 'auto';
}

export function sanitizeDesktopFontScale(raw: unknown): DesktopFontScale {
  if (raw === 'standard' || raw === 'large' || raw === 'xlarge') return raw;
  return 'standard';
}

export function cycleDesktopFontScale(current: DesktopFontScale): DesktopFontScale {
  if (current === 'standard') return 'large';
  if (current === 'large') return 'xlarge';
  return 'standard';
}

export function sanitizePreferredSeats(raw: unknown): DesktopPreferredSeats {
  if (!raw || typeof raw !== 'object') return DEFAULT_DESKTOP_PREFERRED_SEATS;
  const rec = raw as Record<string, unknown>;
  const clampSeat = (val: unknown, max: number): number => {
    const n = Number(val);
    if (!Number.isInteger(n) || n < 0 || n >= max) return 0;
    return n;
  };
  return {
    6: clampSeat(rec[6] ?? rec['6'], 6),
    8: clampSeat(rec[8] ?? rec['8'], 8),
    9: clampSeat(rec[9] ?? rec['9'], 9),
  };
}

export function normalizeDesktopPreferences(raw: unknown): DesktopPreferences {
  if (!raw || typeof raw !== 'object') return DEFAULT_DESKTOP_PREFERENCES;
  const rec = raw as Record<string, unknown>;
  return {
    hotkeys: sanitizeHotkeys(rec.hotkeys),
    customPreflopPresets: sanitizeCustomPresets(rec.customPreflopPresets, 'preflop'),
    customPostflopPresets: sanitizeCustomPresets(rec.customPostflopPresets, 'postflop'),
    showPotOddsAndSpr: rec.showPotOddsAndSpr === true,
    actOnHoveredTable: rec.actOnHoveredTable === true,
    landscapeMode: rec.landscapeMode === true,
    highContrastDeck: rec.highContrastDeck === true,
    leftDockOpen: rec.leftDockOpen === true,
    spacebarCheckFold: rec.spacebarCheckFold === true,
    mouseSideButtonSwitch: rec.mouseSideButtonSwitch === true,
    multiTableLayoutMode: sanitizeMultiTableLayoutMode(rec.multiTableLayoutMode),
    preferredSeats: sanitizePreferredSeats(rec.preferredSeats),
    desktopFontScale: sanitizeDesktopFontScale(rec.desktopFontScale),
  };
}

// ─── EXTERNAL STORE (account-scoped cache + cross-component sync) ─────────────

const cachedByKey = new Map<string, DesktopPreferences>();
const listeners = new Set<() => void>();
let storageListenerAttached = false;

function notifyListeners(): void {
  for (const fn of [...listeners]) fn();
}

function handleDesktopPreferencesStorage(event: StorageEvent): void {
  if (event.key === null) {
    cachedByKey.clear();
    notifyListeners();
    return;
  }
  if (!event.key.startsWith(`${STORAGE_PREFIX}:`)) return;
  if (event.newValue === null) {
    cachedByKey.set(event.key, DEFAULT_DESKTOP_PREFERENCES);
  } else {
    try {
      cachedByKey.set(event.key, normalizeDesktopPreferences(JSON.parse(event.newValue)));
    } catch {
      cachedByKey.set(event.key, DEFAULT_DESKTOP_PREFERENCES);
    }
  }
  notifyListeners();
}

function attachStorageListener(): void {
  if (storageListenerAttached || typeof window === 'undefined') return;
  storageListenerAttached = true;
  window.addEventListener('storage', handleDesktopPreferencesStorage);
}

function detachStorageListener(): void {
  if (!storageListenerAttached || typeof window === 'undefined') return;
  storageListenerAttached = false;
  window.removeEventListener('storage', handleDesktopPreferencesStorage);
}

export function getDesktopPreferences(userId?: string | null): DesktopPreferences {
  const key = storageKeyFor(userId);
  const hit = cachedByKey.get(key);
  if (hit) return hit;
  if (typeof window === 'undefined') return DEFAULT_DESKTOP_PREFERENCES;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) {
      cachedByKey.set(key, DEFAULT_DESKTOP_PREFERENCES);
      return DEFAULT_DESKTOP_PREFERENCES;
    }
    const parsed = JSON.parse(raw);
    const normalized = normalizeDesktopPreferences(parsed);
    cachedByKey.set(key, normalized);
    return normalized;
  } catch {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Ignore storage cleanup errors.
    }
    cachedByKey.set(key, DEFAULT_DESKTOP_PREFERENCES);
    return DEFAULT_DESKTOP_PREFERENCES;
  }
}

export function setDesktopPreferences(
  next: DesktopPreferences,
  userId?: string | null
): DesktopPreferences {
  const key = storageKeyFor(userId);
  const normalized = normalizeDesktopPreferences(next);
  cachedByKey.set(key, normalized);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(key, JSON.stringify(normalized));
    } catch {
      // Ignore storage quota or private-mode failures.
    }
  }
  notifyListeners();
  return normalized;
}

export function updateDesktopPreferences(
  patch: Partial<DesktopPreferences>,
  userId?: string | null
): DesktopPreferences {
  const current = getDesktopPreferences(userId);
  return setDesktopPreferences(
    {
      ...current,
      ...patch,
      hotkeys: patch.hotkeys
        ? sanitizeHotkeys({ ...current.hotkeys, ...patch.hotkeys })
        : current.hotkeys,
      preferredSeats: patch.preferredSeats
        ? sanitizePreferredSeats({ ...current.preferredSeats, ...patch.preferredSeats })
        : current.preferredSeats,
    },
    userId
  );
}

/**
 * 1-click "Reset Desktop Layout" safe-mode recovery: clears table size preset,
 * zoom hint dismissal, remembered pop-out coordinates, custom hotkeys/presets,
 * and desktop layout toggles back to factory Auto defaults.
 */
export function resetAllDesktopPreferences(userId?: string | null): DesktopPreferences {
  resetDesktopTableSizeMode();
  resetDesktopZoomHintDismissed();
  clearStoredPopoutGeometries(userId);
  return setDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES, userId);
}

export function subscribeDesktopPreferences(listener: () => void): () => void {
  if (listeners.size === 0) attachStorageListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) detachStorageListener();
  };
}

export function _resetDesktopPreferencesStoreForTests(): void {
  cachedByKey.clear();
  listeners.clear();
  detachStorageListener();
  cachedFinePointer = null;
  finePointerListeners.clear();
  detachFinePointerListeners();
}

// ─── 2-IN-1 WINDOWS TOUCHSCREEN LAPTOP FINE-POINTER DETECTOR ──────────────────

let cachedFinePointer: boolean | null = null;
let finePointerListenersAttached = false;
const finePointerListeners = new Set<() => void>();

function handleFinePointerMove(e: PointerEvent): void {
  if (e.pointerType === 'mouse' || e.pointerType === 'pen') {
    if (cachedFinePointer !== true) {
      cachedFinePointer = true;
      for (const fn of [...finePointerListeners]) fn();
    }
  } else if (e.pointerType === 'touch') {
    if (cachedFinePointer !== false) {
      cachedFinePointer = false;
      for (const fn of [...finePointerListeners]) fn();
    }
  }
}

function detectInitialFinePointer(): boolean {
  if (typeof window === 'undefined') return false;
  const anyFine = window.matchMedia?.('(any-pointer: fine)').matches === true;
  const fine = window.matchMedia?.('(pointer: fine)').matches === true;
  const hoverCapable =
    window.matchMedia?.('(any-hover: hover)').matches === true ||
    window.matchMedia?.('(hover: hover)').matches === true;
  return (anyFine || fine) && (hoverCapable || window.innerWidth >= DESKTOP_STAGE_MIN_VIEWPORT_W);
}

function attachFinePointerListeners(): void {
  if (finePointerListenersAttached || typeof window === 'undefined') return;
  finePointerListenersAttached = true;
  window.addEventListener('pointermove', handleFinePointerMove, { passive: true });
}

function detachFinePointerListeners(): void {
  if (!finePointerListenersAttached || typeof window === 'undefined') return;
  finePointerListenersAttached = false;
  window.removeEventListener('pointermove', handleFinePointerMove);
}

export function hasDesktopFinePointer(): boolean {
  if (cachedFinePointer === null) {
    cachedFinePointer = detectInitialFinePointer();
  }
  return cachedFinePointer;
}

export function subscribeDesktopFinePointer(listener: () => void): () => void {
  attachFinePointerListeners();
  finePointerListeners.add(listener);
  return () => {
    finePointerListeners.delete(listener);
    if (finePointerListeners.size === 0) detachFinePointerListeners();
  };
}

// ─── ANONYMOUS BUCKETED VIEWPORT / DPI TELEMETRY (ZERO PII) ───────────────────

export interface BucketedViewportTelemetry {
  readonly widthBucket: '<=1024' | '1025-1280' | '1281-1440' | '1441-1920' | '>1920';
  readonly heightBucket: '<=600' | '601-720' | '721-900' | '>900';
  readonly dprBucket: '1' | '1.25' | '1.5' | '1.75' | '2' | 'other';
  readonly scaleBucket: 'native' | '80-99' | '65-79' | '<65';
  readonly sizeMode: DesktopTableFitResult['mode'];
  readonly hintReason: DesktopZoomHintState['reason'] | 'none';
}

export function buildBucketedViewportTelemetry(input: {
  viewportWidth: number;
  viewportHeight: number;
  dpr: number;
  fit: DesktopTableFitResult;
  hintReason: DesktopZoomHintState['reason'];
}): BucketedViewportTelemetry {
  const vw = input.viewportWidth;
  const vh = input.viewportHeight;
  const widthBucket: BucketedViewportTelemetry['widthBucket'] =
    vw <= 1024
      ? '<=1024'
      : vw <= 1280
        ? '1025-1280'
        : vw <= 1440
          ? '1281-1440'
          : vw <= 1920
            ? '1441-1920'
            : '>1920';
  const heightBucket: BucketedViewportTelemetry['heightBucket'] =
    vh <= 600 ? '<=600' : vh <= 720 ? '601-720' : vh <= 900 ? '721-900' : '>900';
  const dpr = input.dpr;
  const dprBucket: BucketedViewportTelemetry['dprBucket'] =
    Math.abs(dpr - 1) <= 0.05
      ? '1'
      : Math.abs(dpr - 1.25) <= 0.06
        ? '1.25'
        : Math.abs(dpr - 1.5) <= 0.06
          ? '1.5'
          : Math.abs(dpr - 1.75) <= 0.06
            ? '1.75'
            : Math.abs(dpr - 2) <= 0.06
              ? '2'
              : 'other';
  const pct = Math.round(input.fit.scale * 100);
  const scaleBucket: BucketedViewportTelemetry['scaleBucket'] =
    !input.fit.active || pct >= 100 ? 'native' : pct >= 80 ? '80-99' : pct >= 65 ? '65-79' : '<65';

  return {
    widthBucket,
    heightBucket,
    dprBucket,
    scaleBucket,
    sizeMode: input.fit.mode,
    hintReason: input.hintReason ?? 'none',
  };
}

/**
 * Emits anonymous, bucketed desktop viewport/DPI telemetry at most once per
 * browser session via existing consent-gated first-party analytics (zero PII).
 */
export function recordDesktopViewportTelemetryOnce(input: {
  viewportWidth: number;
  viewportHeight: number;
  dpr: number;
  fit: DesktopTableFitResult;
  hintReason: DesktopZoomHintState['reason'];
}): BucketedViewportTelemetry | null {
  if (typeof window === 'undefined' || !input.fit.eligible) return null;
  try {
    if (window.sessionStorage.getItem(TELEMETRY_SESSION_KEY) === '1') return null;
    window.sessionStorage.setItem(TELEMETRY_SESSION_KEY, '1');
  } catch {
    // Proceed in memory if sessionStorage is unavailable.
  }
  const payload = buildBucketedViewportTelemetry(input);
  try {
    analytics.capture('desktop_table_viewport_fit', { ...payload });
  } catch {
    // Never fail table rendering on analytics.
  }
  try {
    window.dispatchEvent(new CustomEvent('sp:desktop-viewport-telemetry', { detail: payload }));
  } catch {
    // Ignore CustomEvent failures in constrained environments.
  }
  return payload;
}

const ANOMALY_TELEMETRY_SESSION_KEY = 'sp_desktop_layout_anomaly_sent_v1';

/**
 * Emits a sampled, zero-PII desktop layout-health anomaly event at most once
 * per browser session when a settled desktop table detects clipped action controls
 * or occluded/collapsed in-hand opponent cards.
 */
export function recordDesktopLayoutAnomalyOnce(
  report: DesktopLayoutHealthReport
): DesktopLayoutHealthReport | null {
  if (typeof window === 'undefined' || report.anomalyCount <= 0) return null;
  try {
    if (window.sessionStorage.getItem(ANOMALY_TELEMETRY_SESSION_KEY) === '1') return null;
    window.sessionStorage.setItem(ANOMALY_TELEMETRY_SESSION_KEY, '1');
  } catch {
    // Proceed in memory if sessionStorage is unavailable.
  }
  try {
    analytics.capture('desktop_layout_health_anomaly', {
      anomalies: report.anomalies.join(','),
      anomalyCount: report.anomalyCount,
      viewport: report.viewport,
      dpr: report.dpr,
      scale: report.scale,
      isFullscreen: report.isFullscreen,
      mode: report.mode,
    });
  } catch {
    // Never fail table rendering on analytics.
  }
  try {
    window.dispatchEvent(new CustomEvent('sp:desktop-layout-anomaly', { detail: report }));
  } catch {
    // Ignore CustomEvent failures in constrained environments.
  }
  return report;
}
