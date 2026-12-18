/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  useVipMenuOffer: the Sign Up For VIP row's server answer, kept current
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Why this exists (docs/changelog/2026-12-17-vip-signup-row-states-and-hardening.md):
 * the first version of the row decided "not VIP" from ONE profile read made
 * when the menu mounted, which also ignored `vip_expires_at`. A player who paid
 * the $1 in another tab (or the "+" tab) kept seeing "Sign Up For VIP" until a
 * reload, and an expired member never saw it at all.
 *
 * Now:
 *   - The row's words come from the server's `menuOffer`, read through one
 *     cache per account and read again on every drawer open once the answer is
 *     older than 60 seconds.
 *   - "VIP on this device" is the header store's live answer (`is_vip` AND
 *     `vip_expires_at`, re-read when the tab returns and on every appearance
 *     change), evaluated against the clock at render time, so a term that
 *     ends while the app is open stops counting the moment it ends.
 *   - When that answer changes, or the World Hub announces a VIP change on its
 *     `smarter_poker_vip_sync` channel ('refresh_vip' after a verified Card VIP
 *     payment or a diamond VIP purchase), the cached offer is dropped and, if
 *     the drawer is open, read again at once; the header store re-reads the
 *     profile. The broadcast matters on its own: a member on a free month who
 *     pays the $1 stays VIP, so the live flag never moves (Dan, 2026-12-17).
 *
 * The answer is unknown (null) until the server has spoken; the row stays
 * hidden until then, so a member is never shown a sign-up plate.
 */

import { useEffect, useState } from 'react';
import { useHeaderDataStore, resolveActiveVip } from '../stores/useHeaderDataStore';
import type { VipMenuOffer } from '../lib/vipMenuOffer';

/** How old a held answer may be when the drawer opens. */
export const VIP_MENU_OFFER_MAX_AGE_MS = 60_000;

/** The World Hub's cross-tab VIP channel (AvatarContext listens on it too). */
export const VIP_SYNC_CHANNEL = 'smarter_poker_vip_sync';

interface Held {
  offer: VipMenuOffer | null;
  at: number;
  pending: Promise<VipMenuOffer> | null;
}

const cache = new Map<string, Held>();
let generation = 0;
const listeners = new Set<() => void>();
let watching = false;

function notify(): void {
  for (const listener of listeners) listener();
}

/** Drop every held answer; the next drawer open reads again. */
export function clearVipMenuOfferCache(): void {
  generation += 1;
  cache.clear();
  notify();
}

function watch(): void {
  if (watching) return;
  watching = true;
  // Another tab (the World Hub checkout, the "+" tab) changed VIP.
  try {
    if (typeof BroadcastChannel === 'function') {
      const channel = new BroadcastChannel(VIP_SYNC_CHANNEL);
      channel.onmessage = () => {
        clearVipMenuOfferCache();
        void useHeaderDataStore.getState().refreshAppearance?.();
      };
    }
  } catch {
    /* No BroadcastChannel: the tab-visible re-read still covers it. */
  }
  // The account changed, or this device's live VIP answer changed.
  if (typeof useHeaderDataStore.subscribe === 'function') {
    let last = vipKey(useHeaderDataStore.getState());
    useHeaderDataStore.subscribe((state) => {
      const next = vipKey(state);
      if (next === last) return;
      last = next;
      clearVipMenuOfferCache();
    });
  }
}

interface VipStateSlice {
  _userId: string | null;
  _loaded: boolean;
  _vipFlag: boolean;
  _vipExpiresAt: string | null;
}

function vipKey(state: VipStateSlice): string {
  return `${state._userId ?? ''}|${state._loaded}|${state._vipFlag}|${state._vipExpiresAt ?? ''}`;
}

/** Moves each time every held answer is dropped; an open drawer reads again. */
export function vipMenuOfferGeneration(): number {
  return generation;
}

