/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * GLOBAL HEADER — Exact 1:1 replica of World Hub UniversalHeader
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  Suspense,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
import { MEDIA_BASE } from '../../utils/mediaBase';
import { sizedStorageUrl } from '../../utils/avatarGenerator';
const HamburgerMenu = lazyWithRetry(() => import('./HamburgerMenu'));
import { Link, useNavigate } from 'react-router-dom';
import { masterBus } from '../../core/MasterBus';
import { useMasterBusSubscription } from '../../hooks/useMasterBusSubscription';
import { useWalletStore } from '../../stores/useWalletStore';
import { useHeaderDataStore } from '../../stores/useHeaderDataStore';
import { useAuthUser } from '../../hooks/useAuthUser';
import { useClubWorkspace } from '../../contexts/ClubWorkspaceContext';
import { withClubContext } from '../../utils/clubScopedPath';
import type { InTabLobbyNav } from '../../context/InTabLobbyContext';

import styles from './GlobalHeader.module.css';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { leaveForHub } from '../../lib/openExternal';
import { mayLeaveCurrentPage } from '../../lib/navigationGuard';

const BASE = MEDIA_BASE;

/** MultiTablePage publishes how many live TABLE tabs it holds on <body>; a
 *  World Hub destination with any open goes to a hub tab, never to
 *  window.location (which would unmount them all). Inline rather than a shared
 *  module because this header is in the entry chunk and a new import would
 *  grow it (scripts/ci/entry-chunk-delta.mjs). */
const liveTablesOpen = (): boolean =>
  typeof document !== 'undefined' && Number(document.body?.dataset.caLiveTables ?? '0') > 0;
const APPROVED_HEADER_ASSET = `${BASE}images/global-header/`;
const DEFAULT_AVATAR = `${BASE}default-avatar.png`;

// Immutable November 29, 2026 leather & chrome header assets (exact parity with
// World Hub ApprovedHeaderSurface / approvedHeaderSkin.js). Wired through
// MEDIA_BASE CSS custom properties so web sub-path, native root, R2 CDN
// offload, and esbuild browser fixtures all resolve identically.
const APPROVED_HEADER_ASSETS = {
  leatherAvif: `${APPROVED_HEADER_ASSET}quilted-leather.810f7aa62d.avif`,
  leatherWebp: `${APPROVED_HEADER_ASSET}quilted-leather.370c7d78b5.webp`,
  leftAvif: `${APPROVED_HEADER_ASSET}left-controls-atlas.47901110d3.avif`,
  leftWebp: `${APPROVED_HEADER_ASSET}left-controls-atlas.5e029390d4.webp`,
  rightAvif: `${APPROVED_HEADER_ASSET}right-icons-atlas.a496f231f1.avif`,
  rightWebp: `${APPROVED_HEADER_ASSET}right-icons-atlas.636628fb65.webp`,
} as const;

const APPROVED_HEADER_PRELOADS = [
  APPROVED_HEADER_ASSETS.leatherAvif,
  APPROVED_HEADER_ASSETS.leftAvif,
  APPROVED_HEADER_ASSETS.rightAvif,
] as const;

const HEADER_FRAME_ASSET_VARS = {
  '--ca-header-leather-webp': `url("${APPROVED_HEADER_ASSETS.leatherWebp}")`,
  '--ca-header-leather-image': `image-set(url("${APPROVED_HEADER_ASSETS.leatherAvif}") type("image/avif"), url("${APPROVED_HEADER_ASSETS.leatherWebp}") type("image/webp"))`,
  '--ca-header-left-webp': `url("${APPROVED_HEADER_ASSETS.leftWebp}")`,
  '--ca-header-left-image': `image-set(url("${APPROVED_HEADER_ASSETS.leftAvif}") type("image/avif"), url("${APPROVED_HEADER_ASSETS.leftWebp}") type("image/webp"))`,
  '--ca-header-right-webp': `url("${APPROVED_HEADER_ASSETS.rightWebp}")`,
  '--ca-header-right-image': `image-set(url("${APPROVED_HEADER_ASSETS.rightAvif}") type("image/avif"), url("${APPROVED_HEADER_ASSETS.rightWebp}") type("image/webp"))`,
} as CSSProperties;

