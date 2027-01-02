import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  getClubOperationBadge,
  getClubOperationQueueTotal,
  getClubOperationGroups,
  type ClubOperationItem,
} from '../../config/clubOperationsNavigation';
import { useClubNavigationAccess } from '../../hooks/useClubNavigationAccess';
import { useClubWorkspace } from '../../contexts/ClubWorkspaceContext';
import {
  mayReadClubOperationsOverview,
  useClubOperationsOverview,
} from '../../hooks/useClubOperationsOverview';
import { roleLabel } from '../../types/clubRoles';
import { formatInt } from '../../utils/clubDashboard';
import { compactChips } from '../../utils/format';
import { titleCase } from '../../utils/titleCase';
import PageBar from '../../components/help/PageBar';
import ArenaWorkspaceHeader from '../../components/lobby/ArenaWorkspaceHeader';
import { ArenaReadings, ArenaRow, ArenaState, type ArenaTone } from '../../components/ops/ArenaOps';
import ClubHealthCase from '../../components/club/ClubHealthCase';
import { useArenaClubName } from '../../components/ops/useArenaClubName';
import '../../components/lobby/ArenaWorkspace.css';
import '../../components/ops/ArenaOps.css';
import { freshnessLabel } from '../../utils/clubOperationsFreshness';
import styles from './ClubOperationsPage.module.css';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FRESHNESS_TICK_MS = 15_000;

export { ago, freshnessLabel } from '../../utils/clubOperationsFreshness';

/* The skeleton reserves the strip as empty chrome meters while the first read
   is in flight, so the page does not jump when the numbers land. */
const SKELETON = [0, 1, 2, 3, 4, 5].map((slot) => ({ id: `slot-${slot}`, label: '', value: '' }));

const ALERT_TONE: Record<string, ArenaTone> = {
  critical: 'danger',
  warning: 'attention',
  info: 'live',
};

interface Tile {
  id: string;
  label: string;
  value: string;
  sub?: string;
}

