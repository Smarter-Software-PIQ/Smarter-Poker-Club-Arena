import { useState } from 'react';
import { useTournamentScheduleList } from '../../hooks/useTournamentScheduleList';
import {
  isFixedBoardSchedule,
  tournamentScheduleService,
  type PostedScheduleEvent,
  type ScheduleRecurrence,
  type TournamentScheduleRow,
} from '../../services/TournamentScheduleService';
import { inspectSchedule } from '../../utils/mttScheduleReview';
import { deviceTimeZone, scheduleOnClock, scheduleZoneLabel } from '../../utils/scheduleTimeZone';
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
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [zone] = useState(deviceTimeZone);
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

  const rename = async (row: TournamentScheduleRow, name: string) => {
    if (busyId) return;
    setBusyId(row.id);
    try {
      const saved = await tournamentScheduleService.rename(row.id, name);
      updateRow(row.id, { name: saved, config: { ...row.config, name: saved } });
      setRenamingId(null);
      onChanged?.(`${row.id}:${saved}`);
      toast.success('Tournament Renamed');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could Not Rename The Tournament.');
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
            ) : renamingId === row.id ? (
              <RenameForm
                row={row}
                busy={busyId !== null}
                onSave={(name) => void rename(row, name)}
                onCancel={() => setRenamingId(null)}
              />
            ) : (
              <>
                <KeepOnMyClock
                  row={row}
                  zone={zone}
                  busy={busyId !== null}
                  onKeep={(next) => void save(row, next)}
                />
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
                    aria-label={`Rename ${row.name}`}
                    disabled={busyId !== null}
                    onClick={() => setRenamingId(row.id)}
                  >
                    Rename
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
              </>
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

/**
 * A schedule saved in UTC moves an hour on every clock at each daylight-saving
 * change. One tap keeps it at the times its players see now; it is never moved
 * without the tap.
 */
function KeepOnMyClock({
  row,
  zone,
  busy,
  onKeep,
}: {
  row: TournamentScheduleRow;
  zone: string | null;
  busy: boolean;
  onKeep: (next: ScheduleRecurrence) => void;
}) {
  const next = scheduleOnClock(row, zone);
  if (!next) return null;
  if (next === 'split')
    return (
      <p className="recurring__note">
        This Runs On UTC. On Your Clock Its Days Shift, So It Cannot Be Moved In One Tap. Use Edit
        Days And Times.
      </p>
    );
  return (
    <>
      <p className="recurring__note">
        This Runs On UTC, So Its Local Time Moves When The Clocks Change. Keep It{' '}
        {describeSchedule(next.days_of_week, next.start_times_utc, null, next.time_zone)}? Events
        Already On The Board Keep Their Start Time.
      </p>
      <div className="arena-switch arena-ops-keys">
        <button
          type="button"
          aria-label={`Keep ${row.name} On My Clock`}
          disabled={busy}
          onClick={() => onKeep({ ...next, interval_minutes: null })}
        >
          Keep On My Clock
        </button>
      </div>
    </>
  );
}

function RenameForm({
  row,
  busy,
  onSave,
  onCancel,
}: {
  row: TournamentScheduleRow;
  busy: boolean;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(row.name);
  const [checking, setChecking] = useState(false);
  /** The warning shown for exactly this name; saving it again is the answer. */
  const [warned, setWarned] = useState<{ name: string; text: string } | null>(null);
  const wanted = name.trim().replace(/\s+/g, ' ');

  const submit = async () => {
    if (busy || checking) return;
    if (!wanted) return void toast.error('Give The Tournament A Name.');
    if (wanted === row.name) return onCancel();
    if (warned?.name === wanted) return onSave(wanted);
    setChecking(true);
    // The Create Tournament form's own duplicate check, for this schedule.
    const found = await inspectSchedule(row.club_id, row.union_id ?? undefined, {
      name: wanted,
      start: '',
      schedule: {
        id: row.id,
        days_of_week: row.days_of_week,
        start_times_utc: row.start_times_utc,
        interval_minutes: row.interval_minutes,
        time_zone: row.time_zone,
        cadence: row.config?.recurrenceCadence as string | undefined,
        month_day: row.config?.recurrenceDayOfMonth as string | number | undefined,
      },
    });
    setChecking(false);
    // Only what the name decides: its times are not changing here.
    const text = (found.match(/[^.]+\./g) ?? [])
      .map((line) => line.trim())
      .filter((line) => /This Name|Schedule Check/.test(line))
      .join(' ');
    if (text) setWarned({ name: wanted, text });
    else onSave(wanted);
  };

  const warning = warned?.name === wanted ? warned.text : '';
  return (
    <form
      className="recurring__edit"
      aria-label={`Rename ${row.name}`}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input
        className="arena-ops-well"
        aria-label="Tournament Name"
        value={name}
        maxLength={44}
        onChange={(e) => setName(e.target.value)}
      />
      <p className="recurring__note">
        New Events Use This Name. Events Already On The Board Keep The Name Players Registered
        Under.
      </p>
      {warning && <p role="alert">{warning}</p>}
      <div className="arena-switch arena-ops-keys arena-ops-primary">
        <button type="submit" disabled={busy || checking}>
          {busy || checking ? 'Working...' : warning ? 'Rename Anyway' : 'Save'}
        </button>
        <button type="button" disabled={busy || checking} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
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
