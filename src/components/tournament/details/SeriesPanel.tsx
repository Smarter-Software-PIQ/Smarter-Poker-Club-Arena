import { festivals, festivalScope } from '../../../services/mttFestivals';
import { titleCase } from '../../../utils/titleCase';
import { isUUID } from '../../../utils/clubIdResolver';
import { useEffect, useState } from 'react';
import { IconTrophy } from '../../icons/LobbyIcons';
import { MttArtwork, mttTitle } from '../MttArtwork';
import { PAGE_SIZE, readSeries, seriesScope, type ReadScope, type SeriesEvent } from './readSeries';
import { formatBuyIn, lobbyBuyInLabel } from '../../../utils/buyIn';
import { moneyWordAtUnit } from '../../../utils/format';
import { tournamentRowUnitCents } from './types';
import type { TournamentTabProps } from './types';
import './SeriesPanel.css';

type Props = Pick<TournamentTabProps, 'tournament' | 'onOpenEvent' | 'currentUserId'>;

export function SeriesPanel({ tournament, currentUserId, onOpenEvent }: Props) {
  const recurring = seriesScope(tournament);
  const host = currentUserId && isUUID(currentUserId) ? festivalScope(tournament) : null;
  const date = new Date(tournament.start_time || '');
  if ((!recurring && !host) || !Number.isFinite(date.getTime())) return null;
  const key = JSON.stringify([
    currentUserId,
    tournament.id,
    tournament.start_time,
    tournament.status,
    recurring,
    host,
  ]);
  return (
    <>
      {host && (
        <FestivalPanel
          key={'festival' + key}
          club={host.clubId}
          union={host.unionId ?? null}
          current={tournament.id}
          anchor={date}
          openEvent={onOpenEvent}
        />
      )}
      {recurring && (
        <SeriesView
          key={'recurring' + key}
          scope={recurring}
          anchor={date}
          current={tournament.id}
          openEvent={onOpenEvent}
        />
      )}
    </>
  );
}

