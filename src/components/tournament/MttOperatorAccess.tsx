import { titleCase } from '../../utils/titleCase';
import { useEffect, useRef, useState } from 'react';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import {
  keys,
  permissions,
  operatorPolicy,
  type Policy,
  type Update,
  type Permission,
} from '../../services/mttOperatorPolicy';
import type { BrandingScope } from '../../services/mttBranding';

function fieldLabel(key: string) {
  return keys.includes(key as Permission)
    ? permissions[key as Permission]
    : titleCase(key.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2'));
}
function fieldValue(value: unknown): string {
  if (value === null) return 'None';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value))
    return (
      value
        .map((v) =>
          typeof v === 'string' && keys.includes(v as Permission) ? fieldLabel(v) : fieldValue(v)
        )
        .join(', ') || 'None'
    );
  if (typeof value === 'object')
    return (
      Object.entries(value)
        .map(([k, v]) => fieldLabel(k) + ' · ' + fieldValue(v))
        .join(' / ') || 'None'
    );
  return String(value);
}
function RecordValues({ data }: { data: Policy['history'][number]['before'] }) {
  if (!data) return <p>No Recorded Values</p>;
  return (
    <>
      {Object.entries(data).map(([k, v]) => (
        <p key={k}>
          {fieldLabel(k)} · {fieldValue(v)}
        </p>
      ))}
      <details>
        <summary>Recorded Data</summary>
        <pre>{JSON.stringify(data, null, 2)}</pre>
      </details>
    </>
  );
}

export function MttOperatorAccess({ clubId, unionId }: BrandingScope) {
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState<Permission[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const current = useRef<AbortController | null>(null);
  const staff = policy?.staff.find((s) => s.id === selected);
  const diff = staff ? keys.filter((k) => staff.allowed.includes(k) !== draft.includes(k)) : [];
  useEffect(
    () => () => {
      current.current?.abort();
      current.current = null;
    },
    []
  );
  function choose(p: Policy, id: string) {
    const entry = p.staff.find((s) => s.id === id);
    setSelected(entry?.id ?? '');
    setDraft(entry?.allowed ?? []);
  }
  async function request(change: Update | null) {
    if (current.current) return;
    const task = new AbortController();
    current.current = task;
    setBusy(true);
    setMessage('');
    try {
      const id = await resolveClubUUID(clubId);
      if (task.signal.aborted) return;
      const p = await operatorPolicy({ clubId: id, unionId }, change, task.signal);
      if (task.signal.aborted) return;
      setPolicy(p);
      choose(p, change?.userId ?? selected);
      if (change) setMessage('Permissions Saved And Verified.');
    } catch {
      if (task.signal.aborted) return;
      setPolicy(null);
      setDraft([]);
      setMessage(
        change
          ? 'Save Unverified. Reload Permissions Before Editing Again.'
          : 'Tournament Access Unavailable. Check Your Role And Reload.'
      );
    } finally {
      if (current.current === task) {
        current.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <details
      className="mtt-designer mtt-access"
      onToggle={(e) => {
        if (e.target === e.currentTarget && e.currentTarget.open && !policy) void request(null);
      }}
    >
      <summary>Tournament Permissions And History</summary>
      <div className="mtt-studio-body">
        <button type="button" disabled={busy} onClick={() => void request(null)}>
          Reload Permissions
        </button>
        <p role="status">{busy ? 'Checking Access…' : message}</p>
        {policy && (
          <>
            <p>
              {unionId ? 'Union' : 'Club'} · Existing Roles Still Apply. A Checked Permission Cannot
              Grant A Higher Role.
            </p>
            {policy.staff.length === 0 ? (
              <p>No Eligible Staff Found.</p>
            ) : (
              <>
                <label>
                  Staff Member
                  <select
                    value={selected}
                    disabled={busy}
                    onChange={(e) => {
                      choose(policy, e.target.value);
                      setMessage('');
                    }}
                  >
                    <option value="">Select A Staff Member</option>
                    {policy.staff.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} · {s.id.slice(-8)}
                      </option>
                    ))}
                  </select>
                </label>
                {staff && (
                  <fieldset disabled={busy || !policy.owner}>
                    <legend>{policy.owner ? 'Allowed Actions' : 'Your Permissions'}</legend>
                    <div className="mtt-access-list">
                      {keys.map((k) => (
                        <label key={k}>
                          <input
                            type="checkbox"
                            checked={draft.includes(k)}
                            onChange={(e) => {
                              const add = e.target.checked;
                              setDraft((prev) =>
                                add ? [...prev, k] : prev.filter((x) => x !== k)
                              );
                              setMessage('');
                            }}
                          />
                          {permissions[k]}
                        </label>
                      ))}
                    </div>
                    {policy.owner && diff.length > 0 && (
                      <>
                        <ul>
                          {diff.map((k) => (
                            <li key={k}>
                              {draft.includes(k) ? 'Allow' : 'Restrict'} · {permissions[k]}
                            </li>
                          ))}
                        </ul>
                        <button
                          type="button"
                          onClick={() =>
                            void request({
                              version: policy.version,
                              userId: staff.id,
                              allowed: draft,
                            })
                          }
                        >
                          Save Permissions
                        </button>
                        <button type="button" onClick={() => choose(policy, staff.id)}>
                          Discard Changes
                        </button>
                      </>
                    )}
                  </fieldset>
                )}
              </>
            )}
            {policy.owner && (
              <>
                <h3>Recent Administrative Changes</h3>
                {!policy.history.length && <p>No Changes Recorded.</p>}
                {policy.history.map((h, i) => (
                  <details key={policy.version + '-' + i}>
                    <summary>
                      {h.action.split(',').map(fieldLabel).join(', ')} ·{' '}
                      {new Date(h.at).toLocaleString()}
                    </summary>
                    <p>
                      By {policy.staff.find((s) => s.id === h.actor)?.name || h.actor} ·{' '}
                      {policy.staff.find((s) => s.id === h.target)?.name ?? h.target}
                    </p>
                    <strong>Before</strong>
                    <RecordValues data={h.before} />
                    <strong>After</strong>
                    <RecordValues data={h.after} />
                  </details>
                ))}
              </>
            )}
          </>
        )}
      </div>
    </details>
  );
}
