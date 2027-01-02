/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * HAMBURGER MENU — Smarter Casino Realism Command Drawer
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Clean, classy navigation with complete page coverage
 * No emojis - professional Facebook-style design
 */

import { activeDrawerPath, drawerDestinations, readDrawerPaths } from './drawerDestinations';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import * as ownProfileMod from '../../lib/ownProfile';
import { supabase } from '../../lib/supabase';
import { identityDNA } from '../../core/IdentityDNA';
import InstallGuideButtons from './InstallGuideButtons';
import PokerTutorial from './PokerTutorial';
import { canWatchTutorial, isClubLanding, type InstallPlatform } from '../../lib/pokerTutorial';
import { useAuthUser } from '../../hooks/useAuthUser';
import { unionService } from '../../services/UnionService';
import { useToast } from '../common/Toast';
import { masterBus } from '../../core/MasterBus';
import { useMasterBusSubscription } from '../../hooks/useMasterBusSubscription';
import { useWalletStore } from '../../stores/useWalletStore';
import { useHeaderDataStore } from '../../stores/useHeaderDataStore';
import { useOpenPlayerNotesLibrary } from '../../stores/usePlayerNoteDialogStore';
import { isClubStaff } from '../../types/clubRoles';
import {
  clubMessageAccessKey,
  useClubMessageStore,
  useOpenClubMessageEditor,
} from '../../stores/useClubMessageStore';
import { STORAGE_KEYS } from '../../lib/storage';
import { persistIdentity } from '../../lib/cachedIdentity';
import {
  DEFAULT_POKER_AVATAR_URL,
  handleAvatarImageError,
  getAvatarWithFallback,
  getDefaultPokerAvatarUrl,
} from '../../utils/avatarGenerator';
import { preloadRoute } from '../../utils/ChunkPreloader';
import { useVIPStatus } from '../../hooks/useVIP';
import { useRiverMenuSwitch } from '../../hooks/useRiverMenuSwitch';
import { useUserTableSettings } from '../../hooks/useUserTableSettings';
import { TableSettingsPanel } from '../table/TableSettingsPanel';
import { ThemeSettingsModal } from '../table/ThemeSettingsModal';
import { getClubLevel, ClubLevelInfo } from '../../utils/clubLevels';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import { reportError } from '../../utils/errorReporter';
import { resolveVipStatus } from '../../utils/vipStatus';
import { leaveForHub } from '../../lib/openExternal';
import { mayLeaveCurrentPage } from '../../lib/navigationGuard';
import { AUTH_STORAGE_KEY, SPA_AUTH_BREADCRUMB } from '../../lib/authUtils';
import { isPlatformStaffRole } from '../../utils/platformRoles';
import { fetchGameCreationAccess } from '../../services/GameAccessService';
import { soundService } from '../../services/SoundService';
import { isSoundAllowed } from '../../utils/soundGate';
import { isVibrationPreferred, setVibrationAllowed } from '../../utils/vibrationGate';
import { triggerHaptic } from '../../services/HapticService';
import { TapHaptic } from '../haptics/TapHaptic';
import { DeviceCheck } from '../device/DeviceCheck';
import { vibrationHint } from '../device/deviceReport';
import { AvatarGallery } from '../customization/AvatarGallery';
import AvatarCosmetics from '../avatars/AvatarCosmetics';
import { CLUB_ARENA_SUPPORT_NAV, getClubArenaNavigation } from '../../config/clubArenaNavigation';
import { switchClubTarget } from '../../utils/clubScopedPath';
import { usePromoPlayThrough } from '../../hooks/usePromoPlayThrough';
import { hasPromoWithdrawalRestriction } from '../../utils/promoPlayThroughVisibility';
import { useUserStore } from '../../stores/useUserStore';
import { DIAMOND_ARENA_SLUG } from '../../lib/constants';
import { useClubWorkspace } from '../../contexts/ClubWorkspaceContext';
import { capture } from '../../lib/analytics';
import { VIP_MEMBERSHIP_PURCHASE_PATH } from '../../hooks/useVipIntroEligibility';
import { useVipMenuOffer } from '../../hooks/useVipMenuOffer';
import { VipSignupPlate } from '../vip/VipSignupPlate';
import { usesInAppStorefront } from '../../utils/hubMarketplace';
import { fetchQuickLinkClubs, type QuickLinkClub } from '../../utils/clubQuickLink';
import {
  LeaderboardService,
  type LeaderboardRewardContext,
} from '../../services/LeaderboardService';
import {
  clearTableStudioCheckoutReturnUrl,
  readTableStudioCheckoutIntent,
  tableStudioCheckoutResult,
} from '../../lib/tableStudioCheckoutResume';
import { formatPopupText } from '../../utils/popupStyle';
import { enablePush, notificationPermission } from '../../lib/pushClient';
import { pushMenuState, type PushMenuState } from '../../lib/pushMenuState';
import { playerDisplayName, PLAYER_NAME_COLUMNS } from '../../utils/playerDisplayName';
import styles from './HamburgerMenu.module.css';
import { useCanCreateUnion, useCanOperateUnionNetwork } from '../../hooks/useCanCreateUnion';
import { mediaUrl } from '../../utils/mediaBase';
import { signInUrl } from '../../lib/signIn';
import { IS_NATIVE_BUILD } from '../../lib/appBase';
import { rewardToolMatchesSearch as matchesRewardToolSearch } from './rewardToolSearch';
import { menuOffersCreateUnion } from './menuUnionDoor';
import { useInTabLobbyActive, useInTabLobbyClubId } from '../club/inTabLobbySurface';
import {
  readClubWelcomeSettings,
  clubWelcomeSetupMissing,
  welcomeNudgeAlreadyShown,
  markWelcomeNudgeShown,
} from '../../services/ClubWelcomeMessageService';

/* Dan 2026-08-30: "THE FIRST LETTER OF EVERY WORD INSIDE THE HAMBURGER MENU
   MUST BE CAPITALIZED. AS WELL AS EVERY CLICKABLE PAGE AND SUBPAGE."
   Enforced in the render path — the same reasoning as the Toast layer's house
   rule: hundreds of label/description strings are written by many agents, and
   a style that lives in a convention drifts by the next commit. Every label
   and description this drawer renders passes through here. */
const tc = formatPopupText;

interface HamburgerMenuProps {
  isOpen: boolean;
  onClose: () => void;
}

// Facebook Dark Theme Colors (matching globals.css CSS variables)
const colors = {
  bg: 'var(--near-black)', // #18191A
  bgSecondary: 'var(--dark-surface)', // #242526
  bgHover: 'var(--card-surface)', // #3A3B3C
  text: 'var(--off-white)', // #E4E6EB
  textSecondary: 'var(--soft-white)', // #B0B3B8
  divider: 'var(--border-subtle)', // rgba(255,255,255,0.1)
  accent: 'var(--royal-blue)', // #1877F2
  accentHover: 'var(--royal-blue-dark)', // #0D5DC7
  success: 'var(--success)', // #31A24C
  danger: 'var(--danger)', // #F02849
};

