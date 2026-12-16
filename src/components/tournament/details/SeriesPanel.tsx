import { useEffect, useState } from 'react';
import { IconTrophy } from '../../icons/LobbyIcons';
import { MttArtwork, mttTitle } from '../MttArtwork';
import {
  PAGE_SIZE,
  readSeries,
  seriesScope,
  type SeriesScope,
  type SeriesEvent,
} from './readSeries';
import { formatBuyIn, lobbyBuyInLabel } from '../../../utils/buyIn';
import { moneyWordAtUnit } from '../../../utils/format';
import { tournamentRowUnitCents } from './types';
import type { TournamentTabProps } from './types';
import './SeriesPanel.css';

type Props = Pick<TournamentTabProps, 'tournament' | 'onOpenEvent' | 'currentUserId'>;

export function SeriesPanel({ tournament, currentUserId, onOpenEvent }: Props) {
  const scope = seriesScope(tournament);
  const date = new Date(tournament.start_time || '');
  if (!scope || !Number.isFinite(date.getTime())) return null;
  // Never leave another event or account's results on screen during navigation.
  return (
    <SeriesView
      key={JSON.stringify([
        scope,
        currentUserId,
        tournament.id,
        tournament.start_time,
        tournament.status,
      ])}
      scope={scope}
      anchor={date}
      current={tournament.id}
      openEvent={onOpenEvent}
    />
  );
}

function seriesCost(e: SeriesEvent) {
  const arena = Array.isArray(e.arena) ? e.arena[0] : e.arena;
  const base = e.buy_in_amount,
    fee = e.buy_in_fee;
  if (
    !arena ||
    !('union_id' in arena) ||
    !('is_platform' in arena) ||
    !['chips', 'diamonds'].includes(String(arena.asset)) ||
    typeof base !== 'number' ||
    !Number.isFinite(base) ||
    base < 0 ||
    typeof fee !== 'number' ||
    !Number.isFinite(fee) ||
    fee < 0
  )
    return null;
  return lobbyBuyInLabel(formatBuyIn(base, fee, e), moneyWordAtUnit(tournamentRowUnitCents(e)));
}

function eventTime(e: SeriesEvent) {
  const date = new Date(e.start_time || '');
  return Number.isFinite(date.getTime())
    ? date.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      })
    : 'Time pending';
}

function SeriesView({
  scope,
  anchor,
  current,
  openEvent,
}: {
  scope: SeriesScope;
  anchor: Date;
  current: string;
  openEvent?: Props['onOpenEvent'];
}) {
  const [expanded, setExpanded] = useState(false);
  const [month, setMonth] = useState(0);
  const [page, setPage] = useState(0);
  const start = new Date(anchor.getFullYear(), anchor.getMonth() + month, 1);
  const monthLabel = start.toLocaleString(undefined, { month: 'long', year: 'numeric' });
  return (
    <details className="mtt-series" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>
        <IconTrophy size={18} /> Series Schedule &amp; Results
      </summary>
      {expanded && (
        <>
          <nav aria-label="Series month">
            <button
              type="button"
              aria-label="Previous month"
              onClick={() => {
                setPage(0);
                setMonth(month - 1);
              }}
            >
              ‹
            </button>
            <strong>{monthLabel}</strong>
            <button
              type="button"
              aria-label="Next month"
              onClick={() => {
                setPage(0);
                setMonth(month + 1);
              }}
            >
              ›
            </button>
          </nav>
          <SeriesPage
            key={month + ':' + page}
            scope={scope}
            current={current}
            openEvent={openEvent}
            start={start}
            page={page}
            setPage={setPage}
          />
        </>
      )}
    </details>
  );
}

