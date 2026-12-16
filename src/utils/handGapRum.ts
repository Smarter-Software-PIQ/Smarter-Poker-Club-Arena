/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  HAND GAP RUM — Client-Side Between-Hand Latency Telemetry
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Measures monotonic client-perceived hand transition latency on live tables:
 *   - completeToStartMs       (HAND_COMPLETE -> next HAND_STARTED)
 *   - completeToCardsPaintedMs (HAND_COMPLETE -> hero's holeCards post-layout paint)
 *   - startToCardsPaintedMs   (HAND_STARTED  -> hero's holeCards post-layout paint)
 *
 * Imported ONLY by TablePage.tsx (never in the `index` entry chunk).
 * Zero PII, zero userId, zero tableId, zero card identities in snapshots or
 * heartbeat piggyback reports.
 */

export type HandGapRumBucketKey =
  | 'cash:mobile'
  | 'cash:desktop'
  | 'tournament:mobile'
  | 'tournament:desktop';

export type HandGapRumWireBucketKey = 'cm' | 'cd' | 'tm' | 'td';

export interface HandGapRumPercentiles {
  count: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
}

export interface HandGapRumBucketSnapshot {
  completeToStart: HandGapRumPercentiles;
  completeToCardsPainted: HandGapRumPercentiles;
  startToCardsPainted: HandGapRumPercentiles;
}

export type HandGapRumSnapshot = Record<HandGapRumBucketKey, HandGapRumBucketSnapshot>;

export interface HandGapRumBucketWire {
  n: number;
  p50: number;
  p95: number;
  p99: number;
}

export interface HandGapRumReport {
  v: 1;
  b: Partial<Record<HandGapRumWireBucketKey, HandGapRumBucketWire>>;
}

export interface HandGapMarkOptions {
  isTournament: boolean;
  isVisible: boolean;
}

export const HAND_GAP_MAX_MS = 30_000;
export const HAND_GAP_RING_CAPACITY = 200;
export const HAND_GAP_PIGGYBACK_INTERVAL_MS = 5 * 60 * 1000;
export const HAND_GAP_PIGGYBACK_MIN_SAMPLES = 10;

const MAX_TRACKED_TABLES = 32;

const BUCKET_KEYS: readonly HandGapRumBucketKey[] = [
  'cash:mobile',
  'cash:desktop',
  'tournament:mobile',
  'tournament:desktop',
] as const;

const BUCKET_TO_WIRE: Record<HandGapRumBucketKey, HandGapRumWireBucketKey> = {
  'cash:mobile': 'cm',
  'cash:desktop': 'cd',
  'tournament:mobile': 'tm',
  'tournament:desktop': 'td',
};

class CircularRing {
  private readonly buf: number[];
  private writeIdx = 0;
  private len = 0;

  constructor(private readonly capacity: number) {
    this.buf = new Array<number>(capacity);
  }

  push(value: number): void {
    this.buf[this.writeIdx] = value;
    this.writeIdx = (this.writeIdx + 1) % this.capacity;
    if (this.len < this.capacity) this.len += 1;
  }

  clear(): void {
    this.writeIdx = 0;
    this.len = 0;
  }

  get size(): number {
    return this.len;
  }

  values(): number[] {
    if (this.len === 0) return [];
    const out = new Array<number>(this.len);
    const start = this.len < this.capacity ? 0 : this.writeIdx;
    for (let i = 0; i < this.len; i += 1) {
      out[i] = this.buf[(start + i) % this.capacity];
    }
    return out;
  }
}

interface BucketRings {
  completeToStart: CircularRing;
  completeToCardsPainted: CircularRing;
  startToCardsPainted: CircularRing;
  pendingPiggyback: CircularRing;
}

interface TableTransitionState {
  completedHandNumber: number;
  completedAt: number | null;
  startedHandNumber: number;
  startedAt: number | null;
  paintedHandNumber: number;
  isTournament: boolean;
  hiddenTainted: boolean;
  transitionSeq: number;
}

function createBuckets(): Record<HandGapRumBucketKey, BucketRings> {
  return {
    'cash:mobile': {
      completeToStart: new CircularRing(HAND_GAP_RING_CAPACITY),
      completeToCardsPainted: new CircularRing(HAND_GAP_RING_CAPACITY),
      startToCardsPainted: new CircularRing(HAND_GAP_RING_CAPACITY),
      pendingPiggyback: new CircularRing(HAND_GAP_RING_CAPACITY),
    },
    'cash:desktop': {
      completeToStart: new CircularRing(HAND_GAP_RING_CAPACITY),
      completeToCardsPainted: new CircularRing(HAND_GAP_RING_CAPACITY),
      startToCardsPainted: new CircularRing(HAND_GAP_RING_CAPACITY),
      pendingPiggyback: new CircularRing(HAND_GAP_RING_CAPACITY),
    },
    'tournament:mobile': {
      completeToStart: new CircularRing(HAND_GAP_RING_CAPACITY),
      completeToCardsPainted: new CircularRing(HAND_GAP_RING_CAPACITY),
      startToCardsPainted: new CircularRing(HAND_GAP_RING_CAPACITY),
      pendingPiggyback: new CircularRing(HAND_GAP_RING_CAPACITY),
    },
    'tournament:desktop': {
      completeToStart: new CircularRing(HAND_GAP_RING_CAPACITY),
      completeToCardsPainted: new CircularRing(HAND_GAP_RING_CAPACITY),
      startToCardsPainted: new CircularRing(HAND_GAP_RING_CAPACITY),
      pendingPiggyback: new CircularRing(HAND_GAP_RING_CAPACITY),
    },
  };
}

const buckets: Record<HandGapRumBucketKey, BucketRings> = createBuckets();
const tableStates = new Map<string, TableTransitionState>();
let pendingPiggybackCount = 0;
let lastPiggybackAt: number | null = null;
let visibilityListenerInstalled = false;
let windowBridgeInstalled = false;

function monotonicNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function isMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.innerWidth === 'number' && window.innerWidth > 0 && window.innerWidth <= 768) {
    return true;
  }
  try {
    if (typeof window.matchMedia === 'function') {
      return window.matchMedia('(pointer: coarse)').matches === true;
    }
  } catch {
    /* ignore matchMedia errors in synthetic environments */
  }
  return false;
}

