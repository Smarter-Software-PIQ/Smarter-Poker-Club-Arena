/**
 *  VIP PAGE: Membership, Benefits And Diamond Activity
 */

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { MEDIA_BASE } from '../utils/mediaBase';
import { supabase } from '../lib/supabase';
import { ownProfile } from '../lib/ownProfile';
import { masterBus } from '../core/MasterBus';
import { useAuthUser } from '../hooks/useAuthUser';
import {
  vipService,
  VIP_MONTHLY_ALLOWANCES,
  FEATURE_PRICING,
  normalizeVIPPurchaseError,
  type VIPFeature,
  type VIPMonthlyLimits,
} from '../services/VIPService';
import { loadFeaturePricing } from '../services/featurePricingLoader';
import type { VipStatus } from '../utils/vipStatus';
import { reportError } from '../utils/errorReporter';
import { VIPCardsModal } from '../components/vip/VIPCardsModal';
import { VIPPerksGrid, type VIPPerk } from '../components/vip/VIPPerksGrid';
import { DiamondTopUpModal } from '../components/vip/DiamondTopUpModal';
import { VIPMembershipPlate } from '../components/vip/VIPMembershipPlate';
import { VIPActivityHistory, type DiamondActivity } from '../components/vip/VIPActivityHistory';
import { readBalanceAfter } from '../utils/readBalanceAfter';
import { useToast } from '../components/common/Toast';
import DiamondWalletModal, { diamondTxLabel } from '../components/wallet/DiamondWalletModal';
import './VIPPage.css';
import '../components/ops/ArenaOps.css';
import './VIPPageArena.css';
import vipPanorama from '../components/lobby/console-art/vegas-fountains.webp';
import PageSkeleton from '../components/common/PageSkeleton';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import RewardsOverlayPortal from '../components/rewards/RewardsOverlayPortal';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import PageBar from '../components/help/PageBar';
import { formatPopupText } from '../utils/popupStyle';
import { usePageTitle } from '../hooks/usePageTitle';
import { appNavigate } from '../lib/routerBridge';
import {
  VIP_MEMBERSHIP_PURCHASE_PATH,
  useVipIntroEligibility,
  vipMembershipPurchaseHref,
} from '../hooks/useVipIntroEligibility';

const FEATURE_ACRONYMS: Record<string, string> = {
  ai: 'AI',
  bb: 'BB',
  gto: 'GTO',
  vip: 'VIP',
};

const ALL_THROWABLES_ART = `${MEDIA_BASE}images/marketplace/throwables/all-throwables-access-v1-opt-v1.webp`;

// The same purchase and benefit share an illustration, regardless of price or eligibility.
const FEATURE_ART: Record<Exclude<VIPFeature, 'theme_unlock' | 'club_creation'>, string> = {
  rabbit_hunt: `${MEDIA_BASE}rewards/daily-v2/rabbit.webp`,
  show_stack_bb: `${MEDIA_BASE}assets/club-buttons/lobby/chrome-arena-mtt-v1/deepstack-opt-v1.webp`,
  all_in_squeeze: `${MEDIA_BASE}rewards/daily-v2/boardlayout.webp`,
  time_bank_seconds: `${MEDIA_BASE}rewards/daily-v2/legacy/Time-Bank.webp`,
  throwable: ALL_THROWABLES_ART,
  emoji_pack: `${MEDIA_BASE}rewards/daily-v2/reaction.webp`,
  tag_pack: `${MEDIA_BASE}rewards/daily-v2/bookmark.webp`,
};

