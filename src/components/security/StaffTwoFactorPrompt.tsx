/**
 * "PROTECT YOUR CLUB: TURN ON TWO-FACTOR" (2026-12-11, security wave 2;
 * updated 2026-12-12: "No" permanently opts out).
 *
 * A club owner, co-owner or admin who opens a staff area (Club Settings,
 * Operations, Finance, Control, Members, the Cashier, Club Data, Applicants,
 * Agents, Table Management, Change History, Roster Export, Settlement, Admin)
 * and has no verified authenticator factor sees this at most once per day
 * (America/Chicago day, per account, on this device) until they either turn on
 * two-factor or click No. It never blocks the page: a thin #SmarterDesign case
 * pinned above the footer with Turn On and No. Turn On opens the same
 * enrolment dialog the staff doors and Club Settings use (SecondFactorDialog);
 * No hides it and permanently suppresses future prompts for this account.
 *
 * Whether to show it comes from fn_ca_my_second_factor_status() (migration
 * 20261211030036), which only ever describes the caller: `prompt_enrollment`
 * is true for a staff account with no verified factor.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '../../lib/supabase';
import { usePromptTurn } from '../../lib/promptLane';
import { SecondFactorDialog } from './SecondFactorDialog';
import type { MfaApi } from '../../lib/secondFactor/totp';
import '../lobby/ArenaWorkspace.css';
import '../ops/ArenaOps.css';
import './StaffTwoFactorPrompt.css';
import {
  PROMPT_DECLINED_VALUE,
  PROMPT_KEY_PREFIX,
  hasOpenModalDialog,
  isStaffArea,
  markPromptDeclined,
  markPrompted,
  promptDay,
  promptDeclined,
  safeLocalStore,
  shouldSkipPrompt,
  type KeyStore,
} from '../../lib/secondFactor/staffPrompt';

export interface StaffTwoFactorPromptDeps {
  /** The signed-in account id, or null. */
  readUserId?: () => Promise<string | null>;
  /** { prompt_enrollment, prompt_declined } from fn_ca_my_second_factor_status. */
  readStatus?: () => Promise<{ prompt_enrollment?: boolean; prompt_declined?: boolean }>;
  /** Persists the account-level permanent opt-out across devices/browsers. */
  declinePrompt?: () => Promise<void>;
  store?: KeyStore | null;
  now?: () => Date;
  mfa?: MfaApi;
  /** Test seam: the path, when rendered outside a router. */
  pathname?: string;
  /** Test seam: subscribe to sign-out events to auto-close the prompt/dialog. */
  subscribeSignOut?: (onSignOut: () => void) => () => void;
}

async function defaultUserId(): Promise<string | null> {
  const { data, error } = await supabase.auth.getSession();
  // Unreadable session: no prompt (the caller treats a throw as "say nothing").
  if (error) throw error;
  return data?.session?.user?.id || null;
}

async function defaultStatus(): Promise<{
  prompt_enrollment?: boolean;
  prompt_declined?: boolean;
}> {
  const { data, error } = await supabase.rpc('fn_ca_my_second_factor_status');
  if (error) throw error;
  return (data || {}) as { prompt_enrollment?: boolean; prompt_declined?: boolean };
}

async function defaultDeclinePrompt(): Promise<void> {
  const { error } = await supabase.rpc('fn_ca_decline_staff_second_factor_prompt');
  if (error) throw error;
}

function defaultSubscribeSignOut(onSignOut: () => void): () => void {
  try {
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || !session?.user?.id) {
        onSignOut();
      }
    });
    return () => {
      try {
        data?.subscription?.unsubscribe();
      } catch {
        /* ignore teardown errors */
      }
    };
  } catch {
    return () => {};
  }
}

