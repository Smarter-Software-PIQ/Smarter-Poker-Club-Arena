/**
 * THE STEP-UP AND ENROLMENT DIALOG (2026-12-11).
 *
 * One dialog, three jobs, chosen from what the account actually has:
 *   - a verified authenticator factor: ask for its 6 digit code (step-up);
 *   - no factor and a staff door asked: say why, then offer setup;
 *   - setup: the QR code, the manual key and a code field. The factor only
 *     turns on once a code from the app verifies.
 * Every path that ends well hands back the aal2 access token; Cancel, the X
 * and Escape hand back null. A wrong code shows the refusal and waits: it
 * never resolves, so the refused action is never sent again on a bad code.
 *
 * The frame is the console (SpadeConsole) in the #SmarterDesign dress, like
 * every other popup under the app's ConsoleSkinProvider. The logic is in
 * src/lib/secondFactor/totp.ts.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { copyToClipboard } from '../../lib/copyToClipboard';
import { SpadeConsole } from '../console/SpadeConsole';
import {
  CODE_LENGTH,
  discardUnverifiedTotpFactor,
  findVerifiedTotpFactor,
  groupSecret,
  normalizeCode,
  qrImageSrc,
  startTotpEnrolment,
  verifyTotpCode,
  type Enrolment,
  type MfaApi,
} from '../../lib/secondFactor/totp';
import './SecondFactorDialog.css';

export type SecondFactorPurpose = 'step-up' | 'enrol';

type Stage =
  | { kind: 'loading' }
  | { kind: 'verify'; factorId: string }
  | { kind: 'offer' }
  | { kind: 'enrol'; enrolment: Enrolment }
  | { kind: 'failed'; message: string };

export interface SecondFactorDialogProps {
  mfa: MfaApi;
  purpose: SecondFactorPurpose;
  /** aal2 access token on success; null when the person cancels. */
  onDone: (accessToken: string | null) => void;
}

