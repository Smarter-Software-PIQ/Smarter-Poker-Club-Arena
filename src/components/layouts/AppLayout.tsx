import { isDiamondGameRoute } from '../../utils/diamondGameRoute';
/**
 *  CLUB ENGINE — App Layout
 * Main shell layout with navigation
 * ═══════════════════════════════════════════════════════════════════════════════
 * GLOBAL COMPONENTS WIRED:
 * - GlobalHeader: Hamburger, Back, Hub and the navigation orbs
 * - NotificationDropdown: Real-time notification center in header
 * - ClubAnnouncementBanner: Important announcements at top of content
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { Outlet, useLocation, useParams } from 'react-router-dom';
import RouteErrorBoundary from '../common/RouteErrorBoundary';
import { Suspense, useEffect, useRef } from 'react';
import styles from './AppLayout.module.css';
import { useClubArenaWelcome } from '../modals/useClubArenaWelcome';
import GlobalHeader from '../navigation/GlobalHeader';
import ArenaSectionRail from '../navigation/ArenaSectionRail';
import ClubOperationsRail from '../navigation/ClubOperationsRail';
import { useAuthUser } from '../../hooks/useAuthUser';
import { useCompleteProfile } from '../modals/useCompleteProfile';
import { ClubWorkspaceProvider } from '../../contexts/ClubWorkspaceContext';
import NavigationTelemetry from '../navigation/NavigationTelemetry';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { useHoldPromptLane } from '../../lib/promptLane';

// The banner already requires a club route param. Keep its code and styles
// out of first paint, and let the page render while announcements load.
const ClubAnnouncementBanner = lazyWithRetry(() => import('../club/ClubAnnouncementBanner'));

// FullApp owns the lazy staff flow. Standalone game shells never load its artwork.
type LayoutProps = { staffReminder?: React.ReactNode };

// The Daily Club Arena Bonus sheet is not first-paint material: the entry
// chunk stays as it was and the sheet, its service and the club-buttons kit
// arrive in their own chunk the first time a signed-in player lands here.
const DailyBonusEntry = lazyWithRetry(() => import('../daily-bonus/DailyBonusEntry'));
// The profile gate decides at boot (useCompleteProfile above), but the modal it
// opens - its console art and the AvatarGallery - is only for the player it
// actually stops, so it loads on that player's demand, not in the entry chunk
// every player downloads before first paint.
const CompleteProfileModal = lazyWithRetry(() => import('../modals/CompleteProfileModal'));
// The welcome is accepted once per player. Whether it is owed is decided at boot
// (useClubArenaWelcome above); the modal loads only for the player who owes it.
const ClubArenaWelcomeModal = lazyWithRetry(() => import('../modals/ClubArenaWelcomeModal'));
// A platform notice that must be read (ca_player_notices) loads on demand,
// not in the entry chunk.
const PlayerNoticeGate = lazyWithRetry(() => import('../notices/PlayerNoticeModal'));

/*
 * THE ROUTE ART IS GONE (2026-08-30).
 *
 * A six-entry ROUTE_ART map, a `getCasinoZone(pathname)` classifier and a
 * `--casino-route-art` custom property used to run on every navigation to pick
 * a club / wallet / tile PNG for `.casinoStage::before`, which washed it across
 * the page at 0.28 opacity. Dan, with a screenshot: "YOU CAN SEE SOME OLD
 * BORDER IMAGES ON THE SIDES. THE WHOLE BACKGROUND SHOULD BE SOLID BLACK AND
 * ALL THE SAME COLOR." The pseudo-element that consumed the property was
 * deleted from AppLayout.module.css earlier the same day.
 *
 * All of it is deleted here rather than left running into nothing: a
 * classifier that computes an answer nobody reads is a trap for the next
 * reader, who has to prove it is dead before touching anything near it. The
 * stylesheet keeps the note describing what a themed stage would need if one
 * ever comes back. No asset was removed - bg-vault.jpg alone still has eight
 * other consumers.
 */

