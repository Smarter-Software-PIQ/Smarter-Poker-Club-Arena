import { useState } from 'react';
import { useTournamentScheduleList } from '../../hooks/useTournamentScheduleList';
import {
  isFixedBoardSchedule,
  tournamentScheduleService,
  type PostedScheduleEvent,
  type ScheduleRecurrence,
  type TournamentScheduleRow,
} from '../../services/TournamentScheduleService';
import { deviceTimeZone, scheduleZoneLabel } from '../../utils/scheduleTimeZone';
import { eventsLeftBehind } from '../../utils/scheduleLeftovers';
import { ConfirmModal } from '../common/ConfirmModal';
import { useToast } from '../common/Toast';
import { ScheduleArtwork } from './MttArtworkEditor';
import WeeklyScheduleEditor, {
  describeSchedule,
  validateWeeklySchedule,
  type WeeklyScheduleValue,
} from './WeeklyScheduleEditor';
import './RecurringSchedules.css';

const events = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'Event' : 'Events'}`;

/**
 * The recurring tournaments of a standalone club or a union: one list, one set
 * of controls (owner, 2026-12-31: a standalone club is a 1:1 clone). Mount it
 * for the managers; the server refuses everyone else.
 */
export function RecurringSchedules({
  kind,
  ownerId,
  onChanged,
  onRemoved,
}: {
  kind: 'club' | 'union';
  ownerId: string;
  /** Called after a schedule is switched or edited, with a key that changed. */
  onChanged?: (key: string) => void;
  /** Called with the posted events that were taken off the board. */
  onRemoved?: (tournamentIds: string[]) => void;
}) {
  const toast = useToast();
  const { schedules, loading, error, updateRow } = useTournamentScheduleList(ownerId, true, kind);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [offer, setOffer] = useState<{ name: string; events: PostedScheduleEvent[] } | null>(null);
  const [removing, setRemoving] = useState(false);

  /** Offers to clear the empty events this change left on the board. */
  const offerRemoval = async (
    row: TournamentScheduleRow,
    left: (event: PostedScheduleEvent) => boolean
  ) => {
    try {
      const empty = (await tournamentScheduleService.listEmptyEvents(row.id)).filter(left);
      if (empty.length > 0) setOffer({ name: row.name, events: empty });
    } catch {
      toast.error('Could Not Check The Events Already On The Board. Look At Them Below.');
    }
  };

  const toggle = async (row: TournamentScheduleRow) => {
    if (busyId) return;
    const active = !row.active;
    setBusyId(row.id);
    try {
      await tournamentScheduleService.setActive(row.id, active);
      updateRow(row.id, { active });
      onChanged?.(`${row.id}:${active}`);
      toast.success(active ? 'Schedule Is On' : 'Schedule Is Off');
      if (!active) await offerRemoval(row, () => true);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could Not Update The Schedule.');
    } finally {
      setBusyId(null);
    }
  };

  const save = async (row: TournamentScheduleRow, next: ScheduleRecurrence) => {
    if (busyId) return;
    setBusyId(row.id);
    try {
      await tournamentScheduleService.setRecurrence(row, next);
      updateRow(row.id, next);
      setEditingId(null);
      onChanged?.(`${row.id}:${JSON.stringify(next)}`);
      toast.success('Schedule Saved');
      await offerRemoval(row, eventsLeftBehind(row, next));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could Not Update The Schedule.');
    } finally {
      setBusyId(null);
    }
  };

  const removeEmpty = async () => {
    if (!offer || removing) return;
    setRemoving(true);
    const { removed, entered, failed } = await tournamentScheduleService.removeEmptyEvents(
      offer.events.map((event) => event.id)
    );
    setRemoving(false);
    setOffer(null);
    if (removed.length > 0) {
      onRemoved?.(removed);
      toast.success(`${events(removed.length)} Removed From The Board`);
    }
    if (entered > 0) toast.success(`${events(entered)} Stayed Because A Player Entered`);
    if (failed > 0) toast.error(`${events(failed)} Could Not Be Removed. Cancel From The Board.`);
  };

  if (loading) return <p role="status">Loading Recurring Tournaments...</p>;
  if (error) return <p role="alert">{error}</p>;
  if (schedules.length === 0) return null;
  return (
    <section className="recurring" aria-label="Recurring Tournaments">
      <h3 className="arena-section-title">Recurring Tournaments</h3>
      <p className="recurring__note">
        Turning One Off Stops New Events. You Can Then Remove The Events Nobody Has Entered.
      </p>
      <div className="recurring__rows">
        {schedules.map((row) => (
          <div key={row.id} className="arena-ledger-row recurring__row">
            <div className="recurring__head">
              <strong>{row.name}</strong>
              <span className={row.active ? 'recurring__on' : 'recurring__off'}>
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
            {/* The engine rewrites the hard-coded daily board and the database
                refuses an owner edit of it, so it offers no button. */}
            {isFixedBoardSchedule(row) ? (
              <span className="recurring__note">Fixed Daily Board</span>
            ) : editingId === row.id ? (
              <RecurrenceForm
                row={row}
                busy={busyId !== null}
                onSave={(next) => void save(row, next)}
                onCancel={() => setEditingId(null)}
              />
            ) : (
              <div className="arena-switch arena-ops-keys">
                <button
                  type="button"
                  aria-label={`Edit ${row.name}`}
                  disabled={busyId !== null}
                  onClick={() => setEditingId(row.id)}
                >
                  Edit Days And Times
                </button>
                <button
                  type="button"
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
      <ConfirmModal
        isOpen={offer !== null}
        title="Remove Empty Events"
        message={
          offer
            ? `${offer.name} Still Has ${events(offer.events.length)} On The Board That Nobody Has Entered. Remove Them? Any Event A Player Enters First Stays. A Removed Event Does Not Come Back.`
            : ''
        }
        confirmText="Remove"
        cancelText="Keep Them"
        variant="danger"
        loading={removing}
        onConfirm={() => void removeEmpty()}
        onCancel={() => setOffer(null)}
      />
    </section>
  );
}

function RecurrenceForm({
  row,
  busy,
  onSave,
  onCancel,
}: {
  row: TournamentScheduleRow;
  busy: boolean;
  onSave: (next: ScheduleRecurrence) => void;
  onCancel: () => void;
}) {
  const toast = useToast();
  const [value, setValue] = useState<WeeklyScheduleValue>({
    daysOfWeek: row.days_of_week,
    startTimesUtc: row.start_times_utc.length > 0 ? row.start_times_utc : ['18:00'],
    mode: row.interval_minutes ? 'interval' : 'times',
    intervalMinutes: row.interval_minutes ?? 60,
  });
  const [zone, setZone] = useState(row.time_zone);
  const [zones] = useState(() => [...new Set([row.time_zone, deviceTimeZone(), null])]);
  // The engine reads a daily or monthly rule only from timed schedules, and a
  // monthly one picks its own day.
  const cadence = String(row.config?.recurrenceCadence ?? 'weekly').toLowerCase();

  const submit = () => {
    const refusal = validateWeeklySchedule(value);
    if (refusal) return toast.error(refusal);
    const interval = value.mode === 'interval';
    onSave({
      days_of_week: [...value.daysOfWeek].sort((a, b) => a - b),
      start_times_utc: interval ? [] : [...new Set(value.startTimesUtc.filter((t) => t.trim()))],
      interval_minutes: interval ? value.intervalMinutes : null,
      time_zone: zone,
    });
  };

  return (
    <div className="recurring__edit" role="group" aria-label={`Edit ${row.name}`}>
      <WeeklyScheduleEditor
        value={value}
        onChange={setValue}
        hideDays={cadence === 'monthly'}
        hideInterval={cadence !== 'weekly'}
        timeZone={zone}
      />
      <select
        className="arena-ops-well"
        aria-label="Time Zone"
        value={zone ?? ''}
        onChange={(e) => setZone(e.target.value || null)}
      >
        {zones.map((option) => (
          <option key={option ?? 'UTC'} value={option ?? ''}>
            {scheduleZoneLabel(option)}
          </option>
        ))}
      </select>
      <p className="recurring__note">
        New Events Use These Days And Times. An Event Already On The Board Can Keep Its Old Time.
      </p>
      <div className="arena-switch arena-ops-keys arena-ops-primary">
        <button type="button" disabled={busy} onClick={submit}>
          {busy ? 'Working...' : 'Save'}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
