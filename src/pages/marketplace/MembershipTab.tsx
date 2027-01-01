/**
 * MARKETPLACE : Membership tab: monthly, yearly, and Lifetime VIP.
 *  - Every term is bought with money, through verified Card checkout.
 *  - VIP IS NEVER BOUGHT WITH DIAMONDS (Dan, 2026-12-22). This tab used to
 *    carry a "Pay N Diamonds" button on every plan; it is gone, with the
 *    whole request and recovery flow behind it. World Hub answers 410 on the
 *    old route and the database refuses on its own. Do not bring it back:
 *    tests/vip-is-bought-with-money-only.law.test.ts.
 * Pricing remains server-authoritative.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { confirmDialog } from '../../components/common/confirmDialog';
import { useToast } from '../../components/common/Toast';
import { formatDate } from '../../utils/format';
import { formatPopupText } from '../../utils/popupStyle';
import { IS_NATIVE_BUILD } from '../../lib/appBase';
import styles from '../MarketplacePage.module.css';
import {
  isVerifiedCheckoutPrecommitRefusal,
  isVerifiedCheckoutTerminalExpiration,
  marketplacePurchaseScope,
  checkoutProviderReadyForCurrentPlatform,
  isNativeMarketplaceRuntime,
  readOrCreateMarketplacePurchaseIntent,
  retireMarketplacePurchaseIntent,
  startCheckout,
  fetchVipIntroEligibility,
  VIP_INTRO_OFFER,
  subscriptionCheckoutOfferConfirmation,
  nativePurchaseRequestFor,
  type StoreCatalog,
  type VipPlan,
  type WalletInfo,
} from './marketplaceShared';
import { vipUsd } from '../../lib/arenaDisplay/vipUsd';

/**
 * The store SDK module (src/lib/native/purchases.ts). App build only, and a
 * function of its own on purpose: Rollup keeps everything written inside a
 * `try` block whatever a constant says (its default
 * treeshake.tryCatchDeoptimization), so this import() written inside the
 * handlers' try blocks made the web build emit the store SDK and its Capacitor
 * plugins for players who can never run them. Here IS_NATIVE_BUILD removes it.
 */
function nativePurchases() {
  return IS_NATIVE_BUILD
    ? import('../../lib/native/purchases')
    : Promise.reject(new Error('The app store lives in the app build only.'));
}

// This is the established gold VIP card used by the Arena. Membership state,
// plan names, prices, and actions remain live DOM beside it; Marketplace must
// not replace it with generated term-specific frames.
const VIP_CARD_ART = `${import.meta.env.BASE_URL}images/vip-card.png`;

interface MembershipTabProps {
  clubId: string;
  userId: string;
  wallet: WalletInfo;
  /** plan table served by /api/club-arena/store-catalog */
  plans: VipPlan[];
  /** True only after the server confirms the current plan and price table. */
  catalogVerified: boolean;
  /** Bypasses the catalog TTL immediately before a payment is authorized. */
  refreshCatalogForPurchase: () => Promise<StoreCatalog>;
  onWalletChanged: () => void;
}