export default function ClubOperationsPage() {
  const { clubId = '' } = useParams<{ clubId: string }>();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const access = useClubNavigationAccess(clubId);
  const workspace = useClubWorkspace();

  /* The overview RPC takes a uuid. The workspace has already resolved this
     route's club, so use its answer; a uuid typed straight into the URL is
     accepted as itself. Anything else stays null and the page renders its
     tools without live readings rather than sending a slug to a uuid
     argument - the defect that left the whole Anti-Cheat page reading zero. */
  const clubUUID = useMemo(() => {
    if (workspace.clubUUID && (clubId === workspace.routeClubId || clubId === workspace.clubUUID)) {
      return workspace.clubUUID;
    }
    return UUID.test(clubId) ? clubId : null;
  }, [clubId, workspace.clubUUID, workspace.routeClubId]);

  /* Only ask for a reading the viewer is entitled to. The RPC refuses a
     non-staff caller anyway, but firing it to be told no is a wasted round
     trip and a misleading `club_capability_denied` in the telemetry. */
  const {
    overview,
    loading: overviewLoading,
    error: overviewError,
    denied: overviewDenied,
    refreshedAt,
    refresh,
  } = useClubOperationsOverview(mayReadClubOperationsOverview(access) ? clubUUID : null);
  /* A settled role the RPC refuses (agent, super agent, manager) is told so
     on screen, the same words a refusal from the database would produce,
     instead of waiting on a reading that is never asked for (2026-11-26). */
  const readingsDenied =
    overviewDenied || (!access.loading && !access.error && !access.canControlClub);
  /* The club's name in the mast from the first frame, never "Club Arena". */
  const mastClubName = useArenaClubName(overview?.club.name);

  /* The freshness line is a relative time, so it has to be re-rendered by
     something other than the next read or it silently ages on screen. */
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    const refreshTick = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        setTick(Date.now());
      }
    };
    const timer = setInterval(refreshTick, FRESHNESS_TICK_MS);
    document.addEventListener('visibilitychange', refreshTick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshTick);
    };
  }, []);

  /* Club Health is read once a visit, and again when the owner presses Refresh. */
  const [healthAsked, setHealthAsked] = useState(0);

  const groups = useMemo(
    () => (access.isClubStaff ? getClubOperationGroups(clubId, access) : []),
    [access, clubId]
  );

  const tools = useMemo(() => {
    const map = new Map<string, ClubOperationItem>();
    for (const group of groups) {
      for (const item of group.items) map.set(item.id, item);
    }
    return map;
  }, [groups]);

  const tiles = useMemo<Tile[]>(() => {
    if (!overview) return [];
    const k = overview.kpis;
    const list: Tile[] = [
      {
        id: 'members',
        label: 'Members',
        value: formatInt(k.members),
        sub: `${formatInt(k.members_new_7d)} Joined This Week`,
      },
      { id: 'online', label: 'Online Now', value: formatInt(k.online_now) },
      {
        id: 'seated',
        label: 'Players Seated',
        value: formatInt(k.seated_now),
        sub: 'Counted As People, Not Seats',
      },
      {
        id: 'tables',
        label: 'Live Tables',
        value: formatInt(k.live_tables),
        sub: `${formatInt(k.running_tables)} Running, ${formatInt(k.waiting_tables)} Waiting`,
      },
      {
        id: 'tournaments',
        label: 'Tournaments',
        value: formatInt(k.tournaments_registering + k.tournaments_running),
        sub: `${formatInt(k.tournaments_registering)} Registering`,
      },
      { id: 'hands', label: 'Hands Today', value: formatInt(k.hands_today) },
    ];
    if (access.canViewFinance && typeof k.rake_today === 'number') {
      list.push({ id: 'rake', label: 'Cash Rake Today', value: compactChips(k.rake_today) });
    }
    if (access.canViewFinance && typeof k.club_bank === 'number') {
      list.push({
        id: 'bank',
        label: 'Club Bank',
        value: compactChips(k.club_bank),
        sub:
          typeof k.member_chips === 'number'
            ? `${compactChips(k.member_chips)} In Member Wallets`
            : undefined,
      });
    }
    return list;
  }, [overview, access.canViewFinance]);

  /* Authorizing, a failed check and a refusal wear the same chrome mast and
     case as the page itself (Dan 2026-11-27), never a generic full screen. */
  const statePage = (state: ReactNode) => (
    <div className={`arena-workspace ${styles.page}`} data-lobby-view="cards">
      <ArenaWorkspaceHeader
        area="operations"
        title="Club Operations"
        context={mastClubName}
        subtitle="Club Activity"
      />
      <section className="arena-case arena-ops-case">{state}</section>
    </div>
  );

  if (access.loading) {
    return statePage(<ArenaState tone="loading" title="Authorizing Club Operations" />);
  }

  if (access.error) {
    return statePage(
      <ArenaState
        tone="error"
        title="This Surface Could Not Load"
        message={access.error}
        actions={
          <button type="button" onClick={access.reload}>
            Try Again
          </button>
        }
      />
    );
  }

  if (!access.isClubStaff) {
    return statePage(
      <ArenaState
        tone="empty"
        title="Club Operations Is Restricted"
        message="This Workspace Is Available To Club Owners, Administrators, And Authorized Agent Staff."
        actions={
          <button type="button" onClick={() => navigate(`/clubs/${clubId}`)}>
            Go Back
          </button>
        }
      />
    );
  }

  const accessLabel = access.isPlatformStaff ? 'Platform Staff' : roleLabel(access.clubRole);
  const alerts = (overview?.alerts ?? []).filter((alert) => tools.has(alert.tool));
  const counts = overview?.counts ?? null;
  const headline = tiles.filter(({ id }) => ['members', 'online', 'tables'].includes(id));
  const details = tiles.filter((tile) => !headline.includes(tile));
  const section = hash || '#ops-overview';

  return (
    <div className={`arena-workspace ${styles.page}`} data-lobby-view="cards">
      <ArenaWorkspaceHeader
        area="operations"
        title="Club Operations"
        context={mastClubName}
        subtitle={
          <>
            <span>{accessLabel}</span>
            <span>Club Activity</span>
          </>
        }
      />
      <PageBar
        title="Club Operations"
        titleAs={false}
        showHelp={false}
        metrics={headline.map(({ label, value }, index) => ({
          label,
          value,
          tone: index === 0 ? 'live' : 'default',
        }))}
      />
      <nav className="arena-switch" aria-label="Operations Sections" id="ops-overview">
        <a
          href="#ops-overview"
          className={section === '#ops-overview' ? 'active' : undefined}
          aria-current={section === '#ops-overview' ? 'location' : undefined}
        >
          Overview
        </a>
        {groups.map((group) => (
          <a
            key={group.id}
            href={`#ops-${group.id}`}
            className={section === `#ops-${group.id}` ? 'active' : undefined}
            aria-current={section === `#ops-${group.id}` ? 'location' : undefined}
          >
            {titleCase(group.id)}
          </a>
        ))}
      </nav>

      {alerts.length > 0 && (
        <section className={styles.queue} aria-label="Work Waiting In This Club" aria-live="polite">
          <h2 className="arena-section-title">
            Waiting For You<small>{accessLabel}</small>
          </h2>
          <ul className="arena-ops-rows arena-ops-rows--single">
            {alerts.map((alert) => {
              const destination =
                alert.tool === 'players' && access.canControlClub
                  ? tools.get('applicants')
                  : tools.get(alert.tool);
              return (
                <li key={alert.id}>
                  <ArenaRow
                    to={destination?.path}
                    title={titleCase(alert.title)}
                    line={destination?.description}
                    signal={alert.count > 0 ? formatInt(alert.count) : undefined}
                    signalTone={ALERT_TONE[alert.severity]}
                  />
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <ClubHealthCase clubId={clubUUID} asked={healthAsked} />

      <section className="arena-case arena-ops-case" aria-label="Club Readings">
        <h2 className="arena-section-title">Club Readings</h2>
        <div className="arena-switch">
          <button type="button" onClick={() => navigate(`/clubs/${clubId}`)}>
            Open Club Lobby
          </button>
          <button type="button" onClick={() => navigate(`/clubs/${clubId}/dashboard-full`)}>
            View Dashboard
          </button>
          <button
            type="button"
            onClick={() => {
              refresh();
              setHealthAsked((n) => n + 1);
            }}
            disabled={overviewLoading || readingsDenied || !clubUUID}
            aria-label="Refresh Club Readings"
          >
            {overviewLoading ? 'Reading' : 'Refresh'}
          </button>
        </div>
        <p className="arena-ops-live" role="status">
          {freshnessLabel({
            error: !!overviewError,
            denied: readingsDenied,
            loading: overviewLoading,
            refreshedAt,
            now: tick,
          })}
        </p>

        {tiles.length === 0 && overviewLoading && (
          <ArenaReadings readings={SKELETON} label="Reading The Club" busy />
        )}

        {details.length > 0 && <ArenaReadings readings={details} label="Live Club Readings" />}
      </section>

      {headline.some((tile) => tile.sub) && (
        <p className="arena-ops-live">
          {headline
            .filter((tile) => tile.sub)
            .map((tile) => (
              <span key={tile.id}>{tile.sub}</span>
            ))}
        </p>
      )}
      <div className={styles.groups}>
        {groups.map((group) => {
          const groupTotal = counts ? getClubOperationQueueTotal(group.items, counts) : 0;
          return (
            <section
              className="arena-case arena-ops-case"
              key={group.id}
              aria-labelledby={`ops-${group.id}`}
            >
              <img
                className={`arena-mast-panorama ${styles.groupArt}`}
                src={group.art}
                alt=""
                loading="lazy"
              />
              <p className="arena-ops-eyebrow">{group.eyebrow}</p>
              <h2 id={`ops-${group.id}`} className="arena-section-title">
                {group.label}
                {groupTotal > 0 && <small>{formatInt(groupTotal)} Waiting</small>}
              </h2>
              <p className="arena-ops-copy">{group.description}</p>
              <ul className={`arena-ops-rows arena-ops-rows--single ${styles.toolGrid}`}>
                {group.items.map((item) => {
                  const descriptionId = `ops-${item.id}-description`;
                  /* A row shows its OWN queue. The group heading above carries
                     the rollup, so passing no scope here keeps the same number
                     from appearing three times in one group. */
                  const signal = getClubOperationBadge(item, counts);
                  return (
                    <li key={item.id}>
                      <ArenaRow
                        to={item.path}
                        aria-describedby={descriptionId}
                        title={item.label}
                        line={item.description}
                        lineId={descriptionId}
                        signal={signal > 0 ? formatInt(signal) : undefined}
                        signalTone="attention"
                        signalLabel={`${signal} Waiting`}
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
