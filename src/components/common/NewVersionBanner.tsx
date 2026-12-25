/**
 * NEW VERSION AVAILABLE (2026-12-01; 4-hour prompt cooldown 2026-12-11;
 * UX, table deferral, settle grace, auto-dismiss & tab dedupe 2026-12-12).
 *
 * Measured 2026-12-01: the owner's open Club Arena tabs were running builds
 * up to three days old, so every fix published in between missed them until
 * someone reloaded by hand. Chunk recovery (src/utils/lazyWithRetry.ts) only
 * replaces a document whose chunks actually fail; a tab that keeps working on
 * an old build was never told a newer one exists.
 *
 * This compares the running build (src/lib/buildIdentity.ts) with the build
 * production serves (readServedBuildInfo, the one build-info.json reader chunk
 * recovery uses), only at natural moments: page load, the tab becoming
 * visible, the browser coming back online, and at most once per
 * NEW_VERSION_CHECK_FLOOR_MS while visible. Never while hidden. Fresh answers
 * are shared across open tabs via BroadcastChannel (BUILD_INFO_TAB_CHANNEL)
 * and localStorage so multi-tab players make one check per interval.
 *
 * When a newer build is served, the visible top-anchored banner (below
 * #global-header and --mtt-ticker-h so bottom waitlist and table controls are
 * never covered) is strictly limited to at most once every
 * NEW_VERSION_PROMPT_COOLDOWN_MS (4 hours) across builds, tabs, dismissals and
 * reloads. It waits out fresh-load grace (NEW_VERSION_FRESH_LOAD_GRACE_MS) and
 * CDN propagation grace (NEW_VERSION_BUILD_SETTLE_MS from `built_at`), stays
 * deferred while any live table is open (surfacing in the lobby once tables
 * close, and hiding immediately if a table opens), auto-dismisses after
 * NEW_VERSION_AUTO_DISMISS_MS (pausing on hover/focus), and dismisses on
 * Escape.
 *
 * It reloads on its own ONLY when nobody can lose anything: the tab is hidden,
 * or it returns after at least NEW_VERSION_AWAY_RELOAD_MS hidden, AND no table
 * is open (src/lib/liveTableHold.ts, tables stay live on every route), AND no
 * page holds unsaved work (src/lib/navigationGuard.ts), AND the route is not a
 * cashier route. It never loops: the SHA a reload was made for is kept in
 * sessionStorage, and if the reloaded document is still not that build (CDN
 * lag) it does not reload on its own for that SHA again.
 *
 * Native builds skip all of this: Capacitor OTA owns their updates.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { IS_NATIVE_BUILD } from '../../lib/appBase';
import { DEV_BUILD_ID, runningBuildId } from '../../lib/buildIdentity';
import { hasLiveTables, onLiveTableHoldChange } from '../../lib/liveTableHold';
import { hasUnsavedWork } from '../../lib/navigationGuard';
import {
  BUILD_INFO_TAB_CHANNEL,
  openTabChannel,
  sharedAnswerIsFresh,
  type TabChannel,
} from '../../lib/tabShare';
import { hardReload, readServedBuildInfo, type ServedBuildInfo } from '../../utils/lazyWithRetry';

export const NEW_VERSION_CHECK_FLOOR_MS = 10 * 60_000;
export const NEW_VERSION_AWAY_RELOAD_MS = 5 * 60_000;
export const NEW_VERSION_PROMPT_COOLDOWN_MS = 4 * 60 * 60_000;
export const NEW_VERSION_FRESH_LOAD_GRACE_MS = 2 * 60_000;
export const NEW_VERSION_BUILD_SETTLE_MS = 2 * 60_000;
export const NEW_VERSION_AUTO_DISMISS_MS = 20_000;
export const NEW_VERSION_RELOADED_FOR_KEY = 'ca-new-version-reloaded-for';
export const NEW_VERSION_LAST_PROMPT_AT_KEY = 'ca-new-version-last-prompt-at';
export const NEW_VERSION_LAST_CHECK_KEY = 'ca-new-version-last-check';

const PROTECTED_ROUTE =
  /\/(cashier|wallet|settlement|credit-admin|financial-admin|finance|financials|create-table)(?:[-/]|$)/;
const TABLE_ROUTE = /\/table(?:\/|$)/;

interface SharedBuildInfoMessage {
  kind: 'served-build-info';
  v: 1;
  sha: string;
  builtAt: number | null;
  readAt: number;
}

export interface NewVersionPromptRecord {
  at: number;
  tabId: string | null;
  kind: 'open' | 'dismiss';
}

let nextBannerTabSeq = 0;
function makeBannerTabId(): string {
  nextBannerTabSeq += 1;
  const seq = String(nextBannerTabSeq).padStart(6, '0');
  const webCrypto = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (webCrypto && typeof webCrypto.randomUUID === 'function') {
    return `nv-${seq}-${webCrypto.randomUUID().slice(0, 8)}`;
  }
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    webCrypto.getRandomValues(buf);
    return `nv-${seq}-${buf[0].toString(36)}`;
  }
  return `nv-${seq}-${Date.now().toString(36)}`;
}

function tabIsHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function isLiveTableActive(): boolean {
  return hasLiveTables() || TABLE_ROUTE.test(window.location.pathname);
}

/**
 * Parses a stored prompt cooldown record. Supports both the current structured
 * `{ at, tabId, kind }` JSON payload and legacy plain numeric timestamp strings
 * (treated as `kind: 'dismiss', tabId: null` for backwards compatibility).
 */
