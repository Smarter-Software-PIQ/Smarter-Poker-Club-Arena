/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * RABBIT HUNT — See What Cards Would Have Come
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan 2026-08-25: "The rabbit hunt should pop up when the action is completed,
 * no matter if it's pre flop, on the flop, on the turn, or on the river. It
 * should ghost run or show the cards that would have appeared if the hand
 * played out. These should ONLY APPEAR TO THE PLAYER WHO CLICKED. VIP members
 * get 100 rabbit hunts a month for free, and they cost 5 diamonds each after
 * that." Lifetime VIP was later upgraded to unlimited Rabbit Hunts.
 *
 * WHAT CHANGED, AND WHY THIS COMPONENT GOT SMALLER
 *
 * This component used to hold the paywall, and the paywall did not work. The
 * engine broadcast the five remaining cards to every socket at the table the
 * moment a hand ended, so the cards were already on every opponent's machine
 * before anyone clicked; this file then called vipService.useFeature to bill,
 * which routed to fn_purchase_feature relying on a cost that defaults to zero.
 * Free cards, free of charge, shown to everyone.
 *
 * The cards now come back in the response to POST /rabbit-hunt, which charges
 * on the server before it answers and answers only the caller. So there is
 * nothing to bill here and nothing to guard: this file asks, and renders what
 * it is given. The VIP lookup that remains is for the LABEL only — whether the
 * button reads FREE or 5 — and being wrong about it costs nothing, because the
 * price is decided server-side either way.
 */

import React, { useState, useCallback, useEffect, useRef } from 'react';
import { vipService, featureCost } from '../../services/VIPService';
import { loadFeaturePricing } from '../../services/featurePricingLoader';
import './RabbitHunt.css';
import { reportError } from '../../utils/errorReporter';
/* Dan: "use the actual rabbit hunt dynamic image". Updated to the custom
   rabbit/crosshair icon provided by the user. Imported through Vite so it
   emits to dist/assets/ and reaches production via the automated build. */
import { useButtonImage } from '../../hooks/useButtonImage';
import { useRabbitHuntReveal } from './useRabbitHuntReveal';
import { useUserStore } from '../../stores/useUserStore';
import {
  initialRabbitEntitlement,
  rememberRabbitEntitlement,
  rememberRabbitVipRemaining,
  rabbitVipUsageVersion,
} from './rabbitEntitlement';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export interface Card {
  rank: string;
  suit: 'h' | 'd' | 'c' | 's';
}

export interface RabbitHuntRevealResult {
  success: boolean;
  cards?: Card[];
  error?: string;
  retryable?: boolean;
  source?: string;
  diamondsSpent?: number;
  /** VIP monthly hunts left AFTER this one. Server-counted; null for non-VIP. */
  vipRemaining?: number | null;
  /** Uses left on a purchased pack after this one. Null unless a pack paid. */
  usesRemaining?: number | null;
}

export interface RabbitHuntProps {
  isAvailable: boolean;
  /**
   * How many cards a reveal will show, as counted by the SERVER: a fold on the
   * flop leaves two, a fold on the turn leaves one, a fold pre-flop leaves five.
   * This used to be derived from a `currentBoard` prop that was only ever set to
   * [], so every reveal claimed five cards and a turn-fold rendered four empty
   * placeholders next to the one real card.
   */
  cardsAvailable: number;
  /**
   * The MEMBER price from the server's `feature_pricing` row, delivered with
   * the offer: the engine sends one number to the whole table, so it is right
   * for a VIP only. A player without VIP is shown `costWithoutVip` from the
   * same row, read by loadFeaturePricing. A repricing reaches both without a
   * deploy. The constant is only the fallback for an offer without a price.
   */
  rabbitDiamondCost?: number | null;
  /** Authenticated player supplied by TablePage, the owner of the session. */
  userId: string | null | undefined;
  /**
   * AUTO RUN RABBIT HUNT (Dan 2026-11-01): "always show the run out at the
   * end of a hand." When true the tile presses ITSELF the moment the offer is
   * up — the same single-flight, server-charged reveal a tap makes, toasts
   * and billing included. The setting lives in user_table_settings
   * (auto_rabbit_hunt, opt-in because a reveal can cost diamonds).
   */
  autoRun?: boolean;
  onReveal: () => Promise<RabbitHuntRevealResult>;
  /**
   * P4 2026-09-05: the hotkey's way in. While the tile is mounted with an
   * offer up it hands its reveal handler to the page, so useTableKeyboard
   * (the ONLY keyboard system on the table - see that file's header) can run
   * the SAME function a tap runs: single-flight, charged once, toasts
   * included. Called with null the moment the offer is gone, the reveal has
   * happened, or the tile unmounts, so B on a table with nothing to hunt is a
   * no-op rather than a second code path. A callback rather than a ref on
   * purpose: the page keeps the ref and makes the assignment itself, where
   * tests/unit/bustHoldIsWired.test.ts can see that every callable ref on
   * the page is assigned by the page.
   */
  registerHotkey?: (handler: (() => void) | null) => void;
}

