import { useState } from 'react';
import { useTournamentScheduleList } from '../../hooks/useTournamentScheduleList';
import {
  isFixedBoardSchedule,
  tournamentScheduleService,
  type TournamentScheduleRow,
} from '../../services/TournamentScheduleService';
import { useToast } from '../common/Toast';
import { ScheduleArtwork } from './MttArtworkEditor';
import { describeSchedule } from './WeeklyScheduleEditor';
import './ClubRecurringSchedules.css';

/**
 * A standalone club's recurring tournaments, with the same controls a union has
 * on its own page (owner, 2026-12-31: a standalone club is a 1:1 clone). Until
 * then an owner could create a daily event and never stop it: cancelling one
 * only brought the next one. Mount it for the club's managers; the server
 * refuses everyone else.
 */
export function ClubRecurringSchedules({
  clubId,
  onChanged,
}: {
  clubId: string;
  /** Called after a schedule is switched, with the id that changed. */
  onChanged?: (key: string) => void;
}) {
  const toast = useToast();
  const { schedules, loading, error, updateActive } = useTournamentScheduleList(
    clubId,
    true,
    'club'
  );
  const [busyId, setBusyId] = useState<string | null>(null);

  const toggle = async (row: TournamentScheduleRow) => {
    if (busyId) return;
    const next = !row.active;
    setBusyId(row.id);
    try {
      await tournamentScheduleService.setActive(row.id, next);
      updateActive(row.id, next);
      onChanged?.(`${row.id}:${next}`);
      toast.success(next ? 'Schedule Is On' : 'Schedule Is Off');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could Not Update The Schedule.');
    } finally {
      setBusyId(null);
    }
  };

  if (loading) return <p role="status">Loading Recurring Tournaments...</p>;
  if (error) return <p role="alert">{error}</p>;
  if (schedules.length === 0) return null;
  return (
    <section className="tourn-schedules" aria-label="Recurring Tournaments">
      <h3 className="arena-section-title">Recurring Tournaments</h3>
      <p className="tourn-copy">
        Turning One Off Stops New Events. Events Already On The Board Stay Until You Cancel Them.
      </p>
      <div className="tourn-rows">
        {schedules.map((row) => (
          <div key={row.id} className="arena-ledger-row tourn-schedule">
            <div className="tourn-schedule__head">
              <strong>{row.name}</strong>
              <span className={row.active ? 'tourn-word--green' : 'tourn-word--danger'}>
                {row.active ? 'On' : 'Off'}
              </span>
            </div>
            <span className="sc-label">
              {describeSchedule(
                row.days_of_week,
                row.start_times_utc,
                row.interval_minutes,
                row.time_zone
              )}
            </span>
            <ScheduleArtwork row={row} />
            {!isFixedBoardSchedule(row) && (
              <div className="arena-switch arena-ops-keys tourn-words">
                <button
                  type="button"
                  className="tourn-word"
                  aria-label={`${row.active ? 'Turn Off' : 'Turn On'} ${row.name}`}
                  disabled={busyId !== null}
                  onClick={() => void toggle(row)}
                >
                  {busyId === row.id ? 'Working...' : row.active ? 'Turn Off' : 'Turn On'}
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