/*
 * Dan 2026-08-19: "the club arena needs a back button and hub button inside the
 * global header."
 *
 * Neither was reaching the screen. Back existed but was gated behind
 * `pageDepth >= 2`, so the lobby — the page you are on when you most want a way
 * out — never showed it. Hub was worse: handleHubClick was written, and then
 * nothing ever rendered a button that called it. AppLayout's own comment
 * promised "Lobby (/) = pageDepth 1 (HUB button)", which had never been true.
 *
 * Both are now unconditional, so there is no state in which the header offers
 * no way out of Club Arena. That makes pageDepth meaningless, and showSearch /
 * onSearchClick were already declared and never read, so all three props are
 * gone rather than left sitting there looking like they do something.
 */
/**
 * `inTab` (Dan 2026-09-04; hoisted above the action bar 2026-12-15): this
 * header is mounted at viewport y = 0 at the top of MultiTablePage whenever a
 * page tab (Lobby, Tournament Details, or World Hub frame) is active. Nothing
 * ever appears above the global header:
 *   - it ALWAYS claims `#global-header`, ALWAYS publishes
 *     `--ca-global-header-height` on `document.documentElement` (and notifies
 *     `useTopChromeOffset` synchronously), and ALWAYS keeps full safe-area /
 *     standalone top clearance because it owns viewport y = 0;
 *   - Hub / VIP / Messages open IN THE TAB through InTabLobbyNav.openHub (or
 *     OPEN_HUB_TAB when live tables are open) so `window.location` never
 *     unmounts running tables;
 *   - the window-level hamburger listeners (HAMBURGER_TOGGLE, Ctrl+M, the
 *     left-edge swipe) stay off in tab mode so left-edge swipe remains the
 *     multi-table strip's swipe gesture;
 *   - HamburgerMenu portals to document.body so it stacks above the table shell.
 */
/**
 * `inTab` is the container's InTabLobbyNav, passed as a PROP rather than read
 * from context on purpose: this header is in the entry chunk every player
 * downloads before first paint, and a value import of InTabLobbyContext would
 * drag that module in with it (tests/ci entry-chunk-delta). A type-only import
 * is erased at build time; the runtime dependency stays with MultiTablePage,
 * which is lazy.
 */