const formatFeatureName = (feature: string) =>
  feature
    .split('_')
    .map((word) => FEATURE_ACRONYMS[word] ?? `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(' ');

export default function VIPPage() {
  usePageTitle('VIP');
  const { user } = useAuthUser();
  const toast = useToast();

  const [isVIP, setIsVIP] = useState(false);
  /** The server has answered for this account. Until then `isVIP` is a default, not a no. */
  const [vipRead, setVipRead] = useState(false);
  /* Which membership, not which rung. Dan 2026-09-04: "THERE IS NO SUCH THING
     AS 'PLATINUM VIP' BTW. JUST VIP, AND LIFETIME VIP." */
  const [vipGrade, setVipGrade] = useState<VipStatus>('none');
  const [vipExpiresAt, setVipExpiresAt] = useState<Date | null>(null);
  const [monthlyLimits, setMonthlyLimits] = useState<VIPMonthlyLimits>({
    rabbitHunts: { used: 0, limit: 0 },
    timeBankSeconds: { used: 0, limit: 0 },
    emojis: { used: 0, limit: 0 },
    tags: { used: 0, limit: 0 },
    throwables: { used: 0, limit: 0 },
  });
  const [diamonds, setDiamonds] = useState(0);
  const [loading, setLoading] = useState(true);
  const [showInfoModal, setShowInfoModal] = useState(false);
  const [showTopUpModal, setShowTopUpModal] = useState(false);
  const [showDiamondHistory, setShowDiamondHistory] = useState(false);
  const [purchasing, setPurchasing] = useState<string | null>(null);
  const [stateUserId, setStateUserId] = useState<string | undefined>();
  // React state is not synchronous: two taps in the same frame can both see
  // `purchasing === null`. This ref closes that mobile double-tap window before
  // the first network request leaves the device.
  const purchaseInFlightRef = useRef(false);
  const purchaseRequestRef = useRef(0);
  const activeUserIdRef = useRef(user?.id);
  /** Bumped once the server's prices are read, so the shop prints those. */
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
  const [vipEntranceComplete, setVIPEntranceComplete] = useState(false);

  // Promise continuations can run before an account-change effect. Update the
  // identity ref during render so an old response cannot paint a new account.
  activeUserIdRef.current = user?.id;

  // Toasts render through a document-level portal. Scope the shared success
  // palette to this Marketplace route only, then restore the rest of the app's
  // existing toast presentation as soon as the route unmounts.
  useEffect(() => {
    document.body.classList.add('marketplace-color-scope');
    return () => document.body.classList.remove('marketplace-color-scope');
  }, []);

  const [recentDiamondActivities, setRecentDiamondActivities] = useState<DiamondActivity[]>([]);
  const [diamondActivityState, setDiamondActivityState] = useState<'loading' | 'ready' | 'error'>(
    'loading'
  );
  /* CLAUDE.md 10.86 rule 1: "I could not tell" is a distinct outcome and must
     have its own name. The balance was read with
     the error discarded, so a failed read landed on the player as a confident
     zero - the estate's signature failure mode, on a money surface. These
     states are what keep an unreadable figure apart from a real zero. */
  const [diamondBalanceState, setDiamondBalanceState] = useState<'loading' | 'ready' | 'error'>(
    'loading'
  );

  const membershipPerks = useMemo(() => {
    const isLifetime = vipGrade === 'lifetime';
    const perks: VIPPerk[] = [
      {
        id: 'rabbit',
        artworkSrc: FEATURE_ART.rabbit_hunt,
        icon: 'rabbit',
        title: 'Rabbit Hunt',
        description: isLifetime
          ? 'Unlimited Rabbit Hunts With No Diamond Charge'
          : 'See Undealt Cards',
        value: isLifetime ? 'Unlimited' : `${VIP_MONTHLY_ALLOWANCES.rabbitHunts} / Month`,
      },
      {
        id: 'timebank',
        artworkSrc: FEATURE_ART.time_bank_seconds,
        icon: 'timer',
        title: 'Time Bank',
        description: isLifetime
          ? 'Unlimited Standard 20-Second Time Bank Activations'
          : `${VIP_MONTHLY_ALLOWANCES.timeBanks} Free Per Month, 20 Seconds Each`,
        value: isLifetime ? 'Unlimited' : `${VIP_MONTHLY_ALLOWANCES.timeBanks} / Month`,
      },
      {
        id: 'emojis',
        artworkSrc: FEATURE_ART.emoji_pack,
        icon: 'chat',
        title: 'Emojis',
        description: isLifetime
          ? 'Every Digital Emoji Pack Included'
          : `${VIP_MONTHLY_ALLOWANCES.emojis.toLocaleString()} Free Per Month`,
        value: isLifetime ? 'Included' : VIP_MONTHLY_ALLOWANCES.emojis.toLocaleString(),
      },
      {
        id: 'tags',
        artworkSrc: FEATURE_ART.tag_pack,
        icon: 'stats',
        title: 'Player Tags',
        description: isLifetime
          ? 'Every Digital Player Tag Included'
          : `${VIP_MONTHLY_ALLOWANCES.tags.toLocaleString()} Free Per Month`,
        value: isLifetime ? 'Included' : VIP_MONTHLY_ALLOWANCES.tags.toLocaleString(),
      },
      {
        id: 'throwable',
        icon: 'diamond',
        artworkSrc: ALL_THROWABLES_ART,
        title: 'All Throwables',
        description: isLifetime
          ? 'Unlimited Throwables With No Diamond Charge'
          : `${VIP_MONTHLY_ALLOWANCES.throwables} Free Per Month`,
        value: isLifetime ? 'Unlimited' : `${VIP_MONTHLY_ALLOWANCES.throwables}`,
      },
      {
        id: 'stack',
        artworkSrc: FEATURE_ART.show_stack_bb,
        icon: 'stats',
        title: 'Show Stack In Big Blinds',
        description: 'Included For Every Player',
        value: 'Included',
      },
      {
        id: 'offline',
        artworkSrc: `${MEDIA_BASE}rewards/daily-v2/legacy/Streak-Shield.webp`,
        icon: 'settings',
        title: 'Offline Protection',
        description: 'Included For Every Player',
        value: 'Included',
      },
      {
        id: 'autobank',
        artworkSrc: `${MEDIA_BASE}rewards/daily-v2/watch.webp`,
        icon: 'timer',
        title: 'Auto Time Bank',
        description: 'Included For Every Player',
        value: 'Included',
      },
    ];

    if (isLifetime) {
      perks.push(
        {
          id: 'table-cosmetics',
          artworkSrc: `${MEDIA_BASE}rewards/daily-v2/carbonfelt.webp`,
          icon: 'settings',
          title: 'Table Skins And Backgrounds',
          description: 'All Cataloged Digital Options Included',
          value: 'Included',
        },
        {
          id: 'card-cosmetics',
          artworkSrc: `${MEDIA_BASE}rewards/daily-v2/cobaltdeck.webp`,
          icon: 'spade',
          title: 'Card Backs And Dealer Buttons',
          description: 'All Cataloged Digital Options Included',
          value: 'Included',
        },
        {
          id: 'avatar-cosmetics',
          artworkSrc: `${MEDIA_BASE}rewards/daily-v2/profilepin.webp`,
          icon: 'info',
          title: 'VIP Avatars, Frames, And Auras',
          description: 'All VIP-Only Digital Options Included',
          value: 'Included',
        }
      );
    }

    return perks;
  }, [vipGrade]);

  // VIP entrance animation
  useEffect(() => {
    if (!loading) {
      const timer = setTimeout(() => setVIPEntranceComplete(true), 200);
      return () => clearTimeout(timer);
    }
  }, [loading]);

  // Bus listener: update diamond balance when changed from other pages (debounced)
  useEffect(() => {
    if (!user?.id) return;
    const unsubDiamond = masterBus.subscribeDebounced(
      'DIAMOND_BALANCE_CHANGED',
      (event: any) => {
        if (event?.payload?.newBalance !== undefined) {
          // A balance that arrived from a completed movement is a real read,
          // so it also clears an earlier "could not tell".
          setDiamonds(event.payload.newBalance);
          setDiamondBalanceState('ready');
        }
      },
      500
    );
    return unsubDiamond;
  }, [user?.id]);

  // Every account or visibility refresh gets a generation. Late responses
  // from account A cannot paint account B or leave it stuck in loading state.
  const loadGenerationRef = useRef(0);

  const loadVIPStatus = useCallback(
    async (getIsMounted?: () => boolean) => {
      const requestedUserId = user?.id;
      const generation = ++loadGenerationRef.current;
      const isCurrent = () =>
        generation === loadGenerationRef.current &&
        activeUserIdRef.current === requestedUserId &&
        (!getIsMounted || getIsMounted());

      if (!requestedUserId) {
        if (isCurrent()) {
          setStateUserId(undefined);
          setLoading(false);
        }
        return;
      }

      if (isCurrent()) {
        setLoading(true);
        setRecentDiamondActivities([]);
        setDiamondActivityState('loading');
        setDiamondBalanceState('loading');
      }
      try {
        const vipStatus = await vipService.checkVIPStatus(requestedUserId);
        if (!isCurrent()) return;
        setIsVIP(vipStatus.isVIP);
        setVipRead(true);
        setVipGrade(vipStatus.status);
        setVipExpiresAt(vipStatus.expiresAt);
        setMonthlyLimits(vipStatus.monthlyLimits);

        /* supabase-js RESOLVES with `{ data: null, error }`; it does not throw.
           Both reads below discarded the error, so an RLS denial, a dropped
           connection or a PGRST 503 became `profData?.diamonds || 0` and the
           player was shown a balance of 0 for money that was still there. The
           error is now bound, reported, and kept as its own state. */
        const { data: profData, error: profError } = await ownProfile(requestedUserId)
          .select('diamonds')
          .maybeSingle();

        if (!isCurrent()) return;
        if (profError) {
          reportError(profError, 'VIPPage.Diamond_balance_load_failed', {
            userId: requestedUserId,
          });
          setDiamonds(0);
          setDiamondBalanceState('error');
        } else {
          setDiamonds(Number(profData?.diamonds ?? 0));
          setDiamondBalanceState('ready');
        }

        /* Diamonds live in diamond_transactions. Read both transaction type
           columns because older rows use `type`, and report a failed money
           read instead of presenting an empty history as fact. */
        const { data: ledgerData, error: ledgerError } = await supabase
          .from('diamond_transactions')
          .select('id, type, transaction_type, amount, player_line, balance_after, created_at')
          .eq('user_id', requestedUserId)
          .order('created_at', { ascending: false })
          .limit(10);

        if (!isCurrent()) return;
        if (ledgerError) {
          reportError(ledgerError, 'VIPPage.Diamond_activity_load_failed', {
            userId: requestedUserId,
          });
          setRecentDiamondActivities([]);
          setDiamondActivityState('error');
        } else if (ledgerData) {
          const mapped = ledgerData.map((entry) => {
            const amount = Number(entry.amount ?? 0);
            const kind = entry.transaction_type || entry.type || '';
            return {
              id: entry.id,
              date: new Date(entry.created_at),
              action: amount > 0 ? 'earned' : 'spent',
              /* Phase 6: the ledger's own player line (player_line), never the
                 raw description an operator wrote. The fallback is the kind's
                 row label, the same one PlayerWalletPage and DiamondWalletModal
                 use - NOT the bare `kind`, which would have printed a player a
                 snake_case enum ("arena_deposit") where every other surface
                 says "Diamond Arena Buy-In". `diamondTxLabel` never returns
                 blank: an unknown kind is Title Cased and an empty one reads
                 "Diamond Movement". */
              description:
                (typeof entry.player_line === 'string' && entry.player_line) ||
                diamondTxLabel(kind),
              diamonds: Math.abs(amount),
              /* A row with no recorded balance-after is UNKNOWN, not 0
                 (CLAUDE.md 10.86): three production rows carry none, and
                 printing "Diamond Balance 0" under them told the player a
                 figure nobody wrote down. */
              balanceAfter: readBalanceAfter(entry.balance_after),
            } as DiamondActivity;
          });
          setRecentDiamondActivities(mapped);
          setDiamondActivityState('ready');
        } else {
          setRecentDiamondActivities([]);
          setDiamondActivityState('ready');
        }
      } catch {
        if (isCurrent()) {
          setRecentDiamondActivities([]);
          setDiamondActivityState('error');
          // Whatever threw, every figure this load owns is unread. None of
          // them may be left reading as a settled zero.
          setDiamondBalanceState('error');
          toast.error('Failed To Load VIP Status');
        }
      } finally {
        if (isCurrent()) {
          setStateUserId(requestedUserId);
          setLoading(false);
        }
      }
    },
    [toast, user?.id]
  );

  useVisibilityRefresh(() => {
    if (user?.id) return loadVIPStatus();
  });

  useEffect(() => {
    loadGenerationRef.current += 1;
    purchaseRequestRef.current += 1;
    purchaseInFlightRef.current = false;
    setPurchasing(null);
    setIsVIP(false);
    setVipRead(false);
    setVipGrade('none');
    setVipExpiresAt(null);
    setMonthlyLimits({
      rabbitHunts: { used: 0, limit: 0 },
      timeBankSeconds: { used: 0, limit: 0 },
      emojis: { used: 0, limit: 0 },
      tags: { used: 0, limit: 0 },
      throwables: { used: 0, limit: 0 },
    });
    setDiamonds(0);
    setRecentDiamondActivities([]);
    setDiamondActivityState('loading');
    setDiamondBalanceState('loading');
    setStateUserId(undefined);
    setLoading(true);

    let isMounted = true;
    void loadVIPStatus(() => isMounted);
    return () => {
      isMounted = false;
      loadGenerationRef.current += 1;
    };
  }, [loadVIPStatus]);

  const handlePurchase = async (feature: VIPFeature) => {
    if (!user?.id || purchaseInFlightRef.current) return;

    const requestedUserId = user.id;
    const request = ++purchaseRequestRef.current;
    const isCurrent = () =>
      request === purchaseRequestRef.current && activeUserIdRef.current === requestedUserId;
    purchaseInFlightRef.current = true;
    setPurchasing(feature);
    try {
      const featureLabel = formatFeatureName(feature);
      const result = await vipService.purchaseFeature(requestedUserId, feature);
      if (!isCurrent()) return;
      if (result.success) {
        if (result.idempotent && result.granted === false) {
          toast.success(`${featureLabel} Purchase Already Processed`);
          return;
        }
        const nextBalance = Math.max(0, diamonds - result.charged);
        toast.success(`Purchased ${featureLabel} For ${result.charged} Diamonds`);
        setDiamonds(nextBalance);
        masterBus.emit('DIAMOND_BALANCE_CHANGED', {
          newBalance: nextBalance,
          delta: -result.charged,
          source: 'vip_feature_purchase',
        });

        const category =
          feature === 'emoji_pack'
            ? 'emote_pack'
            : feature === 'throwable'
              ? 'throwable'
              : feature === 'time_bank_seconds'
                ? 'time_bank'
                : feature === 'all_in_squeeze'
                  ? 'table_feature'
                  : null;
        if (category) {
          masterBus.emit('ENTITLEMENTS_CHANGED', {
            userId: requestedUserId,
            category,
            assetId: feature,
            quantity: 1,
            source: 'vip-purchase',
          });
        }
      } else if (result.alreadyOwned) {
        toast.success(`You Already Own ${featureLabel}`);
        if (feature === 'emoji_pack') {
          masterBus.emit('ENTITLEMENTS_CHANGED', {
            userId: requestedUserId,
            category: 'emote_pack',
            assetId: feature,
            source: 'vip-purchase',
          });
        }
      } else {
        toast.error(normalizeVIPPurchaseError(result.error));
      }
    } catch {
      if (isCurrent()) toast.error('Purchase Failed');
    } finally {
      if (isCurrent()) {
        purchaseInFlightRef.current = false;
        setPurchasing(null);
      }
    }
  };

  /* THE FIRST-MONTH PRICE, WHERE A NON-MEMBER DECIDES (Dan, 2026-11-26). Asked
     only once this page knows the account is not a member; no answer prints no
     price, and the native app never prints one. */
  const pageReady = !loading && stateUserId === user?.id;
  const vipIntro = useVipIntroEligibility(pageReady && vipRead && !isVIP);

  // A read that failed is not "not a member": nothing is sold on it.
  if (!pageReady || !vipRead) {
    return (
      <div className="vip-page arena-workspace">
        <ArenaWorkspaceHeader
          area="finance"
          panoramaSrc={vipPanorama}
          emblem={
            <img
              className="vip-membership-crown"
              src={`${MEDIA_BASE}rewards/daily-v2/legacy/VIP-Bonus.webp`}
              alt=""
            />
          }
          title="VIP Membership"
          summary="Manage Your Membership And Included Benefits."
        />
        <PageBar
          titleAs={false}
          showHelp={false}
          title="VIP Membership"
          status={pageReady ? 'UNAVAILABLE' : 'SYNCING'}
          statusTone="attention"
        />
        {pageReady ? (
          <section className="vip-section arena-case arena-ops-case" role="alert">
            <h3 className="arena-section-title">Your Membership Could Not Be Read</h3>
            <p className="section-desc">
              Nothing Has Changed On Your Account. Try Again In A Moment.
            </p>
            <button type="button" className="diamond-buy-btn" onClick={() => void loadVIPStatus()}>
              Try Again
            </button>
          </section>
        ) : (
          <div className="loading-state">
            <PageSkeleton variant="stats" />
          </div>
        )}
      </div>
    );
  }

  /* #SmarterDesign (player pages batch P6, 2026-11-28): Dan's order "THE SAME
     #SMARTERDESIGN UPGRADE TO EVERY SINGLE PAGE" moves /vip off the Rewards
     Circuit page bar and the painted shark panels onto the arena workspace:
     the chrome mast, the membership, the card, the activity, the balance and
     the features each an arena case, figures on chrome tiles, keys on chrome
     with the one primary lit, every record a chrome row. The dress is
     VIPPageArena.css, scoped under this page's arena root; every figure, word
     and Buy key is unchanged (tests/components/vipPageIsPinned.test.tsx). */
  return (
    <div className="vip-page arena-workspace">
      <ArenaWorkspaceHeader
        area="finance"
        panoramaSrc={vipPanorama}
        emblem={
          <img
            className="vip-membership-crown"
            src={`${MEDIA_BASE}rewards/daily-v2/legacy/VIP-Bonus.webp`}
            alt=""
          />
        }
        title="VIP Membership"
        summary="Manage Your Membership And Included Benefits."
      />
      {/* MEMBERSHIP AND ALLOWANCES.
          Replaces VIPStatsHeader + TierProgressionCard + VIPBenefitsGrid, all
          three deleted with src/constants/vipTiers.ts on 2026-09-05. See the
          header of VIPMembershipPlate for what those three were promising. */}
      {vipEntranceComplete && (
        <VIPMembershipPlate
          arena
          status={vipGrade}
          expiresAt={vipExpiresAt}
          limits={monthlyLimits}
        />
      )}

      {/* THE CARD, AND ONLY WHAT IT ACTUALLY BUYS.
          Was headed "VIP Diamond" over a "Diamond Member" label in #ffd700 on a
          gold-glow card - three names for a membership that has two (Dan
          2026-09-04), in a colour outside the schema (Dan 2026-09-05).

          Three of the eight perks it listed did not say a true thing, checked
          against feature_pricing, fn_purchase_feature and the engine:

            "+6% Score Boost"             nothing in either repo applies a
                                          scoring boost of any kind
            "All Packs" emojis            the allowance is 1,200 a month
            "Unlimited" offline protection  the word Dan struck; it is
                                          included, which is a different claim

          A FOURTH WAS TRUE AND I CUT IT ANYWAY. "500 Free Throws Per Month" is
          real: fn_use_throwable counts this calendar month's rows in
          `throw_usage` and charges only from the 501st. I removed it on the
          strength of an empty pricing column that nothing read (dropped
          2026-12-23). Restored the same day, and metered on the plate above rather than
          asserted here. The lesson is in the law: an empty column is not an
          absent feature, and the enforcement is whatever the function does.

          Ordinary VIP remains metered at those server-backed caps. The exact
          Lifetime membership branches to its separately enforced unlimited
          gameplay and cataloged digital-cosmetic contract. */}
      {isVIP && (
        <section
          className="vip-section vip-card-section arena-case arena-ops-case"
          style={{
            opacity: vipEntranceComplete ? 1 : 0,
            transform: vipEntranceComplete ? 'translateY(0)' : 'translateY(12px)',
            transition: 'all 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
          }}
        >
          <h3 className="arena-section-title">Your Card</h3>
          <div className="vip-card-active">
            <div className="vip-card-art">
              <img
                /* /vip-card.webp does not exist at the hub root and 404d in
                   production. The real asset is images/vip-card.png, which is
                   what GlobalHeader already uses; BASE_URL keeps it correct
                   under the /hub/club-arena/ base path. */
                src={`${MEDIA_BASE}images/vip-card.png`}
                alt="VIP Card"
                className="vip-card-image"
              />
            </div>
            <div className="vip-card-info">
              <span className="vip-card-tier">
                {vipGrade === 'lifetime' ? 'Lifetime VIP' : 'VIP'}
              </span>
              <span className="vip-card-expiry">
                {vipGrade === 'lifetime'
                  ? 'Never Expires'
                  : vipExpiresAt
                    ? `Renews ${vipExpiresAt.toLocaleDateString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                      })}`
                    : 'Active'}
              </span>
            </div>
            <button className="vip-extend-btn" onClick={() => setShowInfoModal(true)}>
              View Benefits
            </button>
          </div>

          <VIPPerksGrid perks={membershipPerks} />
        </section>
      )}

      {/* Activity History */}
      {vipEntranceComplete && (
        <VIPActivityHistory
          arena
          activities={recentDiamondActivities}
          state={diamondActivityState}
          onRetry={() => void loadVIPStatus()}
        />
      )}

      {/* Diamond Balance */}
      <section className="vip-section vip-balance-section arena-case arena-ops-case">
        <div className="diamond-balance">
          <div className="diamond-balance__identity">
            <img
              className="diamond-balance__icon"
              src={`${MEDIA_BASE}images/diamond-icon.webp`}
              alt=""
              aria-hidden="true"
            />
            <div className="diamond-balance__copy arena-meter">
              {/* An unreadable balance reads "Unavailable", never "0". A player
                  who is told they hold zero diamonds stops trying to spend
                  them, and this figure was a discarded read away from saying
                  that to somebody with a full wallet. */}
              <span
                className={`diamond-count${
                  diamondBalanceState === 'error' ? ' diamond-count--unknown' : ''
                }`}
              >
                {diamondBalanceState === 'error' ? 'Unavailable' : diamonds.toLocaleString()}
              </span>
              <span className="diamond-label">Diamonds</span>
            </div>
          </div>
          <div className="diamond-balance__actions arena-switch arena-ops-primary">
            <button
              className="diamond-buy-btn diamond-buy-btn--primary"
              onClick={() => setShowTopUpModal(true)}
            >
              Buy Diamonds
            </button>
            <button
              className="diamond-buy-btn diamond-buy-btn--secondary"
              onClick={() => setShowDiamondHistory(true)}
            >
              View History
            </button>
          </div>
        </div>
      </section>

      {/* A-la-Carte Purchases */}
      {!isVIP && (
        <section className="vip-section vip-buy-section arena-case arena-ops-case">
          <h3 className="arena-section-title">Buy Features</h3>
          <p className="section-desc">
            Not A Member? Purchase Features Individually With Diamonds, Or{' '}
            <a
              href={vipMembershipPurchaseHref()}
              onClick={(event) => {
                event.preventDefault();
                appNavigate(VIP_MEMBERSHIP_PURCHASE_PATH);
              }}
            >
              Get VIP Membership
            </a>
            .
          </p>
          {/* The first-month price is its own line under the invitation, in
              the schema's brass, never run on from the sentence above it. */}
          {vipIntro.priceLine && <p className="section-offer">{vipIntro.priceLine}</p>}
          {vipIntro.reasonLine && <p className="section-desc">{vipIntro.reasonLine}.</p>}

          <div className="purchase-grid">
            {Object.entries(FEATURE_PRICING)
              // A generic "theme_unlock" does not identify a theme and cannot
              // issue a usable entitlement. Themes are bought/redeemed from
              // Table Studio and the rewards catalog, where the exact preset
              // bundle is part of the server-side SKU.
              // "club_creation" sells nothing: see docs/handoffs/club-arena-product-completion/.
              .filter(
                ([feature, pricing]) =>
                  feature !== 'theme_unlock' &&
                  feature !== 'club_creation' &&
                  pricing.costWithoutVip > 0
              )
              .map(([feature, pricing]) => (
                <div key={feature} className="purchase-card arena-ledger-row">
                  <div className="purchase-info">
                    {FEATURE_ART[feature as keyof typeof FEATURE_ART] && (
                      <img
                        className="purchase-feature-art"
                        src={FEATURE_ART[feature as keyof typeof FEATURE_ART]}
                        alt=""
                        decoding="async"
                      />
                    )}
                    <span className="purchase-name">{formatFeatureName(feature)}</span>
                    <span className="purchase-desc">{formatPopupText(pricing.description)}</span>
                  </div>
                  <div className="purchase-action">
                    <span className="purchase-cost">{pricing.costWithoutVip} Diamonds</span>
                    <button
                      className="purchase-btn"
                      onClick={() => handlePurchase(feature as VIPFeature)}
                      disabled={purchasing === feature || diamonds < pricing.costWithoutVip}
                    >
                      {purchasing === feature ? 'Processing' : 'Buy'}
                    </button>
                  </div>
                </div>
              ))}
          </div>
        </section>
      )}

      {/* Info Modal */}
      <VIPCardsModal
        isOpen={showInfoModal}
        onClose={() => setShowInfoModal(false)}
        vipStatus={vipGrade}
      />

      {/* Diamond Top-Up Modal */}
      <DiamondTopUpModal
        isOpen={showTopUpModal}
        onClose={() => setShowTopUpModal(false)}
        onPurchaseComplete={(newBal) => {
          setDiamonds(newBal);
          setDiamondBalanceState('ready');
        }}
      />

      {/* Diamond Wallet History Modal */}
      <RewardsOverlayPortal>
        <DiamondWalletModal
          isOpen={showDiamondHistory}
          onClose={() => setShowDiamondHistory(false)}
          onBuyClick={() => {
            setShowDiamondHistory(false);
            setShowTopUpModal(true);
          }}
        />
      </RewardsOverlayPortal>
    </div>
  );
}
