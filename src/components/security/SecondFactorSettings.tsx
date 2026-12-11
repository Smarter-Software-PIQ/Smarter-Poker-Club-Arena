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
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '../../lib/supabase';
import { ArenaReadings, ArenaState } from '../ops/ArenaOps';
import { SecondFactorDialog, type SecondFactorPurpose } from './SecondFactorDialog';
import type { MfaApi } from '../../lib/secondFactor/totp';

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

export function SecondFactorSettings({
  readStatus = readMyStatus,
  mfa,
}: SecondFactorSettingsProps) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [dialog, setDialog] = useState<SecondFactorPurpose | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setLoad({ kind: 'ready', status: await readStatus() });
    } catch {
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

  const done = (token: string | null) => {
    const wasEnrol = dialog === 'enrol';
    setDialog(null);
    if (token) {
      setNote(wasEnrol ? 'Two-Factor Is On For Your Account' : 'This Sign In Is Confirmed');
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
            <button type="button" onClick={() => void refresh()}>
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
          {(!on || !confirmed) && (
            <div className="arena-switch arena-ops-primary">
              {!on ? (
                <button type="button" onClick={() => setDialog('enrol')}>
                  Turn On Two-Factor
                </button>
              ) : (
                <button type="button" onClick={() => setDialog('step-up')}>
                  Confirm This Sign In
                </button>
              )}
            </div>
          )}
          {note && (
            <small className="form-hint" role="status">
              {note}
            </small>
          )}
        </>
      )}
      {/* Portalled: a section's chrome case is a containing block, which
          would trap the fixed backdrop inside the section. */}
      {dialog &&
        createPortal(
          <SecondFactorDialog
            mfa={mfa || (supabase.auth.mfa as unknown as MfaApi)}
            purpose={dialog}
            onDone={done}
          />,
          document.body
        )}
    </section>
  );
}

export default SecondFactorSettings;