/** The server's answer for this account, from the cache when fresh enough. */
export function readVipMenuOffer(
  userId: string,
  maxAgeMs: number = VIP_MENU_OFFER_MAX_AGE_MS
): Promise<VipMenuOffer> {
  watch();
  const held = cache.get(userId);
  if (held?.pending) return held.pending;
  if (held?.offer && Date.now() - held.at < maxAgeMs) return Promise.resolve(held.offer);
  const startedIn = generation;
  const entry: Held = { offer: held?.offer ?? null, at: held?.at ?? 0, pending: null };
  entry.pending = import('../pages/marketplace/marketplaceShared')
    .then((shared) => shared.fetchVipMenuOffer(userId))
    .then((offer) => {
      // An answer that lands after the account or its VIP changed is nobody's.
      if (startedIn !== generation) return offer;
      entry.offer = offer;
      entry.at = Date.now();
      entry.pending = null;
      notify();
      return offer;
    });
  cache.set(userId, entry);
  return entry.pending;
}

/** The held answer, without asking. */
export function peekVipMenuOffer(userId: string | null | undefined): VipMenuOffer | null {
  if (!userId) return null;
  return cache.get(userId)?.offer ?? null;
}

export interface VipMenuOfferView {
  /** null until the server has answered for this account. */
  offer: VipMenuOffer | null;
  /** true/false once this device knows; null before the profile is loaded. */
  localVip: boolean | null;
  /** Signed out (no session at all), so the visitor answer applies. */
  visitor: boolean;
}

/* ── A signed-out visitor (the public Help and Legal pages carry the menu) ── */

let visitorHeld: { offer: VipMenuOffer; at: number } | null = null;
let visitorPending: Promise<VipMenuOffer | null> | null = null;

/**
 * The visitor answer, but only once Supabase confirms there is no session: a
 * signed-in player whose account is still loading must never be shown the
 * visitor's plate. Resolves null while a session exists.
 */
export function readVisitorVipMenuOffer(
  maxAgeMs: number = VIP_MENU_OFFER_MAX_AGE_MS
): Promise<VipMenuOffer | null> {
  if (visitorPending) return visitorPending;
  visitorPending = (async () => {
    try {
      const { supabase } = await import('../lib/supabase');
      const { data, error } = await supabase.auth.getSession();
      // Could not tell whether anyone is signed in: show no visitor plate
      // rather than risk showing it to a member whose session is loading.
      if (error) {
        console.warn('[vip-menu] session read failed', error.message);
        return null;
      }
      if (data.session) return null;
      if (visitorHeld && Date.now() - visitorHeld.at < maxAgeMs) return visitorHeld.offer;
      const shared = await import('../pages/marketplace/marketplaceShared');
      const offer = await shared.fetchVisitorVipMenuOffer();
      visitorHeld = { offer, at: Date.now() };
      notify();
      return offer;
    } catch {
      return null;
    } finally {
      visitorPending = null;
    }
  })();
  return visitorPending;
}

/**
 * The row's inputs for the signed-in account. `open` is the drawer: each open
 * reads again when the held answer is older than a minute.
 */
export function useVipMenuOffer(
  userId: string | null | undefined,
  open: boolean
): VipMenuOfferView {
  const [, setTick] = useState(0);
  const [visitorOffer, setVisitorOffer] = useState<VipMenuOffer | null>(null);
  const loaded = useHeaderDataStore((s) => s._loaded && s._userId === (userId ?? null));
  const vipFlag = useHeaderDataStore((s) => s._vipFlag);
  const vipExpiresAt = useHeaderDataStore((s) => s._vipExpiresAt);

  useEffect(() => {
    const listener = () => setTick((n) => n + 1);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  // A dropped cache (VIP flag change, or a payment announced on the channel)
  // moves the generation, so an open drawer asks the server again at once.
  const answerGeneration = vipMenuOfferGeneration();
  useEffect(() => {
    if (!open || !userId) return;
    void readVipMenuOffer(userId);
  }, [open, userId, loaded, vipFlag, vipExpiresAt, answerGeneration]);

  useEffect(() => {
    if (!open || userId) {
      setVisitorOffer(null);
      return;
    }
    let cancelled = false;
    void readVisitorVipMenuOffer().then((offer) => {
      if (!cancelled) setVisitorOffer(offer);
    });
    return () => {
      cancelled = true;
    };
  }, [open, userId]);

  if (!userId) {
    // Not a member: there is no account. Shown only once the session check says so.
    return { offer: visitorOffer, localVip: visitorOffer ? false : null, visitor: true };
  }

  return {
    visitor: false,
    offer: peekVipMenuOffer(userId),
    // Evaluated against the clock now: a term that ended while the app was
    // open no longer counts.
    localVip: userId && loaded ? resolveActiveVip(vipFlag, vipExpiresAt) : null,
  };
}