export function SecondFactorDialog({ mfa, purpose, onDone }: SecondFactorDialogProps) {
  const [stage, setStage] = useState<Stage>({ kind: 'loading' });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const finished = useRef(false);
  const busyRef = useRef(false);
  const loadSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingFactorIdRef = useRef<string | null>(null);
  const codeRef = useRef<HTMLInputElement | null>(null);
  const trapRef = useFocusTrap<HTMLDivElement>(true);

  useEffect(() => {
    finished.current = false;
    return () => {
      finished.current = true;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const finish = useCallback(
    (token: string | null) => {
      if (finished.current) return;
      finished.current = true;
      const pending = pendingFactorIdRef.current;
      pendingFactorIdRef.current = null;
      if (!token && pending) {
        void discardUnverifiedTotpFactor(mfa, pending);
      }
      onDone(token);
    },
    [mfa, onDone]
  );

  const beginEnrolment = useCallback(async () => {
    if (finished.current || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setRefusal(null);
    setCopyState('idle');
    setCode('');
    try {
      const enrolment = await startTotpEnrolment(mfa);
      if (finished.current) {
        void discardUnverifiedTotpFactor(mfa, enrolment.factorId);
        return;
      }
      pendingFactorIdRef.current = enrolment.factorId;
      setStage({ kind: 'enrol', enrolment });
    } catch {
      if (finished.current) return;
      setStage({ kind: 'failed', message: 'Two-Factor Setup Could Not Start. Try Again.' });
    } finally {
      busyRef.current = false;
      if (!finished.current) setBusy(false);
    }
  }, [mfa]);

  const copySecret = useCallback(async (secret: string) => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    const copied = await copyToClipboard(secret);
    if (finished.current) return;
    if (copied) {
      setCopyState('copied');
      copyTimerRef.current = setTimeout(() => {
        if (!finished.current) setCopyState('idle');
      }, 2500);
    } else {
      setCopyState('failed');
    }
  }, []);

  const load = useCallback(async () => {
    if (finished.current || busyRef.current) return;
    const seq = ++loadSeqRef.current;
    setStage({ kind: 'loading' });
    try {
      const factor = await findVerifiedTotpFactor(mfa);
      if (finished.current || loadSeqRef.current !== seq) return;
      if (factor) setStage({ kind: 'verify', factorId: factor.id });
      else if (purpose === 'enrol') await beginEnrolment();
      else setStage({ kind: 'offer' });
    } catch {
      if (finished.current || loadSeqRef.current !== seq) return;
      setStage({ kind: 'failed', message: 'Could Not Read Your Two-Factor Status. Try Again.' });
    }
  }, [mfa, purpose, beginEnrolment]);

  useEffect(() => {
    void load();
    return () => {
      loadSeqRef.current += 1;
    };
  }, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Read busyRef rather than closing over busy state so Escape never hits
      // a stale listener in the commit-to-passive-effect window after a failed
      // verify/network call releases busyRef synchronously.
      if (e.key === 'Escape' && !busyRef.current) finish(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [finish]);

  useEffect(() => {
    if (stage.kind === 'verify' || stage.kind === 'enrol') codeRef.current?.focus();
  }, [stage.kind]);

  const factorId =
    stage.kind === 'verify'
      ? stage.factorId
      : stage.kind === 'enrol'
        ? stage.enrolment.factorId
        : '';

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!factorId || busyRef.current || finished.current) return;
    busyRef.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      const result = await verifyTotpCode(mfa, factorId, code);
      if (finished.current) return;
      if (result.ok) {
        finish(result.accessToken);
        return;
      }
      setRefusal(result.message);
      setCode('');
      codeRef.current?.focus();
    } catch {
      if (finished.current) return;
      setRefusal('Could Not Check That Code. Try Again.');
      codeRef.current?.focus();
    } finally {
      busyRef.current = false;
      if (!finished.current) setBusy(false);
    }
  };

  const cancel = () => finish(null);
  const stepUp = purpose === 'step-up';
  const title =
    stage.kind === 'verify'
      ? 'Confirm It Is You'
      : stage.kind === 'offer'
        ? 'Two-Factor Needed'
        : 'Turn On Two-Factor';
  const codeReady = normalizeCode(code).length === CODE_LENGTH;

  let primary: { label: string; onClick: () => void; disabled: boolean } | undefined;
  if (stage.kind === 'verify') {
    primary = {
      label: busy ? 'Checking' : stepUp ? 'Confirm And Continue' : 'Confirm Code',
      onClick: () => void submit(),
      disabled: busy || !codeReady,
    };
  } else if (stage.kind === 'enrol') {
    primary = {
      label: busy ? 'Checking' : stepUp ? 'Turn On And Continue' : 'Turn On Two-Factor',
      onClick: () => void submit(),
      disabled: busy || !codeReady,
    };
  } else if (stage.kind === 'offer') {
    primary = {
      label: busy ? 'Starting' : 'Set Up Two-Factor',
      onClick: () => void beginEnrolment(),
      disabled: busy,
    };
  } else if (stage.kind === 'failed') {
    primary = { label: 'Try Again', onClick: () => void load(), disabled: busy };
  }

  return (
    <div className="second-factor-overlay">
      <div
        ref={trapRef}
        className="second-factor-dialog ac-popup sc-held"
        role="dialog"
        aria-modal="true"
        aria-labelledby="second-factor-title"
        aria-busy={busy || stage.kind === 'loading' || undefined}
        data-stage={stage.kind}
      >
        <SpadeConsole
          as="div"
          title={title}
          titleId="second-factor-title"
          pill="Secure"
          pillInk="blue"
          onClose={busy ? undefined : cancel}
          closeLabel="Cancel"
          plates={{
            secondary: {
              label: 'Cancel',
              onClick: cancel,
              disabled: busy,
              className: 'second-factor__cancel',
            },
            ...(primary
              ? {
                  primary: {
                    label: primary.label,
                    ink: 'white' as const,
                    onClick: primary.onClick,
                    disabled: primary.disabled,
                    className: 'second-factor__primary',
                  },
                }
              : {}),
          }}
        >
          {stage.kind === 'loading' && (
            <p className="sc-copy sc-copy--center second-factor__copy" role="status">
              Checking Your Two-Factor Status
            </p>
          )}
          {stage.kind === 'failed' && (
            <p
              className="sc-copy sc-copy--center second-factor__copy second-factor__refusal"
              role="alert"
            >
              {stage.message}
            </p>
          )}
          {stage.kind === 'offer' && (
            <p className="sc-copy sc-copy--center second-factor__copy">
              This Staff Action Needs Two-Factor. Set It Up Once With Any Authenticator App, Then
              Your Action Continues.
            </p>
          )}
          {stage.kind === 'enrol' && (
            <div className="second-factor__enrol">
              <p className="sc-copy second-factor__copy">
                Scan This Code With Your Authenticator App, Or Type The Key Below.
              </p>
              {stage.enrolment.qrCode && (
                <img
                  className="second-factor__qr"
                  src={qrImageSrc(stage.enrolment.qrCode)}
                  alt="Two-Factor Setup QR Code"
                  width={176}
                  height={176}
                />
              )}
              <p className="sc-label second-factor__key-label">Manual Key</p>
              <code className="second-factor__key" aria-label="Manual Key">
                {groupSecret(stage.enrolment.secret)}
              </code>
              <div className="second-factor__key-actions">
                <button
                  type="button"
                  className="second-factor__action"
                  onClick={() => void copySecret(stage.enrolment.secret)}
                >
                  {copyState === 'copied' ? 'Copied' : 'Copy Key'}
                </button>
                {stage.enrolment.uri && (
                  <a className="second-factor__action" href={stage.enrolment.uri}>
                    Open Authenticator App
                  </a>
                )}
              </div>
              {copyState === 'failed' && (
                <p className="second-factor__copy-note" role="status">
                  Copy Unavailable. Select Key Above.
                </p>
              )}
            </div>
          )}
          {(stage.kind === 'verify' || stage.kind === 'enrol') && (
            <form className="second-factor__form" onSubmit={(e) => void submit(e)}>
              {stage.kind === 'verify' && (
                <p className="sc-copy second-factor__copy">
                  {stepUp
                    ? 'Enter The 6 Digit Code From Your Authenticator App To Finish This Staff Action.'
                    : 'Enter The 6 Digit Code From Your Authenticator App.'}
                </p>
              )}
              <label className="sc-label second-factor__label" htmlFor="second-factor-code">
                6 Digit Code
              </label>
              <input
                ref={codeRef}
                id="second-factor-code"
                className="second-factor__code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={12}
                value={code}
                disabled={busy}
                aria-invalid={refusal ? true : undefined}
                aria-describedby={refusal ? 'second-factor-refusal' : undefined}
                onChange={(e) => setCode(normalizeCode(e.target.value))}
              />
              {refusal && (
                <p id="second-factor-refusal" className="second-factor__refusal" role="alert">
                  {refusal}
                </p>
              )}
            </form>
          )}
        </SpadeConsole>
      </div>
    </div>
  );
}

export default SecondFactorDialog;