export function parsePromptRecord(raw: string | null): NewVersionPromptRecord | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object') return null;
      const at = parsed.at;
      if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) return null;
      const kind = parsed.kind === 'open' ? 'open' : parsed.kind === 'dismiss' ? 'dismiss' : null;
      if (kind === null) return null;
      const tabId =
        typeof parsed.tabId === 'string' && parsed.tabId.trim() !== '' ? parsed.tabId.trim() : null;
      return { at, tabId, kind };
    } catch {
      return null;
    }
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0
    ? { at: parsed, tabId: null, kind: 'dismiss' }
    : null;
}

export function parsePromptTimestamp(raw: string | null): number | null {
  return parsePromptRecord(raw)?.at ?? null;
}

function parseSharedBuildInfo(data: unknown): SharedBuildInfoMessage | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  if (m.kind !== 'served-build-info' || m.v !== 1) return null;
  if (typeof m.sha !== 'string' || m.sha.trim() === '') return null;
  if (
    m.builtAt !== null &&
    (typeof m.builtAt !== 'number' || !Number.isFinite(m.builtAt) || m.builtAt < 0)
  ) {
    return null;
  }
  if (typeof m.readAt !== 'number' || !Number.isFinite(m.readAt) || m.readAt < 0) return null;
  return {
    kind: 'served-build-info',
    v: 1,
    sha: m.sha.trim(),
    builtAt: m.builtAt,
    readAt: m.readAt,
  };
}