export default function HamburgerMenu({ isOpen, onClose }: HamburgerMenuProps) {
  const navigate = useNavigate();
  const { user } = useAuthUser();
  const toast = useToast();
  const openPlayerNotesLibrary = useOpenPlayerNotesLibrary();
  const openClubMessageEditor = useOpenClubMessageEditor();
  const recordClubMessageAccess = useClubMessageStore((state) => state.recordAccess);
  // Turn On Notifications (Dan 2026-10-31): re-read every time the menu opens,
  // because permission and the subscription change outside this component.
  const [pushRow, setPushRow] = useState<PushMenuState>(null);
  const [pushBusy, setPushBusy] = useState(false);
  useEffect(() => {
    if (!isOpen || !user?.id) {
      setPushRow(null);
      return;
    }
    let live = true;
    void pushMenuState().then((state) => {
      if (live) setPushRow(state);
    });
    return () => {
      live = false;
    };
  }, [isOpen, user?.id]);
  const touchStartRef = useRef<number | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const previousBodyOverflowRef = useRef('');
  const navigatingRef = useRef(false);
  const dialogTitleId = useId();
  const tableSettingsId = useId();

  /**
   * LAZY INITIALIZERS (2026-08-28, first-paint flash sweep): these four
   * toggles began at hard-coded defaults and read localStorage one tick
   * later in the load effect — so an open drawer could flash the wrong
   * switch positions. The read is synchronous; do it before the first
   * paint, before any asynchronous profile refinement. The load
   * effect's async profile fetch still refines them afterwards.
   */
  const readStoredBool = (key: string, fallback: boolean): boolean => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : raw === 'true';
    } catch {
      return fallback;
    }
  };
  /* SEED FROM THE GATES, not from one of the two keys each gate reads.
     `soundGate` and `vibrationGate` fail closed on EITHER of their keys; reading
     only `club_arena_sounds` here meant a player who had muted IN-TABLE
     ('ca_sound_enabled'='false') opened this menu to a Sounds switch reading ON
     over a silent app. `useTableSound` was converted to `isSoundAllowed()` on
     2026-08-29 for exactly this reason and this component was not — the fourth
     hand-rolled copy of a two-key rule that lives in one place. */
  const [soundsEnabled, setSoundsEnabled] = useState(() => isSoundAllowed());
  const [vibrationsEnabled, setVibrationsEnabled] = useState(() => isVibrationPreferred());
  /* `showBBEnabled` state DELETED 2026-08-29: it was written in three places
     and READ IN NONE — no JSX, no condition. The switch a player sees lives in
     the expandable TableSettingsPanel and reads the hook directly. What
     survives is the localStorage MIRROR below, which is a real first-paint seed
     for the next cold open; the `setState` beside it only forced a re-render
     that changed nothing on screen. */
  // Avatar from persistent header store (avoids duplicate Supabase query)
  const avatarUrl = useHeaderDataStore((s) => s.avatarUrl);
  const equippedFrame = useHeaderDataStore((s) => s.equippedFrame);
  const equippedAura = useHeaderDataStore((s) => s.equippedAura);
  const [userName, setUserName] = useState<string>('');
  const [useRealName, setUseRealName] = useState(() =>
    readStoredBool(STORAGE_KEYS.USE_REAL_NAME, false)
  );
  const [showAvatarGallery, setShowAvatarGallery] = useState(false);
  const [isVIP, setIsVIP] = useState(false);
  /* An unverified player is offered phone verification from here too
     (2026-10-23, 2026-12-03): invite signups land in Club Arena, not the Hub
     home screen. Verifying pays 500 Diamonds and no longer grants VIP: VIP is
     the $1 first month only (Dan, 2026-12-17). */
  const [phoneUnverified, setPhoneUnverified] = useState(false);
  const [isPlatformStaff, setIsPlatformStaff] = useState(false);
  const { diamonds: diamondBalance } = useWalletStore();
  /* Sign Up For VIP (Dan 2026-12-17): the server's answer for this account,
     read again on each open once it is a minute old, and this device's live
     VIP state (src/hooks/useVipMenuOffer.ts). Never the one-shot profile read
     above: that read happens once per mount and ignores vip_expires_at. */
  const vipMenu = useVipMenuOffer(user?.id ?? null, isOpen);
  // Bible V8 §11.1: User table settings (12 toggles) from Supabase
  const {
    settings: tableSettings,
    loading: tableSettingsLoading,
    toggleSetting: toggleTableSetting,
  } = useUserTableSettings(user?.id);
  const riverVip = useVIPStatus(isOpen);
  const river = useRiverMenuSwitch(
    isOpen,
    user?.id,
    tableSettings.all_in_squeeze,
    toggleTableSetting,
    riverVip
  );
  /* THE ONLY WRITER of this switch's state and of its localStorage key.
     `useUserTableSettings` is the single reader of the canonical column, so
     mirroring here — rather than in a query of this component's own — is what
     removed the two-callback race described further down. The localStorage key
     is a first-paint seed for the next cold open; keeping it in step here
     means it can never disagree with the row for a whole session. */
  useEffect(() => {
    /* Wait for the row. Until it lands the hook is serving defaults, and
       writing those over the localStorage seed would show a cold-open user
       chips for a moment and then persist that as their answer. */
    if (tableSettingsLoading) return;
    try {
      localStorage.setItem(STORAGE_KEYS.SHOW_STACK_BB, String(tableSettings.show_stack_in_bb));
    } catch {
      /* private mode */
    }
  }, [tableSettings.show_stack_in_bb, tableSettingsLoading]);
  const [showTableSettings, setShowTableSettings] = useState(false);
  const [showDeviceCheck, setShowDeviceCheck] = useState(false);
  // What the Vibrations switch can do on this device, said under it
  // (an iPhone browser can only buzz under a finger; some browsers never can).
  const [vibrationNote] = useState(() => vibrationHint());
  const [showThemeSettings, setShowThemeSettings] = useState(false);
  const checkoutResumeHandledRef = useRef(false);

  const location = useLocation();
  const [tutorialRequest, setTutorialRequest] = useState<{
    scope: string;
    install?: InstallPlatform;
  } | null>(null);
  const tutorialScope = `${user?.id}:${location.key}`;
  useEffect(() => {
    if (isOpen || tutorialRequest?.scope !== tutorialScope) setTutorialRequest(null);
  }, [isOpen, tutorialRequest, tutorialScope]);
  const workspace = useClubWorkspace();
  const { canCreateUnion } = useCanCreateUnion();
  const { canOperateUnionNetwork } = useCanOperateUnionNetwork();
  const [clubLevelInfo, setClubLevelInfo] = useState<ClubLevelInfo | null>(null);
  const [clubChoices, setClubChoices] = useState<QuickLinkClub[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [attentionCount, setAttentionCount] = useState(0);
  const [rewardContexts, setRewardContexts] = useState<LeaderboardRewardContext[]>([]);
  const [rewardContextClubId, setRewardContextClubId] = useState<string>('');
  const [canManageGames, setCanManageGames] = useState(false);
  /**
   * The union this club is operated from, when the signed-in user is one of its
   * operators - its owner OR one of its union_admins.
   *
   * A member club's games are run from the union console, which is why
   * canManageGames goes false as soon as access.unionId is set. That correctly
   * hid the CLUB entry and then offered nothing in its place, so a union
   * operator had no Table Management door anywhere in the navigation. Owners
   * could still reach it through the union page; admins are bounced off that
   * page entirely, so for them the feature was unreachable from their account.
   */
  const [unionManageId, setUnionManageId] = useState<string | null>(null);
  const [gameAuthorityContext, setGameAuthorityContext] = useState('');
  const [gameAccessRevision, setGameAccessRevision] = useState(0);
  /** Bumped by a recheck: re-read the doors without closing them first. */
  const [gameAccessRecheck, setGameAccessRecheck] = useState(0);
  const gameAuthorityInputsRef = useRef('');

  // Stripe returns to the route where the player opened Table Studio. The
  // command drawer is mounted globally even while closed, so it is the one
  // launcher that can reliably restore the Studio on tables, settings and club
  // pages alike. The modal revalidates the stored asset and live price.
  useEffect(() => {
    if (checkoutResumeHandledRef.current) return;
    const result = tableStudioCheckoutResult(location.search);
    if (!result || !user?.id) return;
    checkoutResumeHandledRef.current = true;
    if (!readTableStudioCheckoutIntent(user.id)) {
      clearTableStudioCheckoutReturnUrl();
      toast.error('Your Previous Design Could Not Be Restored. Choose It Again To Continue.');
      return;
    }
    setShowThemeSettings(true);
  }, [location.search, toast, user?.id]);
  const recentStorageKey = `club_arena_nav_recents_v1:${user?.id || 'signed-out'}`;
  const pinStorageKey = `club_arena_nav_pins_v1:${user?.id || 'signed-out'}`;
  const [recentPaths, setRecentPaths] = useState<string[]>(() => readDrawerPaths(recentStorageKey));
  const [pinnedPaths, setPinnedPaths] = useState<string[]>(() => readDrawerPaths(pinStorageKey));

  /* ── THE MENU STAYS INSIDE THE CLUB YOU ARE INSIDE ────────────────────────
     Dan, 2026-09-02: "IF YOU ARE A PART OF MULTIPLE CLUBS (OR UNIONS) IT
     SHOULD ALWAYS BE OPEN TO THAT SPECIFIC CLUB."

     This read `location.pathname` alone, so the drawer only knew which club
     it was in while standing on a `/clubs/…` URL. The moment you took one
     club-scoped link — Leaderboards, Wallet, Marketplace, all of which live
     at global paths — `clubId` went null, every subsequent link in the drawer
     was rebuilt without a club, and the context select and staff sections
     disappeared. The club survived exactly one hop.

     `workspace.routeClubId` is the existing reader that already looks at BOTH
     the path and `?club=` (ClubWorkspaceContext.getRouteClubId), and the
     provider is mounted above this component. Using it means the drawer holds
     the club across every page in the club-scoped set, and the identifier it
     hands to `getClubArenaNavigation` is the same string the URL is carrying
     — slug stays slug, which is Dan's "THE SLUGS MUST MATCH". */
  const clubId = workspace.routeClubId;
  const unionRouteRef = useMemo(() => {
    const match = location.pathname.match(/^\/unions\/([^/]+)/);
    if (!match || match[1] === 'create') return null;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }, [location.pathname]);
  const gameAuthorityScopeKey = user?.id
    ? unionRouteRef
      ? `user:${user.id}:union:${unionRouteRef}`
      : workspace.clubUUID
        ? `user:${user.id}:club:${workspace.clubUUID}`
        : ''
    : '';
  const gameAuthorityKey = gameAuthorityScopeKey
    ? `${gameAuthorityScopeKey}:revision:${gameAccessRevision}`
    : '';
  const canManageGamesInContext = gameAuthorityContext === gameAuthorityKey && canManageGames;
  const unionManageIdInContext = gameAuthorityContext === gameAuthorityKey ? unionManageId : null;
  const clubRole = workspace.clubRole;
  /*
    Who may write this club's message (2026-12-06). The club's own staff are
    known from the workspace role. The owner of the union a club plays in is
    not a member of that club at all, and only the server knows about that
    oversight, so it is asked once per person per club and remembered for the
    session. The save is refused by the same server rule either way.
  */
  const clubMessageClubId = workspace.clubUUID;
  const clubMessageServerAccess = useClubMessageStore((state) =>
    user?.id && clubMessageClubId
      ? state.access[clubMessageAccessKey(user.id, clubMessageClubId)]
      : undefined
  );
  const canWriteClubMessage =
    Boolean(user?.id && clubMessageClubId) &&
    (isClubStaff(clubRole) || clubMessageServerAccess === true);
  useEffect(() => {
    const viewerId = user?.id;
    if (!isOpen || !viewerId || !clubMessageClubId || workspace.isOffline) return;
    if (clubMessageServerAccess !== undefined) return;
    let live = true;
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('fn_get_club_entry_message', {
          p_club_id: clubMessageClubId,
        });
        if (error) throw error;
        if (!live) return;
        const result = (data || {}) as { ok?: boolean; can_manage?: boolean };
        recordClubMessageAccess(
          viewerId,
          clubMessageClubId,
          Boolean(result.ok && result.can_manage)
        );
      } catch {
        /* No answer means no door. Club staff still see it by their role. */
      }
    })();
    return () => {
      live = false;
    };
  }, [
    isOpen,
    user?.id,
    clubMessageClubId,
    clubMessageServerAccess,
    workspace.isOffline,
    recordClubMessageAccess,
  ]);
  const welcomeNudged = useRef(new Set<string>());
  const welcomeActor = useRef<string | null>(user?.id || null);
  welcomeActor.current = user?.id || null;
  const [welcomeAccess, setWelcomeAccess] = useState<{
    actorId: string;
    clubs: string[];
    missing: string[];
  } | null>(null);
  useEffect(() => {
    let live = true;
    const accountId = user?.id;
    setWelcomeAccess(null);
    if (!accountId) return;
    void readClubWelcomeSettings(accountId, () => welcomeActor.current)
      .then((rows) => {
        if (live && welcomeActor.current === accountId) {
          const missing = rows.filter(clubWelcomeSetupMissing).map((row) => row.club_id);
          setWelcomeAccess({ actorId: accountId, clubs: rows.map((row) => row.club_id), missing });
          const clubKey = workspace.clubUUID || 'all';
          const key = `${accountId}:${clubKey}`;
          if (
            (workspace.clubUUID ? missing.includes(workspace.clubUUID) : missing.length > 0) &&
            !welcomeNudged.current.has(key) &&
            !welcomeNudgeAlreadyShown(accountId, clubKey)
          ) {
            welcomeNudged.current.add(key);
            markWelcomeNudgeShown(accountId, clubKey);
            toast.info(
              'Finish Setting Up Your Custom Messages. Tap To Open Custom Messages.',
              undefined,
              () => {
                if (!mayLeaveCurrentPage()) return;
                navigate(
                  workspace.clubUUID
                    ? `/clubs/${workspace.clubUUID}/welcome-message`
                    : '/welcome-messages'
                );
                onClose();
              }
            );
          }
        }
      })
      .catch((error) => {
        if (live && welcomeActor.current === accountId)
          reportError(error, 'HamburgerMenu.welcomeAccess');
      });
    return () => {
      live = false;
    };
  }, [isOpen, user?.id, workspace.clubUUID, clubRole, navigate, onClose, toast]);
  const canCustomizeWelcome =
    welcomeAccess !== null &&
    welcomeAccess.actorId === user?.id &&
    (workspace.clubUUID
      ? welcomeAccess.clubs.includes(workspace.clubUUID)
      : welcomeAccess.clubs.length > 0);
  /* No union in the Diamond Arena (ruling 16, Phase 10 line 6): the menu
     does not offer one to create while the arena is the club in context,
     including the arena's lobby opened as a tab over a table. See
     menuUnionDoor.ts. */
  const inTabLobbyActive = useInTabLobbyActive();
  const inTabLobbyClubId = useInTabLobbyClubId();
  const showCreateUnion = menuOffersCreateUnion(canCreateUnion, [
    clubId,
    workspace.clubUUID,
    inTabLobbyActive ? inTabLobbyClubId : null,
  ]);
  /* EITHER READER MAY SAY YES; NEITHER MAY VETO. This was
     `clubId ? workspace.isPlatformStaff : isPlatformStaff`, which was safe
     only while `clubId` meant "on a /clubs/… path". Now that it is also true
     on `/leaderboard?club=…`, that ternary would hand the whole decision to
     the workspace on ordinary global pages — and the workspace reports
     `isPlatformStaff: false` while it is still loading, and again if its
     authorization read fails. An admin would have watched Platform Operations
     blink out of their drawer on every club-scoped page, and lose it outright
     on a network stumble.

     The two are independent reads of the same `profiles.role` column, so OR
     is not a widening of trust: it is two witnesses to one fact, and this
     drawer is navigation rather than an authorization boundary (the route and
     API guards are what actually enforce /admin). */
  const effectivePlatformStaff = workspace.isPlatformStaff || isPlatformStaff;
  // Read only on a deliberate drawer open. Never use an agent float, club pot,
  // or a previous club's snapshot to decide what is in the player's wallet.
  const lastEnteredClubId = useUserStore((state) => state.currentClubId);
  const walletClub = inTabLobbyActive
    ? inTabLobbyClubId
    : clubId
      ? workspace.isMember
        ? workspace.clubUUID
        : null
      : lastEnteredClubId;
  const promoClub =
    isOpen && user?.id && !workspace.isOffline && walletClub !== DIAMOND_ARENA_SLUG
      ? walletClub
      : null;
  const promo = usePromoPlayThrough(promoClub, user?.id, Boolean(promoClub));
  const navigationGroups = getClubArenaNavigation({
    hasPlayerPromo: Boolean(
      promoClub &&
      !promo.loading &&
      !promo.error &&
      promo.summary &&
      hasPromoWithdrawalRestriction(promo.summary)
    ),
    clubId,
    clubRole,
    isPlatformStaff: effectivePlatformStaff,
    canManageGames: canManageGamesInContext,
    canCustomizeWelcome,
    welcomeSetupRequired:
      welcomeAccess !== null &&
      welcomeAccess.actorId === user?.id &&
      (workspace.clubUUID
        ? welcomeAccess.missing.includes(workspace.clubUUID)
        : welcomeAccess.missing.length > 0),
    canOperateUnionNetwork,
  });
  const filteredNavigationGroups = drawerDestinations(
    navigationGroups,
    pinnedPaths,
    recentPaths,
    searchQuery
  );
  const rewardToolMatchesSearch = matchesRewardToolSearch(searchQuery);

  useEffect(() => {
    setRecentPaths(readDrawerPaths(recentStorageKey));
    setPinnedPaths(readDrawerPaths(pinStorageKey));
  }, [pinStorageKey, recentStorageKey]);

  const activePath = activeDrawerPath(
    [
      ...navigationGroups.flatMap((group) => group.items.map((item) => item.path)),
      ...CLUB_ARENA_SUPPORT_NAV.map((item) => item.path),
      '/settings',
      '/notifications',
    ],
    location.pathname,
    location.search
  );
  const isActivePath = (path: string) => path === activePath;

  useEffect(() => {
    let cancelled = false;
    /* A RECHECK KEEPS THE DOORS WHILE IT ASKS (2026-11-29). A tab return or
       an account-channel rejoin announces an access change with `recheck`,
       and closing the Table Management doors before re-reading made them
       vanish and come back on every tab return. When nothing but the recheck
       moved, the answer on screen stays until the new one lands, and stays if
       the read fails; every other change closes them first, as before. */
    const inputs = [
      isOpen,
      user?.id ?? '',
      gameAuthorityKey,
      unionRouteRef ?? '',
      workspace.clubUUID ?? '',
    ].join('|');
    const quiet = gameAuthorityInputsRef.current === inputs;
    gameAuthorityInputsRef.current = inputs;
    if (!quiet) {
      setCanManageGames(false);
      setUnionManageId(null);
      setGameAuthorityContext('');
    }
    if (!isOpen || !user?.id || !gameAuthorityKey) {
      return () => {
        cancelled = true;
      };
    }

    const resolveGameAuthority = async () => {
      try {
        if (unionRouteRef) {
          /* The drawer is part of the global first-paint shell. Resolve a
             union slug only when this async authority path is actually used;
             a static resolver import would make every player download the
             union lookup and its Supabase dependency before first paint. */
          const { resolveUnionUUID } = await import('../../utils/unionIdResolver');
          const routeUnionId = await resolveUnionUUID(unionRouteRef);
          if (cancelled) return;
          if (!routeUnionId) {
            setCanManageGames(false);
            setUnionManageId(null);
            setGameAuthorityContext(gameAuthorityKey);
            return;
          }
          const operator = await unionService.isUnionAdmin(routeUnionId, user.id);
          if (cancelled) return;
          setCanManageGames(false);
          setUnionManageId(operator ? unionRouteRef : null);
          setGameAuthorityContext(gameAuthorityKey);
          return;
        }

        if (workspace.clubUUID) {
          const access = await fetchGameCreationAccess(workspace.clubUUID);
          if (cancelled) return;
          if (!access.unionId) {
            setCanManageGames(access.allowed);
            setUnionManageId(null);
            setGameAuthorityContext(gameAuthorityKey);
            return;
          }
          const operator = await unionService.isUnionAdmin(access.unionId, user.id);
          if (cancelled) return;
          setCanManageGames(false);
          setUnionManageId(operator ? access.unionId : null);
          setGameAuthorityContext(gameAuthorityKey);
        }
      } catch (error) {
        if (cancelled) return;
        reportError(error, 'HamburgerMenu.game_management_authority');
        // A recheck that could not be answered is not an answer: keep the doors.
        if (quiet) return;
        setCanManageGames(false);
        setUnionManageId(null);
        setGameAuthorityContext(gameAuthorityKey);
      }
    };

    void resolveGameAuthority();
    return () => {
      cancelled = true;
    };
  }, [
    gameAccessRecheck,
    gameAccessRevision,
    gameAuthorityKey,
    isOpen,
    unionRouteRef,
    user?.id,
    workspace.clubUUID,
  ]);

  useMasterBusSubscription('GAME_MANAGEMENT_ACCESS_CHANGED', (payload) => {
    if (payload.clubId && payload.clubId !== workspace.clubUUID) return;
    // A recheck re-reads the doors quietly; a real change closes them first.
    if (payload.recheck) setGameAccessRecheck((value) => value + 1);
    else setGameAccessRevision((value) => value + 1);
  });

  useEffect(() => {
    if (!isOpen || !clubId) {
      if (!clubId) {
        setClubLevelInfo(null);
      }
      return;
    }
    let isMounted = true;
    const fetchClubLevel = async () => {
      try {
        const resolvedId = await resolveClubUUID(clubId!);
        if (!isMounted) return;
        const { data, error } = await supabase
          .from('clubs')
          .select(
            'member_count, level, hierarchy_units_rounded_up, player_threshold_current, player_threshold_next, hierarchy_threshold_current, hierarchy_threshold_next'
          )
          .eq('id', resolvedId)
          .maybeSingle();

        if (error) {
          reportError(error, 'HamburgerMenu.fetchClubLevel');
          return;
        }

        if (data && isMounted) {
          setClubLevelInfo(
            getClubLevel({
              level: data.level || 1,
              playerCount: data.member_count || 0,
              hierarchyUnits: data.hierarchy_units_rounded_up || 0,
              playerThresholdCurrent: data.player_threshold_current || 0,
              playerThresholdNext: data.player_threshold_next || 0,
              hierarchyThresholdCurrent: data.hierarchy_threshold_current || 0,
              hierarchyThresholdNext: data.hierarchy_threshold_next || 0,
            })
          );
        }
      } catch {
        /* club-level fetch is best-effort; silent fallback to defaults above */
      }
    };
    fetchClubLevel();
    return () => {
      isMounted = false;
    };
  }, [isOpen, clubId, user?.id]);

  useEffect(() => {
    if (!isOpen) return;
    capture('club_arena_menu_opened', {
      route: location.pathname,
      club_id: workspace.clubUUID,
      club_role: clubRole,
      offline: workspace.isOffline,
    });
  }, [clubRole, isOpen, location.pathname, workspace.clubUUID, workspace.isOffline]);

  useEffect(() => {
    if (!isOpen || !user?.id) return;
    void fetchQuickLinkClubs(user.id).then(setClubChoices);
  }, [isOpen, user?.id]);

  useEffect(() => {
    if (!isOpen || !user?.id) {
      if (!user?.id) {
        setRewardContexts([]);
        setRewardContextClubId('');
      }
      return;
    }
    let cancelled = false;
    void LeaderboardService.getManageableRewardContexts(true)
      .then((contexts) => {
        if (cancelled) return;
        setRewardContexts(contexts);
        setRewardContextClubId((current) => {
          if (contexts.some((context) => context.club_id === current)) return current;
          const routeContext = contexts.find((context) => context.club_id === workspace.clubUUID);
          return routeContext?.club_id || contexts[0]?.club_id || '';
        });
      })
      .catch((error) => {
        if (cancelled) return;
        reportError(error, 'HamburgerMenu.Leaderboard_reward_contexts_failed');
        setRewardContexts([]);
        setRewardContextClubId('');
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, user?.id, workspace.clubUUID]);

  useEffect(() => {
    if (!isOpen || !workspace.clubUUID || !workspace.isClubStaff) {
      setAttentionCount(0);
      return;
    }
    let cancelled = false;
    void supabase
      .from('disputes')
      .select('id', { count: 'exact', head: true })
      .eq('club_id', workspace.clubUUID)
      .in('status', ['open', 'under_review', 'escalated'])
      .then(({ count, error }) => {
        if (error) {
          reportError(error, 'HamburgerMenu.Attention_count_failed');
          return;
        }
        if (!cancelled) setAttentionCount(count || 0);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, workspace.clubUUID, workspace.isClubStaff]);

  const drawerRef = useRef<HTMLDivElement>(null);

  // Lock background scroll, contain keyboard focus, and restore the opener.
  useEffect(() => {
    if (!isOpen) return;

    previousFocusRef.current = document.activeElement as HTMLElement | null;
    previousBodyOverflowRef.current = document.body.style.overflow;
    navigatingRef.current = false;
    document.body.style.overflow = 'hidden';

    const drawer = drawerRef.current;
    if (!drawer) return;

    const getFocusable = () =>
      Array.from(
        drawer.querySelectorAll<HTMLElement>(
          // input[tabindex="-1"] excluded: a TapHaptic switch inside a button is
          // for the finger, never a keyboard stop.
          'button:not([disabled]), [href], input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((element) => element.offsetParent !== null);

    const containFocus = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;

      const focusable = getFocusable();
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) {
        event.preventDefault();
        drawer.focus();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    drawer.addEventListener('keydown', containFocus);
    requestAnimationFrame(() => getFocusable()[0]?.focus());

    return () => {
      document.body.style.overflow = previousBodyOverflowRef.current;
      drawer.removeEventListener('keydown', containFocus);
      if (!navigatingRef.current && previousFocusRef.current?.isConnected) {
        previousFocusRef.current.focus();
      }
    };
  }, [isOpen, onClose]);

  // Load user data and settings
  useEffect(() => {
    /* ── THE GATES, NOT ONE OF THEIR TWO KEYS ────────────────────────────
       This read `STORAGE_KEYS.SOUNDS` ('club_arena_sounds') and
       `STORAGE_KEYS.VIBRATIONS` ('vibrationsEnabled') RAW and unconditionally
       — so it overwrote the gate-derived seed above one render later, and
       undid the fix that seed exists to be. In the exact case that fix names
       (`ca_sound_enabled='false'`, `club_arena_sounds='true'`) the switch went
       back to reading ON over a silent app.

       Both gates fail closed on EITHER of their two keys, so re-reading them
       here is the only answer that agrees with the seed AND with the engine.
       `useRealName` keeps its raw read: it has one key and no gate. */
    setSoundsEnabled(isSoundAllowed());
    setVibrationsEnabled(isVibrationPreferred());
    const useReal = localStorage.getItem(STORAGE_KEYS.USE_REAL_NAME);
    if (useReal !== null) setUseRealName(useReal === 'true');

    if (user?.id) {
      const menuProfileCols = `avatar_url:arena_avatar_url, ${PLAYER_NAME_COLUMNS}, sounds_enabled, vibrations_enabled, is_vip, vip_tier, vip_expires_at, role, phone_verified`;
      (async () =>
        (typeof ownProfileMod.readCachedOrInFlightOwnProfile === 'function'
          ? await ownProfileMod.readCachedOrInFlightOwnProfile<any>(user.id, menuProfileCols)
          : null) ??
        (await supabase
          .from('profiles')
          .select(
            `avatar_url:arena_avatar_url, ${PLAYER_NAME_COLUMNS}, sounds_enabled, vibrations_enabled, is_vip, vip_tier, vip_expires_at, role, phone_verified`
          )
          .eq('id', user.id)
          .maybeSingle()))().then(({ data, error }) => {
        if (error) {
          console.warn(
            '[HamburgerMenu] Profile load failed (using localStorage fallback):',
            error.message
          );
          return;
        }
        if (data) {
          // Avatar is consumed from useHeaderDataStore — no need to set locally
          /* Dan 2026-09-02: "THE CLUB ARENA SHOULD ALWAYS 100% OF THE TIME
               USE THE POKER ALIAS AND NOT THE REAL NAME." The header is an
               arena surface, so it no longer consults USE_REAL_NAME - that
               preference now governs social/World Hub display only, and the
               toggle below says so. */
          setUserName(playerDisplayName(data));
          // First-paint identity cache (2026-08-28 flash sweep): what the
          // database just said is what the header and hero seat should wear
          // on the NEXT cold open, before any round trip.
          persistIdentity(user.id, {
            displayName: playerDisplayName(data),
            avatarUrl: data.avatar_url || null,
          });
          /* ── `profiles.sounds_enabled` / `vibrations_enabled` ARE NO LONGER
                  READ BACK OVER THE GATES (2026-08-29) ──────────────────────
               This used to `setState` from the profile row AND write the gate's
               `club_arena_sounds` / `vibrationsEnabled` keys directly, bypassing
               `persistSoundPreference` and `setVibrationAllowed` (which write
               both of each gate's keys as a pair) and never calling
               `soundService.setEnabled`.

               That made `profiles` a SECOND DATABASE OWNER of "is sound on",
               alongside `user_table_settings.sound_enabled`, with nothing
               reconciling them — so muting at the table and then opening this
               menu re-asserted the stale profile value over the gate on every
               open. Only the gate's fail-closed rule stopped it actually
               un-muting anyone.

               The columns are still WRITTEN below (`updateSetting` mirrors to
               them for older surfaces). They are simply not an input any more:
               the gates are, and they are what the audio engine consults. */
          /* `profiles.show_stack_bb` is NOT read here any more — see the note
               where the second query used to be. */
          // Membership, for the badge and the member avatars. `tier` was never VIP.
          setIsVIP(resolveVipStatus(data) !== 'none');
          /* Dan 2026-12-03: every player who has not verified their phone
               number yet (including VIP / null rows) must see the top-of-menu
               Verify Your Phone Number link right under their profile card. */
          setPhoneUnverified(data.phone_verified !== true);
          setIsPlatformStaff(isPlatformStaffRole(data.role));
        }
      });

      /* ── WHY THERE IS NO show_stack_bb QUERY HERE ANY MORE (2026-08-29) ──
       *
       * Dan 2026-08-25 established the rule this still obeys: the felt reads
       * `user_table_settings.show_stack_in_bb`, `profiles.show_stack_bb` is a
       * legacy mirror, and whatever the table is actually obeying is what this
       * switch must display. No row means the user never chose, which is
       * chips, which is the default.
       *
       * The fix at the time added a SECOND query beside the profiles one, and
       * both wrote `setShowBBEnabled` and the same localStorage key from
       * unordered `.then()` callbacks. Whichever resolved last won, so the
       * legacy value could still land on top of the canonical one — the exact
       * disagreement the fix was written to end, now decided by network
       * timing rather than by a rule.
       *
       * Both queries are gone. `useUserTableSettings` is already mounted above
       * and already reads this column, on a request that is de-duplicated
       * across every consumer in the tab; the effect beside it mirrors its
       * value into state and into localStorage. One reader, one writer, no
       * race.
       *
       * The legacy `profiles.show_stack_bb` is now dead in BOTH directions: the
       * reads went with that fix, and `handleShowBBToggle` — the only thing
       * that ever wrote it — turned out to have had no caller since the day it
       * was added, and was deleted on 2026-08-29. An earlier version of this
       * comment claimed it was "still WRITTEN ... for older surfaces". It was
       * not. `user_table_settings.show_stack_in_bb` is the only copy.
       */
    } else {
      setPhoneUnverified(false);
    }
  }, [user?.id]);

  // ── BUS LISTENER: Sync name when profile is updated elsewhere ──
  useMasterBusSubscription('USER_PROFILE_LOADED', (payload) => {
    // Avatar syncs automatically via useHeaderDataStore
    if (payload?.displayName) setUserName(payload.displayName);
  });

  // Swipe-to-close gesture
  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartRef.current = e.touches[0].clientX;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartRef.current === null) return;
    const touchEnd = e.changedTouches[0].clientX;
    const diff = touchStartRef.current - touchEnd;
    if (diff > 50) onClose();
    touchStartRef.current = null;
  };

  // Navigate and close
  const handleNavigate = (path: string) => {
    // A page holding unsaved work (Table Management's ticker and message
    // drafts) is asked first; these entries are buttons, so no link guard
    // ever sees them.
    if (!mayLeaveCurrentPage()) return;
    const nextRecentPaths = [path, ...recentPaths.filter((item) => item !== path)].slice(0, 5);
    setRecentPaths(nextRecentPaths);
    try {
      localStorage.setItem(recentStorageKey, JSON.stringify(nextRecentPaths));
    } catch {
      /* private mode */
    }
    capture('club_arena_navigation_selected', {
      route: path,
      from_route: location.pathname,
      club_id: workspace.clubUUID,
      source: 'hamburger',
    });
    navigatingRef.current = true;
    navigate(path);
    onClose();
  };

  /**
   * Switch club without losing the page you are on.
   *
   * This select used to be reachable only from a `/clubs/…` path, so sending
   * the player to that club's lobby was the whole of "switch club". Now that
   * the drawer keeps its club across `?club=`-scoped pages, the same control
   * appears on Leaderboards, Wallet and Marketplace — and jumping to the
   * lobby from there would answer "show me this in the other club" by
   * throwing away the page, which is the same class of fault as the bug this
   * branch fixes, just in the other direction.
   *
   * So: on a club-scoped global page, swap the club and STAY. Anywhere else,
   * the lobby remains the right destination.
   */
  const handleSwitchClub = (nextClubUUID: string) => {
    if (!nextClubUUID) return;
    const club = clubChoices.find((candidate) => candidate.id === nextClubUUID);
    handleNavigate(switchClubTarget(location, club ?? { id: nextClubUUID }));
  };

  // Table Studio is a modal destination, not content inside the command
  // drawer. Hand ownership to it in the same click: leaving the drawer open
  // puts its higher stacking layer and focus trap over the studio, so every
  // design tile looks visible but cannot be tapped on mobile or desktop.
  const handleOpenTableStudio = () => {
    setShowThemeSettings(true);
    onClose();
  };

  // The Device Check is a modal destination too, and the shared Modal stacks
  // at 1000, far under this drawer (9450/9500): opened with the drawer still
  // up it painted behind the backdrop and could not be reached. Same hand-off
  // as Table Studio: open it and close the drawer in the same click.
  const handleOpenDeviceCheck = () => {
    setShowDeviceCheck(true);
    onClose();
  };
  // Player Notes (2026-12-03): the viewer's Notes Library, from anywhere in
  // the app. Until this date its only doors were at a table (the table menu
  // and the player's own seat). The library is the one app-level note dialog
  // (PlayerNoteDialogHost), so this asks the store and holds no state; it is
  // a modal destination, so the drawer closes in the same click, as it does
  // for Table Studio and the Device Check.
  const handleOpenPlayerNotes = () => {
    openPlayerNotesLibrary();
    onClose();
  };
  // Club Message (2026-12-06): a modal destination like the three above, so
  // the drawer closes in the same click. The one editor is app-level
  // (ClubMessageEditorHost); this asks the store and holds no draft.
  const handleOpenClubMessage = () => {
    if (!workspace.clubUUID) return;
    const club = clubChoices.find((candidate) => candidate.id === workspace.clubUUID);
    openClubMessageEditor({ clubId: workspace.clubUUID, clubName: club?.name ?? null });
    onClose();
  };
  // The menu reopened over an open check (edge swipe, Ctrl/Cmd+M, the bus):
  // the check is dismissed with it, so closing the menu never brings back a
  // blank Device Check the player did not ask for.
  useEffect(() => {
    if (isOpen) setShowDeviceCheck(false);
  }, [isOpen]);
  useEffect(() => {
    if (!isOpen) setSearchQuery('');
  }, [isOpen]);

  // Moving between sections remounts the pin. Restore its focus so keyboard
  // navigation and Escape continue to work inside the drawer.
  const movedPin = useRef<string | null>(null);
  useEffect(() => {
    const path = movedPin.current;
    movedPin.current = null;
    if (!path || !drawerRef.current) return;
    const pins = drawerRef.current.querySelectorAll<HTMLButtonElement>('[data-pin-path]');
    Array.from(pins)
      .find((pin) => pin.dataset.pinPath === path)
      ?.focus();
  }, [pinnedPaths]);

  const togglePinnedPath = (path: string) => {
    movedPin.current = path;
    const nextPinnedPaths = pinnedPaths.includes(path)
      ? pinnedPaths.filter((item) => item !== path)
      : [...pinnedPaths, path].slice(-6);
    setPinnedPaths(nextPinnedPaths);
    try {
      localStorage.setItem(pinStorageKey, JSON.stringify(nextPinnedPaths));
    } catch {
      /* private mode */
    }
  };

  // Prefetch page chunk on hover — so page loads instantly when clicked
  const handleItemHover = (path: string) => {
    preloadRoute(path);
  };

  // Settings update with optimistic rollback
  const updateSetting = async (
    localKey: string,
    dbKey: string,
    value: boolean,
    rollback: () => void
  ): Promise<boolean> => {
    try {
      localStorage.setItem(localKey, String(value));
    } catch (err) {
      reportError(err, 'HamburgerMenu.Error');
    }
    if (user?.id) {
      try {
        const { error: updateErr } = await supabase
          .from('profiles')
          .update({ [dbKey]: value })
          .eq('id', user.id);
        if (updateErr) {
          reportError(updateErr, 'HamburgerMenu.Setting_save_failed');
          toast.error('Setting could not be saved. Please try again.');
          rollback();
          try {
            localStorage.setItem(localKey, String(!value));
          } catch {
            /* */
          }
          return false;
        }
        if (typeof ownProfileMod.invalidateOwnProfileCache === 'function') {
          ownProfileMod.invalidateOwnProfileCache(user.id);
        }
      } catch (error) {
        reportError(error, 'HamburgerMenu.Error_updating_setting');
        toast.error('Setting could not be saved. Please try again.');
        rollback();
        try {
          localStorage.setItem(localKey, String(!value));
        } catch {
          /* */
        }
        return false;
      }
    }
    return true;
  };

  const handleSoundsToggle = async () => {
    const newValue = !soundsEnabled;
    setSoundsEnabled(newValue);
    // SOUND AUDIT 2026-08-27: this toggle wrote only STORAGE_KEYS.SOUNDS.
    // The shared gate fails closed on EITHER key, so a player who had muted
    // in-table ('ca_sound_enabled'='false') and then flipped this switch ON
    // got a switch reading ON with a still-silent app. setEnabled() persists
    // the choice to BOTH gate keys so the switches always agree.
    soundService.setEnabled(newValue);
    const saved = await updateSetting(STORAGE_KEYS.SOUNDS, 'sounds_enabled', newValue, () => {
      setSoundsEnabled(!newValue);
      soundService.setEnabled(!newValue);
    });
    if (saved) {
      masterBus.emit('SETTINGS_CHANGED', { setting: 'isSoundEnabled', value: newValue });
    }
  };

  const handleVibrationsToggle = async () => {
    const newValue = !vibrationsEnabled;
    setVibrationsEnabled(newValue);
    /* Through the GATE, which writes both of its keys. The sound sibling above
       got `soundService.setEnabled` on 2026-08-27 for precisely this reason and
       the haptic half was left behind: turning vibration ON here could not clear
       a mute set by the in-table switch, because the gate fails closed on
       `ca_vibration_enabled` and nothing here ever touched it. */
    setVibrationAllowed(newValue);
    // Turned on: the player feels what they switched on, inside this tap
    // (an iPhone browser feels the switch's own TapHaptic tick instead).
    if (newValue) triggerHaptic('medium');
    const saved = await updateSetting(
      STORAGE_KEYS.VIBRATIONS,
      'vibrations_enabled',
      newValue,
      () => {
        setVibrationsEnabled(!newValue);
        setVibrationAllowed(!newValue);
      }
    );
    /* 2026-08-26: the key was `vibrationsEnabled`, which is NOT a field of
       useTableSettings — the store calls it `isHapticEnabled` — so the
       whitelist at useTableSettings dropped this event silently and an open
       table never learned haptics had been turned off. (The localStorage
       write above still worked, which is why it half-functioned and was easy
       to miss.) The store's own name is what the bus must carry. */
    if (saved) {
      masterBus.emit('SETTINGS_CHANGED', { setting: 'isHapticEnabled', value: newValue });
    }
  };

  /* ── `handleShowBBToggle` DELETED 2026-08-29 ────────────────────────────
     It had never had a caller. `git log -S` puts it back to the commit that
     added it: no `onClick`, no "Show Stack In Big Blinds" control anywhere in
     this component's JSX — that switch lives in the expandable
     `TableSettingsPanel`, which writes through `useUserTableSettings` on its
     own.

     It was left in place on 2026-08-29 alongside a fresh comment claiming
     "the legacy column is still WRITTEN by handleShowBBToggle for older
     surfaces, which is a mirror rather than a second opinion." That was false
     in both halves: the function wrote nothing because nothing called it, and
     the same commit had just deleted the two `.select()` calls that read
     `profiles.show_stack_bb`. The legacy column is dead in both directions.

     That is the more useful fact and it is why this note is here rather than
     nothing: a future reader looking for the legacy mirror will not find one,
     and should not add one back. `user_table_settings.show_stack_in_bb` is the
     only copy of this preference. */

  const handleResetTutorial = async () => {
    localStorage.removeItem(STORAGE_KEYS.INTRO_SHOWN);
    localStorage.removeItem(STORAGE_KEYS.TUTORIAL_COMPLETED);
    /**
     * There is no `profiles.tutorial_completed` column and nothing anywhere
     * reads one. This used to write it, which was rejected on every reset and
     * reported as a failure the user never saw - and had the column existed,
     * the reset would still have worked exactly as it does now, because
     * localStorage above is the only thing the intro gate consults. Removing
     * the write loses no behaviour; it removes a control that was never wired
     * to anything. Making it a real cross-device flag needs a reader first.
     */
    toast.info('Tutorial reset! Refresh the page to see the intro again.');
    onClose();
  };

  const handleUseRealNameToggle = async () => {
    const newValue = !useRealName;
    setUseRealName(newValue);
    const saved = await updateSetting(STORAGE_KEYS.USE_REAL_NAME, 'use_real_name', newValue, () =>
      setUseRealName(!newValue)
    );
    if (!saved) return;
    masterBus.emit('SETTINGS_CHANGED', { setting: 'useRealName', value: newValue });

    // Switch the local preview
    if (user?.id) {
      const uid = user.id;
      const cached =
        typeof ownProfileMod.readCachedOrInFlightOwnProfile === 'function'
          ? await ownProfileMod.readCachedOrInFlightOwnProfile<Record<string, any>>(
              uid,
              PLAYER_NAME_COLUMNS
            )
          : null;
      const { data, error } =
        cached ??
        (await supabase.from('profiles').select(PLAYER_NAME_COLUMNS).eq('id', uid).maybeSingle());
      if (error) {
        reportError(error, 'HamburgerMenu.refreshDisplayName');
        return;
      }
      if (data) {
        /* The preference changed, but the arena name did not depend on it
           and still does not. Re-read so the header reflects any other
           edit, and resolve it the one way. */
        setUserName(playerDisplayName(data));
      }
    }
  };

  /**
   * LOG OUT — leaves nothing to chance and nothing to another component.
   *
   * 2026-09-04: "click the hamburger, click Log Out, it silently fails."
   * Three ways this click could produce no visible effect, all closed here:
   *
   * 1. signOut FAILING SILENTLY. GoTrue resolves with { error } rather than
   *    throwing for anything that is not 401/403/404 (offline, 5xx, a 429), and
   *    on that path it returns BEFORE _removeSession() — so `smarter-poker-auth`
   *    survives in localStorage and no SIGNED_OUT event is ever emitted. The old
   *    catch block never fired. Worse, AuthGuard reads exactly that key and, on
   *    finding it, logs "re-hydrating instead of redirecting" and deliberately
   *    stays put. The user was signed back in by the safety net. We now clear
   *    the key ourselves, unconditionally, on every path.
   *
   * 2. NO AuthGuard MOUNTED. The redirect was delegated to AuthGuard, but the
   *    legal routes this very drawer links to (/legal, /legal/tos,
   *    /legal/privacy, /legal/fair-gaming, /legal/promotions) are declared
   *    without one. Signing out there succeeded and nothing moved. The redirect
   *    is now issued here, so it does not depend on who is mounted.
   *
   * 3. THE STALE BREADCRUMB. AuthGuard delays every real sign-out by 800ms
   *    because the sessionStorage breadcrumb still says "recently authenticated"
   *    — it was written on login and never cleared. We clear it before leaving.
   */
  const signingOutRef = useRef(false);
  const handleLogOut = async () => {
    if (signingOutRef.current) return; // second tap while the first is in flight
    signingOutRef.current = true;
    try {
      // identityDNA.logout() still owns the happy path: it triggers the auth
      // listener, which clears the Zustand store, destroys PostgresSyncHooks,
      // purges the per-user caches and emits AUTH_STATE_CHANGED.
      await identityDNA.logout();
    } catch (error) {
      reportError(error, 'HamburgerMenu.Error_logging_out');
      try {
        useUserStore.getState().logout();
      } catch {
        /* store already gone */
      }
    } finally {
      // Everything below runs whether the server round-trip worked or not.
      // This is what makes the sign-out real and visible.
      try {
        localStorage.removeItem(AUTH_STORAGE_KEY);
      } catch {
        /* private mode */
      }
      try {
        sessionStorage.removeItem(SPA_AUTH_BREADCRUMB);
      } catch {
        /* private mode */
      }
      onClose();
      // Web: the World Hub login. Native: the in-app AuthPage (src/lib/signIn).
      window.location.href = signInUrl(location.pathname + location.search);
    }
  };

  // Shared styles
  const dividerStyle: React.CSSProperties = {
    height: 1,
    background: colors.divider,
    margin: '8px 16px',
  };

  // Do not leave an off-canvas tree full of focusable controls in the tab order.
  if (!isOpen) {
    if (showDeviceCheck) return <DeviceCheck isOpen onClose={() => setShowDeviceCheck(false)} />;
    if (tutorialRequest?.scope === tutorialScope && user?.id) {
      return (
        <PokerTutorial
          club={isClubLanding(location.pathname, workspace)}
          install={tutorialRequest.install}
          onReplayEnd={(unavailable) => {
            setTutorialRequest(null);
            if (unavailable) toast.error('Tutorial Unavailable. Please Try Again.');
          }}
        />
      );
    }
    return showThemeSettings ? (
      <ThemeSettingsModal
        isOpen
        onClose={() => setShowThemeSettings(false)}
        userId={user?.id || ''}
        checkoutReturnResult={tableStudioCheckoutResult(location.search)}
      />
    ) : null;
  }

  return (
    <>
      {/* Animation keyframes */}
      <style>{`
                @keyframes slideInLeft {
                    from {
                        opacity: 0;
                        transform: translateX(-12px);
                    }
                    to {
                        opacity: 1;
                        transform: translateX(0);
                    }
                }
            `}</style>

      {/* Backdrop */}
      <div className={styles.backdrop} onClick={onClose} aria-hidden="true" />

      {/* Drawer */}
      <div
        ref={drawerRef}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        className={`${styles.drawer} ${styles.drawerOpen}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={dialogTitleId}
        tabIndex={-1}
      >
        <div className={styles.utilityRail}>
          <div className={styles.brandLockup}>
            <img src={mediaUrl('images/diamond-icon.webp')} alt="" className={styles.brandMark} />
            <span>
              <span className={styles.brandEyebrow}>Smarter.Poker</span>
              <span className={styles.brandTitle} id={dialogTitleId}>
                Poker Arena
              </span>
            </span>
          </div>
          <button type="button" onClick={onClose} className={styles.closeButton}>
            Close
          </button>
        </div>

        {/* The World Hub's one search, from here too (owner to-do list,
            2026-12-22: search on every page). Never offered beside a live
            table, because it leaves Poker Arena. */}
        {!inTabLobbyActive && canWatchTutorial(location.pathname) && (
          <button
            type="button"
            className={`${styles.watchTutorial} ${styles.searchEverywhere}`}
            data-search-everywhere
            onClick={() => {
              onClose();
              leaveForHub('/hub?panel=search');
            }}
          >
            <svg viewBox="0 0 40 40" aria-hidden="true">
              <circle cx="18" cy="18" r="10" fill="none" stroke="#85d9ff" strokeWidth="3" />
              <path d="M26 26l8 8" stroke="#85d9ff" strokeWidth="3" strokeLinecap="round" />
            </svg>
            <span>
              Search Everywhere
              <small>Find Any Game, Tool Or Setting</small>
            </span>
            <b aria-hidden="true">›</b>
          </button>
        )}

        {user?.id && !inTabLobbyActive && canWatchTutorial(location.pathname) && (
          <>
            <button
              type="button"
              className={styles.watchTutorial}
              aria-label="Watch Tutorial"
              onClick={() => {
                setTutorialRequest({ scope: tutorialScope });
                onClose();
              }}
            >
              <svg viewBox="0 0 40 40" aria-hidden="true">
                <circle cx="20" cy="20" r="17" fill="#0b3269" stroke="#85d9ff" strokeWidth="2" />
                <path d="M16 11.5L29 20L16 28Z" fill="#ecfaff" />
              </svg>
              <span>
                Watch Tutorial
                <small>
                  {clubChoices.find((choice) => choice.id === workspace.clubUUID)?.name ||
                    'Poker Arena'}{' '}
                  · With Geeves
                </small>
              </span>
              <b aria-hidden="true">›</b>
            </button>
            <InstallGuideButtons
              drawer
              onSelect={(install) => {
                setTutorialRequest({ scope: tutorialScope, install });
                onClose();
              }}
            />
          </>
        )}

        {/* Sign Up For VIP: the top setting (Dan 2026-12-17). What it says and
            whether it shows come from the server (src/lib/vipMenuOffer.ts); a
            tap opens the World Hub page for that answer. */}
        <VipSignupPlate
          offer={vipMenu.offer}
          localVip={vipMenu.localVip}
          variantKey={user?.id ?? null}
          visitor={vipMenu.visitor}
          entry="ca_menu"
          native={usesInAppStorefront()}
          mayLeave={mayLeaveCurrentPage}
          onTapped={onClose}
          onNativeOpen={() => handleNavigate(VIP_MEMBERSHIP_PURCHASE_PATH)}
          dataMenuTop="vip-signup"
        />

        <button
          type="button"
          className={styles.navItem}
          onClick={handleOpenTableStudio}
          aria-label="Open Table Studio"
        >
          <DrawerIcon label={'Table Studio'} />
          <span>
            <span className={styles.navLabel}>Table Studio</span>
            <span className={styles.navDescription}>
              Themes, Tables, Buttons, Backgrounds, And Card Backs
            </span>
          </span>
          <span className={styles.navArrow} aria-hidden="true">
            ›
          </span>
        </button>

        {/* User Profile Card */}
        <button
          type="button"
          onClick={() => handleNavigate('/profile')}
          className={styles.profilePlate}
        >
          {/* Wrapped so the equipped frame/aura has a positioned, radius-owning
              parent to fill. The <img> itself cannot be that parent: an
              absolutely positioned child of an <img> is not a thing. */}
          <div
            style={{
              position: 'relative',
              width: 48,
              height: 48,
              borderRadius: '50%',
              flexShrink: 0,
              fontSize: 11,
            }}
          >
            <img
              loading="lazy"
              decoding="async"
              src={
                avatarUrl
                  ? getAvatarWithFallback(avatarUrl, user?.id || 'me', userName || 'Player', 48)
                  : getDefaultPokerAvatarUrl()
              }
              alt=""
              onError={handleAvatarImageError}
              style={{
                width: 48,
                height: 48,
                borderRadius: '50%',
                objectFit: 'cover',
                border: `2px solid ${colors.divider}`,
              }}
            />
            <AvatarCosmetics frame={equippedFrame} aura={equippedAura} />
          </div>
          <div>
            <div className={styles.profileName}>
              {userName || 'Player'}
              {isVIP && (
                <span className={styles.vipBadge} title="VIP Diamond Member">
                  VIP
                </span>
              )}
            </div>
            <div className={styles.profileMeta}>
              <span>View Profile</span>
              {diamondBalance > 0 && (
                <span className={styles.diamondBalance}>{diamondBalance.toLocaleString()} DIA</span>
              )}
            </div>
          </div>
          <span className={styles.navArrow}>›</span>
        </button>

        {phoneUnverified && !IS_NATIVE_BUILD && (
          <button
            type="button"
            className={styles.verifyPhonePlate}
            onClick={() => {
              if (!mayLeaveCurrentPage()) return;
              capture('club_arena_navigation_selected', {
                route: '/hub/verify-phone',
                from_route: location.pathname,
                source: 'hamburger',
              });
              onClose();
              // The verify screen is a World Hub page, outside this app; carry
              // the current Club Arena path so verification returns straight
              // back to the club (e.g. KINGS CLUB).
              const returnPath =
                typeof window !== 'undefined' &&
                window.location.pathname.startsWith('/hub/club-arena/')
                  ? `${window.location.pathname}${window.location.search}`
                  : '';
              const verifyUrl = returnPath
                ? `/hub/verify-phone?next=${encodeURIComponent(returnPath)}`
                : '/hub/verify-phone';
              window.location.assign(verifyUrl);
            }}
          >
            <span>
              <span className={styles.verifyPhoneLabel}>{tc('Verify Your Phone Number')}</span>
              <span className={styles.verifyPhoneDescription}>
                {tc('Verify Your Phone For 500 Free Diamonds')}
              </span>
            </span>
            <span className={styles.navArrow} aria-hidden="true">
              ›
            </span>
          </button>
        )}

        {/* Club Message (Dan 2026-12-06): "Club Message should be under the
            KingFish profile, for union and club owners. Co owners, and admins
            can change this message at any time as well." Shown only when the
            server says this person may write this club's message. */}
        {canWriteClubMessage && workspace.clubUUID && (
          <button
            type="button"
            className={styles.navItem}
            onClick={handleOpenClubMessage}
            aria-label="Open Club Message"
          >
            <DrawerIcon label={'Club Message'} />
            <span>
              <span className={styles.navLabel}>Club Message</span>
              <span className={styles.navDescription}>
                Write The Message Every Player Sees When They Enter
              </span>
            </span>
            <span className={styles.navArrow} aria-hidden="true">
              ›
            </span>
          </button>
        )}

        {/* Edit Lobby Design (Dan 2027-01-01): "move the "edit lobby design" to the
            hamburger menu." It stood on the lobby itself. The owner's own, as there. */}
        {clubRole === 'owner' && workspace.clubUUID && clubId !== DIAMOND_ARENA_SLUG && (
          <button
            type="button"
            className={styles.navItem}
            onClick={() => handleNavigate(`/clubs/${workspace.clubUUID}/settings#settings-lobby`)}
            aria-label="Edit Lobby Design"
          >
            <DrawerIcon label={'Lobby Design Setup'} />
            <span>
              <span className={styles.navLabel}>Edit Lobby Design</span>
              <span className={styles.navDescription}>
                Choose The Header And The Cash Game Look Of Your Lobby
              </span>
            </span>
            <span className={styles.navArrow} aria-hidden="true">
              ›
            </span>
          </button>
        )}

        {/* Notes are private to their author: a signed-out visitor has none. */}
        {user?.id && (
          <button
            type="button"
            className={styles.navItem}
            onClick={handleOpenPlayerNotes}
            aria-label="Open Player Notes"
          >
            <DrawerIcon label={'Player Notes'} />
            <span>
              <span className={styles.navLabel}>Player Notes</span>
              <span className={styles.navDescription}>
                Your Private Notes On The Players You Have Met
              </span>
            </span>
            <span className={styles.navArrow} aria-hidden="true">
              ›
            </span>
          </button>
        )}

        <div style={dividerStyle} />

        <section className={styles.contextDeck} aria-label="Current Arena Context">
          <div className={styles.contextStatus}>
            <span
              className={`${styles.statusLamp} ${workspace.isOffline ? styles.statusLampOffline : ''}`}
              aria-hidden="true"
            />
            <span>
              {workspace.isOffline
                ? 'Offline - Queued Actions Remain Protected'
                : workspace.isStale
                  ? 'Live Circuit - Refreshing Context'
                  : 'Live Circuit Connected'}
            </span>
            {clubRole && <strong>{tc(clubRole.replace(/_/g, ' '))}</strong>}
          </div>
          {clubId && clubChoices.length > 1 && (
            <label className={styles.contextSwitcher}>
              <span>Club Context</span>
              <select
                value={workspace.clubUUID || ''}
                onChange={(event) => handleSwitchClub(event.target.value)}
              >
                {clubChoices.map((club) => (
                  <option key={club.id} value={club.id}>
                    {club.name || club.club_id || 'Club'}
                  </option>
                ))}
              </select>
            </label>
          )}
          <form
            className={styles.menuSearch}
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
              const query = searchQuery.trim();
              if (query) handleNavigate(`/search?q=${encodeURIComponent(query)}`);
            }}
          >
            <input
              type="search"
              autoComplete="off"
              spellCheck={false}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && searchQuery) {
                  event.preventDefault();
                  event.stopPropagation();
                  setSearchQuery('');
                }
              }}
              placeholder="Search Destinations Or The Arena"
              aria-label="Search Destinations Or The Arena"
            />
            <button type="submit" aria-label="Search All Players And Clubs">
              Search
            </button>
          </form>
        </section>

        {/* ═══════════════════════════════════════════════════════════════
                    CLUB LEVEL & PROGRESSION
                ═══════════════════════════════════════════════════════════════ */}
        {clubLevelInfo && (
          <>
            <div style={{ padding: '8px 16px 16px' }}>
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    background:
                      clubLevelInfo.gradient || 'linear-gradient(to right, #4b5563, #374151)',
                    padding: '4px 10px',
                    borderRadius: '12px',
                    color: 'white',
                    fontWeight: 700,
                    width: 'fit-content',
                    boxShadow: '0 2px 8px rgba(0,0,0,0.4)',
                  }}
                >
                  <span style={{ fontSize: '13px', marginRight: '6px' }}>
                    Lv.{clubLevelInfo.level}
                  </span>
                  <span style={{ fontSize: '11px', opacity: 0.9 }}>{clubLevelInfo.tierLabel}</span>
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                  }}
                >
                  <div
                    style={{
                      flex: 1,
                      height: '8px',
                      background: 'rgba(255,255,255,0.1)',
                      borderRadius: '4px',
                      overflow: 'hidden',
                      boxShadow: 'inset 0 1px 3px rgba(0,0,0,0.5)',
                    }}
                  >
                    <div
                      style={{
                        width: `${clubLevelInfo.progressPercent}%`,
                        height: '100%',
                        background:
                          clubLevelInfo.gradient || 'linear-gradient(to right, #4b5563, #374151)',
                        borderRadius: '4px',
                        boxShadow: '0 0 10px rgba(255,255,255,0.2)',
                      }}
                    />
                  </div>
                  <span style={{ fontSize: '12px', color: colors.textSecondary, fontWeight: 700 }}>
                    {clubLevelInfo.progressPercent}%
                  </span>
                </div>
              </div>
            </div>
            <div style={dividerStyle} />
          </>
        )}

        <div className={styles.quickActions} aria-label="Context Actions">
          {/* Club Table Management has a pin-enabled row in Club Operations. */}
          {clubId && canManageGamesInContext ? null : unionManageIdInContext ? (
            <button
              type="button"
              className={styles.quickAction}
              onClick={() => handleNavigate(`/unions/${unionManageIdInContext}/table-management`)}
            >
              Table Management
            </button>
          ) : (
            <button
              type="button"
              className={styles.quickAction}
              onClick={() => handleNavigate('/?create=club')}
            >
              Create Club
            </button>
          )}
          {clubId && workspace.canControlClub ? (
            <button
              type="button"
              className={styles.quickAction}
              onClick={() => handleNavigate(`/clubs/${clubId}/settings`)}
            >
              Invite Players
            </button>
          ) : showCreateUnion ? (
            <button
              type="button"
              className={styles.quickAction}
              onClick={() => handleNavigate('/unions/create')}
            >
              Create Union
            </button>
          ) : null}
          {clubId && workspace.canViewFinance && (
            <button
              type="button"
              className={`${styles.quickAction} ${styles.quickActionWide}`}
              onClick={() => handleNavigate(`/clubs/${clubId}/finance`)}
            >
              Open Finance & Risk
            </button>
          )}
        </div>

        {filteredNavigationGroups.map((group) => (
          <section className={styles.navGroup} key={group.label} aria-label={group.label}>
            <h2 className={styles.sectionHeader}>{tc(group.label)}</h2>
            {group.items.map((item) => {
              const active = isActivePath(item.path);
              return (
                <div className={styles.navItemRow} key={item.path}>
                  <button
                    type="button"
                    className={`${styles.navItem} ${active ? styles.navItemActive : ''}`}
                    onClick={() => handleNavigate(item.path)}
                    onMouseEnter={() => handleItemHover(item.path)}
                    aria-current={active ? 'page' : undefined}
                  >
                    <DrawerIcon label={item.label} />
                    <span>
                      <span className={styles.navLabel}>{tc(item.label)}</span>
                      <span className={styles.navDescription}>{tc(item.description)}</span>
                    </span>
                    {attentionCount > 0 && item.path.endsWith('/disputes') && (
                      <span className={styles.attentionBadge}>{attentionCount}</span>
                    )}
                    <span className={styles.navArrow}>{item.external ? '↗' : '›'}</span>
                  </button>
                  <button
                    type="button"
                    className={`${styles.pinButton} ${pinnedPaths.includes(item.path) ? styles.pinButtonActive : ''}`}
                    data-pin-path={item.path}
                    onClick={() => togglePinnedPath(item.path)}
                    aria-label={`${pinnedPaths.includes(item.path) ? 'Unpin' : 'Pin'} ${item.label}`}
                    aria-pressed={pinnedPaths.includes(item.path)}
                  >
                    <svg
                      width="22"
                      height="22"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                      fill={pinnedPaths.includes(item.path) ? 'currentColor' : 'none'}
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinejoin="round"
                    >
                      <path d="M7 3h10l-2 3v5l4 4H5l4-4V6zM12 15v7" />
                    </svg>
                  </button>
                </div>
              );
            })}
          </section>
        ))}

        {rewardContexts.length > 0 && rewardToolMatchesSearch && (
          <section className={styles.navGroup} aria-label="Owner Prize Tools">
            <h2 className={styles.sectionHeader}>Owner Prize Tools</h2>
            {rewardContexts.length > 1 && (
              <label className={styles.contextSwitcher}>
                <span>Prize Club</span>
                <select
                  value={rewardContextClubId}
                  onChange={(event) => setRewardContextClubId(event.target.value)}
                >
                  {rewardContexts.map((context) => (
                    <option key={context.club_id} value={context.club_id}>
                      {context.club_name}
                      {context.union_name ? ` / ${context.union_name}` : ' / Standalone'}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className={styles.navItemRow}>
              <button
                type="button"
                className={styles.navItem}
                onClick={() =>
                  handleNavigate(`/leaderboard?setup=prizes&club=${rewardContextClubId}`)
                }
                disabled={!rewardContextClubId}
              >
                <DrawerIcon label={'Leaderboard Prize Setup'} />
                <span>
                  <span className={styles.navLabel}>Leaderboard Prize Setup</span>
                  <span className={styles.navDescription}>
                    Configure Suggested Or Custom Promo Wallet Prize Plans
                  </span>
                </span>
                <span className={styles.navArrow}>›</span>
              </button>
            </div>
          </section>
        )}

        {searchQuery &&
          filteredNavigationGroups.length === 0 &&
          !(rewardContexts.length > 0 && rewardToolMatchesSearch) && (
            <div className={styles.noResults} role="status">
              <strong>No Menu Destination Matches.</strong>
              <span>Press Search To Look Across Players And Clubs.</span>
            </div>
          )}

        {pushRow && (
          <button
            type="button"
            className={`${styles.quickAction} ${styles.quickActionFull}`}
            disabled={pushBusy}
            onClick={() => {
              if (pushRow !== 'ask') {
                // Install-first (iPhone or iPad in Safari) and blocked browsers
                // get their instructions from the Notifications page banner.
                handleNavigate('/notifications');
                return;
              }
              // DELIBERATE: enablePush() is called before anything is awaited.
              // iOS only shows its permission prompt inside the tap itself.
              const pending = enablePush();
              setPushBusy(true);
              void pending
                .then((result) => {
                  if (result.ok) {
                    setPushRow(null);
                    toast.success('Notifications Are On For This Device');
                  } else if (notificationPermission() === 'denied') {
                    setPushRow('blocked');
                    toast.error(
                      'Notifications Are Blocked. Allow Them In Your Browser Site Settings.'
                    );
                  } else {
                    toast.error(result.error || 'Notifications Could Not Be Turned On');
                  }
                })
                .catch(() => toast.error('Notifications Could Not Be Turned On'))
                .finally(() => setPushBusy(false));
            }}
          >
            {pushBusy ? 'Turning On...' : 'Turn On Notifications'}
          </button>
        )}

        <button
          type="button"
          className={`${styles.quickAction} ${styles.quickActionFull}`}
          onClick={() => setShowAvatarGallery(true)}
        >
          Change Avatar
        </button>

        <div className={styles.divider} />

        {/* ═══════════════════════════════════════════════════════════════
                    SETTINGS
                ═══════════════════════════════════════════════════════════════ */}
        <section className={styles.settingsDeck} aria-label="Settings">
          <h2 className={styles.sectionHeader}>Settings & Appearance</h2>

          {/* Sounds Toggle */}
          <div className={styles.settingRow}>
            <span className={styles.settingLabel}>Sounds</span>
            <button
              type="button"
              onClick={handleSoundsToggle}
              aria-label="Sounds"
              aria-checked={soundsEnabled}
              role="switch"
              className={styles.toggleButton}
            >
              <span className={styles.toggleTrack} aria-hidden="true">
                <span className={styles.toggleThumb} />
              </span>
            </button>
          </div>

          {/* Vibrations Toggle */}
          <div className={styles.settingRow}>
            <span className={styles.settingLabel}>
              Vibrations
              {vibrationNote && <span className={styles.settingHint}>{vibrationNote}</span>}
            </span>
            <button
              type="button"
              onClick={handleVibrationsToggle}
              aria-label="Vibrations"
              aria-checked={vibrationsEnabled}
              role="switch"
              className={styles.toggleButton}
            >
              <span className={styles.toggleTrack} aria-hidden="true">
                <span className={styles.toggleThumb} />
              </span>
              {/* Ticks when switching vibration ON (an iPhone browser feels it); off is silent. */}
              <TapHaptic ignorePreference disabled={vibrationsEnabled} radius="3px" />
            </button>
          </div>

          {user?.id && (
            <div className={styles.settingRow}>
              <span className={styles.settingLabel}>River Squeeze</span>
              <button
                type="button"
                onClick={river.toggle}
                aria-label="River Squeeze"
                aria-checked={river.checked}
                role="switch"
                className={styles.toggleButton}
              >
                <span className={styles.toggleTrack} aria-hidden="true">
                  <span className={styles.toggleThumb} />
                </span>
              </button>
            </div>
          )}
          <div className={styles.settingRow}>
            <span className={styles.settingLabel}>Auto Time Bank</span>
            <button
              type="button"
              onClick={() => toggleTableSetting('auto_time_bank')}
              aria-label="Auto Time Bank"
              aria-checked={tableSettings.auto_time_bank}
              role="switch"
              className={styles.toggleButton}
            >
              <span className={styles.toggleTrack} aria-hidden="true">
                <span className={styles.toggleThumb} />
              </span>
            </button>
          </div>

          <div className={styles.settingRow}>
            <span className={styles.settingLabel}>Show Real Name On Social</span>
            <button
              type="button"
              onClick={handleUseRealNameToggle}
              aria-label="Show Real Name On Social Surfaces"
              aria-checked={useRealName}
              role="switch"
              className={styles.toggleButton}
            >
              <span className={styles.toggleTrack} aria-hidden="true">
                <span className={styles.toggleThumb} />
              </span>
            </button>
          </div>

          <button
            type="button"
            className={styles.navItem}
            onClick={handleOpenDeviceCheck}
            aria-label="Open Device Check"
          >
            <DrawerIcon label={'Device Check'} />
            <span>
              <span className={styles.navLabel}>Device Check</span>
              <span className={styles.navDescription}>
                Test Vibration, Sound And Graphics On This Device
              </span>
            </span>
            <span className={styles.navArrow} aria-hidden="true">
              ›
            </span>
          </button>

          {/* Bible V8 §11.1: Table Settings — 12 toggles (expandable) */}
          <button
            type="button"
            className={styles.settingsDisclosure}
            onClick={() => setShowTableSettings(!showTableSettings)}
            aria-expanded={showTableSettings}
            aria-controls={tableSettingsId}
          >
            <span className={styles.settingLabel}>Table Settings</span>
            <span
              aria-hidden="true"
              style={{
                color: colors.textSecondary,
                fontSize: 18,
                transform: showTableSettings ? 'rotate(90deg)' : 'rotate(0deg)',
                transition: 'transform 0.2s ease',
              }}
            >
              ›
            </span>
          </button>
          {showTableSettings && (
            <div id={tableSettingsId} style={{ padding: '0 0 8px' }}>
              <TableSettingsPanel
                settings={tableSettings}
                loading={tableSettingsLoading}
                onToggle={toggleTableSetting}
                mode="inline"
              />
            </div>
          )}

          {[
            {
              label: 'App Settings',
              path: '/settings',
              description: 'Audio, Gameplay, Privacy, And Account',
            },
            {
              label: 'Notifications',
              path: '/notifications',
              description: 'Alerts And Notification Preferences',
            },
          ].map((item) => {
            const active = isActivePath(item.path);
            return (
              <button
                type="button"
                key={item.path}
                className={`${styles.navItem} ${active ? styles.navItemActive : ''}`}
                onClick={() => handleNavigate(item.path)}
                onMouseEnter={() => handleItemHover(item.path)}
                aria-current={active ? 'page' : undefined}
              >
                <DrawerIcon label={item.label} />
                <span>
                  <span className={styles.navLabel}>{tc(item.label)}</span>
                  <span className={styles.navDescription}>{tc(item.description)}</span>
                </span>
                <span className={styles.navArrow}>›</span>
              </button>
            );
          })}
        </section>

        <div className={styles.divider} />

        <section className={styles.navGroup} aria-label="Support And Legal">
          <h2 className={styles.sectionHeader}>Support & Legal</h2>
          {CLUB_ARENA_SUPPORT_NAV.map((item) => {
            const active = isActivePath(item.path);
            return (
              <button
                type="button"
                key={item.path}
                className={`${styles.navItem} ${active ? styles.navItemActive : ''}`}
                onClick={() => handleNavigate(item.path)}
                onMouseEnter={() => handleItemHover(item.path)}
                aria-current={active ? 'page' : undefined}
              >
                <DrawerIcon label={item.label} />
                <span>
                  <span className={styles.navLabel}>{tc(item.label)}</span>
                  <span className={styles.navDescription}>{tc(item.description)}</span>
                </span>
                <span className={styles.navArrow}>›</span>
              </button>
            );
          })}
        </section>

        <div className={styles.quickActions}>
          <button type="button" className={styles.quickAction} onClick={handleResetTutorial}>
            Reset Tutorial
          </button>
          <button
            type="button"
            className={`${styles.quickAction} ${styles.quickActionDanger}`}
            onClick={handleLogOut}
          >
            Log Out
          </button>
        </div>

        <div className={styles.footer}>Poker Arena · Command Deck V1.12</div>
      </div>

      {/* Avatar Gallery Modal */}
      {user && (
        <AvatarGallery
          isOpen={showAvatarGallery}
          onClose={() => setShowAvatarGallery(false)}
          userId={user.id}
          currentAvatarUrl={avatarUrl || DEFAULT_POKER_AVATAR_URL}
        />
      )}

      {/* Bible V8 §11.2: Theme Settings Modal */}
      <ThemeSettingsModal
        isOpen={showThemeSettings}
        onClose={() => setShowThemeSettings(false)}
        userId={user?.id || ''}
        checkoutReturnResult={tableStudioCheckoutResult(location.search)}
      />
    </>
  );
}

const icons = {
  trophy: 'M6 3h12v5a6 6 0 0 1-12 0zM6 5H2q0 7 5 7m11-7h4q0 7-5 7m-5 2v6m-5 1h10',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21v-2a8 6 0 0 1 16 0v2Z',
  chat: 'M3 4h18v13H9l-6 4zM7 9h10m-10 4h6',
  card: 'M3 5h18v14H3zM3 9h18M7 14h4',
  shield: 'M12 2 3 6q0 12 9 16 9-4 9-16ZM8 12l3 3 5-6',
  chart: 'M3 20V4m0 16h18M8 16v-5m5 5V5m5 11V8',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2',
  controls: 'M3 7h4m5 0h9M3 17h9m5 0h4M7 4h5v6H7zm5 10h5v6h-5z',
  play: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M10 7l7 5-7 5z',
  bell: 'M4 17q2-2 2-8a6 6 0 0 1 12 0q0 6 2 8ZM10 20q2 3 4 0',
  home: 'M2 11l10-9 10 9m-17-2v12h5v-7h4v7h5V9',
};

function DrawerIcon({ label }: { label: string }) {
  const art = /Tournament|Achievement|Prize|Reward|VIP|Challenge|Promotion/.test(label)
    ? icons.trophy
    : /Player|Friend|Roster|Community|Agent/.test(label)
      ? icons.user
      : /Message|Note|Help/.test(label)
        ? icons.chat
        : /History/.test(label)
          ? icons.clock
          : /Leader|Results|Dashboard|Commerce/.test(label)
            ? icons.chart
            : /Legal|Policy|Gaming|Terms|Rules|Freeze/.test(label)
              ? icons.shield
              : /Settings|Setup|Studio|Operation|Management|Administration|Device/.test(label)
                ? icons.controls
                : /Notification/.test(label)
                  ? icons.bell
                  : /Play/.test(label)
                    ? icons.play
                    : /Wallet|Cashier|Market/.test(label)
                      ? icons.card
                      : icons.home;
  return (
    <svg
      className={styles.navIcon}
      width="28"
      height="28"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={art} />
    </svg>
  );
}