function AppLayoutContent({ staffReminder }: LayoutProps) {
  const location = useLocation();
  const mainRef = useRef<HTMLElement>(null);

  // User store for conditional rendering
  const { user } = useAuthUser();
  const { showWelcome, isReady, acceptWelcome } = useClubArenaWelcome();
  const {
    showProfileModal,
    profileAvatar,
    isReady: profileReady,
    profileStatus,
    finishProfile,
  } = useCompleteProfile(user);

  // The first-run welcome and the profile gate hold the prompt lane while
  // they are up, so the analytics and notifications sheets wait behind them
  // (src/lib/promptLane.ts). The daily bonus already waits via `suspended`.
  useHoldPromptLane(
    'welcome',
    isReady && !!user && profileReady && !showProfileModal && showWelcome
  );
  useHoldPromptLane('profile', profileReady && showProfileModal);

  // A platform notice that must be read (ca_player_notices). It waits behind
  // the welcome and the profile gate, then holds the lane itself until OK.
  const noticeSuspended = !isReady || !profileReady || showWelcome || showProfileModal;

  // Hide global header on table and tournament play pages
  const isTablePage =
    location.pathname.startsWith('/table') ||
    (location.pathname.startsWith('/tournaments/') && location.pathname.endsWith('/play'));
  const { clubId } = useParams();
  const immersiveGame = isDiamondGameRoute(location.pathname);
  const wheelPage = /^\/clubs\/[^/]+\/wheel\/?$/.test(location.pathname);
  const showGlobalHeader = !isTablePage && (!immersiveGame || wheelPage);

  /**
   * Full-bleed routes: pages that render their own edge-to-edge chrome and
   * must sit flush against the global header rather than inside the shell's
   * gutter. Dan, 2026-08-27, on notifications: "IT NEEDS TO BE RAISED UP TO
   * THE TOP TO BE ATTACHED TO THE GLOBAL HEADER."
   */
  const normalizedPath = location.pathname.replace(/\/+$/, '');
  const isClubLobbyPage = /^\/clubs\/[^/]+(?:\/lobby)?$/.test(normalizedPath);
  const isFlushPage = immersiveGame || normalizedPath.endsWith('/notifications') || isClubLobbyPage;

  // Daily, Weekly, and Monthly Challenges are tabs within one accessible
  // page, even though each cycle has a bookmarkable URL. Their roving-tab
  // handler owns focus while switching cycles; treating that URL update as a
  // whole-page navigation schedules a later focus on <main> and steals focus
  // from the newly selected tab. Collapse only those three known subroutes to
  // one shell focus key. Entering or leaving Challenges still focuses main.
  const focusRouteKey = /^\/challenges\/(?:daily|weekly|monthly)$/.test(normalizedPath)
    ? '/challenges'
    : normalizedPath;

  // SPA navigation does not move browser focus by itself. Put keyboard and
  // screen-reader users at the start of the new page without changing scroll.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      // Legal deep links focus their named section as soon as the document mounts.
      const target = document.activeElement;
      if (
        focusRouteKey.startsWith('/legal/') &&
        target?.id &&
        window.location.hash === '#' + target.id &&
        mainRef.current?.contains(target)
      )
        return;
      mainRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRouteKey]);

  return (
    <div
      className={`${styles.layout} ${wheelPage ? styles.wheelLayout : ''}`}
      data-profile-gate-status={profileStatus}
    >
      {/* First-time Welcome Modal. Signed-in players only (2026-09-17): the
          Help Center and the legal documents are public and indexed, and a
          reader arriving from a search result must not meet an entry
          acknowledgement before the page they came for. The acknowledgement
          is about ENTERING the arena; a signed-out reader cannot. They meet
          it the first time they are signed in, exactly as before. */}
      {/* ONE FIRST-RUN PROMPT AT A TIME (2026-10-17). The welcome used to
          mount at the same time as the profile gate, hidden underneath it
          (9999 vs 10000), so a new player finished one pop-up only to find a
          second already waiting, and on an iPhone tapped through layers they
          could not see. It now waits until the gate has decided and is down. */}
      <Suspense fallback={null}>
        {showWelcome && isReady && !!user && profileReady && !showProfileModal && (
          <ClubArenaWelcomeModal isOpen onAccept={acceptWelcome} />
        )}
      </Suspense>

      {/* Force Poker Alias Selection for Google Auth users */}
      {profileReady && showProfileModal && (
        <Suspense fallback={null}>
          <CompleteProfileModal
            key={user?.id}
            isOpen
            onComplete={finishProfile}
            profileAvatar={profileAvatar}
          />
        </Suspense>
      )}

      {/* A notice every player must read once: closes only through OK. */}
      {!noticeSuspended && user?.id && (
        <Suspense fallback={null}>
          <PlayerNoticeGate userId={user.id} />
        </Suspense>
      )}

      {/* The Daily Club Arena Bonus sheet, once per day on entry. It waits
          behind the welcome and the profile gate so a first-run player meets
          them in order, and never opens on a table. */}
      {isReady && profileReady && (
        <Suspense fallback={null}>
          <DailyBonusEntry suspended={showWelcome || showProfileModal} />
        </Suspense>
      )}

      {/* Global Header — Always visible except on active table pages.
          It carries Back and Hub on every page now, so there is no longer a
          depth to tell it about. */}
      {showGlobalHeader && <GlobalHeader />}

      {/* The persistent table action bar is fixed immediately below the
          responsive GlobalHeader. This zero-height flow slot expands only
          while that bar is present, so announcements, rails, and page content
          all begin below it without ever pushing the global header off y=0. */}
      {showGlobalHeader && <div className={styles.pinnedActionBarClearance} aria-hidden="true" />}

      {/* Global Announcement Banner (shows club announcements when in a club context) */}
      {!immersiveGame && clubId && (
        <Suspense fallback={null}>
          <ClubAnnouncementBanner />
        </Suspense>
      )}

      {/* Route-family navigation keeps global sibling pages reachable without
          reopening the hamburger or duplicating the exhaustive route registry. */}
      {showGlobalHeader && !immersiveGame && <ArenaSectionRail />}

      {/* Club staff pages share one permission-aware command rail. It renders
          only inside the operations route family and leaves the live lobby,
          table, tournament, and ordinary member pages untouched. */}
      {showGlobalHeader && !immersiveGame && <ClubOperationsRail />}

      {/* Reserve real space for the staff reminder. A fixed overlay covered
          Cashier actions and intercepted the Club Data calendar. */}
      <Suspense fallback={null}>{staffReminder}</Suspense>

      {/* Main Content */}
      <main
        ref={mainRef}
        id="main-content"
        tabIndex={-1}
        className={
          immersiveGame
            ? `${styles.main} ${styles.immersiveGame}`
            : isFlushPage
              ? `${styles.main} ${styles.mainFlush} ${styles.casinoStage}`
              : `${styles.main} ${styles.casinoStage}`
        }
      >
        <RouteErrorBoundary>
          <Outlet />
        </RouteErrorBoundary>
      </main>
    </div>
  );
}

export default function AppLayout({ staffReminder }: LayoutProps) {
  return (
    <ClubWorkspaceProvider>
      <NavigationTelemetry />
      <AppLayoutContent staffReminder={staffReminder} />
    </ClubWorkspaceProvider>
  );
}