// Discovery exposes no group metadata. The disclosure reads afresh on
// every open and leaves the monthly schedule available independently.
function FestivalPanel({
  club,
  union,
  current,
  anchor,
  openEvent,
}: {
  club: string;
  union: string | null;
  current: string;
  anchor: Date;
  openEvent?: Props['onOpenEvent'];
}) {
  const [present, setPresent] = useState(false);
  useEffect(() => {
    const ctrl = new AbortController();
    void festivals({ clubId: club, unionId: union }, ctrl.signal, current).then(
      (rows) => {
        if (!ctrl.signal.aborted) setPresent(rows.length === 1);
      },
      () => {
        if (!ctrl.signal.aborted) setPresent(false);
      }
    );
    return () => ctrl.abort();
  }, [club, union, current]);
  if (!present) return null;
  return (
    <SeriesView
      scope={{ club_id: club, union_id: union, schedule_id: null, festivalEvent: current }}
      anchor={anchor}
      current={current}
      openEvent={openEvent}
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

function eventTime(e: SeriesEvent, includeYear = false) {
  const date = new Date(e.start_time || '');
  return Number.isFinite(date.getTime())
    ? date.toLocaleString(undefined, {
        ...(includeYear ? { year: 'numeric' as const } : {}),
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
  scope: ReadScope;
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
        <IconTrophy size={18} />{' '}
        {scope.schedule_id === null ? 'Festival Schedule & Results' : 'Series Schedule & Results'}
      </summary>
      {expanded && (
        <>
          {scope.schedule_id !== null && (
            <nav aria-label="Series Month">
              <button
                type="button"
                aria-label="Previous Month"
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
                aria-label="Next Month"
                onClick={() => {
                  setPage(0);
                  setMonth(month + 1);
                }}
              >
                ›
              </button>
            </nav>
          )}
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
  scope: ReadScope;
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
    const readScope: ReadScope =
      schedule_id === null
        ? { club_id, union_id, schedule_id, festivalEvent: current }
        : { club_id, union_id, schedule_id };
    void readSeries(readScope, from, end, page, ctrl.signal).then(
      (data) => {
        if (!ctrl.signal.aborted) setSnapshot(data);
      },
      () => {
        if (!ctrl.signal.aborted) setSnapshot(null);
      }
    );
    return () => ctrl.abort();
  }, [club_id, union_id, schedule_id, timestamp, page, attempt, current]);
  const refresh = (
    <button type="button" onClick={() => retry(attempt + 1)}>
      Refresh Series
    </button>
  );
  if (snapshot === undefined) return <p role="status">Loading Series…</p>;
  if (!snapshot) return <div role="alert">Series Unavailable. {refresh}</div>;
  const { results, events, qualifiers, completed, festival, closed } = snapshot;

  const leader = results?.standings[0];
  const champions =
    festival && closed && leader && results && completed === results.champions.size
      ? results.standings.filter((p) => p.wins === leader.wins && p.podiums === leader.podiums)
      : [];
  return (
    <>
      <div className="mtt-series__body">
        {!events.length ? (
          <p>No Public Events Listed For This Month.</p>
        ) : (
          <>
            {festival && (
              <>
                <MttArtwork
                  variant="card"
                  tournament={{
                    id: festival.id,
                    club_id: festival.clubId,
                    name: festival.title,
                    mtt_artwork: festival.art,
                  }}
                >
                  <strong className="mtt-scene-title">{titleCase(festival.title)}</strong>
                  <span>
                    {festival.events.length} {festival.events.length === 1 ? 'Event' : 'Events'} ·{' '}
                    {completed} Completed
                  </span>
                </MttArtwork>
                <h4>
                  <IconTrophy size={18} /> {titleCase(festival.trophy)}
                </h4>
                {champions.length > 0 && (
                  <p>
                    {champions.length === 1 ? 'Series Champion' : 'Series Champions'} ·{' '}
                    {champions.map((p) => p.label).join(' · ')}
                  </p>
                )}
              </>
            )}
            <h4>Series Rules</h4>
            {festival ? (
              <>
                <p className="mtt-series__rules">{titleCase(festival.rules)}</p>
                <p>
                  Times Are Local. Standings Count Recorded Wins, Then Top-Three Finishes Across The
                  Festival. Equal Records Share A Place.
                </p>
              </>
            ) : (
              <>
                <p>
                  Events Share This Recurring Schedule. Times Are Local. Open Each Event For Its
                  Entry Rules. Satellites Link To The Events They Qualify For.
                </p>
                <p>
                  Standings Count Recorded Wins, Then Top-Three Finishes, For Completed Events This
                  Month. Equal Records Share A Place.
                </p>
              </>
            )}
            <h4>Standings</h4>
            {!results ? (
              <p role="alert">Standings Unavailable.</p>
            ) : (
              <>
                {completed > results.champions.size && (
                  <p>
                    Results Available For {results.champions.size} Of {completed} Completed Events.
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
                            {person.wins} {person.wins === 1 ? 'Win' : 'Wins'} · {person.podiums}{' '}
                            Top Three
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <p>No Recorded Winners Yet.</p>
                )}
              </>
            )}
            {festival && completed > 0 && (
              <>
                <h4>Results Archive</h4>
                {results ? (
                  <ol className="mtt-series__board">
                    {festival.events.map((item, index) => {
                      const winners = results.champions.get(item.id);
                      return winners ? (
                        <li key={item.id} value={index + 1}>
                          <button
                            type="button"
                            disabled={!openEvent || item.id === current}
                            onClick={() => openEvent?.(item.id)}
                          >
                            {titleCase(item.name)} · {winners.join(' · ')}
                          </button>
                        </li>
                      ) : null;
                    })}
                  </ol>
                ) : (
                  <p>Results Unavailable.</p>
                )}
              </>
            )}
            <h4>Events &amp; Qualifiers</h4>
            {!qualifiers ? (
              <p role="alert">Qualifiers Unavailable.</p>
            ) : (
              qualifiers.more && (
                <p>Showing The First 100 Qualifiers. Open An Event’s Satellites Tab For More.</p>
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
                      {festival && <span>{titleCase(festival.title)}</span>}
                      <strong>
                        #{page * PAGE_SIZE + index + 1} · {title}
                      </strong>
                      <span>{eventTime(event, !!festival)}</span>
                      {cost && <span>{cost}</span>}
                      <span>
                        {active ? 'Current Event · ' : ''}
                        {titleCase(event.status.replace(/_/g, ' ').toLowerCase())}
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
                        Qualifier · {mttTitle(q)} · {eventTime(q, !!festival)} ·{' '}
                        {titleCase(q.status.replace(/_/g, ' ').toLowerCase())}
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