function readCachedBuildInfo(): SharedBuildInfoMessage | null {
  try {
    const raw = localStorage.getItem(NEW_VERSION_LAST_CHECK_KEY);
    if (!raw) return null;
    return parseSharedBuildInfo(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writeCachedBuildInfo(msg: SharedBuildInfoMessage): void {
  try {
    localStorage.setItem(NEW_VERSION_LAST_CHECK_KEY, JSON.stringify(msg));
  } catch {
    /* storage unavailable: tabs still check normally */
  }
}

function canAdoptSharedInfo(msg: SharedBuildInfoMessage, mountedAt: number): boolean {
  if (!sharedAnswerIsFresh(msg.readAt, NEW_VERSION_CHECK_FLOOR_MS)) return false;
  // A pre-boot cache entry naming a different SHA could predate a deploy that
  // this freshly opened tab ALREADY loaded; never treat it as newer without
  // asking production directly.
  if (msg.sha !== runningBuildId() && msg.readAt < mountedAt) return false;
  return true;
}

function reloadedFor(): string | null {
  try {
    return sessionStorage.getItem(NEW_VERSION_RELOADED_FOR_KEY);
  } catch {
    return null;
  }
}

function reloadInto(sha: string, force = false): void {
  try {
    sessionStorage.setItem(NEW_VERSION_RELOADED_FOR_KEY, sha);
  } catch {
    /* storage unavailable: the reload still happens once, by hand or here */
  }
  // Cache-busting hardReload defeats CDN s-maxage / stale-while-revalidate HTML
  // and sw-bus.js shell cache so the reloaded document actually fetches the new
  // build rather than landing back on the old build with the guard spent.
  void hardReload(undefined, force ? { force: true } : undefined);
}

/** Why an automatic reload into `sha` must not happen now, or null when it may. */
export function autoReloadBlocker(
  sha: string
): 'live-table' | 'unsaved-work' | 'cashier' | 'already-reloaded' | null {
  if (isLiveTableActive()) return 'live-table';
  if (hasUnsavedWork()) return 'unsaved-work';
  if (PROTECTED_ROUTE.test(window.location.pathname)) return 'cashier';
  if (reloadedFor() === sha) return 'already-reloaded';
  return null;
}

function NewVersionWatcher() {
  const [served, setServed] = useState<string | null>(null);
  const [promptVisible, setPromptVisible] = useState(false);
  const servedRef = useRef<string | null>(null);
  const servedBuiltAtRef = useRef<number | null>(null);
  const dismissedRef = useRef<string | null>(null);
  const promptVisibleRef = useRef(false);
  const promptOpenedAtRef = useRef<number | null>(null);
  const tabIdRef = useRef<string>(makeBannerTabId());
  const fallbackLastPromptAtRef = useRef<number | null>(null);
  const mountedAtRef = useRef(Date.now());
  const lastCheckAt = useRef(Number.NEGATIVE_INFINITY);
  const hiddenSince = useRef<number | null>(null);
  const inFlight = useRef(false);
  const interactingRef = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const graceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoDismissTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const channelRef = useRef<TabChannel | null>(null);
  const mounted = useRef(false);
  const effectGenRef = useRef(0);
  const bannerRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const readLastPromptAt = useCallback((): number | null => {
    try {
      const stored = parsePromptTimestamp(localStorage.getItem(NEW_VERSION_LAST_PROMPT_AT_KEY));
      const fallback = fallbackLastPromptAtRef.current;
      if (stored !== null && fallback !== null) return Math.max(stored, fallback);
      return stored ?? fallback;
    } catch {
      return fallbackLastPromptAtRef.current;
    }
  }, []);

  const recordPromptAt = useCallback((now: number, kind: 'open' | 'dismiss'): void => {
    fallbackLastPromptAtRef.current = now;
    try {
      const payload: NewVersionPromptRecord = {
        at: now,
        tabId: tabIdRef.current,
        kind,
      };
      localStorage.setItem(NEW_VERSION_LAST_PROMPT_AT_KEY, JSON.stringify(payload));
    } catch {
      /* in-memory fallback already records `now` */
    }
  }, []);

  const isPromptCoolingDown = useCallback(
    (now: number): boolean => {
      const last = readLastPromptAt();
      if (last === null) return false;
      const elapsed = now - last;
      // Ignore future timestamps (e.g. system clock stepped backwards) so the
      // banner cannot be locked out indefinitely.
      return elapsed >= 0 && elapsed < NEW_VERSION_PROMPT_COOLDOWN_MS;
    },
    [readLastPromptAt]
  );

  const clearGraceTimer = useCallback(() => {
    if (graceTimer.current !== null) clearTimeout(graceTimer.current);
    graceTimer.current = null;
  }, []);

  const clearAutoDismissTimer = useCallback(() => {
    if (autoDismissTimer.current !== null) clearTimeout(autoDismissTimer.current);
    autoDismissTimer.current = null;
  }, []);

  const hidePrompt = useCallback(() => {
    clearGraceTimer();
    clearAutoDismissTimer();
    const active =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    const focusInsideBanner = Boolean(active && bannerRef.current?.contains(active));
    const restoreTarget = previousFocusRef.current;
    previousFocusRef.current = null;
    interactingRef.current = false;
    promptVisibleRef.current = false;
    promptOpenedAtRef.current = null;
    setPromptVisible(false);
    if (focusInsideBanner) {
      if (
        restoreTarget &&
        restoreTarget.isConnected &&
        !bannerRef.current?.contains(restoreTarget)
      ) {
        restoreTarget.focus();
      } else {
        active?.blur();
      }
    }
  }, [clearAutoDismissTimer, clearGraceTimer]);

  const armAutoDismiss = useCallback(() => {
    clearAutoDismissTimer();
    if (!mounted.current || !promptVisibleRef.current || interactingRef.current || tabIsHidden()) {
      return;
    }
    autoDismissTimer.current = setTimeout(() => {
      autoDismissTimer.current = null;
      if (!mounted.current || !promptVisibleRef.current || interactingRef.current) return;
      hidePrompt();
    }, NEW_VERSION_AUTO_DISMISS_MS);
  }, [clearAutoDismissTimer, hidePrompt]);

  const promptWaitMs = useCallback((now: number): number => {
    const freshWait = Math.max(0, mountedAtRef.current + NEW_VERSION_FRESH_LOAD_GRACE_MS - now);
    const builtAt = servedBuiltAtRef.current;
    // Ignore future-skewed server clocks (builtAt > now) so a client clock
    // behind UTC can never lock out update notifications indefinitely.
    const settleWait =
      builtAt !== null && builtAt <= now
        ? Math.max(0, builtAt + NEW_VERSION_BUILD_SETTLE_MS - now)
        : 0;
    return Math.max(freshWait, settleWait);
  }, []);

  const tryShowPrompt = useCallback(() => {
    clearGraceTimer();
    // Only show when visible, no live table is open, not already showing,
    // past fresh-load & CDN settle grace, and outside the 4-hour cooldown.
    if (
      !mounted.current ||
      tabIsHidden() ||
      promptVisibleRef.current ||
      servedRef.current === null ||
      isLiveTableActive()
    ) {
      return;
    }
    const now = Date.now();
    if (isPromptCoolingDown(now)) return;
    const wait = promptWaitMs(now);
    if (wait > 0) {
      graceTimer.current = setTimeout(() => {
        graceTimer.current = null;
        tryShowPrompt();
      }, wait);
      return;
    }
    recordPromptAt(now, 'open');
    promptVisibleRef.current = true;
    promptOpenedAtRef.current = now;
    setPromptVisible(true);
    armAutoDismiss();
  }, [armAutoDismiss, clearGraceTimer, isPromptCoolingDown, promptWaitMs, recordPromptAt]);

  const autoReload = useCallback((sha: string): boolean => {
    if (dismissedRef.current === sha) return false;
    if (autoReloadBlocker(sha) !== null) return false;
    reloadInto(sha);
    return true;
  }, []);

  const applyServedInfo = useCallback(
    (info: ServedBuildInfo, readAt: number, awayMs: number) => {
      lastCheckAt.current = readAt;
      if (info.sha === runningBuildId()) {
        servedRef.current = null;
        servedBuiltAtRef.current = null;
        setServed(null);
        hidePrompt();
        return;
      }
      servedRef.current = info.sha;
      servedBuiltAtRef.current = info.builtAt;
      setServed(info.sha);
      if ((tabIsHidden() || awayMs >= NEW_VERSION_AWAY_RELOAD_MS) && autoReload(info.sha)) {
        return;
      }
      tryShowPrompt();
    },
    [autoReload, hidePrompt, tryShowPrompt]
  );

  const check = useCallback(
    async (awayMs: number): Promise<void> => {
      if (tabIsHidden() || inFlight.current) return;
      if (Date.now() - lastCheckAt.current < NEW_VERSION_CHECK_FLOOR_MS) return;
      const cached = readCachedBuildInfo();
      if (
        cached !== null &&
        cached.readAt > lastCheckAt.current &&
        canAdoptSharedInfo(cached, mountedAtRef.current)
      ) {
        applyServedInfo({ sha: cached.sha, builtAt: cached.builtAt }, cached.readAt, awayMs);
        return;
      }
      const gen = effectGenRef.current;
      const readAt = Date.now();
      inFlight.current = true;
      let info: ServedBuildInfo | null;
      try {
        info = await readServedBuildInfo();
      } finally {
        if (gen === effectGenRef.current) inFlight.current = false;
      }
      if (!mounted.current || gen !== effectGenRef.current) return;
      // Unreadable says nothing about staleness and must not burn the 10-minute
      // floor (so a subsequent `online` event right after wake still checks).
      if (info === null) {
        if (awayMs >= NEW_VERSION_AWAY_RELOAD_MS && servedRef.current !== null) {
          autoReload(servedRef.current);
        }
        return;
      }
      // Another tab may have broadcast a fresher answer while this fetch was in
      // flight; never overwrite it with our older read.
      if (readAt <= lastCheckAt.current) {
        if (awayMs >= NEW_VERSION_AWAY_RELOAD_MS && servedRef.current !== null) {
          autoReload(servedRef.current);
        }
        return;
      }
      const shared: SharedBuildInfoMessage = {
        kind: 'served-build-info',
        v: 1,
        sha: info.sha,
        builtAt: info.builtAt,
        readAt,
      };
      writeCachedBuildInfo(shared);
      channelRef.current?.post(shared);
      applyServedInfo(info, readAt, awayMs);
    },
    [applyServedInfo, autoReload]
  );

  const schedule = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    if (!mounted.current || tabIsHidden()) return;
    const base = Number.isFinite(lastCheckAt.current) ? lastCheckAt.current : Date.now();
    const wait = Math.max(0, base + NEW_VERSION_CHECK_FLOOR_MS - Date.now());
    timer.current = setTimeout(() => {
      timer.current = null;
      void check(0).finally(schedule);
    }, wait);
  }, [check]);

  useEffect(() => {
    const gen = ++effectGenRef.current;
    mounted.current = true;
    inFlight.current = false;
    mountedAtRef.current = Date.now();
    const run = (awayMs: number) => {
      void check(awayMs).finally(() => {
        if (mounted.current && gen === effectGenRef.current) schedule();
      });
    };
    const onVisibility = () => {
      if (tabIsHidden()) {
        hiddenSince.current = Date.now();
        interactingRef.current = false;
        if (timer.current !== null) clearTimeout(timer.current);
        timer.current = null;
        clearGraceTimer();
        clearAutoDismissTimer();
        if (servedRef.current !== null) autoReload(servedRef.current);
        return;
      }
      const away = hiddenSince.current === null ? 0 : Date.now() - hiddenSince.current;
      hiddenSince.current = null;
      if (promptVisibleRef.current) armAutoDismiss();
      // Inside the check floor, a newer build already known still counts.
      if (
        servedRef.current !== null &&
        Date.now() - lastCheckAt.current < NEW_VERSION_CHECK_FLOOR_MS
      ) {
        if (away >= NEW_VERSION_AWAY_RELOAD_MS && autoReload(servedRef.current)) {
          return;
        }
        tryShowPrompt();
      }
      run(away);
    };
    const onOnline = () => run(0);
    const onSharedBuildInfo = (data: unknown) => {
      if (!mounted.current || gen !== effectGenRef.current) return;
      const msg = parseSharedBuildInfo(data);
      if (!msg || msg.readAt <= lastCheckAt.current) return;
      if (!canAdoptSharedInfo(msg, mountedAtRef.current)) return;
      applyServedInfo({ sha: msg.sha, builtAt: msg.builtAt }, msg.readAt, 0);
      schedule();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === NEW_VERSION_LAST_CHECK_KEY && event.newValue) {
        try {
          onSharedBuildInfo(JSON.parse(event.newValue));
        } catch {
          /* ignore malformed storage payloads from other tabs */
        }
        return;
      }
      if (event.key !== NEW_VERSION_LAST_PROMPT_AT_KEY || !promptVisibleRef.current) return;
      const record = parsePromptRecord(event.newValue);
      if (record === null || promptOpenedAtRef.current === null) return;
      if (record.tabId !== null && record.tabId === tabIdRef.current && record.kind === 'open') {
        return;
      }
      if (record.kind === 'dismiss') {
        if (record.at >= promptOpenedAtRef.current) {
          hidePrompt();
        }
        return;
      }
      // Same-millisecond `open` claim from another tab: pick a single
      // deterministic winner (lexicographically smaller tabId stays visible)
      // so two simultaneously opening tabs never mutually hide each other.
      if (record.at > promptOpenedAtRef.current) {
        hidePrompt();
      } else if (
        record.at === promptOpenedAtRef.current &&
        (record.tabId === null || record.tabId < tabIdRef.current)
      ) {
        hidePrompt();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.key !== 'Escape' ||
        !promptVisibleRef.current ||
        servedRef.current === null
      ) {
        return;
      }
      // Never hijack Escape when a modal dialog is open; closing the modal must
      // not silently dismiss the update banner or burn its 4-hour cooldown.
      if (typeof document !== 'undefined' && document.querySelector('[aria-modal="true"]')) {
        return;
      }
      dismissedRef.current = servedRef.current;
      recordPromptAt(Date.now(), 'dismiss');
      hidePrompt();
    };
    const syncLiveTableState = (held: boolean) => {
      if (!mounted.current || gen !== effectGenRef.current) return;
      if (held || isLiveTableActive()) {
        if (promptVisibleRef.current) hidePrompt();
        else clearGraceTimer();
        return;
      }
      if (servedRef.current === null) return;
      if (tabIsHidden()) {
        autoReload(servedRef.current);
      } else {
        tryShowPrompt();
      }
    };
    const onPopState = () => syncLiveTableState(isLiveTableActive());
    const stopLiveTableWatch = onLiveTableHoldChange(syncLiveTableState);
    channelRef.current = openTabChannel(BUILD_INFO_TAB_CHANNEL, onSharedBuildInfo);
    hiddenSince.current = tabIsHidden() ? Date.now() : null;
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('storage', onStorage);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('popstate', onPopState);
    run(0);
    return () => {
      effectGenRef.current += 1;
      mounted.current = false;
      inFlight.current = false;
      interactingRef.current = false;
      promptVisibleRef.current = false;
      promptOpenedAtRef.current = null;
      previousFocusRef.current = null;
      stopLiveTableWatch();
      channelRef.current?.close();
      channelRef.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('popstate', onPopState);
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      clearGraceTimer();
      clearAutoDismissTimer();
    };
  }, [
    applyServedInfo,
    armAutoDismiss,
    autoReload,
    check,
    clearAutoDismissTimer,
    clearGraceTimer,
    hidePrompt,
    recordPromptAt,
    schedule,
    tryShowPrompt,
  ]);

  if (served === null || !promptVisible) return null;
  return (
    <div
      ref={bannerRef}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-label="New Version Available"
      data-testid="new-version-banner"
      data-placement="top"
      onMouseEnter={() => {
        interactingRef.current = true;
        clearAutoDismissTimer();
      }}
      onMouseLeave={() => {
        interactingRef.current = false;
        armAutoDismiss();
      }}
      onFocus={(event) => {
        const from = event.relatedTarget as HTMLElement | null;
        if (from && !event.currentTarget.contains(from)) {
          previousFocusRef.current = from;
        }
        interactingRef.current = true;
        clearAutoDismissTimer();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          interactingRef.current = false;
          armAutoDismiss();
        }
      }}
      style={{
        position: 'fixed',
        top: 'calc(var(--ca-global-header-height, var(--ca-header-estimated-height, calc(env(safe-area-inset-top, 0px) + 58px))) + var(--mtt-ticker-h, 0px) + var(--ca-notice-bar-height, 0px) + 12px)',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 10050,
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '10px 14px',
        borderRadius: 12,
        background: 'rgba(17, 24, 39, 0.96)',
        border: '1px solid rgba(255, 255, 255, 0.16)',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.4)',
        color: '#fff',
        fontSize: 14,
        maxWidth: 'calc(100vw - 24px)',
      }}
    >
      <span style={{ fontWeight: 600 }}>New Version Available</span>
      <button
        type="button"
        onClick={() => {
          recordPromptAt(Date.now(), 'dismiss');
          reloadInto(served, true);
        }}
        style={{
          padding: '6px 12px',
          borderRadius: 8,
          border: 'none',
          background: '#2563eb',
          color: '#fff',
          fontWeight: 600,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        }}
      >
        Reload
      </button>
      <button
        type="button"
        onClick={() => {
          dismissedRef.current = served;
          recordPromptAt(Date.now(), 'dismiss');
          hidePrompt();
        }}
        style={{
          padding: '6px 12px',
          borderRadius: 8,
          border: '1px solid rgba(255, 255, 255, 0.3)',
          background: 'transparent',
          color: '#fff',
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        }}
      >
        Later
      </button>
    </div>
  );
}

export default function NewVersionBanner() {
  // Native: Capacitor OTA owns updates. A local build has no published SHA.
  if (IS_NATIVE_BUILD || runningBuildId() === DEV_BUILD_ID) return null;
  return <NewVersionWatcher />;
}
