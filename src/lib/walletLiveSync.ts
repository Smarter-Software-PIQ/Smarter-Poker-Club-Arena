/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  WALLET LIVE SYNC — Cross-Tab Cache Sync, Read-Your-Own-Writes Epoch,
 *  50ms Event Burst Coalescing & Zero-Roundtrip Direct Snapshot Application
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Closes four structural live-wallet consistency and latency gaps at the source:
 *   1. Monotonic `walletMutationEpoch`: every wallet write / mutation bumps an
 *      epoch (locally and across tabs via BroadcastChannel). Any background
 *      SELECT/RPC started at an older epoch is discarded on arrival so a slow
 *      pre-transfer read can never clobber a newer post-transfer balance.
 *   2. Cross-tab `BroadcastChannel('sp_wallet_live_sync_v1')`: verified cache
 *      writes in Tab A propagate into Tab B's in-memory cache and mounted
 *      panels in <1ms with strict per-user key isolation and monotonic `at`
 *      timestamp ordering.
 *   3. 50ms event burst coalescing (`WALLET_EVENT_COALESCE_MS = 50`): collapses
 *      multi-event bursts (`CHIPS_DISTRIBUTED` + `BALANCE_UPDATED` +
 *      `WALLET_REFRESHED`) into one fast read instead of a 500ms lag.
 *   4. Zero-roundtrip owner-only `wallet_snapshot` application with monotonic
 *      `tx_seq` BigInt ordering per `(userId, clubId)`.
 */

export const WALLET_LIVE_SYNC_CHANNEL = 'sp_wallet_live_sync_v1';
export const WALLET_EVENT_COALESCE_MS = 50;

export interface DirectWalletFigures {
  chipBalance?: number;
  promoBalance?: number;
  lockedChips?: number;
  agentBalance?: number;
  agentPromoBalance?: number;
  diamonds?: number;
}

export interface DirectWalletSnapshotEvent {
  userId: string;
  clubId: string;
  txSeq: string;
  figures: DirectWalletFigures;
  receivedAt: number;
}

type CacheSyncEvent =
  | {
      type: 'UPSERT';
      key: string;
      userId: string;
      envelope: { at: number; data: unknown };
      tabId: string;
    }
  | {
      type: 'CLEAR';
      tabId: string;
    }
  | {
      type: 'BUMP_EPOCH';
      userId: string | null;
      epoch: number;
      tabId: string;
    }
  | {
      type: 'DIRECT_SNAPSHOT';
      snapshot: DirectWalletSnapshotEvent;
      tabId: string;
    };

const TAB_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

let globalMutationEpoch = 0;
const userMutationEpochs = new Map<string, number>();
const cacheListeners = new Set<
  (
    event:
      | { type: 'UPSERT'; key: string; userId: string; envelope: { at: number; data: unknown } }
      | { type: 'CLEAR' }
  ) => void
>();
const permanentCacheListeners = new Set<
  (
    event:
      | { type: 'UPSERT'; key: string; userId: string; envelope: { at: number; data: unknown } }
      | { type: 'CLEAR' }
  ) => void
>();
const snapshotListeners = new Set<(snapshot: DirectWalletSnapshotEvent) => void>();
const lastTxSeqByScope = new Map<string, bigint>();
const burstTimers = new Map<string, ReturnType<typeof setTimeout>>();

let channel: BroadcastChannel | null = null;
let channelInitialized = false;

/** Extract `<userId>` from `wallet_cache_v1_<userId>_...`. Returns null if malformed. */
export function extractWalletCacheKeyUserId(key: string): string | null {
  const match = /^wallet_cache_v\d+_([^_]+)_/.exec(key);
  return match?.[1] ?? null;
}

