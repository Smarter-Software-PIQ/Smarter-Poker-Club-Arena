import { useCallback, useEffect, useRef, useState } from 'react';
import type { BrandingScope } from '../../services/mttBranding';
import {
  brandingPolicy,
  type BrandingPolicy,
  type BrandingRules,
} from '../../services/mttBrandingPolicy';

export function MttBrandingPolicy({
  scope,
  defaultVersion,
  disabled,
  onChange,
}: {
  scope: BrandingScope;
  defaultVersion: string;
  disabled: boolean;
  onChange: (policy: BrandingPolicy | null) => void;
}) {
  const [policy, setPolicy] = useState<BrandingPolicy | null>(null);
  const [locked, setLocked] = useState(false);
  const [editors, setEditors] = useState<string[] | null>(null);
  const [status, setStatus] = useState('Checking Branding Access…');
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const display = useCallback(
    (result: BrandingPolicy) => {
      if (result.defaultVersion !== defaultVersion) throw new Error('Default Changed');
      setPolicy(result);
      setLocked(result.locked);
      setEditors(
        result.editors?.filter((id) => result.staff.some((staff) => staff.id === id)) ?? null
      );
      onChange(result);
    },
    [defaultVersion, onChange]
  );
  useEffect(() => {
    const task = new AbortController();
    operation.current = task;
    void brandingPolicy(scope, null, task.signal)
      .then((result) => {
        if (task.signal.aborted) return;
        display(result);
        setStatus('');
      })
      .catch(() => {
        if (!task.signal.aborted) setStatus('Branding Access Unavailable. Reload The Library.');
      });
    return () => {
      operation.current?.abort();
    };
  }, [scope, display]);

  async function save() {
    const task = operation.current;
    if (!policy?.owner || !task || task.signal.aborted || busy || disabled) return;
    setBusy(true);
    setStatus('Saving Branding Access…');
    try {
      const result = await brandingPolicy(
        scope,
        { locked, editors, version: policy.version, defaultVersion },
        task.signal
      );
      if (task.signal.aborted) return;
      if (
        result.version === policy.version ||
        !result.owner ||
        result.locked !== locked ||
        JSON.stringify(result.editors) !== JSON.stringify(editors && [...editors].sort())
      )
        throw new Error('Unverified Change');
      display(result);
      setStatus('Branding Access Saved.');
    } catch {
      if (task.signal.aborted) return;
      setPolicy(null);
      onChange(null);
      setStatus('Save Unverified. Reload The Library Before Trying Again.');
    } finally {
      if (!task.signal.aborted) setBusy(false);
    }
  }

  if (!policy) return <p role="status">{status}</p>;
  const staffName = (id: string) => {
    const person = policy.staff.find((p) => p.id === id);
    return person ? person.name + ' (' + id.slice(0, 8) + ')' : id;
  };
  const description = (rule: BrandingRules) =>
    (rule.locked ? 'Locked' : 'Unlocked') +
    ' · ' +
    (rule.editors === null
      ? 'All Current Managers'
      : rule.editors.length
        ? 'Owner + ' + rule.editors.map(staffName).join(', ')
        : 'Owner Only');
  return (
    <section aria-label="Branding Access">
      <h3>Branding Access</h3>
      <p>
        {policy.locked
          ? 'Default Locked. New Events Use The Default Even When A Schedule Has Older Artwork. Existing Cards Stay Unchanged.'
          : 'Default Unlocked. Schedule Artwork Can Override The Default.'}
      </p>
      {!policy.canEdit && <p>View Only. Contact The Owner To Edit Artwork.</p>}
      {policy.owner && (
        <details>
          <summary>Owner Controls</summary>
          <fieldset
            disabled={disabled || busy}
            style={{ display: 'grid', gap: '10px', minWidth: 0 }}
          >
            <legend>{scope.unionId ? 'Union' : 'Club'} Artwork</legend>
            <label>
              <input
                type="checkbox"
                disabled={!policy.hasDefault && !locked}
                checked={locked}
                onChange={(e) => setLocked(e.target.checked)}
              />{' '}
              Lock Default Artwork
            </label>
            {!policy.hasDefault && <p>Save A Default Design Before Locking.</p>}
            <label>
              <input
                type="checkbox"
                checked={editors !== null}
                onChange={(e) => setEditors(e.target.checked ? [] : null)}
              />{' '}
              Limit Artwork Editors
            </label>
            <p>
              {editors === null
                ? 'Existing Management Permissions Apply.'
                : 'Only The Owner And Selected Current Managers Can Edit Artwork. This Does Not Grant Other Powers.'}
            </p>
            {editors !== null &&
              policy.staff.map((person) => (
                <label key={person.id}>
                  <input
                    type="checkbox"
                    checked={editors.includes(person.id)}
                    onChange={(e) =>
                      setEditors(
                        e.target.checked
                          ? [...editors, person.id]
                          : editors.filter((id) => id !== person.id)
                      )
                    }
                  />{' '}
                  {staffName(person.id)}
                </label>
              ))}
            <button
              type="button"
              onClick={() => void save()}
              disabled={
                policy.locked === locked &&
                JSON.stringify(policy.editors) === JSON.stringify(editors && [...editors].sort())
              }
            >
              Save Branding Access
            </button>
          </fieldset>
          <p role="status">{status}</p>
          {policy.history.length > 0 && (
            <details>
              <summary>Recent Access Changes</summary>
              {policy.history.map((entry, i) => (
                <p key={i}>
                  {new Date(entry.at).toLocaleString()} · {entry.actorId} · Default Version{' '}
                  {entry.defaultVersion}
                  <br />
                  From {description(entry.previous)}
                  <br />
                  To {description(entry)}
                </p>
              ))}
            </details>
          )}
        </details>
      )}
    </section>
  );
}
