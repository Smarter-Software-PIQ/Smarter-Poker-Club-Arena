/**
 * THE TOURNAMENT BAR'S POP-UP: ONE LADDER, TWO TABS (Dan, 2027-01-01).
 *
 * "WHEN CLICKED, SNAP OPENS A EXPANDABLE / COLLAPSABLE PAYOUTS DISPLAY (LIKE WE
 * DO IN THE TOURNAMENT LOBBY)" and "ALL THE PLAYER RANKINGS (WITH THE PLAYER AT
 * THE TOP)". He chose Option 3: Your Rank and Prize Pool on the bar open the
 * same sheet on its Ranking or Payouts tab, the player's own plate is pinned at
 * the top, and the money line is drawn across the rankings. Payouts is the place
 * and what it pays; a player appears on a place only after finishing there.
 *
 * It is a region, not a dialog: the hand keeps playing behind it. TournamentHUD
 * closes it when the decision reaches the player.
 *
 * The roster is read only while the sheet is open (useTournamentEntries, the
 * lobby's own reader). The last roster stays on screen while it closes and while
 * the next one is being read, so a second look never starts from an empty list.
 */
import { memo, useEffect, useMemo, useRef, useState, type TouchEvent } from 'react';
import { useTournamentEntries } from '../../hooks/useTournamentEntries';
import { getAvatarWithFallback, handleAvatarImageError } from '../../utils/avatarGenerator';
import { formatBigBlinds } from '../../utils/format';
import { playerDisplayName } from '../../utils/playerDisplayName';
import { formatTournamentPrize } from '../../lib/tournamentFormatting';
import { ordinal } from './details/types';
import type { TournamentEntry } from './details/types';
import { finisherOfPlace, rankEntries } from './tournamentLadder';
import type { LadderPlace } from './placeLadder';
import './TournamentLadderSheet.css';

export type LadderTab = 'ranking' | 'payouts';

export interface LadderFact {
  label: string;
  value: string;
}

export interface TournamentLadderSheetProps {
  tournamentId: string;
  userId: string | undefined;
  open: boolean;
  tab: LadderTab;
  onTab: (tab: LadderTab) => void;
  onClose: () => void;
  facts: readonly LadderFact[];
  /** Late registration, add-on, antes, bounties, the next break. */
  notice: string | null;
  places: readonly LadderPlace[];
  /** A satellite pays seats, not places. */
  seats: { count: number; note: string } | null;
  finalized: boolean;
  unitCents: number;
  bigBlind: number;
}

const stopTouch = (event: TouchEvent) => event.stopPropagation();