function resolveBucket(isTournament: boolean): HandGapRumBucketKey {
  const mode = isTournament ? 'tournament' : 'cash';
  const form = isMobileViewport() ? 'mobile' : 'desktop';
  return `${mode}:${form}`;
}

function isValidGapMs(gapMs: number): boolean {
  return Number.isFinite(gapMs) && gapMs > 0 && gapMs <= HAND_GAP_MAX_MS;
}

function nearestRank(sorted: readonly number[], percentile: number): number {
  const n = sorted.length;
  const idx = Math.min(n - 1, Math.max(0, Math.ceil((percentile / 100) * n) - 1));
  return sorted[idx];
}

function summarizeRing(ring: CircularRing): HandGapRumPercentiles {
  const values = ring.values();
  if (values.length === 0) {
    return { count: 0, p50: null, p95: null, p99: null, max: null };
  }
  values.sort((a, b) => a - b);
  return {
    count: values.length,
    p50: nearestRank(values, 50),
    p95: nearestRank(values, 95),
    p99: nearestRank(values, 99),
    max: values[values.length - 1],
  };
}

function onDocumentVisibilityChange(): void {
  if (!isDocumentHidden()) return;
  for (const state of tableStates.values()) {
    state.hiddenTainted = true;
  }
}

function ensureVisibilityListener(): void {
  if (visibilityListenerInstalled) return;
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  visibilityListenerInstalled = true;
  document.addEventListener('visibilitychange', onDocumentVisibilityChange);
}