function SeriesPage({
  scope,
  current,
  openEvent,
  start,
  page,
  setPage,
}: {
  scope: SeriesScope;
  current: string;
  openEvent?: Props['onOpenEvent'];
  start: Date;
  page: number;
  setPage: (page: number) => void;
}) {
  const [attempt, retry] = useState(0);
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof readSeries>> | null>();
  const timestamp = start.getTime();
  const { club_id, union_id, schedule_id } = scope;
  useEffect(() => {
    const ctrl = new AbortController();
    const from = new Date(timestamp);
    const end = new Date(from.getFullYear(), from.getMonth() + 1, 1);
    setSnapshot(undefined);
    void readSeries({ club_id, union_id, schedule_id }, from, end, page, ctrl.signal).then(
      (data) => {
        if (!ctrl.signal.aborted) setSnapshot(data);
      },
      () => {
        if (!ctrl.signal.aborted) setSnapshot(null);
      }
    );
    return () => ctrl.abort();
  }, [club_id, union_id, schedule_id, timestamp, page, attempt]);
  const refresh = (
    <button type="button" onClick={() => retry(attempt + 1)}>
      Refresh Series
    </button>
  );
  if (snapshot === undefined) return <p role="status">Loading series…</p>;
  if (!snapshot) return <div role="alert">Series unavailable. {refresh}</div>;
  const { results, events, qualifiers, completed } = snapshot;
  const hasPages = page > 0 || snapshot.more;
  const leader = results?.standings[0];
  return (
    <>
      <div className="mtt-series__body">
        {!events.length ? (
          <p>No public events listed for this month.</p>
        ) : (
          <>
            <h4>Series Rules</h4>
            <p>
              Events share this recurring schedule. Times are local. Open each event for its entry
              rules. Satellites link to the events they qualify for.
            </p>
            <p>
              Standings count recorded wins, then top-three finishes, for completed events shown{' '}
              {hasPages ? 'on this page' : 'this month'}. Equal records share a place.
            </p>
            <h4>Standings</h4>
            {!results ? (
              <p role="alert">Standings unavailable.</p>
            ) : (
              <>
                {completed > results.champions.size && (
                  <p>
                    Results available for {results.champions.size} of {completed} completed events.
                  </p>
                )}
                {leader ? (
                  <ol className="mtt-series__board">
                    {results.standings.map((person, i, all) => {
                      const rank =
                        all.findIndex(
                          (p) => p.wins === person.wins && p.podiums === person.podiums
                        ) + 1;
                      return (
                        <li key={i} value={rank}>
                          <span>{person.label}</span>
                          <span>
                            {person.wins} {person.wins === 1 ? 'win' : 'wins'} · {person.podiums}{' '}
                            top three
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <p>No recorded winners yet.</p>
                )}
              </>
            )}
            <h4>Events &amp; Qualifiers</h4>
            {!qualifiers ? (
              <p role="alert">Qualifiers unavailable.</p>
            ) : (
              qualifiers.more && (
                <p>Showing the first 100 qualifiers. Open an event’s Satellites tab for more.</p>
              )
            )}
            {events.map((event, index) => {
              const winners = results?.champions.get(event.id);
              const title = mttTitle(event);
              const active = event.id === current;
              const cost = seriesCost(event);
              return (
                <article key={event.id}>
                  <button
                    type="button"
                    className="mtt-series__event"
                    disabled={!openEvent || active}
                    onClick={() => openEvent?.(event.id)}
                  >
                    <MttArtwork tournament={event} variant="card">
                      <strong>
                        #{page * PAGE_SIZE + index + 1} · {title}
                      </strong>
                      <span>{eventTime(event)}</span>
                      {cost && <span>{cost}</span>}
                      <span>
                        {active ? 'Current event · ' : ''}
                        {event.status.replace(/_/g, ' ')}
                      </span>
                    </MttArtwork>
                  </button>
                  {winners && (
                    <p>
                      <IconTrophy size={16} /> {winners.join(' · ')}
                    </p>
                  )}
                  {event.short_description && <p>{event.short_description}</p>}
                  {qualifiers?.rows
                    .filter((q) => (q.satellite_target_id ?? q.satellite_target) === event.id)
                    .map((q) => (
                      <button
                        type="button"
                        key={q.id}
                        disabled={!openEvent}
                        onClick={() => openEvent?.(q.id)}
                      >
                        Qualifier · {mttTitle(q)} · {eventTime(q)} · {q.status.replace(/_/g, ' ')}
                      </button>
                    ))}
                </article>
              );
            })}
          </>
        )}
        {page > 0 && (
          <button type="button" onClick={() => setPage(page - 1)}>
            Previous Events
          </button>
        )}
        {snapshot.more && (
          <button type="button" onClick={() => setPage(page + 1)}>
            More Events
          </button>
        )}
        {refresh}
      </div>
    </>
  );
}