export default function MembershipTab({
  clubId,
  userId,
  wallet,
  plans,
  catalogVerified,
  refreshCatalogForPurchase,
  onWalletChanged,
}: MembershipTabProps) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  // State does not latch two events fired in one React commit. Every membership
  // path shares this ref so touch+click can create only one purchase intent.
  const inFlightRef = useRef(false);
  const activeOwnerRef = useRef({ userId, clubId });
  const paymentAttemptRef = useRef(0);
  const paymentAbortRef = useRef<AbortController | null>(null);

  /* The synchronous latch blocks touch+click overlap. Financial identity is
     separate and durable in sessionStorage, bound to account + plan + price,
     so a reload after a lost response still replays the same request. */
  const claimIntent = (key: string): boolean => {
    if (inFlightRef.current) return false;
    inFlightRef.current = true;
    setBusy(key);
    return true;
  };

  const releaseIntent = () => {
    inFlightRef.current = false;
    setBusy(null);
  };

  useLayoutEffect(() => {
    activeOwnerRef.current = { userId, clubId };
    paymentAttemptRef.current += 1;
    paymentAbortRef.current?.abort();
    paymentAbortRef.current = null;
    inFlightRef.current = false;
    setBusy(null);
  }, [clubId, userId]);

  useEffect(
    () => () => {
      paymentAttemptRef.current += 1;
      paymentAbortRef.current?.abort();
      paymentAbortRef.current = null;
    },
    []
  );

  /* THE APP STORE BUILD (2026-09-08). Inside the Capacitor app a subscription
     is sold through StoreKit / Play Billing (startCheckout branches to
     src/lib/native/purchases.ts), and Apple 3.1.2 requires two things a web
     page never needed: a Restore Purchases button and a way to reach the
     store's own subscription management screen. Both are native-only; the
     web keeps its Stripe copy and its /hub/diamond-store link untouched. */
  const native = isNativeMarketplaceRuntime();
  const cardPaymentAvailable = checkoutProviderReadyForCurrentPlatform('subscription');

  /* VIP FIRST MONTH FOR ONE DOLLAR (Dan, 2026-11-26). The server says whether
     this account has ever held a Card subscription; until it answers, and
     whenever it cannot, the regular price is shown and confirmed. Web only:
     a StoreKit / Play subscription is priced by the store, not by Stripe. */
  const [introEligible, setIntroEligible] = useState<boolean | null>(null);
  const refreshIntroEligibility = useCallback(async () => {
    if (!userId || native) {
      setIntroEligible(null);
      return;
    }
    const owner = userId;
    const eligible = await fetchVipIntroEligibility(owner);
    if (activeOwnerRef.current.userId === owner) setIntroEligible(eligible);
  }, [userId, native]);
  useEffect(() => {
    setIntroEligible(null);
    void refreshIntroEligibility();
  }, [refreshIntroEligibility]);
  const firstMonthOfferFor = (plan: VipPlan) =>
    !native &&
    introEligible === true &&
    !wallet.isVip &&
    plan.planKey === VIP_INTRO_OFFER.planKey &&
    cardCheckoutIsReady(plan) &&
    plan.priceUsd === VIP_INTRO_OFFER.regularCents / 100;

  const restorePurchases = async () => {
    if (!cardPaymentAvailable) {
      toast.error('App Store Purchase Recovery Is Temporarily Unavailable On This Build.');
      return;
    }
    if (!claimIntent('restore')) return;
    const attemptId = ++paymentAttemptRef.current;
    paymentAbortRef.current?.abort();
    const controller = new AbortController();
    paymentAbortRef.current = controller;
    const attemptIsCurrent = () =>
      !controller.signal.aborted &&
      paymentAttemptRef.current === attemptId &&
      activeOwnerRef.current.userId === userId &&
      activeOwnerRef.current.clubId === clubId;
    try {
      const { restoreNativePurchases } = await nativePurchases();
      const result = await restoreNativePurchases(userId);
      if (!attemptIsCurrent()) return;
      if (result.ok) {
        toast.success('Purchases Restored');
        onWalletChanged();
      } else {
        toast.error(
          result.error === 'store_not_configured'
            ? 'Purchases Are Not Set Up On This Build Yet.'
            : 'Could Not Restore Purchases.'
        );
      }
    } catch {
      if (attemptIsCurrent()) toast.error('Could Not Restore Purchases.');
    } finally {
      if (paymentAbortRef.current === controller) {
        paymentAbortRef.current = null;
        releaseIntent();
      }
    }
  };

  const manageSubscription = async () => {
    if (!cardPaymentAvailable) {
      toast.error('App Store Subscription Management Is Temporarily Unavailable On This Build.');
      return;
    }
    if (!claimIntent('manage-subscription')) return;
    const attemptId = ++paymentAttemptRef.current;
    paymentAbortRef.current?.abort();
    const controller = new AbortController();
    paymentAbortRef.current = controller;
    const attemptIsCurrent = () =>
      !controller.signal.aborted &&
      paymentAttemptRef.current === attemptId &&
      activeOwnerRef.current.userId === userId &&
      activeOwnerRef.current.clubId === clubId;
    try {
      const { openNativeSubscriptionManagement } = await nativePurchases();
      await openNativeSubscriptionManagement(userId);
    } catch {
      if (attemptIsCurrent()) toast.error('Could Not Open Subscription Settings.');
    } finally {
      if (paymentAbortRef.current === controller) {
        paymentAbortRef.current = null;
        releaseIntent();
      }
    }
  };

  /*
   * A LIFETIME MEMBER CANNOT BUY MORE VIP, AND THE SERVER SAYS SO WITH A 409.
   *
   * Dan 2026-09-04: "you can't actually buy anything with diamonds anywhere,
   * you get an error message from any and all pages." His account is
   * lifetime VIP. This tab rendered "Extend For 150 Diamonds", "Pay 1,999
   * Diamonds" and "Pay 19,999 Diamonds" to him regardless, and every press
   * went to the server, which refused each one - correctly - with
   * "Lifetime VIP already includes this pass". `storeFetch` turns that into
   * a thrown error and the catch below turned it into a red toast. Three
   * buttons, three purchases that could never succeed, three errors.
   *
   * The World Hub's own store page already short-circuits this case
   * (diamond-store.js). So does this tab now: a lifetime member sees the
   * plans as included, not for sale.
   */
  const isLifetime = wallet.loaded && wallet.vipTier === 'lifetime';
  const cardCheckoutIsReady = (plan: VipPlan) =>
    wallet.loaded &&
    !isLifetime &&
    catalogVerified &&
    cardPaymentAvailable &&
    plan.cardCheckoutReady === true &&
    Boolean(plan.checkoutPlan) &&
    (!native || nativePurchaseRequestFor('subscription', [{ plan: plan.checkoutPlan }]) !== null);

  /* REMOVED 2026-09-05 with the Daily Pass. Dan: "just vip, monthly, yearly
     or lifetime". It called /api/store/purchase-daily-vip, which is deleted -
     nothing was ever sold on it (0 'vip_daily' diamond transactions, 0
     purchases carrying that redemption intent), so no receipt depends on it. */

  const buyWithCard = async (plan: VipPlan) => {
    if (!wallet.loaded) {
      toast.error('Your Membership Status Is Unavailable Right Now');
      return;
    }
    if (isLifetime) {
      toast.info('Lifetime VIP Already Includes Every Plan');
      return;
    }
    if (!catalogVerified) {
      toast.error('Live Pricing Is Temporarily Unavailable');
      return;
    }
    if (!cardCheckoutIsReady(plan)) {
      toast.error('Card Checkout Is Not Available For This Plan On This Device');
      return;
    }
    if (!claimIntent(`card-${plan.id}`)) return;
    let purchaseScope: string | null = null;
    let purchaseRequestId: string | null = null;
    let purchaseWasResumed = false;
    const attemptId = ++paymentAttemptRef.current;
    paymentAbortRef.current?.abort();
    const controller = new AbortController();
    paymentAbortRef.current = controller;
    const attemptIsCurrent = () =>
      !controller.signal.aborted &&
      paymentAttemptRef.current === attemptId &&
      activeOwnerRef.current.userId === userId &&
      activeOwnerRef.current.clubId === clubId;
    try {
      const currentCatalog = await refreshCatalogForPurchase();
      if (!attemptIsCurrent()) return;
      const currentPlan = currentCatalog.vipPlans.find((entry) => entry.id === plan.id);
      if (
        !currentCatalog.fromServer ||
        !currentPlan ||
        !currentPlan.cardCheckoutReady ||
        !currentPlan.checkoutPlan ||
        (native &&
          nativePurchaseRequestFor('subscription', [{ plan: currentPlan.checkoutPlan }]) === null)
      ) {
        throw new Error('Card Checkout Could Not Be Verified. No Payment Was Started.');
      }
      if (
        currentPlan.checkoutPlan !== plan.checkoutPlan ||
        currentPlan.priceUsd !== plan.priceUsd ||
        currentPlan.priceDiamonds !== plan.priceDiamonds
      ) {
        throw new Error('Pricing Was Updated. Review The Current Plan Before Purchasing.');
      }
      const firstMonthOffer = firstMonthOfferFor(currentPlan);
      const offerConfirmation = subscriptionCheckoutOfferConfirmation(
        userId,
        currentPlan,
        firstMonthOffer
      );
      if (!offerConfirmation) {
        throw new Error('The Checkout Terms Could Not Be Verified. No Payment Was Started.');
      }
      purchaseScope = marketplacePurchaseScope(userId, 'vip-card', currentPlan.id);
      const purchaseIntent = readOrCreateMarketplacePurchaseIntent(
        purchaseScope,
        JSON.stringify({
          version: 1,
          type: 'subscription',
          id: currentPlan.id,
          plan: currentPlan.checkoutPlan,
          priceUsd: currentPlan.priceUsd,
          priceDiamonds: currentPlan.priceDiamonds,
          // Only present for the first-month offer, so a regular-price
          // intent keeps the identity it had before the offer existed.
          ...(firstMonthOffer ? { introCents: VIP_INTRO_OFFER.firstPeriodCents } : {}),
        })
      );
      purchaseRequestId = purchaseIntent.requestId;
      purchaseWasResumed = purchaseIntent.resumed;
      await startCheckout(
        'subscription',
        [{ plan: currentPlan.checkoutPlan }],
        `club=${encodeURIComponent(clubId)}&tab=membership`,
        {
          requestId: purchaseIntent.requestId,
          expectedUserId: userId,
          offerConfirmation,
          signal: controller.signal,
          onIntroOfferChanged: () => {
            void refreshIntroEligibility();
          },
          confirmChangeCard: (serverMessage) =>
            confirmDialog({
              title: 'Choose A Different Card',
              message:
                formatPopupText(serverMessage) ||
                `A Saved Card Already Received The ${vipUsd(1)} Offer. Continue To Checkout And Choose A Different Card?`,
              confirmText: 'Choose Different Card',
              cancelText: 'Cancel',
            }),
          confirmBankrollChallenge1500: () =>
            confirmDialog({
              title: 'Bankroll Challenge Target Increases To 1,500',
              message: `You Have An Active 25 To 1,000 Bankroll Challenge. Accepting The ${vipUsd(1)} VIP Promo Keeps Your Challenge Active And Increases Your Payout Target From 1,000 To 1,500 Chips. Accept The 1,500 Target And Continue?`,
              confirmText: 'Accept 1,500 Target',
              cancelText: 'Keep 1,000 Target',
            }),
        }
      );
    } catch (err: unknown) {
      if (!attemptIsCurrent()) return;
      if (
        purchaseScope &&
        purchaseRequestId &&
        (isVerifiedCheckoutTerminalExpiration(err) ||
          (!purchaseWasResumed && isVerifiedCheckoutPrecommitRefusal(err)))
      ) {
        if (!retireMarketplacePurchaseIntent(purchaseScope, purchaseRequestId)) {
          toast.warning(
            'Checkout Did Not Start, But Its Protected Recovery Record Changed And Was Not Cleared. Review The Pending Purchase Before Trying Again.'
          );
        }
      }
      if (!(err as { userDeclinedConfirmation?: boolean })?.userDeclinedConfirmation) {
        toast.error(err instanceof Error ? err.message : 'Could Not Start Checkout');
      }
      // The server refuses a checkout whose amount due today differs from its
      // own decision. Read the decision again so the card shows what it charges.
      void refreshIntroEligibility();
    } finally {
      if (paymentAbortRef.current === controller) {
        paymentAbortRef.current = null;
        // Native StoreKit/Play success and cancellation stay inside the SPA.
        // Always release the synchronous latch after the sheet resolves.
        releaseIntent();
      }
    }
  };

  return (
    <>
      {/* Dan, 2026-10-17: the intro paragraph is gone; the section keeps its
          title. */}
      <div className={styles.sectionIntro}>
        <h2 className={styles.sectionTitle}>VIP Membership</h2>
      </div>

      {!catalogVerified && (
        <div className={styles.infoNote} role="alert">
          Live Pricing Is Temporarily Unavailable. Plans Are Display Only Until Verification
          Returns.
        </div>
      )}

      {/* Current status */}
      <div
        className={
          wallet.loaded && wallet.isVip ? styles.vipStatusActive : styles.vipStatusInactive
        }
      >
        {!wallet.loaded ? (
          <span role="alert">
            Membership Status Is Temporarily Unavailable. Purchases Stay Paused Until Verification
            Returns.
          </span>
        ) : wallet.isVip ? (
          <>
            <span className={styles.vipStatusBadge}>VIP Active</span>
            <span>
              {wallet.vipTier === 'lifetime'
                ? 'Lifetime Membership'
                : wallet.vipExpiresAt
                  ? `${wallet.vipTier ? `${wallet.vipTier.charAt(0).toUpperCase()}${wallet.vipTier.slice(1)} Plan, ` : ''}Expires ${formatDate(wallet.vipExpiresAt)}`
                  : 'Active Membership'}
            </span>
          </>
        ) : (
          <span>You Are Not A VIP Member Yet. Pick A Plan Below.</span>
        )}
      </div>

      <div className={styles.planGrid}>
        {plans.map((plan) => {
          return (
            <div
              key={plan.id}
              className={`${styles.planCard} ${plan.featured ? styles.planCardFeatured : ''}`}
            >
              {plan.featured && <span className={styles.pkgRibbon}>Most Popular</span>}
              <div className={styles.planArt}>
                <img
                  className={styles.planArtImage}
                  src={VIP_CARD_ART}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  decoding="async"
                />
              </div>
              <div className={styles.planName}>{formatPopupText(plan.name)}</div>
              <div className={styles.planPrice}>
                {/* Every term is priced in US dollars, printed with "$" (Dan,
                    2026-12-17) through vipUsd. No Diamond figure is shown:
                    VIP is bought with money only (Dan, 2026-12-22). */}
                {firstMonthOfferFor(plan) ? vipUsd(1) : vipUsd(plan.priceUsd ?? 0)}
              </div>
              {/* The first-month offer is a sentence a player decides on, not a
                  nine pixel term label: it has its own readable class, and
                  planPeriod stays as it was for Per Month, Per Year and One
                  Payment. The amount and its unit never break apart. */}
              {firstMonthOfferFor(plan) ? (
                <div className={styles.planOffer}>
                  {`First Month With 500 Diamonds And 25 Chips, Then ${vipUsd(plan.priceUsd ?? 0)} Per Month.`}{' '}
                  <span className={styles.planOfferTerms}>
                    Cancel Anytime After The First 10 Days Of Activation.
                  </span>
                </div>
              ) : (
                <div className={styles.planPeriod}>{formatPopupText(plan.period)}</div>
              )}
              <ul className={styles.planFeatures}>
                {plan.features.map((f) => (
                  <li key={f}>{formatPopupText(f)}</li>
                ))}
              </ul>
              {isLifetime ? (
                <button className={styles.btnGhostWide} disabled aria-disabled="true">
                  Included With Lifetime VIP
                </button>
              ) : (
                <>
                  {/* A dormant server plan id is not a sale capability. Keep the
                      button hidden until the catalog confirms the complete Card
                      charge, grant, refund and dispute lifecycle is ready. */}
                  {cardCheckoutIsReady(plan) && (
                    <button
                      className={styles.btnPrimary}
                      disabled={busy !== null}
                      onClick={() => buyWithCard(plan)}
                      aria-label={`${wallet.isVip ? 'Switch To' : 'Subscribe To'} ${formatPopupText(plan.name)} With Card`}
                    >
                      {busy === `card-${plan.id}`
                        ? native
                          ? 'Opening Store'
                          : 'Opening Checkout'
                        : wallet.isVip
                          ? 'Switch To This Plan'
                          : native
                            ? 'Subscribe'
                            : firstMonthOfferFor(plan)
                              ? `Subscribe For ${vipUsd(1)}`
                              : 'Subscribe With Card'}
                    </button>
                  )}
                  {!cardCheckoutIsReady(plan) && (
                    <button className={styles.btnGhostWide} disabled aria-disabled="true">
                      {catalogVerified ? 'Card Checkout Unavailable' : 'Live Pricing Unavailable'}
                    </button>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>

      {native ? (
        <div className={styles.infoNote}>
          Subscriptions Renew Automatically Through Your App Store Account And Can Be Canceled
          Anytime. Lifetime Never Renews.
          {!cardPaymentAvailable &&
            ' App Store Checkout And Recovery Stay Paused Until Provider Verification Is Available.'}{' '}
          <button
            type="button"
            className={styles.inlineLink}
            disabled={busy !== null || !cardPaymentAvailable}
            onClick={manageSubscription}
          >
            {busy === 'manage-subscription' ? 'Opening Settings' : 'Manage Subscription'}
          </button>
          {' Or '}
          <button
            type="button"
            className={styles.inlineLink}
            disabled={busy !== null || !cardPaymentAvailable}
            onClick={restorePurchases}
          >
            {busy === 'restore' ? 'Restoring' : 'Restore Purchases'}
          </button>
        </div>
      ) : (
        <div className={styles.infoNote}>
          {/* The sentences come first and the link closes the note, so no
              sentence ever starts on its own line with a stray full stop. */}
          Card Subscriptions Renew Automatically And Can Be Canceled Anytime After The First 10 Days
          Of Activation. Lifetime Never Renews.{' '}
          <a className={styles.inlineLink} href="/hub/diamond-store?tab=vip">
            Manage Subscription
          </a>
        </div>
      )}
    </>
  );
}
