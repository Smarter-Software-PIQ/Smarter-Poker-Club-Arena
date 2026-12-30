import type { LiveSeat } from '../../lib/clubLiveSeats';
import { withStakes } from '../../utils/tableEyebrow';
import { titleCase } from '../../utils/titleCase';

export function PlayerTableButton({ table, onWatch }: { table: LiveSeat; onWatch: () => void }) {
  const name = titleCase(table.name);
  const tournament = Boolean(table.tournament_id || table.is_tournament);
  const stats = tournament
    ? ([
        ['Stack', table.stack],
        ['Avg Stack', table.average],
        ['Players Left', table.left],
        table.scene === 'satellite'
          ? (['Seats Awarded', table.seatsAwarded] as const)
          : (['Players Paid', table.paid] as const),
      ] as const)
    : null;
  return (
    <button
      type="button"
      className="member-seated member-seated--table"
      data-table-scene={table.scene ?? (tournament ? 'mtt' : 'cash')}
      aria-label={`Watch At Table, ${name}`}
      aria-description={stats
        ?.map(([key, value]) => key + ' ' + (value ?? 'unavailable'))
        .join(', ')}
      title="Watch At Table"
      onClick={(event) => {
        event.stopPropagation();
        onWatch();
      }}
    >
      <span className="player-watch" aria-hidden="true">
        Watch Table
      </span>
      <strong className="player-game">{withStakes(name, titleCase(table.stakes))}</strong>
      {stats && (
        <b className="player-field">
          {stats.map(([label, value]) => (
            <b key={label}>
              <small>{label}</small>
              {value?.toLocaleString('en-US') ?? '-'}
            </b>
          ))}
        </b>
      )}
    </button>
  );
}