function handleIncomingMessage(raw: unknown): void {
  if (!raw || typeof raw !== 'object') return;
  const msg = raw as Partial<CacheSyncEvent>;
  if (!msg.type || typeof msg.tabId !== 'string' || msg.tabId === TAB_ID) return;

  if (msg.type === 'BUMP_EPOCH') {
    if (typeof msg.epoch === 'number' && Number.isFinite(msg.epoch)) {
      if (msg.epoch > globalMutationEpoch) globalMutationEpoch = msg.epoch;
      if (typeof msg.userId === 'string' && msg.userId) {
        const prev = userMutationEpochs.get(msg.userId) ?? 0;
        if (msg.epoch > prev) userMutationEpochs.set(msg.userId, msg.epoch);
      }
    }
    return;
  }

  if (msg.type === 'CLEAR') {
    for (const listener of [...permanentCacheListeners, ...cacheListeners]) {
      try {
        listener({ type: 'CLEAR' });
      } catch {
        /* listener isolation */
      }
    }
    return;
  }

  if (msg.type === 'UPSERT') {
    if (typeof msg.key !== 'string' || typeof msg.userId !== 'string' || !msg.userId) return;
    const keyOwner = extractWalletCacheKeyUserId(msg.key);
    if (!keyOwner || keyOwner !== msg.userId) return;
    const env = msg.envelope;
    if (!env || typeof env !== 'object' || typeof env.at !== 'number' || !Number.isFinite(env.at)) {
      return;
    }
    for (const listener of [...permanentCacheListeners, ...cacheListeners]) {
      try {
        listener({ type: 'UPSERT', key: msg.key, userId: msg.userId, envelope: env });
      } catch {
        /* listener isolation */
      }
    }
    return;
  }

  if (msg.type === 'DIRECT_SNAPSHOT' && msg.snapshot) {
    applyDirectWalletSnapshot(msg.snapshot, false);
  }
}

function ensureBroadcastChannel(): BroadcastChannel | null {
  if (channelInitialized) return channel;
  channelInitialized = true;
  if (typeof window === 'undefined' || typeof window.BroadcastChannel !== 'function') {
    return null;
  }
  try {
    channel = new window.BroadcastChannel(WALLET_LIVE_SYNC_CHANNEL);
    channel.onmessage = (event) => handleIncomingMessage(event?.data);
  } catch {
    channel = null;
  }
  return channel;
}

function postCrossTab(message: CacheSyncEvent): void {
  const bc = ensureBroadcastChannel();
  if (!bc) return;
  try {
    bc.postMessage(message);
  } catch {
    /* closed or structured-clone failure — local state remains authoritative */
  }
}

/** Read current monotonic wallet mutation epoch (global or per-user). */
export function getWalletMutationEpoch(userId?: string | null): number {
  ensureBroadcastChannel();
  if (userId) {
    return Math.max(globalMutationEpoch, userMutationEpochs.get(userId) ?? 0);
  }
  return globalMutationEpoch;
}

/**
 * Bump the monotonic wallet mutation epoch when a financial write begins or
 * commits. Any read started at an earlier epoch must not overwrite state.
 */
export function bumpWalletMutationEpoch(userId?: string | null, broadcast: boolean = true): number {
  globalMutationEpoch += 1;
  const next = globalMutationEpoch;
  if (userId) {
    userMutationEpochs.set(userId, next);
  }
  if (broadcast) {
    postCrossTab({
      type: 'BUMP_EPOCH',
      userId: userId ?? null,
      epoch: next,
      tabId: TAB_ID,
    });
  }
  return next;
}

/** Returns true only if no wallet mutation occurred since `startedEpoch`. */
export function isWalletReadCurrent(startedEpoch: number, userId?: string | null): boolean {
  return startedEpoch === getWalletMutationEpoch(userId);
}

/** Broadcast a verified wallet cache write to sibling tabs on the same device. */
export function publishCrossTabWalletCache(
  key: string,
  envelope: { at: number; data: unknown }
): void {
  const userId = extractWalletCacheKeyUserId(key);
  if (!userId) return;
  postCrossTab({
    type: 'UPSERT',
    key,
    userId,
    envelope,
    tabId: TAB_ID,
  });
}

/** Broadcast a sign-out / cache clear across sibling tabs. */
export function publishCrossTabWalletClear(): void {
  postCrossTab({ type: 'CLEAR', tabId: TAB_ID });
}