/* The card-image helpers that lived here (`normalizeRank`, `toCardImage`) are
   gone, with the `CardImage` import that fed them. POKERBROS PARITY 2026-08-26
   moved the reveal onto the CommunityCards board; this component has drawn no
   card since, so the pair had no call site and the import pulled the CardImage
   module into the Rabbit Hunt chunk for nothing. */

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════

export function RabbitHunt({
  isAvailable,
  cardsAvailable,
  rabbitDiamondCost,
  userId,
  autoRun = false,
  onReveal,
  registerHotkey,
}: RabbitHuntProps) {
  const rabbitHuntIcon = useButtonImage('icon-rabbit');

  /* THE REVEAL ITSELF LIVES IN useRabbitHuntReveal (P5, 2026-09-05), because
     the hand replayer buys the same thing and two implementations of a paid
     action drift. This component is the felt TILE: the artwork, the price
     badge, the counts and the offer's own visibility. It decides nothing
     about money. */
  /* START FROM WHAT IS ALREADY KNOWN, NEVER FROM "NOT VIP" (2026-10-11).
     This tile is mounted fresh for every offer, and it used to open every
     one of them as a non-member - a "5" diamond pill on a Lifetime VIP's
     felt until a three-query lookup answered, and for the whole offer when
     that lookup failed. See rabbitEntitlement.ts for the measurement. */
  const signedInProfile = useUserStore((state) => state.user);
  const [seed] = useState(() => initialRabbitEntitlement(userId, signedInProfile));
  const profileSaysLifetime =
    !!userId && signedInProfile?.id === userId && signedInProfile?.vip_status === 'lifetime';
  const [isVIP, setIsVIP] = useState(seed.isVIP);
  const [isLifetime, setIsLifetime] = useState(seed.isLifetime);
  /** Paid or Lifetime membership, once the server answered. It sets the price; `isVIP` opens the hunt. */
  const [isMember, setIsMember] = useState<boolean | null>(null);
  const [entitlementStateUserId, setEntitlementStateUserId] = useState<string | null>(
    userId || null
  );
  const entitlementUserRef = useRef<string | null>(userId || null);
  const activeUserRef = useRef<string | null>(userId || null);
  activeUserRef.current = userId || null;
  const {
    reveal,
    isRevealing,
    isSlow,
    hasRevealed,
    vipRemaining,
    packRemaining,
    reset: resetReveal,
    setVipRemaining,
  } = useRabbitHuntReveal({ onReveal, userId, disabled: !isAvailable });
  const handleReveal = useCallback(() => void reveal(), [reveal]);
  const entitlementBelongsToUser = entitlementStateUserId === (userId || null);
  /* An ordinary VIP's last confirmed count stands in until this mount's own
     lookup (or a reveal) reports a newer one - read, not written, so the
     reveal hook's reset on mount cannot erase it and no frame says "Free"
     to a member whose pool is spent. Only ever for the player it was
     confirmed for. */
  const [knownRemaining, setKnownRemaining] = useState<{
    userId: string | null;
    value: number | null;
  }>(() => ({ userId: userId || null, value: seed.vipRemaining }));
  const seededRemaining = knownRemaining.userId === (userId || null) ? knownRemaining.value : null;
  /* Whose lookup has actually answered on this mount. Until it has, the
     signed-in profile's own resolved status (utils/vipStatus, read at sign-in)
     is an answer for THIS user, so a Lifetime member is never shown the paid
     tile while the lookup runs, nor after it fails. Once it has answered,
     the fresher answer wins. */
  const [answeredFor, setAnsweredFor] = useState<string | null>(null);
  const lookupAnswered = !!userId && answeredFor === userId;
  const visibleIsLifetime =
    (entitlementBelongsToUser && isLifetime) || (!lookupAnswered && profileSaysLifetime);
  const visibleIsVIP = (entitlementBelongsToUser && isVIP) || visibleIsLifetime;
  const visibleVipRemaining = entitlementBelongsToUser ? (vipRemaining ?? seededRemaining) : null;

  // The server's post-reveal count is the newest truth, for this tile after a
  // reset and for the next hand's tile.
  useEffect(() => {
    if (!userId || typeof vipRemaining !== 'number') return;
    rememberRabbitVipRemaining(userId, vipRemaining);
    setKnownRemaining({ userId, value: vipRemaining });
  }, [userId, vipRemaining]);

  // The viewer's own price. The offer carries the member price only.
  const [, setPricingRevision] = useState(0);
  useEffect(() => {
    let alive = true;
    void loadFeaturePricing().then(() => {
      if (alive) setPricingRevision((n) => n + 1);
    });
    return () => {
      alive = false;
    };
  }, []);
  const profileSaysVip =
    !!userId && signedInProfile?.id === userId && signedInProfile?.vip_status === 'vip';
  // The free week and a pass are not membership: past their allowance the server
  // charges the price without VIP, so the button must not promise the other one.
  const paysMemberPrice =
    lookupAnswered && isMember !== null ? isMember : profileSaysVip || profileSaysLifetime;
  const cost =
    paysMemberPrice && typeof rabbitDiamondCost === 'number' && rabbitDiamondCost > 0
      ? rabbitDiamondCost
      : featureCost('rabbit_hunt', paysMemberPrice);

  // Label only. The server decides the actual price, so this lookup must never
  // be able to block the button: it used to drive a `disabled={isCheckingVIP}`
  // that started true and was only cleared inside this async function, so a
  // hung (as opposed to rejected) VIP query disabled Rabbit Hunt forever with
  // nothing on screen to say why. The button is enabled from the first frame
  // and the label fills in when the answer arrives.
  //
  // It also reads the monthly USAGE, not just the VIP flag. The earlier attempt
  // at "stop saying FREE once the pool runs out" set `vipRemaining` from the
  // reveal response — which arrives strictly after the button has been pressed,
  // and the button is unmounted the moment it has been. So the state was never
  // non-null while the label was on screen, and the 101st hunt still read FREE.
  // checkVIPStatus already returns monthlyLimits; the number just has to be
  // fetched BEFORE the press rather than reported after it.
  useEffect(() => {
    let cancelled = false;
    const entitlementUser = userId || null;
    if (entitlementUserRef.current !== entitlementUser) {
      // A failed refresh may keep the last known status for the same player,
      // but that status must never cross an account boundary.
      // The new player starts from what is known about THEM, never from
      // the previous player's answer.
      const fresh = initialRabbitEntitlement(entitlementUser, useUserStore.getState().user);
      entitlementUserRef.current = entitlementUser;
      setEntitlementStateUserId(entitlementUser);
      setIsVIP(fresh.isVIP);
      setIsMember(null);
      setIsLifetime(fresh.isLifetime);
      setVipRemaining(fresh.vipRemaining);
    }
    const checkVIP = async () => {
      if (!userId) {
        if (!cancelled) {
          setEntitlementStateUserId(null);
          setIsVIP(false);
          setIsLifetime(false);
          setVipRemaining(null);
        }
        return;
      }
      try {
        const usageVersion = rabbitVipUsageVersion(userId);
        const status = await vipService.checkVIPStatus(userId);
        if (cancelled || activeUserRef.current !== entitlementUser) return;
        setIsMember(!!status?.isVIP);
        if (rabbitVipUsageVersion(userId) !== usageVersion) {
          const latest = initialRabbitEntitlement(userId, useUserStore.getState().user);
          setEntitlementStateUserId(entitlementUser);
          setAnsweredFor(entitlementUser);
          setIsVIP(latest.isVIP);
          setIsLifetime(latest.isLifetime);
          setVipRemaining(latest.vipRemaining);
          return;
        }
        setEntitlementStateUserId(entitlementUser);
        setAnsweredFor(entitlementUser);
        setIsVIP(!!status?.entitled);
        const lifetime = status?.status === 'lifetime';
        setIsLifetime(lifetime);
        if (lifetime) {
          // An unlimited entitlement has no countdown. Clearing the previous
          // user's finite number also prevents stale account-switch paint.
          setVipRemaining(null);
          rememberRabbitEntitlement(entitlementUser as string, {
            isVIP: true,
            isLifetime: true,
            vipRemaining: null,
          });
          return;
        }
        if (!status?.entitled) {
          setVipRemaining(null);
          rememberRabbitEntitlement(entitlementUser as string, {
            isVIP: false,
            isLifetime: false,
            vipRemaining: null,
          });
          return;
        }
        const pool = status?.monthlyLimits?.rabbitHunts;
        const remaining =
          pool && typeof pool.limit === 'number' && typeof pool.used === 'number'
            ? Math.max(0, pool.limit - pool.used)
            : null;
        setVipRemaining(remaining);
        rememberRabbitEntitlement(entitlementUser as string, {
          isVIP: true,
          isLifetime: false,
          vipRemaining: remaining,
        });
      } catch (err) {
        /* 2026-08-28: was `setIsVIP(false)`. checkVIPStatus now THROWS when the
           read fails rather than answering "not VIP" (a failed read is not a
           downgrade — see VIPService), so overwriting here would re-create the
           bug one level up: a blip mid-session took a paying member's free
           hunt away and offered them the paid path instead. Keep what we last
           knew; `isVIP` starts false, so a failure on the very first check
           still grants nothing. */
        reportError(err, 'RabbitHunt.Error');
      }
    };
    checkVIP();
    return () => {
      cancelled = true;
    };
  }, [userId, isAvailable, setVipRemaining]);

  // A new hand's offer must not show the previous hand's cards.
  useEffect(() => {
    resetReveal();
  }, [isAvailable, cardsAvailable, resetReveal]);

  /* AUTO RUN RABBIT HUNT (Dan 2026-11-01): the setting presses the SAME
     handler a thumb presses — single-flight, charged on the server, toasts
     included — the moment the offer is up. One attempt per offer: TablePage
     keys this tile by hand number so it mounts fresh for every offer, and
     the ref stops a re-render from pressing twice while the first press is
     still settling. A guest has nobody to bill, so auto never fires for one
     — the manual button already answers that tap with its own "Please Log
     In" toast, and an automatic toast on every hand would be noise. */
  /* AUTO RUN SPENDS ONLY ON A FRESH VIP ANSWER (2026-11-02 review).
     `autoRun` arrives from TablePage as (stored setting AND useVIPStatus),
     and useVIPStatus is read once per page and refreshed only on an
     entitlement event - so a membership that lapsed while the tab stayed open
     kept pressing the paid reveal at the full non-VIP diamond price (the
     engine sells the felt window to everyone, so it cannot refuse). This
     tile already asks vipService.checkVIPStatus on every mount, i.e. on
     every offer; the automatic press now waits for THAT answer and fires
     only when it says VIP. A failed lookup never answers, so it never
     auto-spends; the manual button is unaffected. */
  const freshVipForAuto = lookupAnswered && entitlementBelongsToUser && isVIP;
  const autoPressedRef = useRef(false);
  useEffect(() => {
    if (!autoRun || !isAvailable || !userId || !freshVipForAuto) return;
    if (autoPressedRef.current || hasRevealed || isRevealing) return;
    autoPressedRef.current = true;
    handleReveal();
  }, [autoRun, isAvailable, userId, freshVipForAuto, hasRevealed, isRevealing, handleReveal]);

  // The hotkey sees exactly what the button sees: a handler while an offer
  // is up and not yet revealed, nothing otherwise.
  const hotkeyLive = isAvailable && !hasRevealed;
  useEffect(() => {
    if (!registerHotkey) return;
    registerHotkey(hotkeyLive ? () => void handleReveal() : null);
    return () => registerHotkey(null);
  }, [registerHotkey, hotkeyLive, handleReveal]);

  if (!isAvailable && !hasRevealed) {
    return null;
  }

  // (pendingCount removed 2026-08-26 — it fed the old in-panel reveal, which
  // now renders on the CommunityCards board.)

  return (
    <div className="rabbit-hunt">
      {/* POKERBROS PARITY 2026-08-26 (frame-by-frame of RABBIT HUNT.MOV): the
          reference button is a COMPACT ICON, anchored bottom-LEFT above the
          table toolbar, that fades in once the pot has shipped and vanishes on
          the tap. No text label — the artwork carries the name. The cost badge
          stays as a corner pill: the reference app does not bill per hunt, we
          do, and a paid tap with no visible price is not an option here. */}
      {!hasRevealed && (
        <button
          className={`rabbit-hunt__button ${isRevealing ? 'rabbit-hunt__button--loading' : ''} ${visibleIsVIP ? 'rabbit-hunt__button--vip' : ''}`}
          onClick={handleReveal}
          disabled={isRevealing}
          aria-busy={isRevealing}
          aria-label={
            isRevealing
              ? isSlow
                ? 'Still Connecting To Rabbit Hunt'
                : 'Revealing Rabbit Hunt'
              : visibleIsLifetime
                ? 'Rabbit Hunt, Unlimited With Lifetime VIP'
                : visibleIsVIP && typeof visibleVipRemaining === 'number' && visibleVipRemaining > 0
                  ? `Rabbit Hunt, ${visibleVipRemaining} Free This Month`
                  : `Rabbit Hunt, ${cost} Diamonds`
          }
          title="Rabbit Hunt (B)"
          aria-keyshortcuts="b"
        >
          <img
            className="rabbit-hunt__icon-img"
            src={rabbitHuntIcon}
            alt=""
            aria-hidden="true"
            draggable={false}
          />
          {/* Dan 2026-08-26: "there is enough space below to add the current
              total rabbit hunts the user has left." The count overlays INSIDE
              the tile rather than growing the button. VIP-only by necessity:
              the monthly pool is the one per-user stock the client can know
              BEFORE the press (checkVIPStatus above) — the offer event is a
              table broadcast and cannot carry a per-user number, and a pack's
              uses_remaining only comes back after a reveal consumes one.
              Non-VIPs have no stock, only a price, and the price pill already
              shows it.

              The bare numeral, not "N Left": this is a 36px HUD tile now (see
              RabbitHunt.css) and it carries the count exactly the way the time
              bank tile in the same slot carries its own — a numeral in the
              bottom-right corner. The word does not fit and does not need to;
              the aria-label above still says "N Free This Month" in full, so
              nothing is lost to a screen reader. */}
          {!visibleIsLifetime &&
            !isRevealing &&
            typeof (visibleVipRemaining ?? packRemaining) === 'number' && (
              <span className="rabbit-hunt__remaining">{visibleVipRemaining ?? packRemaining}</span>
            )}
          {!visibleIsLifetime && (
            <span
              className={`rabbit-hunt__cost ${visibleIsLifetime || (visibleIsVIP && visibleVipRemaining !== 0) ? 'rabbit-hunt__cost--free' : ''}`}
            >
              {/* A VIP whose monthly pool is spent pays like anyone else, so the
                  label has to stop saying FREE the moment it runs out. */}
              {visibleIsVIP && visibleVipRemaining === 0
                ? `${cost}`
                : visibleIsVIP
                  ? 'Free'
                  : `${cost}`}
            </span>
          )}
        </button>
      )}

      {isSlow && (
        <span className="rabbit-hunt__status" role="status">
          Still Connecting...
        </span>
      )}
      {/* Cards are now rendered natively on the CommunityCards board */}
    </div>
  );
}

export default RabbitHunt;
