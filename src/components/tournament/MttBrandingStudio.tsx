import { MttFestivalStudio } from './MttFestivalStudio';
import { Link } from 'react-router-dom';
import { MttOperatorAccess } from './MttOperatorAccess';
import { MttScheduleCopy } from './MttScheduleCopy';
import { MttBrandingPolicy } from './MttBrandingPolicy';
import type { BrandingPolicy } from '../../services/mttBrandingPolicy';
import { useUserStore } from '../../stores/useUserStore';
import { useMemo, useRef, useState } from 'react';
import {
  applyBranding,
  brandingTargets,
  loadBranding,
  saveDesign,
  type BrandingItem,
  type BrandingSnapshot,
  type BrandingScope,
} from '../../services/mttBranding';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import { artworkDraft, type MttArtworkDraft } from '../../lib/mttArtworkDraft';
import { MttArtwork } from './MttArtwork';
import { key, studioEvent } from './mttStudioInspection';
import { useStudioInspection } from './useStudioInspection';
import { MttArtworkEditor } from './MttArtworkEditor';
import { MttExport, ScheduleExport } from './MttExport';
import './MttBrandingStudio.css';

const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
type StudioProps = {
  clubId: string;
  unionId?: string | null;
  onSaved?: (items: BrandingItem[]) => void;
};

export function MttBrandingStudio(props: StudioProps) {
  const viewer = useUserStore((state) => state.user?.id);
  const identity = JSON.stringify([props.clubId, props.unionId, viewer]);
  return (
    <>
      <MttOperatorAccess key={'access' + identity} clubId={props.clubId} unionId={props.unionId} />
      <ScopedStudio key={identity} {...props} />
    </>
  );
}

