import { useEffect, useMemo, useState, type ReactNode } from 'react';
import ClubControlActions from '../../components/club/ClubControlActions';
import { Link, useParams } from 'react-router-dom';
import {
  getClubOperationBadge,
  getClubOperationGroups,
  type ClubOperationGroupId,
} from '../../config/clubOperationsNavigation';
import { useClubWorkspace } from '../../contexts/ClubWorkspaceContext';
import { useCommunityOverview } from '../../hooks/useCommunityOverview';
import {
  mayReadClubOperationsOverview,
  useClubOperationsOverview,
  type ClubOperationsAlert,
  type ClubOperationsOverviewState,
} from '../../hooks/useClubOperationsOverview';
import { withClubContext } from '../../utils/clubScopedPath';
import { formatInt } from '../../utils/clubDashboard';
import { compactChips } from '../../utils/format';
import { freshnessLabel } from '../../utils/clubOperationsFreshness';
import PageBar from '../../components/help/PageBar';
import ArenaWorkspaceHeader from '../../components/lobby/ArenaWorkspaceHeader';
import { ArenaReadings, ArenaRow, ArenaState, type ArenaTone } from '../../components/ops/ArenaOps';
import { useArenaClubName } from '../../components/ops/useArenaClubName';
import { LEGAL_CENTER, LEGAL_CENTER_ENTRIES } from '../legalCenterContent';
import {
  readTicketBook,
  TICKETS_CHANGED_EVENT,
  type TicketBook,
} from '../../services/CashierTicketBook';
import { reportError } from '../../utils/errorReporter';
import styles from './ArenaWorkspacePages.module.css';

interface WorkspaceLink {
  label: string;
  description: string;
  path: string;
  signal?: string;
  /** A longer line under the description, for a page whose cards are documents. */
  summary?: string;
}

interface WorkspaceReading {
  label: string;
  value: string;
}

interface WorkspaceAlert extends ClubOperationsAlert {
  path: string | null;
}

/* How an alert's severity reads in the chrome: a red, gold or blue number. */
const ALERT_TONE: Record<ClubOperationsAlert['severity'], ArenaTone> = {
  critical: 'danger',
  warning: 'attention',
  info: 'live',
};

