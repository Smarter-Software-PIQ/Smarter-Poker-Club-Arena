import { useEffect, useRef } from 'react';
import type { LiveSeat } from '../../lib/clubLiveSeats';
import { observeSeatedCard } from '../../lib/seatedCardVisibility';
import { useSharedMinuteTick } from '../../hooks/useSharedMinuteTick';
import { bigBlindResult, bigBlindResultText, resultTone } from '../../lib/rosterLiveView';
import { withStakes } from '../../utils/tableEyebrow';
import { titleCase } from '../../utils/titleCase';
import { formatBuyInShort } from '../../utils/buyIn';
import { tournamentTitleFromTableName } from '../../utils/formatGameTitle';

type Tone = 'up' | 'down';
type Stat = readonly [label: string, value: string | undefined, tone?: Tone];

const chips = (value: number): string =>
  value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "+4.79", "-13.40", "0.00": the roster's own Win/Loss wording. */
function sessionResult(table: LiveSeat): Stat {
  if (table.stack === undefined || table.buyIn === undefined) return ['Session W/L', undefined];
  const net = Math.round((table.stack - table.buyIn) * 100) / 100;
  if (net === 0) return ['Session W/L', chips(0)];
  return ['Session W/L', (net > 0 ? '+' : '-') + chips(Math.abs(net)), net > 0 ? 'up' : 'down'];
}

/** "42m", "3h 05m": how long the open cash session has run. */
function timeSeated(seatedAt: number | undefined, now: number): string | undefined {
  if (seatedAt === undefined) return undefined;
  const minutes = Math.max(0, Math.floor((now - seatedAt) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60).toLocaleString('en-US')}h ${String(minutes % 60).padStart(2, '0')}m`;
}

export function PlayerTableButton({
  table,
  onWatch,
  watchKey = true,
}: {
  table: LiveSeat;
  onWatch: () => void;
  /** The card's lit Watch Table key; a second strip on one card leaves it out. */
  watchKey?: boolean;
}) {
  const tournament = Boolean(table.tournament_id || table.is_tournament);
  const name = titleCase(tournament ? tournamentTitleFromTableName(table.name) : table.name);
  const now = useSharedMinuteTick(!tournament && table.seatedAt !== undefined);
  const count = (value: number | undefined) => value?.toLocaleString('en-US');
  /* On screen, this strip asks for a fresher read (seatedCardVisibility.ts). */
  const strip = useRef<HTMLButtonElement>(null);
  useEffect(() => observeSeatedCard(strip.current), []);
  /* A cash seat prints its own four figures in the same strip a tournament
     seat prints its field in (Dan, 2026-12-31). */
  const stats: readonly Stat[] = tournament
    ? [
        ['Stack', count(table.stack)],
        ['Avg Stack', count(table.average)],
        ['Players Left', count(table.left)],
        table.scene === 'satellite'
          ? ['Seats Awarded', count(table.seatsAwarded)]
          : ['Players Paid', count(table.paid)],
      ]
    : [
        ['Stack', table.stack === undefined ? undefined : chips(table.stack)],
        ['In For', table.buyIn === undefined ? undefined : chips(table.buyIn)],
        sessionResult(table),
        ['Time Seated', timeSeated(table.seatedAt, now)],
      ];
  /* A cash seat's second, compact row: hands dealt this session and the
     result in big blinds, in the same win and loss inks. */
  const blinds = tournament ? undefined : bigBlindResult(table);
  const extras: readonly Stat[] = tournament
    ? []
    : [
        ['Hands', count(table.handsPlayed)],
        [
          'BB Result',
          blinds === undefined ? undefined : bigBlindResultText(blinds),
          resultTone(blinds),
        ],
      ];
  const sittingOut = !tournament && table.sittingOut === true;
  /* A tournament prints its title, buy-in and level, a line each; never the
     game code, the table number or the blinds (Dan, 2027-01-01). */
  const terms: readonly string[] = tournament
    ? [
        ...(table.entry === undefined ? [] : [`Buy-In: ${formatBuyInShort(table.entry, 0)}`]),
        ...(table.level === undefined ? [] : [`Level ${count(table.level)}`]),
      ]
    : [];
  return (
    <button
      ref={strip}
      type="button"
      className="member-seated member-seated--table"
      data-table-scene={table.scene ?? (tournament ? 'mtt' : 'cash')}
      aria-label={`Watch At Table, ${name}`}
      aria-description={[...(sittingOut ? ['Sitting Out'] : []), ...terms, ...stats, ...extras]
        .map((stat) =>
          typeof stat === 'string' ? stat : stat[0] + ' ' + (stat[1] ?? 'unavailable')
        )
        .join(', ')}
      title="Watch At Table"
      onClick={(event) => {
        event.stopPropagation();
        onWatch();
      }}
    >
      {watchKey && (
        <span className="player-watch" aria-hidden="true">
          Watch Table
        </span>
      )}
      <strong className="player-game">
        {tournament ? name : withStakes(name, titleCase(table.stakes))}
        {terms.map((line) => (
          <span key={line} className="player-term">
            {line}
          </span>
        ))}
        {sittingOut && <i className="player-tag">Sitting Out</i>}
      </strong>
      <b className="player-field">
        {stats.map(([label, value, tone]) => (
          <b key={label} data-tone={tone}>
            <small>{label}</small>
            {value ?? '-'}
          </b>
        ))}
      </b>
      {extras.length > 0 && (
        <span className="player-extra">
          {extras.map(([label, value, tone]) => (
            <span key={label} data-tone={tone}>
              <small>{label}</small>
              {value ?? '-'}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}
