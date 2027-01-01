import { useState } from 'react';
import {
  refreshRiverControl,
  useRiverControl,
} from '../../presentation/cardPresentation/riverControl';

export function RiverControlButton() {
  const value = useRiverControl(true);
  const [confirm, setConfirm] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function change() {
    if (busy || !value || confirm !== value.revision) return;
    setBusy(true);
    setConfirm(undefined);
    const ok = await refreshRiverControl({ enabled: !value.enabled, revision: value.revision });
    setMessage(
      ok
        ? 'Saved. Active Tables Refresh Within One Minute.'
        : 'Change Unconfirmed. Check Access And Refresh The Status.'
    );
    if (!ok) await refreshRiverControl();
    setBusy(false);
  }
  return (
    <div className="inspector-section">
      <p>
        River Squeeze Across All Tables ·{' '}
        {value ? (value.enabled ? 'Enabled' : 'Disabled') : 'Status Unavailable'}
      </p>
      {value ? (
        confirm === value.revision ? (
          <>
            <button type="button" disabled={busy} onClick={change}>
              Confirm {value.enabled ? 'Disable' : 'Enable'} For Everyone
            </button>
            <button type="button" onClick={() => setConfirm(undefined)}>
              Cancel
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setMessage('');
              setConfirm(value.revision);
            }}
          >
            {value.enabled ? 'Disable' : 'Enable'} River Squeeze Globally
          </button>
        )
      ) : (
        <button type="button" disabled={busy} onClick={() => void refreshRiverControl()}>
          Refresh Control
        </button>
      )}
      <p role="status">{message}</p>
    </div>
  );
}