function WorkspacePage({
  title,
  description,
  links,
  readings,
  alerts,
  liveLine,
  readingState,
  children,
  compact = false,
  mast,
}: {
  title: string;
  description: string;
  links: WorkspaceLink[];
  readings?: WorkspaceReading[];
  alerts?: WorkspaceAlert[];
  liveLine?: string;
  readingState?: ClubOperationsOverviewState;
  children?: ReactNode;
  compact?: boolean;
  /** Finance and Control wear the arena workspace (#SmarterDesign, Dan
   *  2026-11-27); the other workspaces keep the page bar and link grid. */
  mast?: 'finance' | 'control';
}) {
  /* The club source the section rail beside this grid reads, so a card and
     the rail tab for the same page carry the same club. Paths that are not
     about one club (legal, help, friends, a /clubs/... tool) come back from
     withClubContext untouched. */
  const { routeClubId, canControlClub } = useClubWorkspace();
  /* The club's name in the mast from the first frame, never "Club Arena". */
  const mastClubName = useArenaClubName(readingState?.overview?.club.name);
  const [now, setNow] = useState(() => Date.now());
  const hasReadingState = Boolean(readingState);
  useEffect(() => {
    if (!hasReadingState) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [hasReadingState]);
  const status = readingState
    ? freshnessLabel({
        error: !!readingState.error,
        denied: readingState.denied,
        loading: readingState.loading,
        refreshedAt: readingState.refreshedAt,
        now,
      })
    : liveLine;
  const steps = links.map((item) => ({
    title: item.label,
    body: item.summary ? `${item.description}. ${item.summary}` : `${item.description}.`,
    target: `[data-workspace-card="${item.path}"]`,
  }));
  /* A <section>, not a <main>. AppLayout already renders <main
     id="main-content"> around the router outlet, so every one of these pages
     was shipping two main landmarks and an ambiguous skip link. */
  if (mast) {
    return (
      <section className={`${styles.page} arena-workspace`} data-lobby-view="compact">
        <ArenaWorkspaceHeader
          area={mast}
          title={title}
          context={mastClubName}
          subtitle={mast === 'finance' ? 'Finance Tools' : 'Club Tools'}
          summary={description}
          steps={steps}
        />
        <PageBar title={title} titleAs={false} showHelp={false} status={status} />

        <nav className="arena-switch arena-ops-primary" aria-label={`${title} Sections`}>
          {mast === 'control' && canControlClub && children && (
            <a href="#club-policy">Membership</a>
          )}
          <a href="#club-tools">{mast === 'finance' ? 'Finance Tools' : 'Club Tools'}</a>
          {alerts && alerts.length > 0 && <a href="#club-work">Waiting</a>}
          <a href="#club-readings">Readings</a>
        </nav>
        {alerts && alerts.length > 0 && (
          <section
            className="arena-case arena-ops-case"
            id="club-work"
            aria-label={`${title} Work Waiting`}
            aria-live="polite"
          >
            <h2 className="arena-section-title">Waiting For You</h2>
            <ul className="arena-ops-rows arena-ops-rows--single">
              {alerts.map((alert, index) => (
                <li key={alert.id}>
                  <ArenaRow
                    index={index + 1}
                    to={alert.path || undefined}
                    line={links.find((item) => item.path === alert.path)?.description}
                    title={alert.title}
                    signal={alert.count > 0 ? formatInt(alert.count) : undefined}
                    signalTone={ALERT_TONE[alert.severity]}
                  />
                </li>
              ))}
            </ul>
          </section>
        )}

        {children && <div id="club-policy">{children}</div>}

        <section
          className="arena-case arena-ops-case"
          id="club-tools"
          aria-label={`${title} Tools`}
        >
          <h2 className="arena-section-title">{title} Tools</h2>
          <ul className="arena-ops-rows">
            {links.map((item, index) => (
              <li key={item.path}>
                <ArenaRow
                  to={withClubContext(item.path, routeClubId)}
                  data-workspace-card={item.path}
                  index={index + 1}
                  title={item.label}
                  line={item.description}
                  signal={item.signal}
                  signalTone="attention"
                />
              </li>
            ))}
          </ul>
        </section>
        {readingState && (
          <section
            className="arena-case arena-ops-case"
            id="club-readings"
            aria-label={`${title} Readings`}
          >
            <h2 className="arena-section-title">Club Readings</h2>
            <div className="arena-switch">
              <button
                type="button"
                onClick={readingState.refresh}
                disabled={
                  readingState.loading ||
                  readingState.denied ||
                  (!readingState.overview && !readingState.error)
                }
                aria-label="Refresh Club Readings"
              >
                {readingState.loading ? 'Reading' : 'Refresh'}
              </button>
            </div>
            {(!readings || readings.length === 0) &&
              !readingState.denied &&
              (readingState.error ? (
                <ArenaState
                  tone="error"
                  title="Readings Unavailable"
                  message="Refresh To Read This Club Again."
                />
              ) : readingState.loading ? (
                <ArenaState tone="loading" title="Reading Club Readings" />
              ) : null)}
            {readings && readings.length > 0 && (
              <ArenaReadings
                readings={readings.map((reading) => ({
                  id: reading.label,
                  label: reading.label,
                  value: reading.value,
                }))}
                className={styles.ledger}
                label={`${title} Live Readings`}
              />
            )}
          </section>
        )}
      </section>
    );
  }
  return (
    <section
      className={styles.page}
      data-workspace={compact ? 'play-records' : title === 'Rewards Center' ? 'rewards' : undefined}
    >
      <PageBar title={title} summary={description} status={status} steps={steps} />

      {readings && readings.length > 0 && (
        <section className={styles.readings} aria-label={`${title} Readings`}>
          {readings.map((reading) => (
            <p className={styles.reading} key={reading.label}>
              <span>{reading.label}</span>
              <strong>{reading.value}</strong>
            </p>
          ))}
        </section>
      )}

      {alerts && alerts.length > 0 && (
        <section className={styles.alerts} aria-label={`${title} Work Waiting`} aria-live="polite">
          <p className={styles.alertsTitle}>Waiting For You</p>
          <ul className={styles.alertList}>
            {alerts.map((alert) => {
              const body = (
                <>
                  <span
                    className={`${styles.alertPip} ${styles[alert.severity]}`}
                    aria-hidden="true"
                  />
                  <span className={styles.alertTitle}>{alert.title}</span>
                  {alert.count > 0 && <span className={styles.alertCount}>{alert.count}</span>}
                </>
              );
              return (
                <li key={alert.id}>
                  {alert.path ? (
                    <Link className={styles.alertRow} to={alert.path}>
                      {body}
                    </Link>
                  ) : (
                    <span className={styles.alertRow}>{body}</span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {children}
      <section className={styles.grid} aria-label={`${title} Tools`}>
        {links.map((item, index) => (
          <Link
            to={withClubContext(item.path, routeClubId)}
            className={styles.card}
            key={item.path}
            data-workspace-card={item.path}
          >
            <span className={styles.index}>{String(index + 1).padStart(2, '0')}</span>
            <span className={styles.cardCopy}>
              <strong>{item.label}</strong>
            </span>
            {item.signal && <span className={styles.signal}>{item.signal}</span>}
            <span className={styles.arrow} aria-hidden="true">
              ›
            </span>
          </Link>
        ))}
      </section>
    </section>
  );
}

/**
 * The club sub-workspaces used to be pure link grids under a line that read
 * "Live Systems Remain Authoritative" - true of the tools, and not true of
 * anything on the page. They now carry the same live reading as
 * /operations: every queue that is waiting for a person, on the tile that
 * owns it, plus the group's own headline numbers.
 */
function useClubWorkspaceGroup(group: ClubOperationGroupId) {
  const { clubId = '' } = useParams();
  const access = useClubWorkspace();
  const readingState = useClubOperationsOverview(
    mayReadClubOperationsOverview(access) &&
      (access.routeClubId === clubId || access.clubUUID === clubId)
      ? access.clubUUID
      : null
  );
  const { overview } = readingState;
  const items = useMemo(
    () => getClubOperationGroups(clubId, access).find((entry) => entry.id === group)?.items || [],
    [access, clubId, group]
  );
  const counts = overview?.counts || null;

  const links = useMemo<WorkspaceLink[]>(
    () =>
      items
        .filter((item) => item.id !== `${group}-overview`)
        .map((item) => {
          const badge = getClubOperationBadge(item, counts);
          return {
            label: item.label,
            description: item.description,
            path: item.path,
            signal: badge > 0 ? `${formatInt(badge)} Waiting` : undefined,
          };
        }),
    [counts, group, items]
  );

  /* Only the alerts this group's own tools own. An operator on /finance is
     not helped by a membership queue, and sending them to a tool that is not
     on the page they are looking at is how a link grid earns its reputation. */
  const alerts = useMemo<WorkspaceAlert[]>(
    () =>
      (overview?.alerts || [])
        .filter((alert) => items.some((item) => item.id === alert.tool))
        .map((alert) => ({
          ...alert,
          path: items.find((item) => item.id === alert.tool)?.path || null,
        })),
    [items, overview]
  );

  return { links, alerts, overview, readingState };
}

export function RewardsWorkspacePage() {
  return (
    <WorkspacePage
      title="Rewards Center"
      description="A Single Route Into Every Live Balance, Benefit, Offer, And Earned Milestone."
      links={[
        { label: 'Wallet', description: 'Balances, Transfers, And Ledger', path: '/wallet' },
        {
          label: 'Transactions',
          description: 'Complete Account Transaction History',
          path: '/transactions',
        },
        { label: 'VIP Status', description: 'Membership And Included Benefits', path: '/vip' },
        { label: 'Rakeback', description: 'Current Rate And Payment History', path: '/rakeback' },
        { label: 'Promotions', description: 'Live And Upcoming Offers', path: '/promotions' },
        { label: 'Bonuses', description: 'Available Bonus Inventory', path: '/bonuses' },
        {
          label: 'Achievements',
          description: 'Milestones, Badges, And Unlock Progress',
          path: '/achievements',
        },
        { label: 'Challenges', description: 'Daily Objectives And Progress', path: '/challenges' },
        {
          label: 'Marketplace',
          description: 'Diamonds, Membership, Cosmetics, And Owned Items',
          path: '/marketplace',
        },
      ]}
    />
  );
}

/**
 * THE COMMUNITY CENTER READS ITS OWN SECTION (2026-09-05).
 *
 * It used to be seven static links under a line that read "Live Systems Remain
 * Authoritative" - true of the destinations, and true of nothing on the page.
 * Nothing here knew whether a connection request was waiting. Dan asked for the
 * sub pages to be done; a map of a section with no readings on it is a list.
 *
 * `fn_community_overview()` supplies every number in one server-side call
 * (see useCommunityOverview). Two rules it follows:
 *
 *  - A count that could not be read renders as a dash, never as zero. Telling
 *    somebody with 1,309 friends that they have none is the exact failure the
 *    /friends page shipped for months, and it is worse than saying nothing.
 *  - The Union Network entry is not merely hidden, it is not built. Dan
 *    2026-09-05: "(AND THIS PAGE SHOULD BE HIDDEN TO EVERYONE EXECPT ME:
 *    .../unions)". The answer comes from the same allowlist the route guard
 *    and the section rail read, so all three agree by construction.
 */
export function CommunityWorkspacePage() {
  const { data, loading, error } = useCommunityOverview();

  const reading = (value: number | null | undefined): string =>
    loading ? '--' : typeof value === 'number' ? formatInt(value) : '--';

  const readings: WorkspaceReading[] = [
    { label: 'Friends', value: reading(data?.friends) },
    { label: 'Online Now', value: reading(data?.online) },
    { label: 'Requests', value: reading(data?.requests) },
    { label: 'Challenges', value: reading(data?.challenges) },
    { label: 'Clubs', value: reading(data?.clubs) },
    ...(data?.canOperateUnionNetwork ? [{ label: 'Unions', value: reading(data?.unions) }] : []),
  ];

  /* Only things a person can act on. A zero-count row is not "work waiting",
     it is noise, so the section renders empty and disappears on its own. */
  const alerts: WorkspaceAlert[] = [
    ...(data && data.requests > 0
      ? [
          {
            id: 'community-requests',
            tool: 'friends',
            severity: 'warning' as const,
            title: 'Connection Requests To Review',
            count: data.requests,
            path: '/friends?tab=requests',
          },
        ]
      : []),
    ...(data && data.challenges > 0
      ? [
          {
            id: 'community-challenges',
            tool: 'friends',
            severity: 'info' as const,
            title: 'Challenges Awaiting Your Answer',
            count: data.challenges,
            path: '/friends?tab=challenges',
          },
        ]
      : []),
  ];

  return (
    <WorkspacePage
      title="Community Center"
      description="Discover Players And Clubs, Manage Trusted Connections, Follow Shared Activity, And Move Into Conversation From One Network Map."
      liveLine={error ?? undefined}
      readings={readings}
      alerts={alerts}
      links={[
        {
          label: 'Discover',
          description: 'Search Live Players, Clubs, Tables, And Tournaments',
          path: '/search',
          signal: 'Live',
        },
        {
          label: 'Friends',
          description: 'Trusted Connections, Presence, And Direct Actions',
          path: '/friends',
          signal: data && data.online > 0 ? `${formatInt(data.online)} Online` : undefined,
        },
        {
          label: 'Requests',
          description: 'Review Incoming Connection Requests',
          path: '/friends?tab=requests',
          signal: data && data.requests > 0 ? formatInt(data.requests) : undefined,
        },
        {
          label: 'Activity',
          description: 'Shared Achievements, Hands, And Network Discovery',
          path: '/friends?tab=activity',
        },
        {
          label: 'Challenges',
          description: 'Head-To-Head Social Missions And Progress',
          path: '/friends?tab=challenges',
          signal: data && data.challenges > 0 ? formatInt(data.challenges) : undefined,
        },
        {
          label: 'Messages',
          description: 'Continue In Smarter.Poker Messenger',
          path: '/messages',
        },
        ...(data?.canOperateUnionNetwork
          ? [
              {
                label: 'Union Network',
                description: 'Browse And Operate Connected Club Networks',
                path: '/unions',
              },
            ]
          : []),
      ]}
    />
  );
}

export function PlayWorkspacePage() {
  return (
    <WorkspacePage
      title="Play & Review"
      compact
      description="Move From Live Competition Into Results, Hands, Sessions, And Rankings Without Crossing Disconnected History Surfaces."
      links={[
        {
          label: 'Tournaments',
          description: 'Scheduled, Registering, And Live Events',
          path: '/tournaments',
          signal: 'Live',
        },
        {
          label: 'Tournament Results',
          description: 'Finishes, Prizes, And Completed Fields',
          path: '/tournament-results',
        },
        {
          label: 'My Spin Results',
          description: 'Your Spin Finishes And Prizes',
          path: '/tournament-results?filter=mine&type=spin',
        },
        {
          label: 'Hand History',
          description: 'Review, Replay, And Share Completed Hands',
          path: '/hand-history',
        },
        {
          label: 'Session History',
          description: 'Session-Level Results And Performance',
          path: '/session-history',
        },
        {
          label: 'Leaderboards',
          description: 'Club And Global Competitive Rankings',
          path: '/leaderboard',
        },
      ]}
    />
  );
}

export function LegalWorkspacePage() {
  /* The words live in pages/legalCenterContent.ts so the prerendered Legal
     Center (src/prerender/LegalPrerender.tsx) prints exactly this page. */
  return (
    <WorkspacePage
      title={LEGAL_CENTER.title}
      description={LEGAL_CENTER.description}
      links={[...LEGAL_CENTER_ENTRIES]}
    />
  );
}

export function ClubFinanceWorkspacePage() {
  const { links, alerts, overview, readingState } = useClubWorkspaceGroup('finance');
  const clubId = overview?.club.id ?? null;
  const canViewFinance = overview?.viewer.can_view_finance === true;
  const [ticketBook, setTicketBook] = useState<TicketBook | null>(null);

  useEffect(() => {
    setTicketBook(null);
    if (!clubId || !canViewFinance) return;
    let live = true;
    let version = 0;
    const load = async () => {
      const mine = ++version;
      try {
        const book = await readTicketBook(clubId);
        if (live && mine === version) setTicketBook(book);
      } catch (e) {
        reportError(e, 'ClubFinanceWorkspacePage.readTicketBook');
      }
    };
    const onChanged = () => void load();
    void load();
    window.addEventListener(TICKETS_CHANGED_EVENT, onChanged);
    return () => {
      live = false;
      window.removeEventListener(TICKETS_CHANGED_EVENT, onChanged);
    };
  }, [clubId, canViewFinance]);

  const kpis = overview?.kpis;
  const counts = overview?.counts;
  const readings: WorkspaceReading[] = [];
  if (kpis) {
    if (typeof kpis.club_bank === 'number') {
      readings.push({ label: 'Club Bank', value: compactChips(kpis.club_bank) });
    }
    if (typeof kpis.member_chips === 'number') {
      readings.push({ label: 'Member Wallets', value: compactChips(kpis.member_chips) });
    }
    if (typeof kpis.rake_today === 'number') {
      readings.push({ label: 'Cash Rake Today', value: compactChips(kpis.rake_today) });
    }
    readings.push({ label: 'Hands Today', value: formatInt(kpis.hands_today) });
  }
  if (counts) {
    const hasClubTicketLiability =
      ticketBook?.clubOutstandingCount != null && ticketBook?.clubOutstandingValue != null;
    const ticketsOutstandingValue = hasClubTicketLiability
      ? ticketBook.clubOutstandingCount! > 0
        ? `${formatInt(ticketBook.clubOutstandingCount!)} · ${compactChips(ticketBook.clubOutstandingValue!)}`
        : '0'
      : formatInt(counts.tickets_outstanding);
    readings.push({
      label: 'Tickets Outstanding',
      value: ticketsOutstandingValue,
    });
  }
  return (
    <WorkspacePage
      title="Finance & Risk"
      mast="finance"
      description="Live Club Economics, Cashier Operations, Settlement, And Exposure Without Duplicate Dashboards."
      liveLine={
        readings.length > 0 ? 'Read Live From This Club' : 'Live Systems Remain Authoritative'
      }
      readingState={readingState}
      readings={readings}
      alerts={alerts}
      links={links}
    />
  );
}

export function ClubControlWorkspacePage() {
  const { links, alerts, overview, readingState } = useClubWorkspaceGroup('control');
  const kpis = overview?.kpis;
  const counts = overview?.counts;
  const readings: WorkspaceReading[] = [];
  if (kpis) {
    readings.push({ label: 'Members', value: formatInt(kpis.members) });
    readings.push({ label: 'Live Tables', value: formatInt(kpis.live_tables) });
    readings.push({
      label: 'Tournaments',
      value: formatInt(kpis.tournaments_registering + kpis.tournaments_running),
    });
  }
  if (counts) {
    readings.push({ label: 'Membership Requests', value: formatInt(counts.members_pending) });
    readings.push({ label: 'Excluded Players', value: formatInt(counts.blacklist_active) });
  }
  return (
    <WorkspacePage
      title="Club Control"
      mast="control"
      description="Policy, Communications, Campaigns, Identity, And Permissions In One Governed Workspace."
      liveLine={
        readings.length > 0 ? 'Read Live From This Club' : 'Live Systems Remain Authoritative'
      }
      readingState={readingState}
      readings={readings}
      alerts={alerts}
      links={links}
    >
      <ClubControlActions />
    </WorkspacePage>
  );
}