function getOrCreateTableState(tableId: string): TableTransitionState {
  const existing = tableStates.get(tableId);
  if (existing) {
    // Touch insertion order for bounded LRU eviction.
    tableStates.delete(tableId);
    tableStates.set(tableId, existing);
    return existing;
  }
  if (tableStates.size >= MAX_TRACKED_TABLES) {
    const oldestKey = tableStates.keys().next().value;
    if (oldestKey !== undefined) tableStates.delete(oldestKey);
  }
  const created: TableTransitionState = {
    completedHandNumber: 0,
    completedAt: null,
    startedHandNumber: 0,
    startedAt: null,
    paintedHandNumber: 0,
    isTournament: false,
    hiddenTainted: false,
    transitionSeq: 0,
  };
  tableStates.set(tableId, created);
  return created;
}

export function markHandComplete(
  tableId: string,
  handNumber: number,
  opts: HandGapMarkOptions
): void {
  if (!tableId || !Number.isFinite(handNumber) || handNumber <= 0) return;
  ensureInitialized();
  const state = getOrCreateTableState(tableId);
  if (state.completedHandNumber === handNumber) return;

  state.completedHandNumber = handNumber;
  state.completedAt = monotonicNow();
  state.startedHandNumber = 0;
  state.startedAt = null;
  state.paintedHandNumber = 0;
  state.isTournament = Boolean(opts.isTournament);
  state.hiddenTainted = !opts.isVisible || isDocumentHidden();
  state.transitionSeq += 1;
}

export function markHandStarted(
  tableId: string,
  handNumber: number,
  opts: HandGapMarkOptions
): void {
  if (!tableId || !Number.isFinite(handNumber) || handNumber <= 0) return;
  ensureInitialized();
  const state = getOrCreateTableState(tableId);
  if (state.startedHandNumber === handNumber) return;

  const now = monotonicNow();
  const tainted = state.hiddenTainted || !opts.isVisible || isDocumentHidden();
  state.hiddenTainted = tainted;
  state.isTournament = Boolean(opts.isTournament);
  state.startedHandNumber = handNumber;
  state.startedAt = now;

  if (
    !tainted &&
    state.completedAt !== null &&
    state.completedHandNumber > 0 &&
    handNumber > state.completedHandNumber
  ) {
    const gapMs = now - state.completedAt;
    if (isValidGapMs(gapMs)) {
      const bucketKey = resolveBucket(state.isTournament);
      const bucket = buckets[bucketKey];
      bucket.completeToStart.push(gapMs);
      bucket.pendingPiggyback.push(gapMs);
      pendingPiggybackCount += 1;
    }
  }
}

export function markHeroCardsPainted(tableId: string, handNumber: number): void {
  if (!tableId || !Number.isFinite(handNumber) || handNumber <= 0) return;
  ensureInitialized();
  const state = tableStates.get(tableId);
  if (!state) return;
  if (state.paintedHandNumber === handNumber) return;
  if (state.hiddenTainted || isDocumentHidden()) {
    state.hiddenTainted = true;
    return;
  }
  state.paintedHandNumber = handNumber;
  const capturedSeq = state.transitionSeq;

  const commit = () => {
    const current = tableStates.get(tableId);
    if (!current || current.transitionSeq !== capturedSeq) return;
    if (current.hiddenTainted || isDocumentHidden()) {
      current.hiddenTainted = true;
      return;
    }
    if (current.startedHandNumber > 0 && current.startedHandNumber !== handNumber) return;

    const paintedAt = monotonicNow();
    const bucket = buckets[resolveBucket(current.isTournament)];

    if (
      current.completedAt !== null &&
      current.completedHandNumber > 0 &&
      handNumber > current.completedHandNumber
    ) {
      const completeToPainted = paintedAt - current.completedAt;
      if (isValidGapMs(completeToPainted)) {
        bucket.completeToCardsPainted.push(completeToPainted);
      }
    }

    if (current.startedAt !== null && current.startedHandNumber === handNumber) {
      const startToPainted = paintedAt - current.startedAt;
      if (isValidGapMs(startToPainted)) {
        bucket.startToCardsPainted.push(startToPainted);
      }
    }
  };

  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      requestAnimationFrame(commit);
    });
  } else {
    queueMicrotask(commit);
  }
}

