import { useRef, useState } from 'react';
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
import { MttArtwork, resolveMttTheme } from './MttArtwork';
import { MttArtworkEditor } from './MttArtworkEditor';
import { MttExport, ScheduleExport } from './MttExport';
import './MttBrandingStudio.css';

const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const key = (row: BrandingItem) => row.kind + ':' + row.id;
export function studioEvent(
  row: BrandingItem,
  club_id: string,
  art = row.art,
  union_id?: string | null
) {
  return {
    ...row,
    club_id,
    union_id,
    is_private: row.isPrivate,
    mtt_artwork: art,
    buy_in_amount: row.buyInAmount,
    buy_in_fee: row.buyInFee,
    guaranteed_prize: row.guaranteedPrize,
    game_type: row.gameType,
    start_time: row.startTime,
  };
}
export function studioIssues(items: BrandingItem[]) {
  const concerns = new Map<string, string[]>(),
    slots = new Map<string, string>(),
    images = new Map<string, string>();
  const flag = (k: string, text: string) =>
    concerns.set(k, [...new Set([...(concerns.get(k) ?? []), text])]);
  for (const row of items) {
    const k = key(row);
    if (!row.name.trim()) flag(k, 'Missing Name');
    if (row.kind === 'event' && (!row.startTime || !Number.isFinite(Date.parse(row.startTime))))
      flag(k, 'Check Start Time');
    if (row.kind === 'schedule' && !row.active) flag(k, 'Paused');
    if (row.kind === 'schedule' && !row.wallTimes?.length && !row.intervalMinutes)
      flag(k, 'Missing Start Times');
    const title = row.name.match(/([\d,.]+)\s*([km])(?:\s*gtd)?(?:\s*\([^)]+\))?$/i);
    if (
      !row.art.includeGuarantee &&
      title &&
      row.guaranteedPrize != null &&
      Number(title[1].replace(/,/g, '')) * (title[2].toLowerCase() === 'm' ? 1e6 : 1000) !==
        row.guaranteedPrize
    )
      flag(k, 'Check Title Amount');
    const image = row.art.imageUrl ?? resolveMttTheme(studioEvent(row, '')).id;
    const nameslot = [
      row.name.toLowerCase(),
      row.startTime,
      row.daysOfWeek,
      row.wallTimes,
      row.timeZone,
    ].join('|');
    for (const [map, value, label] of [
      [slots, nameslot, 'Same Name And Time'],
      [images, image, 'Shared Image'],
    ] as const) {
      const other = map.get(value);
      if (other) {
        flag(k, label);
        flag(other, label);
      }
      map.set(value, k);
    }
  }
  return concerns;
}
export function MttBrandingStudio({
  clubId,
  unionId,
  onSaved,
}: {
  clubId: string;
  unionId?: string | null;
  onSaved?: (items: BrandingItem[]) => void;
}) {
  const [snapshot, setSnapshot] = useState<BrandingSnapshot | null>(null);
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
  const targets = items.filter((item) => item.kind === 'schedule' || item.kind === 'event');
  const issues = studioIssues(targets);
  const filtered = targets.filter(
    (item) =>
      !day ||
      (item.kind === 'schedule'
        ? item.daysOfWeek?.includes(Number(day))
        : new Date(item.startTime ?? '').getDay() === Number(day))
  );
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
      setSnapshot(next);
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
            <h3>Schedule Health</h3>
            <ScheduleExport
              events={targets
                .filter((row) => row.kind === 'event')
                .map((row) => studioEvent(row, scope.clubId, row.art, scope.unionId))}
            />
            <p>
              {targets.length} Editable Events And Schedules · {issues.size} To Review
            </p>
            {snapshot.health ? (
              <p>
                Linked Open Alerts Only · {snapshot.health.openTournamentAlerts} Tournament ·{' '}
                {snapshot.health.missedScheduleAlerts} Schedule ·{' '}
                {new Date(snapshot.health.asOf).toLocaleString()}. Full Reconciliation Requires The
                Financial Console.
              </p>
            ) : (
              <p>Financial Alerts Unavailable For This Session.</p>
            )}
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
            <div className="mtt-studio-board">
              {filtered.map((row) => (
                <article key={key(row)}>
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
                          row.daysOfWeek?.map((i) => days[i].slice(0, 3)).join(' '),
                          row.wallTimes?.join(', '),
                          row.timeZone,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                  </p>
                  <p>{issues.get(key(row))?.join(' · ')}</p>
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
              disabled={blocked || !name.trim()}
              onClick={() => void run((s) => saveDesign(s, name, draft))}
            >
              Save New Design
            </button>
            {defaults && (
              <button
                type="button"
                disabled={blocked}
                onClick={() => void run((s) => saveDesign(s, defaults.name, draft, defaults))}
              >
                Set Default For New Events
              </button>
            )}
            <p>Selected Cards Preview The Draft. Review The Selection Before Applying.</p>
            <button
              type="button"
              disabled={blocked || !selected.length || selected.length > 250}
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