const Chevron = ({ up = false }: { up?: boolean }) => (
  <svg
    aria-hidden="true"
    className="tournament-ladder__chevron"
    viewBox="0 0 16 12"
    data-up={up ? 'true' : undefined}
  >
    <path
      d="M2 3l6 6 6-6"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const Face = ({ entry }: { entry: TournamentEntry }) => (
  <span className="tournament-ladder__face">
    <img
      src={getAvatarWithFallback(entry.avatar_url, entry.user_id, entry.username || '?', 48)}
      alt=""
      loading="lazy"
      decoding="async"
      onError={handleAvatarImageError}
    />
  </span>
);

interface RowProps {
  place: string;
  entry: TournamentEntry;
  name: string;
  main: string;
  sub: string | null;
  short: boolean;
  pays: string;
  hero: boolean;
  out: boolean;
}

const Row = memo(
  function Row({ place, entry, name, main, sub, short, pays, hero, out }: RowProps) {
    return (
      <li
        className="tournament-ladder__entry"
        data-hero={hero ? 'true' : undefined}
        data-out={out ? 'true' : undefined}
      >
        <span className="tournament-ladder__place">{place}</span>
        <Face entry={entry} />
        <span className="tournament-ladder__name">{name}</span>
        <span className="tournament-ladder__figure">
          {main}
          {sub && <small data-short={short ? 'true' : undefined}>{sub}</small>}
        </span>
        <span className="tournament-ladder__pays">{pays}</span>
      </li>
    );
  },
  (a, b) =>
    a.place === b.place &&
    a.name === b.name &&
    a.main === b.main &&
    a.sub === b.sub &&
    a.short === b.short &&
    a.pays === b.pays &&
    a.hero === b.hero &&
    a.out === b.out &&
    a.entry.user_id === b.entry.user_id &&
    a.entry.avatar_url === b.entry.avatar_url
);

export function TournamentLadderSheet({
  tournamentId,
  userId,
  open,
  tab,
  onTab,
  onClose,
  facts,
  notice,
  places,
  seats,
  finalized,
  unitCents,
  bigBlind,
}: TournamentLadderSheetProps) {
  const { entries, loadFailed, refresh } = useTournamentEntries(tournamentId, open);
  const [kept, setKept] = useState<{ id: string; entries: TournamentEntry[] } | null>(null);
  useEffect(() => {
    if (entries.length > 0) setKept({ id: tournamentId, entries });
  }, [entries, tournamentId]);
  const roster = kept?.id === tournamentId ? kept.entries : entries;

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const ranked = useMemo(() => rankEntries(roster), [roster]);
  const hero = userId ? ranked.find((r) => r.entry.user_id === userId) : undefined;
  const live = ranked.filter((r) => !r.out).length;
  const lead = ranked[0] && !ranked[0].out ? Number(ranked[0].entry.chips ?? 0) : 0;
  const prizeAt = (place: number) => places.find((p) => p.place === place)?.prize ?? 0;
  // A whole prize is printed whole; cents show only where there are cents.
  const money = (amount: number) =>
    amount > 0 ? formatTournamentPrize(amount, unitCents).replace(/\.00$/, '') : '-';
  const stack = (entry: TournamentEntry) => Number(entry.chips ?? 0).toLocaleString('en-US');
  const inBlinds = (entry: TournamentEntry) =>
    bigBlind > 0 ? formatBigBlinds(Number(entry.chips ?? 0), bigBlind) : null;
  const paid = places.length;

  const heroLine = !hero
    ? null
    : hero.out
      ? 'Out'
      : Number(hero.entry.chips ?? 0) >= lead
        ? 'Chip Leader'
        : `${(lead - Number(hero.entry.chips ?? 0)).toLocaleString('en-US')} Off The Lead`;

  const waiting = loadFailed && roster.length === 0;

  return (
    <section
      className="tournament-ladder"
      data-open={open ? 'true' : 'false'}
      aria-label="Tournament Standings"
      aria-hidden={!open || undefined}
      /* A drag inside the list is a scroll, never a switch to another table. */
      onTouchStart={stopTouch}
      onTouchMove={stopTouch}
      onTouchEnd={stopTouch}
    >
      <span className="tournament-ladder__art" aria-hidden="true" />
      <div className="tournament-ladder__body">
        <div className="tournament-ladder__head">
          {(['ranking', 'payouts'] as const).map((id) => (
            <button
              key={id}
              type="button"
              className="tournament-ladder__tab"
              aria-pressed={tab === id}
              onClick={() => onTab(id)}
            >
              {id === 'ranking' ? 'Ranking' : 'Payouts'}
            </button>
          ))}
          <button
            type="button"
            className="tournament-ladder__collapse"
            aria-label="Close Standings"
            onClick={onClose}
          >
            <Chevron />
          </button>
        </div>

        <dl className="tournament-ladder__facts">
          {facts.map((fact) => (
            <div key={fact.label}>
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
        {notice && <p className="tournament-ladder__notice">{notice}</p>}

        {hero && (
          <div className="tournament-ladder__you">
            <span className="tournament-ladder__place">
              {hero.rank === null ? '-' : ordinal(hero.rank)}
            </span>
            <Face entry={hero.entry} />
            <span className="tournament-ladder__name">
              {playerDisplayName(hero.entry)}
              <small>{heroLine}</small>
            </span>
            <span className="tournament-ladder__figure">
              {hero.out ? money(Number(hero.entry.prize ?? 0)) : stack(hero.entry)}
              {!hero.out && <small>{inBlinds(hero.entry)}</small>}
            </span>
          </div>
        )}

        {tab === 'ranking' ? (
          <>
            <div className="tournament-ladder__columns">
              <span>Player</span>
              <span>Chips</span>
              <span>Pays</span>
            </div>
            <ol className="tournament-ladder__list">
              {ranked.flatMap((r, index) => {
                const rows = r.entry.unlisted
                  ? []
                  : [
                      <Row
                        key={r.entry.id}
                        place={r.rank === null ? '-' : ordinal(r.rank)}
                        entry={r.entry}
                        name={playerDisplayName(r.entry)}
                        main={r.out ? 'Out' : stack(r.entry)}
                        sub={r.out ? null : inBlinds(r.entry)}
                        short={!r.out && bigBlind > 0 && Number(r.entry.chips ?? 0) < bigBlind * 10}
                        pays={money(
                          r.out ? Number(r.entry.prize ?? 0) : seats ? 0 : prizeAt(index + 1)
                        )}
                        hero={r.entry.user_id === userId}
                        out={r.out}
                      />,
                    ];
                const line = seats ? seats.count : paid;
                if (line > 0 && index + 1 === line && live > line) {
                  rows.push(
                    <li key="money-line" className="tournament-ladder__money-line">
                      {seats ? 'Seat Line' : 'Money Line'}: {(live - line).toLocaleString('en-US')}{' '}
                      More To Bust
                    </li>
                  );
                }
                return rows;
              })}
            </ol>
          </>
        ) : (
          <>
            <div className="tournament-ladder__columns">
              <span>Place</span>
              <span>Pays</span>
            </div>
            <ol className="tournament-ladder__list">
              {(seats
                ? Array.from({ length: seats.count }, (_, i) => ({ place: i + 1, prize: 0 }))
                : places
              ).map((p) => {
                const finisher = finisherOfPlace(ranked, p.place);
                const shown = finisher && !finisher.unlisted ? finisher : null;
                return (
                  <li
                    key={p.place}
                    className="tournament-ladder__entry"
                    data-hero={shown && shown.user_id === userId ? 'true' : undefined}
                  >
                    <span className="tournament-ladder__place">{ordinal(p.place)}</span>
                    {shown && <Face entry={shown} />}
                    <span className="tournament-ladder__name">
                      {shown && playerDisplayName(shown)}
                    </span>
                    <span className="tournament-ladder__pays">
                      {seats ? 'Seat' : money(p.prize)}
                    </span>
                  </li>
                );
              })}
            </ol>
            {seats ? (
              <p className="tournament-ladder__message">{seats.note}</p>
            ) : places.length === 0 ? (
              <p className="tournament-ladder__message">Payouts Post When Registration Closes</p>
            ) : (
              !finalized && (
                <p className="tournament-ladder__message">
                  Current Prize Pool. Payouts Lock When Registration Closes
                </p>
              )
            )}
          </>
        )}
        {waiting && (
          <p className="tournament-ladder__message" role="status">
            Standings Did Not Load{' '}
            <button type="button" className="tournament-ladder__retry" onClick={refresh}>
              Try Again
            </button>
          </p>
        )}
      </div>
    </section>
  );
}
