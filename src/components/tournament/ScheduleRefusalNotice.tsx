import { useEffect, useState } from 'react';
import {
  tournamentScheduleService,
  type ScheduleRefusal,
} from '../../services/TournamentScheduleService';
import { scheduleRefusalText } from '../../lib/scheduleRefusalText';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import { reportError } from '../../utils/errorReporter';
import './ScheduleRefusalNotice.css';

type Props = ({ clubId: string } | { unionId: string }) & {
  /** Any change asks again, so a schedule switched off leaves at once. */
  refreshKey?: string | null;
};

function startText(start: string | null): string {
  if (!start) return 'The Next Event';
  return new Date(start).toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * Tells the people who run a club's (or union's) recurring schedules which
 * event is not on the board, and why. Nothing is drawn when every schedule is
 * fine. Mount it only for managers; the server refuses everyone else anyway.
 */
export function ScheduleRefusalNotice({ refreshKey, ...scope }: Props) {
  const clubId = 'clubId' in scope ? scope.clubId : null;
  const unionId = 'unionId' in scope ? scope.unionId : null;
  const owner = unionId ?? clubId;
  const [answer, setAnswer] = useState<{ owner: string | null; rows: ScheduleRefusal[] } | null>(
    null
  );

  useEffect(() => {
    let controller: AbortController | null = null;
    const load = async () => {
      controller?.abort();
      const current = (controller = new AbortController());
      try {
        const rows = await tournamentScheduleService.listRefusals(
          unionId ? { unionId } : { clubId: await resolveClubUUID(clubId!) },
          current.signal
        );
        if (!current.signal.aborted) setAnswer({ owner, rows });
      } catch (error) {
        // A failed read is unknown: what was last read stays on the screen.
        if (!current.signal.aborted) reportError(error, 'ScheduleRefusalNotice.load');
      }
    };
    const whenSeen = () => {
      if (document.visibilityState === 'visible') void load();
    };
    void load();
    document.addEventListener('visibilitychange', whenSeen);
    return () => {
      controller?.abort();
      document.removeEventListener('visibilitychange', whenSeen);
    };
  }, [clubId, unionId, owner, refreshKey]);

  const rows = answer?.owner === owner ? answer.rows : [];
  if (rows.length === 0) return null;
  return (
    <section className="schedule-refusals" aria-label="Events Not On The Board">
      <h3>Events Not On The Board</h3>
      <ul>
        {rows.map((row) => (
          <li key={row.schedule_id}>
            <strong>{row.schedule_name}</strong>
            <span>{startText(row.occurrence_start)}</span>
            <p>{scheduleRefusalText(row.reason)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
