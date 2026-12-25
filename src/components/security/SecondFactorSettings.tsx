/**
 * TWO-FACTOR IN CLUB SETTINGS (2026-12-11).
 *
 * The enrolment entry for club owners, co-owners and admins. It reads
 * `fn_ca_my_second_factor_status()` (migration 20261211030036), which only
 * ever describes the caller, and shows whether two-factor is On for this
 * account, whether this sign-in is confirmed (aal2) and whether the club's
 * policy currently asks for it. It renders nothing for an account that holds
 * no staff role. Setup and confirmation open the same dialog the staff doors
 * use (SecondFactorDialog), so there is one flow to learn.
 *
 * #SmarterDesign section: an arena-case with an arena-section-title, chrome
 * readouts and one lit primary key.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '../../lib/supabase';
import { ArenaReadings, ArenaState } from '../ops/ArenaOps';
import { SecondFactorDialog, type SecondFactorPurpose } from './SecondFactorDialog';
import { unenrollVerifiedTotpFactor, type MfaApi } from '../../lib/secondFactor/totp';

export interface SecondFactorStatus {
  signed_in?: boolean;
  aal?: 'aal1' | 'aal2';
  staff?: boolean;
  has_verified_factor?: boolean;
  required?: boolean;
  prompt_enrollment?: boolean;
  blocked?: boolean;
}

type Load =
  | { kind: 'loading' }
  | { kind: 'ready'; status: SecondFactorStatus }
  | { kind: 'failed' };

type PendingAction = null | 'disable' | 'switch';

export interface SecondFactorSettingsProps {
  /** Test seams; the page passes nothing. */
  readStatus?: () => Promise<SecondFactorStatus>;
  mfa?: MfaApi;
}

async function readMyStatus(): Promise<SecondFactorStatus> {
  const { data, error } = await supabase.rpc('fn_ca_my_second_factor_status');
  if (error) throw error;
  return (data || {}) as SecondFactorStatus;
}

function resolveMfaApi(mfa?: MfaApi): MfaApi | undefined {
  if (mfa) return mfa;
  const auth = (supabase as { auth?: { mfa?: unknown } } | undefined)?.auth;
  return auth?.mfa as MfaApi | undefined;
}

