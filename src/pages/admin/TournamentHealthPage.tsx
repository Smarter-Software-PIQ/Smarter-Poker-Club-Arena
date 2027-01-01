/**
 * LIVE TOURNAMENT HEALTH (owner order, 2026-12-30).
 *
 * On December 30 the Nightly 35K was rebuilt in a loop for 40 minutes and the
 * owner heard about it from a player. This is the one screen that shows, for
 * every tournament running in his clubs, whether its tables are dealing: red
 * when an event looks frozen, with the reason in words.
 *
 * One database read per refresh (fn_ca_tournament_live_health), every
 * HEALTH_REFRESH_MS, never two at once and none while the tab is hidden. The
 * database decides who sees a row, so the page has no role check of its own:
 * an account that runs no club reads an empty list.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import ArenaWorkspaceHeader from '../../components/lobby/ArenaWorkspaceHeader';
import { ArenaReadings, ArenaState, type ArenaTone } from '../../components/ops/ArenaOps';
import '../../components/lobby/ArenaWorkspace.css';
import '../../components/ops/ArenaOps.css';
import './TournamentHealthPage.css';
import {
  HEALTH_REFRESH_MS,
  chicagoTime,
  fetchTournamentHealth,
  minutesSince,
  type TournamentHealth,
  type TournamentHealthVerdict,
} from '../../services/tournamentLiveHealthService';

type Load =
  | { phase: 'loading' }
  | { phase: 'ready'; events: TournamentHealth[]; readAt: string; stale: string | null }
  | { phase: 'failed'; message: string };

const VERDICT_LABEL: Record<TournamentHealthVerdict, string> = {
  frozen: 'Frozen',
  slow: 'Slow',
  break: 'On Break',
  starting: 'Starting',
  healthy: 'Healthy',
};
const count = (n: number) => n.toLocaleString('en-US');
const minutes = (n: number | null) =>
  n === null ? 'None Yet' : n === 0 ? 'Under A Minute Ago' : `${count(n)} Min Ago`;

function EventCase({ event, readAt }: { event: TournamentHealth; readAt: string }) {
  const tableTone: ArenaTone | undefined =
    event.health === 'frozen' ? 'danger' : event.health === 'slow' ? 'attention' : 'live';
  const titleId = `tournament-health-${event.tournamentId}`;
  return (
    <section
      className="arena-case arena-ops-case tournament-health__event"
      data-health={event.health}
      data-testid={`tournament-health-${event.tournamentId}`}
      aria-labelledby={titleId}
    >
      <h2 id={titleId} className="arena-section-title">
        {event.name}
        <small>{event.clubName}</small>
      </h2>
      <p
        className="tournament-health__verdict"
        data-health={event.health}
        role={event.health === 'frozen' ? 'alert' : undefined}
      >
        <strong>{VERDICT_LABEL[event.health]}</strong>
        <span>{event.reason}</span>
      </p>
      <ArenaReadings
        label={`${event.name} Readings`}
        readings={[
          {
            id: 'tables',
            label: `Tables Dealing (${count(event.windowSeconds)} Sec)`,
            value: `${count(event.tablesDealing)} Of ${count(event.tablesTotal)}`,
            sub: `Last Hand ${chicagoTime(event.lastHandAt)}`,
            tone: event.health === 'break' || event.health === 'starting' ? undefined : tableTone,
          },
          { id: 'players', label: 'Players Left', value: count(event.playersLeft) },
          {
            id: 'level',
            label: 'Level',
            value: count(event.level),
            sub: `Since ${chicagoTime(event.levelStartedAt)}`,
          },
          {
            id: 'knockout',
            label: 'Last Knockout',
            value: minutes(minutesSince(event.lastKnockoutAt, readAt)),
          },
          {
            id: 'unranked',
            label: 'Busted, Not Ranked',
            value: count(event.unrankedBusted),
            sub:
              event.unrankedBusted > 0 && event.oldestUnrankedMinutes !== null
                ? `Oldest ${count(Math.round(event.oldestUnrankedMinutes))} Min`
                : undefined,
            tone:
              event.unrankedBusted === 0
                ? undefined
                : (event.oldestUnrankedMinutes ?? 0) >= 3
                  ? 'danger'
                  : 'attention',
          },
        ]}
      />
    </section>
  );
}

export default function TournamentHealthPage() {
  const [load, setLoad] = useState<Load>({ phase: 'loading' });
  const inFlight = useRef(false);
  const mounted = useRef(true);

  const read = useCallback(async () => {
    // One read at a time: a slow answer is never joined by a second question.
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const answer = await fetchTournamentHealth();
      if (!mounted.current) return;
      setLoad((prev) =>
        answer.ok
          ? { phase: 'ready', events: answer.events, readAt: answer.readAt, stale: null }
          : prev.phase === 'ready'
            ? // Keep the last good reading on screen and say it is old.
              { ...prev, stale: answer.message }
            : { phase: 'failed', message: answer.message }
      );
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const tick = () => {
      if (document.visibilityState === 'hidden') return;
      void read();
    };
    tick();
    const timer = window.setInterval(tick, HEALTH_REFRESH_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      mounted.current = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [read]);

  const events = load.phase === 'ready' ? load.events : [];
  const frozen = events.filter((e) => e.health === 'frozen').length;
  const slow = events.filter((e) => e.health === 'slow').length;

  return (
    <div className="arena-workspace tournament-health" data-frozen={frozen > 0}>
      <ArenaWorkspaceHeader
        area="dashboard"
        title="Tournament Health"
        context="Owners And Admins Only"
        subtitle={
          load.phase !== 'ready'
            ? 'Every Running Tournament, And Whether Its Tables Are Dealing'
            : frozen > 0
              ? `${count(frozen)} ${frozen === 1 ? 'Tournament Looks' : 'Tournaments Look'} Frozen`
              : events.length === 0
                ? 'No Tournament Is Running'
                : 'Every Running Tournament Is Dealing'
        }
        summary="Every Tournament Running In Your Clubs, Read Every 15 Seconds. Frozen Means No Table Dealt A Hand In 90 Seconds, Fewer Than Half The Tables Did, Or Busted Players Have Waited Three Minutes To Be Ranked. Slow Means Fewer Than Four In Five Tables Dealt. Times Are Chicago Time."
      />

      {load.phase === 'loading' && (
        <ArenaState tone="loading" title="Reading Every Running Tournament" />
      )}
      {load.phase === 'failed' && (
        <ArenaState
          tone="error"
          title="Could Not Read Tournament Health"
          message={load.message}
          actions={
            <button type="button" onClick={() => void read()}>
              Try Again
            </button>
          }
        />
      )}

      {load.phase === 'ready' && (
        <>
          <section className="arena-case arena-ops-case" aria-labelledby="tournament-health-now">
            <h2 id="tournament-health-now" className="arena-section-title">
              Right Now
              <small data-testid="tournament-health-read-at">
                Read {chicagoTime(load.readAt)} Chicago Time
              </small>
            </h2>
            {load.stale && (
              <p className="tournament-health__stale" role="alert">
                {load.stale} Showing The Reading From {chicagoTime(load.readAt)}.
              </p>
            )}
            <ArenaReadings
              label="All Running Tournaments"
              readings={[
                { id: 'running', label: 'Running', value: count(events.length) },
                {
                  id: 'frozen',
                  label: 'Frozen',
                  value: count(frozen),
                  tone: frozen > 0 ? 'danger' : undefined,
                },
                {
                  id: 'slow',
                  label: 'Slow',
                  value: count(slow),
                  tone: slow > 0 ? 'attention' : undefined,
                },
                {
                  id: 'tables',
                  label: 'Tables Dealing',
                  value: `${count(events.reduce((n, e) => n + e.tablesDealing, 0))} Of ${count(
                    events.reduce((n, e) => n + e.tablesTotal, 0)
                  )}`,
                },
              ]}
            />
          </section>
          {events.length === 0 ? (
            <ArenaState
              tone="empty"
              title="No Tournament Is Running"
              message="Running Tournaments In Clubs You Own Or Administer Appear Here."
            />
          ) : (
            events.map((event) => (
              <EventCase key={event.tournamentId} event={event} readAt={load.readAt} />
            ))
          )}
        </>
      )}
    </div>
  );
}