export function getHandGapRumSnapshot(): HandGapRumSnapshot {
  ensureInitialized();
  const result = {} as HandGapRumSnapshot;
  for (const key of BUCKET_KEYS) {
    const bucket = buckets[key];
    result[key] = {
      completeToStart: summarizeRing(bucket.completeToStart),
      completeToCardsPainted: summarizeRing(bucket.completeToCardsPainted),
      startToCardsPainted: summarizeRing(bucket.startToCardsPainted),
    };
  }
  return result;
}

export function resetHandGapRum(): void {
  for (const key of BUCKET_KEYS) {
    buckets[key].completeToStart.clear();
    buckets[key].completeToCardsPainted.clear();
    buckets[key].startToCardsPainted.clear();
    buckets[key].pendingPiggyback.clear();
  }
  tableStates.clear();
  pendingPiggybackCount = 0;
  lastPiggybackAt = null;
}

/**
 * Return a privacy-safe compact aggregate for heartbeat piggyback at most once
 * every 5 minutes and only when >= 10 new complete->start samples accumulated.
 * Contains ONLY integer counts and nearest-rank percentiles in ms (zero PII).
 */
export function consumeRumPiggyback(): HandGapRumReport | undefined {
  ensureInitialized();
  if (pendingPiggybackCount < HAND_GAP_PIGGYBACK_MIN_SAMPLES) return undefined;
  const now = monotonicNow();
  if (lastPiggybackAt !== null && now - lastPiggybackAt < HAND_GAP_PIGGYBACK_INTERVAL_MS) {
    return undefined;
  }

  const wireBuckets: Partial<Record<HandGapRumWireBucketKey, HandGapRumBucketWire>> = {};
  let hasAny = false;
  for (const key of BUCKET_KEYS) {
    const ring = buckets[key].pendingPiggyback;
    if (ring.size === 0) continue;
    const summary = summarizeRing(ring);
    if (summary.count > 0 && summary.p50 !== null && summary.p95 !== null && summary.p99 !== null) {
      wireBuckets[BUCKET_TO_WIRE[key]] = {
        n: summary.count,
        p50: Math.round(summary.p50),
        p95: Math.round(summary.p95),
        p99: Math.round(summary.p99),
      };
      hasAny = true;
    }
    ring.clear();
  }

  pendingPiggybackCount = 0;
  if (!hasAny) return undefined;
  lastPiggybackAt = now;
  return { v: 1, b: wireBuckets };
}

export interface HandGapRumWindowApi {
  readonly snapshot: () => HandGapRumSnapshot;
  readonly reset: () => void;
}

declare global {
  interface Window {
    readonly __caHandGapRum?: HandGapRumWindowApi;
  }
}

const WINDOW_API: HandGapRumWindowApi = Object.freeze({
  snapshot: getHandGapRumSnapshot,
  reset: resetHandGapRum,
});

function ensureWindowBridge(): void {
  if (windowBridgeInstalled || typeof window === 'undefined') return;
  windowBridgeInstalled = true;
  try {
    Object.defineProperty(window, '__caHandGapRum', {
      value: WINDOW_API,
      writable: false,
      configurable: true,
      enumerable: false,
    });
  } catch {
    /* ignore if host froze window */
  }
}

function ensureInitialized(): void {
  ensureWindowBridge();
  ensureVisibilityListener();
}

// Attach the read-only diagnostics handle lazily via microtask so module
// evaluation performs zero synchronous side effects and never touches masterBus.
if (typeof window !== 'undefined' && typeof queueMicrotask === 'function') {
  queueMicrotask(ensureInitialized);
}
