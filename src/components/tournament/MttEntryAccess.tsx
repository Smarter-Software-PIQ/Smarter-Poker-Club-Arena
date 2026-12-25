import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { mttEntryAccess } from '../../services/mttEntryAccess';
import styles from './MttEntryAccess.module.css';

export type MttEntryAccessHandle = { allowRegistration: () => boolean };
type State =
  | 'checking'
  | 'verifying'
  | 'unavailable'
  | 'invalid'
  | 'refused'
  | Awaited<ReturnType<typeof mttEntryAccess>>;

/** Mounted with a key that changes with the event and authenticated player. */
export const MttEntryAccess = forwardRef<MttEntryAccessHandle, { tournamentId: string }>(
  function MttEntryAccess({ tournamentId }, ref) {
    const [state, setState] = useState<State>('checking');
    const input = useRef<HTMLInputElement>(null);
    const retry = useRef<HTMLButtonElement>(null);
    const request = useRef<AbortController | null>(null);
    const check = useCallback(
      async (code: string | null) => {
        if (request.current) return;
        const controller = new AbortController();
        request.current = controller;
        setState(code === null ? 'checking' : 'verifying');
        try {
          const result = await mttEntryAccess(tournamentId, code, controller.signal);
          if (!controller.signal.aborted)
            setState(code !== null && result === 'required' ? 'refused' : result);
        } catch {
          if (!controller.signal.aborted) setState('unavailable');
        } finally {
          if (request.current === controller) request.current = null;
        }
      },
      [tournamentId]
    );
    useEffect(() => {
      void check(null);
      return () => {
        request.current?.abort();
        request.current = null;
      };
    }, [check]);
    useImperativeHandle(
      ref,
      () => ({
        allowRegistration() {
          if (state === 'admitted' || state === 'open' || state === 'legacy') return true;
          (input.current ?? retry.current)?.focus();
          return false;
        },
      }),
      [state]
    );
    function verify() {
      if (!input.current || request.current) return;
      const value = input.current.value.replace(/[\s-]/g, '').toUpperCase();
      input.current.value = '';
      if (!/^[A-F0-9]{32}$/.test(value)) {
        setState('invalid');
        input.current.focus();
        return;
      }
      void check(value);
    }
    if (state === 'open' || state === 'legacy') return null;
    return (
      <div className={styles.panel}>
        {state === 'unavailable' ? (
          <>
            <span role="alert">Access Unverified</span>
            <button ref={retry} type="button" onClick={() => void check(null)}>
              Check Again
            </button>
          </>
        ) : state === 'checking' || state === 'verifying' || state === 'admitted' ? (
          <span role="status">
            {state === 'admitted' ? 'Entry Code Accepted. Register To Enter.' : 'Checking Access…'}
          </span>
        ) : (
          <>
            <input
              ref={input}
              type="password"
              aria-label="Tournament Entry Code"
              placeholder="Tournament Entry Code"
              maxLength={96}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="off"
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  verify();
                }
              }}
            />
            <button type="button" onClick={verify}>
              Verify Code
            </button>
            {state === 'refused' && (
              <span role="alert">Code Not Accepted. Check With The Organizer.</span>
            )}
            {state === 'invalid' && (
              <span role="alert">Enter 32 Characters Using 0 To 9 And A To F.</span>
            )}
          </>
        )}
      </div>
    );
  }
);
