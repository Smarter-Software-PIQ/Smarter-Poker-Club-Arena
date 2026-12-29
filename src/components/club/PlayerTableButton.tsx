import type { LiveSeat } from '../../lib/clubLiveSeats';
import { withStakes } from '../../utils/tableEyebrow';
import { titleCase } from '../../utils/titleCase';

export function PlayerTableButton({ table, onWatch }: { table: LiveSeat; onWatch: () => void }) {
  const name = titleCase(table.name);
  return (
    <button
      type="button"
      className="member-seated member-seated--table"
      data-table-scene={
        table.scene ?? (table.is_tournament || table.tournament_id ? 'mtt' : 'cash')
      }
      aria-label={`Watch At Table, ${name}`}
      title="Watch At Table"
      onClick={(event) => {
        event.stopPropagation();
        onWatch();
      }}
    >
      <span aria-hidden="true">Watch Table</span>
      {withStakes(name, titleCase(table.stakes))}
    </button>
  );
}