/** Subscribe to cross-tab wallet cache upserts and clears. */
export function subscribeWalletCacheUpdates(
  listener: (
    event:
      | { type: 'UPSERT'; key: string; userId: string; envelope: { at: number; data: unknown } }
      | { type: 'CLEAR' }
  ) => void,
  options?: { permanent?: boolean }
): () => void {
  ensureBroadcastChannel();
  const target = options?.permanent ? permanentCacheListeners : cacheListeners;
  target.add(listener);
  return () => {
    target.delete(listener);
  };
}

function parseMonotonicSeq(raw: unknown): bigint | null {
  if (typeof raw === 'bigint') return raw >= 0n ? raw : null;
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) return BigInt(raw);
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    try {
      return BigInt(raw.trim());
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Apply an owner-only direct committed balance snapshot (`profile-account:<uid>`
 * `wallet_snapshot`) if and only if its `txSeq` is strictly newer than the last
 * sequence applied for `(userId, clubId)`. Returns true when accepted.
 */
export function applyDirectWalletSnapshot(
  input: {
    userId: string;
    clubId: string;
    txSeq: string | number | bigint;
    figures: DirectWalletFigures;
    receivedAt?: number;
  },
  broadcast: boolean = true
): boolean {
  if (!input.userId || !input.clubId) return false;
  const seq = parseMonotonicSeq(input.txSeq);
  if (seq === null) return false;
  const scope = `${input.userId}:${input.clubId.toLowerCase()}`;
  const prev = lastTxSeqByScope.get(scope);
  if (prev !== undefined && seq <= prev) {
    return false;
  }
  lastTxSeqByScope.set(scope, seq);
  bumpWalletMutationEpoch(input.userId, false);

  const event: DirectWalletSnapshotEvent = {
    userId: input.userId,
    clubId: input.clubId.toLowerCase(),
    txSeq: seq.toString(),
    figures: input.figures,
    receivedAt: input.receivedAt ?? Date.now(),
  };

  for (const listener of [...snapshotListeners]) {
    try {
      listener(event);
    } catch {
      /* listener isolation */
    }
  }

  if (broadcast) {
    postCrossTab({
      type: 'DIRECT_SNAPSHOT',
      snapshot: event,
      tabId: TAB_ID,
    });
  }
  return true;
}

/** Subscribe to verified monotonic direct wallet snapshots. */
export function subscribeDirectWalletSnapshots(
  listener: (snapshot: DirectWalletSnapshotEvent) => void
): () => void {
  ensureBroadcastChannel();
  snapshotListeners.add(listener);
  return () => {
    snapshotListeners.delete(listener);
  };
}

/**
 * Coalesce bursts of wallet invalidation events within `windowMs` (default 50ms)
 * per scope key so multi-event transactions fire a single refresh cleanly.
 */
export function coalesceWalletBurst(
  key: string,
  callback: () => void,
  windowMs: number = WALLET_EVENT_COALESCE_MS
): () => void {
  const existing = burstTimers.get(key);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    burstTimers.delete(key);
    callback();
  }, windowMs);
  burstTimers.set(key, timer);
  return () => {
    const active = burstTimers.get(key);
    if (active === timer) {
      clearTimeout(timer);
      burstTimers.delete(key);
    }
  };
}

/** Test-only reset for deterministic unit & law tests. */
export function __resetWalletLiveSyncForTests(): void {
  globalMutationEpoch = 0;
  userMutationEpochs.clear();
  lastTxSeqByScope.clear();
  for (const timer of burstTimers.values()) clearTimeout(timer);
  burstTimers.clear();
  cacheListeners.clear();
  snapshotListeners.clear();
  if (channel) {
    try {
      channel.close();
    } catch {
      /* ignore */
    }
    channel = null;
  }
  channelInitialized = false;
}

/** Test-only helper to simulate an incoming BroadcastChannel message from another tab. */
export function __deliverCrossTabWalletMessageForTests(raw: unknown): void {
  handleIncomingMessage(raw);
}