export function StaffTwoFactorPromptView({
  readUserId = defaultUserId,
  readStatus = defaultStatus,
  declinePrompt = defaultDeclinePrompt,
  store = safeLocalStore(),
  now = () => new Date(),
  mfa,
  pathname = '',
  subscribeSignOut = defaultSubscribeSignOut,
}: StaffTwoFactorPromptDeps) {
  const [visible, setVisible] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const activeUserIdRef = useRef<string | null>(null);
  const declinedUsersRef = useRef<Set<string>>(new Set());
  const staffArea = isStaffArea(pathname);
  const turn = usePromptTurn('staff-2fa', visible && !dialog);

  useEffect(() => {
    if (!staffArea) {
      setVisible(false);
      return undefined;
    }
    if (visible || dialog || !turn.clear) return undefined;
    let cancelled = false;
    (async () => {
      try {
        if (hasOpenModalDialog()) return;
        const userId = await readUserId();
        if (!userId || cancelled) return;
        const day = promptDay(now());
        if (declinedUsersRef.current.has(userId) || shouldSkipPrompt(store, userId, day)) return;
        const status = await readStatus();
        if (cancelled) return;
        if (status?.prompt_declined === true) {
          declinedUsersRef.current.add(userId);
          markPromptDeclined(store, userId);
          return;
        }
        if (
          status?.prompt_enrollment !== true ||
          declinedUsersRef.current.has(userId) ||
          promptDeclined(store, userId) ||
          hasOpenModalDialog()
        ) {
          return;
        }
        activeUserIdRef.current = userId;
        markPrompted(store, userId, day);
        setVisible(true);
      } catch {
        /* status unreadable: say nothing; Club Settings still offers setup */
      }
    })();
    return () => {
      cancelled = true;
    };
    // Re-checked when the person moves into a staff area or the prompt lane clears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staffArea, pathname, turn.clear]);

  useEffect(() => {
    if (!visible && !dialog) return undefined;
    return subscribeSignOut(() => {
      activeUserIdRef.current = null;
      setVisible(false);
      setDialog(false);
      setDone(null);
    });
  }, [visible, dialog, subscribeSignOut]);

  useEffect(() => {
    if (!visible || !turn.onScreen || dialog) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (hasOpenModalDialog()) return;
      setVisible(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [visible, turn.onScreen, dialog]);

  useEffect(() => {
    if (!visible || dialog || typeof window === 'undefined') return undefined;
    const onStorage = (e: StorageEvent) => {
      const activeUserId = activeUserIdRef.current;
      if (!activeUserId) return;
      if (e.key === PROMPT_KEY_PREFIX + activeUserId && e.newValue === PROMPT_DECLINED_VALUE) {
        declinedUsersRef.current.add(activeUserId);
        setVisible(false);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [visible, dialog]);

  const decline = useCallback(() => {
    const activeUserId = activeUserIdRef.current;
    if (activeUserId) {
      declinedUsersRef.current.add(activeUserId);
      markPromptDeclined(store, activeUserId);
    }
    setVisible(false);
    // Persist cross-device opt-out in the background; local opt-out is already saved.
    void Promise.resolve()
      .then(() => declinePrompt())
      .catch(() => {});
  }, [declinePrompt, store]);

  const turnOn = useCallback(() => {
    setVisible(false);
    setDialog(true);
  }, []);
  const finished = useCallback((token: string | null) => {
    setDialog(false);
    if (token) setDone('Two-Factor Is On For Your Account');
  }, []);

  useEffect(() => {
    if (!done) return undefined;
    const t = setTimeout(() => setDone(null), 4000);
    return () => clearTimeout(t);
  }, [done]);

  return (
    <>
      {visible && turn.onScreen && (
        <div className="arena-workspace staff-2fa-prompt-host">
          <aside
            className="arena-case staff-2fa-prompt"
            role="region"
            aria-labelledby="staff-2fa-prompt-title"
            data-testid="staff-two-factor-prompt"
          >
            <h2 id="staff-2fa-prompt-title" className="arena-section-title">
              Protect Your Club: Turn On Two-Factor
            </h2>
            <p className="staff-2fa-prompt__copy">
              A Code From An Authenticator App On Your Phone Protects Chip Removals, Bank Sends,
              Claim Backs, Role Changes And Agent Terms If Your Password Is Ever Stolen.
            </p>
            <div className="arena-switch arena-ops-primary">
              <button type="button" onClick={turnOn}>
                Turn On
              </button>
              <button type="button" onClick={decline}>
                No
              </button>
            </div>
          </aside>
        </div>
      )}
      {done && (
        <div className="arena-workspace staff-2fa-prompt-host">
          <p className="arena-case staff-2fa-prompt staff-2fa-prompt__done" role="status">
            {done}
          </p>
        </div>
      )}
      {dialog &&
        typeof document !== 'undefined' &&
        createPortal(
          <SecondFactorDialog
            mfa={mfa || (supabase.auth.mfa as unknown as MfaApi)}
            purpose="enrol"
            onDone={finished}
          />,
          document.body
        )}
    </>
  );
}

export default StaffTwoFactorPromptView;