export function SecondFactorSettings({
  readStatus = readMyStatus,
  mfa,
}: SecondFactorSettingsProps) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [dialog, setDialog] = useState<SecondFactorPurpose | null>(null);
  const [confirmKind, setConfirmKind] = useState<PendingAction>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'live' | 'error'; text: string } | null>(null);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const reqSeqRef = useRef(0);
  const pendingActionRef = useRef<PendingAction>(null);
  const switchingEnrolRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqSeqRef.current += 1;
    };
  }, []);

  const refresh = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    try {
      const status = await readStatus();
      if (!mountedRef.current || reqSeqRef.current !== seq) return;
      setLoad({ kind: 'ready', status });
    } catch {
      if (!mountedRef.current || reqSeqRef.current !== seq) return;
      setLoad({ kind: 'failed' });
    }
  }, [readStatus]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (load.kind === 'ready' && load.status.staff !== true) return null;

  const status = load.kind === 'ready' ? load.status : null;
  const on = status?.has_verified_factor === true;
  const confirmed = status?.aal === 'aal2';

  const retry = () => {
    setLoad({ kind: 'loading' });
    setNote(null);
    void refresh();
  };

  const executeUnenroll = async (mode: 'disable' | 'switch') => {
    if (busyRef.current || !mountedRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setNote(null);
    try {
      const mfaApi = resolveMfaApi(mfa);
      if (!mfaApi) throw new Error('MFA API Unavailable');
      await unenrollVerifiedTotpFactor(mfaApi);
      if (!mountedRef.current) return;
      if (mode === 'switch') {
        switchingEnrolRef.current = true;
        setDialog('enrol');
      } else {
        setNote({ tone: 'live', text: 'Two-Factor Is Off For Your Account' });
        void refresh();
      }
    } catch {
      if (!mountedRef.current) return;
      setNote({
        tone: 'error',
        text:
          mode === 'switch'
            ? 'Could Not Replace Your Authenticator App. Confirm Your Code And Try Again.'
            : 'Could Not Turn Off Two-Factor. Confirm Your Code And Try Again.',
      });
      void refresh();
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  const beginConfirmedAction = (mode: 'disable' | 'switch') => {
    if (busyRef.current) return;
    setConfirmKind(null);
    setNote(null);
    if (confirmed) {
      void executeUnenroll(mode);
    } else {
      pendingActionRef.current = mode;
      setDialog('step-up');
    }
  };

  const done = (token: string | null) => {
    const wasEnrol = dialog === 'enrol';
    const wasSwitchEnrol = switchingEnrolRef.current;
    const pending = pendingActionRef.current;
    pendingActionRef.current = null;
    switchingEnrolRef.current = false;
    setDialog(null);

    if (token && pending) {
      void executeUnenroll(pending);
      return;
    }

    if (token) {
      setNote({
        tone: 'live',
        text: wasSwitchEnrol
          ? 'Authenticator App Updated'
          : wasEnrol
            ? 'Two-Factor Is On For Your Account'
            : 'This Sign In Is Confirmed',
      });
      void refresh();
      return;
    }

    if (wasSwitchEnrol) {
      setNote({
        tone: 'error',
        text: 'Old Authenticator Was Removed. Turn On Two-Factor To Finish Setup.',
      });
      void refresh();
    }
  };

  return (
    <section className="settings-section arena-case arena-ops-case">
      <h3 id="settings-two-factor" className="arena-section-title">
        Two-Factor Sign In
        <small>Staff Only</small>
      </h3>
      <p className="setting-description">
        Protects Chip Removals, Bank Sends, Claim Backs, Role Changes And Agent Terms With A Code
        From An Authenticator App On Your Phone.
      </p>
      {load.kind === 'loading' && <ArenaState tone="loading" title="Checking Two-Factor" />}
      {load.kind === 'failed' && (
        <ArenaState
          tone="error"
          title="Two-Factor Status Could Not Load"
          actions={
            <button type="button" onClick={retry}>
              Try Again
            </button>
          }
        />
      )}
      {status && (
        <>
          <ArenaReadings
            label="Two-Factor Status"
            readings={[
              {
                id: 'two-factor',
                label: 'Two-Factor',
                value: on ? 'On' : 'Off',
                ...(on ? { tone: 'live' as const } : {}),
              },
              {
                id: 'this-sign-in',
                label: 'This Sign In',
                value: confirmed ? 'Confirmed' : 'Not Confirmed',
              },
              {
                id: 'club-rule',
                label: 'Club Rule',
                value: status.required ? 'Required' : 'Not Yet Required',
              },
            ]}
          />
          {confirmKind ? (
            <>
              <small className="form-hint" role="status">
                {confirmKind === 'switch'
                  ? 'Confirm Your Current Code, Then Scan Your New Authenticator App.'
                  : 'Turn Off Two-Factor Authentication For Your Account?'}
              </small>
              <div className="arena-switch arena-ops-primary">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => beginConfirmedAction(confirmKind)}
                >
                  {busy
                    ? 'Working'
                    : confirmKind === 'switch'
                      ? 'Confirm Switch'
                      : 'Confirm Turn Off'}
                </button>
                <button type="button" disabled={busy} onClick={() => setConfirmKind(null)}>
                  Cancel
                </button>
              </div>
            </>
          ) : (
            <div className="arena-switch arena-ops-primary">
              {!on ? (
                <button type="button" disabled={busy} onClick={() => setDialog('enrol')}>
                  Turn On Two-Factor
                </button>
              ) : (
                <>
                  {!confirmed && (
                    <button type="button" disabled={busy} onClick={() => setDialog('step-up')}>
                      Confirm This Sign In
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setNote(null);
                      setConfirmKind('switch');
                    }}
                  >
                    Switch Authenticator App
                  </button>
                  {!status.required && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setNote(null);
                        setConfirmKind('disable');
                      }}
                    >
                      Turn Off Two-Factor
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          {on && status.required && !confirmKind && (
            <small className="form-hint">
              Two-Factor Is Required By Your Club Rule And Cannot Be Turned Off Here.
            </small>
          )}
          {note && (
            <small
              className="form-hint"
              role={note.tone === 'error' ? 'alert' : 'status'}
              data-tone={note.tone}
            >
              {note.text}
            </small>
          )}
        </>
      )}
      {/* Portalled: a section's chrome case is a containing block, which
          would trap the fixed backdrop inside the section. */}
      {dialog &&
        typeof document !== 'undefined' &&
        (() => {
          const mfaApi = resolveMfaApi(mfa);
          return mfaApi
            ? createPortal(
                <SecondFactorDialog mfa={mfaApi} purpose={dialog} onDone={done} />,
                document.body
              )
            : null;
        })()}
    </section>
  );
}

export default SecondFactorSettings;