export default function GlobalHeader({ inTab = null }: { inTab?: InTabLobbyNav | null } = {}) {
  const navigate = useNavigate();
  const { loadBalances, loadDiamonds } = useWalletStore();
  const { user: authUser } = useAuthUser();
  // The club the page is inside (path or ?club=), so Wallet and Messages open
  // on it rather than on whichever club the destination last remembered.
  const { routeClubId } = useClubWorkspace();
  const headerRef = useRef<HTMLElement>(null);
  const inTabHub = inTab;

  const {
    avatarUrl,
    isVipActive,
    notificationCount,
    unreadMessages,
    loadOnce,
    clearUnreadNotifications,
    clearUnreadMessages,
  } = useHeaderDataStore();
  // The portrait is at most 57 CSS px in the 96px desktop band and 44px
  // on mobile. A 64px bound preserves retina detail without a full-size JPEG.
  // Relative /avatars/* table paths live on the World Hub origin, so prefix
  // them here to keep ca-static.smarter.poker and native builds working without
  // pulling another import into the entry chunk.
  const rawPortraitSource = avatarUrl || DEFAULT_AVATAR;
  const portraitSource = rawPortraitSource.startsWith('/avatars/')
    ? `https://smarter.poker${rawPortraitSource}`
    : rawPortraitSource;
  const portraitImage = /\.jpe?g(?:\?|$)/i.test(portraitSource)
    ? sizedStorageUrl(portraitSource, 64)
    : portraitSource;
  const [menuOpen, setMenuOpen] = useState(false);
  const [isNavigatingAway, setIsNavigatingAway] = useState(false);

  // iOS Safari bfcache restores the previous React state on Back navigation.
  // Clear isNavigatingAway on pageshow so the header can never stay faded at
  // opacity: 0.5 after returning from the World Hub.
  useEffect(() => {
    const clearAway = () => setIsNavigatingAway(false);
    window.addEventListener('pageshow', clearAway);
    return () => window.removeEventListener('pageshow', clearAway);
  }, []);

  /*
   * Every mounted GlobalHeader (standalone or hoisted at the top of
   * MultiTablePage) owns viewport y = 0. Publish its real measured height
   * before paint and whenever the artwork resizes so the ticker, action bar,
   * toasts, progress bars, and overlays always begin below its exact bottom
   * edge on desktop, mobile, zoom, and safe-area layouts.
   */
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;

    const root = document.documentElement;
    let lastHeight = '';
    const notifyChrome = () => {
      window.dispatchEvent(new Event('ca-global-header-change'));
    };
    const publishHeight = () => {
      const height = `${header.getBoundingClientRect().height}px`;
      if (height === lastHeight) return;
      lastHeight = height;
      root.style.setProperty('--ca-global-header-height', height);
      root.style.setProperty('--sp-header-height', height);
      notifyChrome();
    };

    publishHeight();
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publishHeight);
    observer?.observe(header);
    window.addEventListener('resize', publishHeight, { passive: true });
    const vv = window.visualViewport;
    vv?.addEventListener('resize', publishHeight, { passive: true });

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', publishHeight);
      vv?.removeEventListener('resize', publishHeight);
      // React runs useLayoutEffect cleanups before detaching this fiber's DOM
      // node, so `header` itself still matches `#global-header` at this point.
      // Clear `--ca-global-header-height` and `--sp-header-height` unless a
      // DIFFERENT `#global-header` is already mounted in the document, and
      // notify after detach so `useTopChromeOffset` observes the post-commit DOM.
      const hasReplacement = Array.from(document.querySelectorAll('#global-header')).some(
        (el) => el !== header
      );
      if (!hasReplacement) {
        root.style.removeProperty('--ca-global-header-height');
        root.style.removeProperty('--sp-header-height');
      }
      queueMicrotask(notifyChrome);
    };
  }, []);

  const handleMenuToggle = useCallback(() => setMenuOpen((prev) => !prev), []);
  const handleMenuClose = useCallback(() => setMenuOpen(false), []);

  useEffect(() => {
    masterBus.emit('MENU_STATE_CHANGED', { isOpen: menuOpen });
  }, [menuOpen]);

  useMasterBusSubscription(
    'HAMBURGER_TOGGLE',
    () => {
      if (inTab) return;
      setMenuOpen((prev) => !prev);
    },
    { debounce: 200 }
  );

  useEffect(() => {
    if (inTab) return;
    const handleKeyboard = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'm') {
        e.preventDefault();
        setMenuOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyboard);
    return () => window.removeEventListener('keydown', handleKeyboard);
  }, [inTab]);

  const edgeSwipeRef = useRef<number | null>(null);
  useEffect(() => {
    if (inTab) return;
    const handleTouchStart = (e: TouchEvent) => {
      const x = e.touches[0].clientX;
      if (x < 25) edgeSwipeRef.current = x;
    };
    const handleTouchEnd = (e: TouchEvent) => {
      if (edgeSwipeRef.current === null) return;
      const endX = e.changedTouches[0].clientX;
      if (endX - edgeSwipeRef.current > 60) setMenuOpen(true);
      edgeSwipeRef.current = null;
    };
    window.addEventListener('touchstart', handleTouchStart, { passive: true });
    window.addEventListener('touchend', handleTouchEnd, { passive: true });
    return () => {
      window.removeEventListener('touchstart', handleTouchStart);
      window.removeEventListener('touchend', handleTouchEnd);
    };
  }, [inTab]);

  useEffect(() => {
    if (!authUser?.id) return;
    loadOnce(authUser.id);
    loadBalances(authUser.id);
    loadDiamonds(authUser.id);
  }, [authUser?.id, loadOnce, loadBalances, loadDiamonds]);

  // force: an EVENT says the balance moved, so the freshness window in
  // useWalletStore (which exists to make MOUNTS free) must not swallow it.
  // Without this a real change could be up to BALANCE_FRESH_MS stale on screen,
  // which is worse than the skeleton flash the window removed.
  useMasterBusSubscription(
    'WALLET_REFRESHED',
    () => {
      if (authUser?.id) loadBalances(authUser.id, { force: true });
    },
    { debounce: 300 }
  );

  useMasterBusSubscription(
    'DIAMOND_BALANCE_CHANGED',
    (payload: any) => {
      if (authUser?.id) {
        if (payload?.newBalance !== undefined) {
          // The figure is this account's, now: say so, so the store never
          // mistakes it for a stale or foreign one (see useWalletStore).
          useWalletStore.setState({
            diamonds: payload.newBalance,
            _diamondsUserId: authUser.id,
            _diamondsAt: Date.now(),
          });
        } else {
          loadDiamonds(authUser.id, { force: true });
        }
      }
    },
    { debounce: 200 }
  );

  useMasterBusSubscription(
    'BALANCE_UPDATED',
    () => {
      if (authUser?.id) loadDiamonds(authUser.id, { force: true });
    },
    { debounce: 500 }
  );

  /*
   * USER_PROFILE_LOADED is NOT subscribed here. useHeaderDataStore.loadOnce
   * already subscribes to it and calls setAvatarUrl, and that subscription
   * lives at store level so it survives route changes — this component's copy
   * was a second handler doing the identical write, torn down and rebuilt on
   * every navigation. One publisher, one subscriber.
   */

  useEffect(() => {
    const handleIframeMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const { type, source } = event.data || {};
      if (source !== 'smarter-poker-messenger') return;

      if (type === 'MESSENGER_UNREAD_COUNT' && typeof event.data.count === 'number') {
        useHeaderDataStore.getState().setUnreadMessages(event.data.count);
      }
    };
    window.addEventListener('message', handleIframeMessage);
    return () => window.removeEventListener('message', handleIframeMessage);
  }, []);

  /**
   * Dan's choice, 2026-08-19: Back is the browser's Back, always — one step
   * down the history stack even when that step leaves Club Arena entirely.
   * Not a router-scoped back that stops at the app boundary.
   */
  const handleBackClick = () => {
    // The step back may leave Club Arena altogether, which no router guard can
    // refuse, so a page holding work is asked before it is taken.
    if (!mayLeaveCurrentPage()) return;
    if (inTabHub) {
      inTabHub.goBack();
      return;
    }
    window.history.back();
  };

  const navigateToHub = useCallback(
    (path: string) => {
      // A page holding work (a Diamond Spins game that is owed or in flight,
      // an operator's unsaved draft) is asked first: leaving for the hub
      // replaces the whole document, which no router guard can refuse.
      if (!mayLeaveCurrentPage()) return;
      // In a "+" tab the destination opens IN THE TAB (Dan 2026-09-04). Only
      // if the container declines - it is not a lobby tab on screen - does
      // this fall through to the full navigation it always did.
      if (inTabHub && inTabHub.openHub(path)) return;
      // OFF-ROUTE WITH A LIVE TABLE OPEN (Dan 2026-09-05): this header sits
      // above the pinned table strip. `window.location` here would unmount
      // every felt the strip is holding, so the page opens as a hub tab
      // beside the game instead. MultiTablePage publishes the count; with no
      // table open this is the plain navigation it has always been.
      if (liveTablesOpen()) {
        masterBus.emit('OPEN_HUB_TAB', { path, requestedBy: authUser?.id });
        return;
      }
      setIsNavigatingAway(true);
      requestAnimationFrame(() => {
        leaveForHub(path);
      });
    },
    [inTabHub, authUser?.id]
  );

  const [prefetchedMessenger, setPrefetchedMessenger] = useState(false);

  const prefetchMessenger = useCallback(() => {
    if (prefetchedMessenger) return;
    setPrefetchedMessenger(true);
    import('../../pages/NavigateToMessenger').catch(() => {});
    const link = document.createElement('link');
    link.rel = 'prefetch';
    link.href = '/hub/messenger';
    document.head.appendChild(link);
  }, [prefetchedMessenger]);

  const handleHubClick = () => {
    navigateToHub('/hub');
  };

  const handleMessagesClick = useCallback(async () => {
    if (authUser?.id) await clearUnreadMessages(authUser.id);
    // /messages is NavigateToMessenger, which leaves for /hub/messenger with
    // window.location. In a tab, or with a live table open, go there as a hub
    // page instead (see navigateToHub).
    if (inTabHub && inTabHub.openHub('/hub/messenger')) return;
    if (liveTablesOpen()) {
      masterBus.emit('OPEN_HUB_TAB', { path: '/hub/messenger', requestedBy: authUser?.id });
      return;
    }
    navigate(withClubContext('/messages', routeClubId));
  }, [authUser?.id, clearUnreadMessages, navigate, inTabHub, routeClubId]);

  const handleNotificationsClick = useCallback(async () => {
    if (authUser?.id) await clearUnreadNotifications(authUser.id);
    navigate('/notifications');
  }, [authUser?.id, clearUnreadNotifications, navigate]);

  const headerStyle = isNavigatingAway
    ? { opacity: 0.5, transition: 'opacity 0.15s ease', pointerEvents: 'none' as const }
    : undefined;

  return (
    <>
      {/* In MultiTablePage, `.multi-table-page` establishes its own stacking
          context (z-index: 1). Portal HamburgerMenu to <body> so the drawer
          always renders above the page chrome and overlays. */}
      {inTab && typeof document !== 'undefined' ? (
        createPortal(
          <Suspense fallback={null}>
            <HamburgerMenu isOpen={menuOpen} onClose={handleMenuClose} />
          </Suspense>,
          document.body
        )
      ) : (
        <Suspense fallback={null}>
          <HamburgerMenu isOpen={menuOpen} onClose={handleMenuClose} />
        </Suspense>
      )}

      {!inTab &&
        APPROVED_HEADER_PRELOADS.map((href) => (
          <link
            key={href}
            rel="preload"
            as="image"
            href={href}
            type="image/avif"
            fetchPriority="high"
          />
        ))}

      <header
        ref={headerRef}
        id="global-header"
        className={styles.header}
        style={headerStyle}
        data-artwork="approved-global-header"
        data-header-skin="leather-chrome-20261129"
        data-in-tab={inTab ? 'true' : undefined}
        aria-label="Smarter.Poker Global Header"
      >
        {/* Owner-approved November 29, 2026 quilted leather & chrome header
            (parity with World Hub ApprovedHeaderSurface / approvedHeaderSkin,
            PRs #3443, #3466, #3467, #3472). Native CSS Grid frame keeps all
            controls and the wordmark on one row at every viewport width with
            no icon captions, a single 1px chrome avatar rim, and conditional
            VIP (5-slot) vs standard (4-slot) right actions. */}
        <div
          className={styles.frame}
          style={HEADER_FRAME_ASSET_VARS}
          data-membership={isVipActive ? 'vip' : 'standard'}
        >
          <div className={styles.headerLeft}>
            <button
              type="button"
              onClick={handleMenuToggle}
              className={styles.artButton}
              data-menu-symbol="hamburger"
              aria-label="Open Menu"
            >
              <span className={`${styles.navArt} ${styles.navArtMenu}`} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={handleBackClick}
              className={styles.artButton}
              aria-label="Go Back"
              title="Back"
            >
              <span className={`${styles.navArt} ${styles.navArtBack}`} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={handleHubClick}
              className={styles.artButton}
              aria-label="Go To The Hub"
              title="Hub"
            >
              <span className={`${styles.navArt} ${styles.navArtHub}`} aria-hidden="true" />
            </button>
          </div>

          <div className={styles.headerBrand} role="img" aria-label="Smarter.Poker">
            <span className={styles.brandArt} aria-hidden="true" />
          </div>

          {/* Functional order matches World Hub ApprovedHeaderSurface exactly:
              Profile, Wallet, (VIP when active), Messages, Notifications. */}
          <div className={styles.headerRight}>
            <button
              type="button"
              className={styles.artButton}
              onClick={() => navigate('/profile')}
              aria-label="My Profile"
              title="My Profile"
            >
              <span className={styles.profileAvatarSlot} aria-hidden="true">
                <img
                  src={portraitImage}
                  alt=""
                  width={64}
                  height={64}
                  decoding="async"
                  className={styles.profileAvatar}
                  onError={(event) => {
                    const image = event.currentTarget;
                    if (image.getAttribute('src') === DEFAULT_AVATAR) return;
                    image.src =
                      portraitImage !== portraitSource &&
                      image.getAttribute('src') === portraitImage
                        ? portraitSource
                        : DEFAULT_AVATAR;
                  }}
                />
              </span>
            </button>

            {/*
             * Dan 2026-09-04: "when you click the wallet from the global header
             * it takes you to marketplace. It's supposed to take you to the
             * wallet." This button opens /wallet, never the diamond store tab.
             */}
            <button
              type="button"
              className={styles.artButton}
              onClick={() => navigate(withClubContext('/wallet', routeClubId))}
              aria-label="My Wallet"
              title="My Wallet"
            >
              <span
                className={`${styles.actionIcon} ${styles.actionIconWallet}`}
                aria-hidden="true"
              />
            </button>

            {isVipActive && (
              <button
                type="button"
                className={styles.artButton}
                onClick={() => navigateToHub('/hub/vip-membership/manage')}
                aria-label="VIP Membership Active"
                title="VIP Membership Active"
                data-vip-active="true"
              >
                <span
                  className={`${styles.actionIcon} ${styles.actionIconVip}`}
                  aria-hidden="true"
                />
              </button>
            )}

            <button
              type="button"
              className={styles.artButton}
              onClick={() => void handleMessagesClick()}
              onMouseEnter={prefetchMessenger}
              onTouchStart={prefetchMessenger}
              aria-label="Messages"
              title="Messages"
            >
              <span
                className={`${styles.actionIcon} ${styles.actionIconMessages}`}
                aria-hidden="true"
              />
              {unreadMessages > 0 && (
                <span
                  className={styles.badge}
                  aria-label={`${unreadMessages} Unread Messages`}
                  aria-live="polite"
                  aria-atomic="true"
                >
                  {unreadMessages > 99 ? '99+' : unreadMessages}
                </span>
              )}
            </button>

            <Link
              to="/notifications"
              className={styles.artButton}
              onClick={(event) => {
                event.preventDefault();
                void handleNotificationsClick();
              }}
              title="Notifications"
              aria-label="Notifications"
            >
              <span
                className={`${styles.actionIcon} ${styles.actionIconAlerts}`}
                aria-hidden="true"
              />
              {notificationCount > 0 && (
                <span
                  className={styles.badge}
                  aria-label={`${notificationCount} Unread Notifications`}
                  aria-live="polite"
                  aria-atomic="true"
                >
                  {notificationCount > 99 ? '99+' : notificationCount}
                </span>
              )}
            </Link>
          </div>
        </div>
      </header>
    </>
  );
}