function ScopedStudio({ clubId, unionId, onSaved }: StudioProps) {
  const [snapshot, setSnapshot] = useState<BrandingSnapshot | null>(null);
  const [policy, setPolicy] = useState<BrandingPolicy | null>(null);
  const [scope, setScope] = useState<BrandingScope | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [day, setDay] = useState('');
  const [name, setName] = useState('');
  const [draft, setDraft] = useState<MttArtworkDraft>({});
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false),
    [uploading, setUploading] = useState(false);
  const lock = useRef(false);
  const items = snapshot?.items ?? [];
  const board = useRef<HTMLDivElement>(null);
  const [revision, setRevision] = useState(0);
  const [prioritize, setPrioritize] = useState(false);
  const targets = useMemo(
    () => snapshot?.items.filter((item) => item.kind === 'event' || item.kind === 'schedule') ?? [],
    [snapshot]
  );
  const previews = useMemo(
    () => targets.map((row) => (selection.includes(key(row)) ? { ...row, art: draft } : row)),
    [targets, selection, draft]
  );
  const { issues, checked, measured } = useStudioInspection(
    previews,
    snapshot ? scope : null,
    board,
    day
  );
  const alerts = new Map<string, number>();
  for (const labels of issues.values())
    for (const label of labels) alerts.set(label, (alerts.get(label) ?? 0) + 1);
  const filtered = targets.filter(
    (item) =>
      !day ||
      (item.kind === 'schedule'
        ? item.daysOfWeek?.includes(Number(day))
        : new Date(item.startTime ?? '').getDay() === Number(day))
  );
  if (prioritize) filtered.sort((a, b) => Number(issues.has(key(b))) - Number(issues.has(key(a))));
  const selected = targets.filter((item) => selection.includes(key(item)));
  const anchor = selected[0] ?? filtered[0];
  const defaults = items.find((item) => item.kind === 'default');
  async function run(write?: (s: BrandingScope) => Promise<void>) {
    if (lock.current || uploading) return;
    lock.current = true;
    setBusy(true);
    setStatus('');
    try {
      const id = await resolveClubUUID(clubId);
      if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error('Club Unavailable');
      const context = { clubId: id, unionId };
      if (write) {
        if (!scope || scope.clubId !== id || scope.unionId !== unionId)
          throw Error('Reload This Club');
        await write(context);
      }
      const next = await loadBranding(context);
      setPolicy(null);
      setSnapshot(next);
      // A deliberate library reload retries failed images, including a repaired URL.
      setRevision((value) => value + 1);
      setScope(context);
      setSelection([]);
      if (write) {
        setStatus('Saved And Reloaded.');
        onSaved?.(next.items);
      }
    } catch (error) {
      setSnapshot(null);
      setSelection([]);
      setStatus(
        write
          ? 'Save Unverified. Reload Before Trying Again.'
          : error instanceof Error
            ? error.message
            : 'Unable To Load The Studio.'
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const blocked = busy || uploading;
  return (
    <details
      className="mtt-designer mtt-studio"
      onToggle={(e) => {
        if (e.target === e.currentTarget && e.currentTarget.open && !snapshot) void run();
      }}
    >
      <summary>Tournament Branding Studio</summary>
      <div className="mtt-studio-body">
        <button type="button" disabled={blocked} onClick={() => void run()}>
          Reload Library
        </button>
        <p role="status">{busy ? 'Checking Current Records…' : status}</p>
        {scope && snapshot && (
          <>
            <MttBrandingPolicy
              key={revision}
              scope={scope}
              defaultVersion={defaults?.version ?? '0'}
              disabled={blocked}
              onChange={setPolicy}
            />
            {policy?.owner && policy.canEdit && <MttFestivalStudio scope={scope} draft={draft} />}
            <MttScheduleCopy scope={scope} />
            <h3>Schedule Health</h3>
            <ScheduleExport
              events={targets
                .filter((row) => row.kind === 'event')
                .map((row) => studioEvent(row, scope.clubId, row.art, scope.unionId))}
            />
            <p>
              {targets.length} Editable Events And Schedules · {issues.size} To Review
            </p>
            <section className="mtt-studio-inspection" aria-label="Artwork Inspection">
              <strong>
                {selection.length
                  ? 'Including ' +
                    selection.length +
                    (selection.length === 1 ? ' Draft Preview' : ' Draft Previews')
                  : 'Saved Artwork'}
              </strong>
              <p role="status">
                {checked === undefined
                  ? 'Checking Images…'
                  : checked +
                    (checked === 1 ? ' Unique Image Checked' : ' Unique Images Checked')}{' '}
                · {measured} Of {filtered.length} Shown Layouts Measured
              </p>
              {alerts.size > 0 && (
                <ul>
                  {Array.from(alerts, ([label, count]) => (
                    <li key={label}>
                      {label} <strong>{count}</strong>
                    </li>
                  ))}
                </ul>
              )}
              <p>
                Shared Images May Be Intentional For A Series. Crop, Brightness And Detail Warnings
                Are Estimates. Check Each Flagged Preview Before Publishing.
              </p>
              <button
                type="button"
                disabled={blocked}
                aria-pressed={prioritize}
                onClick={() => setPrioritize(!prioritize)}
              >
                Show Review Items First
              </button>
            </section>
            {snapshot.health ? (
              <section className="mtt-studio-inspection" aria-label="Financial Review">
                <strong>Open Alerts Linked To This Schedule Scope</strong>
                <p>
                  {snapshot.health.openTournamentAlerts} Tournament Alerts ·{' '}
                  {snapshot.health.missedScheduleAlerts} Missed Schedule Alerts ·{' '}
                  {new Date(snapshot.health.asOf).toLocaleString()}
                </p>
                <ul>
                  {Object.entries({
                    'Entry Or Registration': snapshot.health.entryAlerts,
                    'Payout Or Guarantee': snapshot.health.payoutAlerts,
                    'Fees Or Rake': snapshot.health.feeAlerts,
                    'Money Conservation': snapshot.health.conservationAlerts,
                    'Overlay Warnings': snapshot.health.overlayAlerts,
                    'Separate Escrow Incidents': snapshot.health.escrowIncidents,
                  }).map(
                    ([label, count]) =>
                      count != null && (
                        <li key={label}>
                          {label} <strong>{count}</strong>
                        </li>
                      )
                  )}
                </ul>
                <p>
                  Some Alerts List Only A Sample Of Games. Zero Linked Alerts Cannot Confirm
                  Balanced Accounts. Overlay Warnings Flag Coverage Risk And Do Not Establish An
                  Unpaid Prize.
                </p>
                <p>
                  <Link to="/financial-incidents">Review Financial Incidents</Link> ·{' '}
                  <Link to="/financial-health">Financial Health</Link>
                </p>
              </section>
            ) : (
              <p>Financial Alerts Unavailable For This Session.</p>
            )}
            <p>
              Check Satellite Links Outside This Scope Manually. Unreported Failures And Downloaded
              Files Cannot Be Checked Here.
            </p>
            <p>
              Event Days Use Local Time. Recurring Rules Use The Schedule Time Zone. Completed And
              Protected Events Stay Unchanged.
            </p>
            <label>
              Day
              <select
                value={day}
                onChange={(e) => {
                  setDay(e.target.value);
                  setSelection([]);
                }}
              >
                <option value="">Full Week</option>
                {days.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={blocked || !filtered.length}
              onClick={() => setSelection(filtered.map(key))}
            >
              Select All Shown ({filtered.length})
            </button>
            <button type="button" disabled={blocked} onClick={() => setSelection([])}>
              Clear Selection
            </button>
            <div className="mtt-studio-board" ref={board}>
              {filtered.map((row) => (
                <article key={revision + key(row)} data-preview={key(row)}>
                  <label>
                    <input
                      type="checkbox"
                      checked={selection.includes(key(row))}
                      disabled={blocked}
                      onChange={(e) =>
                        setSelection(
                          e.target.checked
                            ? [...selection, key(row)]
                            : selection.filter((k) => k !== key(row))
                        )
                      }
                    />
                    {row.name}
                  </label>
                  <MttArtwork
                    variant="card"
                    tournament={studioEvent(
                      row,
                      scope.clubId,
                      selection.includes(key(row)) ? draft : row.art,
                      scope.unionId
                    )}
                  />
                  <p>
                    {row.startTime
                      ? new Date(row.startTime).toLocaleString()
                      : [
                          row.daysOfWeek
                            ?.map((i) => days[i]?.slice(0, 3) ?? 'Unknown Day')
                            .join(' '),
                          row.wallTimes?.join(', '),
                          row.timeZone,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                  </p>
                  {issues.has(key(row)) && (
                    <ul className="mtt-studio-findings" aria-label="Review Findings">
                      {issues.get(key(row))?.map((label) => (
                        <li key={label}>{label}</li>
                      ))}
                    </ul>
                  )}
                  <button
                    type="button"
                    disabled={blocked}
                    onClick={() => {
                      setSelection([key(row)]);
                      setDraft(artworkDraft(row.art));
                    }}
                  >
                    Edit This {row.kind === 'event' ? 'Event' : 'Schedule'}
                  </button>
                  {row.kind === 'event' && (
                    <MttExport
                      tournament={studioEvent(row, scope.clubId, row.art, scope.unionId)}
                    />
                  )}
                </article>
              ))}
            </div>
            {selected.length === 1 &&
              anchor &&
              (['future', 'series'] as const).map((mode) => {
                const group = brandingTargets(targets, anchor, mode);
                return group.length ? (
                  <button
                    type="button"
                    key={mode}
                    disabled={blocked}
                    onClick={() => setSelection(group.map(key))}
                  >
                    {mode === 'future' ? 'This And Future' : 'Entire Editable Series'} (
                    {group.length})
                  </button>
                ) : null;
              })}
            <h3>Private Design Library</h3>
            <p>These Settings Are Private. Uploaded Image Files Are Public.</p>
            {items
              .filter((i) => i.kind === 'design' || i.kind === 'default')
              .map((item) => (
                <button
                  type="button"
                  key={key(item)}
                  disabled={blocked}
                  onClick={() => setDraft(artworkDraft(item.art))}
                >
                  {item.name}
                </button>
              ))}
            <MttArtworkEditor
              tournament={
                anchor
                  ? studioEvent(anchor, scope.clubId, anchor.art, scope.unionId)
                  : { club_id: scope.clubId, name: name || 'Tournament' }
              }
              value={draft}
              onChange={setDraft}
              onBusy={setUploading}
              disabled={busy}
            />
            <label>
              Design Name
              <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
            </label>
            <button
              type="button"
              disabled={blocked || !policy?.canEdit || !name.trim()}
              onClick={() => void run((s) => saveDesign(s, name, draft))}
            >
              Save New Design
            </button>
            {defaults && (
              <button
                type="button"
                disabled={blocked || !policy?.canEdit || policy.locked}
                onClick={() => void run((s) => saveDesign(s, defaults.name, draft, defaults))}
              >
                Set Default For New Events
              </button>
            )}
            <p>Selected Cards Preview The Draft. Review The Selection Before Applying.</p>
            <button
              type="button"
              disabled={
                blocked ||
                !policy?.canEdit ||
                policy.locked ||
                !selected.length ||
                selected.length > 250
              }
              onClick={() => void run((s) => applyBranding(s, selected, draft))}
            >
              Apply Artwork To {selected.length} Selected
            </button>
            {selected.length > 250 && <p>Select At Most 250 Records.</p>}
            <details>
              <summary>Version History ({snapshot.history.length})</summary>
              {snapshot.history.map((change, i) => {
                const target = items.find(
                  (item) => item.id === change.id && item.kind === change.kind
                );
                return (
                  <div key={i}>
                    <p>
                      {target?.name ?? change.kind} · {new Date(change.changedAt).toLocaleString()}{' '}
                      · {change.actorId ?? 'Schedule'}
                    </p>
                    {target && (
                      <button
                        type="button"
                        disabled={blocked}
                        onClick={() => {
                          setDraft(artworkDraft(change.previous));
                          setSelection(
                            target.kind === 'schedule' || target.kind === 'event'
                              ? [key(target)]
                              : []
                          );
                          setStatus('Previous Version Loaded. Review Before Saving.');
                        }}
                      >
                        Preview Previous Version
                      </button>
                    )}
                  </div>
                );
              })}
            </details>
          </>
        )}
      </div>
    </details>
  );
}
