/**
 * "PROTECT YOUR CLUB: TURN ON TWO-FACTOR" (2026-12-11, security wave 2).
 *
 * A club owner, co-owner or admin who opens a staff area (Club Settings,
 * Operations, Finance, Control, Members, the Cashier, Club Data, Applicants,
 * Agents, Table Management, Change History, Roster Export, Settlement, Admin)
 * and has no verified authenticator factor sees this once per day
 * (America/Chicago day, per account, on this device). It never blocks the
 * page: a thin #SmarterDesign case pinned above the footer with Turn On and
 * Later. Turn On opens the same enrolment dialog the staff doors and Club
 * Settings use (SecondFactorDialog); Later hides it until tomorrow.
 *
 * Whether to show it comes from fn_ca_my_second_factor_status() (migration
 * 20261211030036), which only ever describes the caller: `prompt_enrollment`
 * is true for a staff account with no verified factor.
 */
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '../../lib/supabase';
import { SecondFactorDialog } from './SecondFactorDialog';
import type { MfaApi } from '../../lib/secondFactor/totp';
import '../lobby/ArenaWorkspace.css';
import '../ops/ArenaOps.css';
import './StaffTwoFactorPrompt.css';

/** The staff areas, by path (the same list StaffTwoFactorPromptGate.tsx lazy-loads this file for). */
export const STAFF_AREA =
  /^\/(?:clubs\/[^/]+\/(?:operations|finance|control|members|settings|cashier|data|applicants|agents|table-management|change-history|roster-export|settlement|agent-dashboard)|cashier|admin|agent-management)(?:\/|$)/;

export function isStaffArea(pathname: string): boolean {
  return STAFF_AREA.test(String(pathname || ''));
}

/** The calendar day in Chicago, YYYY-MM-DD: the prompt shows at most once per day. */
export function promptDay(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export const PROMPT_KEY_PREFIX = 'ca.staffTwoFactorPrompt.';

type KeyStore = Pick<Storage, 'getItem' | 'setItem'>;

export function promptedToday(store: KeyStore | null, userId: string, day: string): boolean {
  try {
    return store?.getItem(PROMPT_KEY_PREFIX + userId) === day;
  } catch {
    return false;
  }
}

export function markPrompted(store: KeyStore | null, userId: string, day: string): void {
  try {
    store?.setItem(PROMPT_KEY_PREFIX + userId, day);
  } catch {
    /* private mode: it may show again, which is harmless */
  }
}

export interface StaffTwoFactorPromptDeps {
  /** The signed-in account id, or null. */
  readUserId?: () => Promise<string | null>;
  /** { prompt_enrollment } from fn_ca_my_second_factor_status. */
  readStatus?: () => Promise<{ prompt_enrollment?: boolean }>;
  store?: KeyStore | null;
  now?: () => Date;
  mfa?: MfaApi;
  /** Test seam: the path, when rendered outside a router. */
  pathname?: string;
}

async function defaultUserId(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data?.session?.user?.id || null;
}

async function defaultStatus(): Promise<{ prompt_enrollment?: boolean }> {
  const { data, error } = await supabase.rpc('fn_ca_my_second_factor_status');
  if (error) throw error;
  return (data || {}) as { prompt_enrollment?: boolean };
}

function localStore(): KeyStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function StaffTwoFactorPromptView({
  readUserId = defaultUserId,
  readStatus = defaultStatus,
  store = localStore(),
  now = () => new Date(),
  mfa,
  pathname = '',
}: StaffTwoFactorPromptDeps) {
  const [visible, setVisible] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const staffArea = isStaffArea(pathname);

  useEffect(() => {
    if (!staffArea || visible || dialog) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const userId = await readUserId();
        if (!userId || cancelled) return;
        const day = promptDay(now());
        if (promptedToday(store, userId, day)) return;
        const status = await readStatus();
        if (cancelled || status?.prompt_enrollment !== true) return;
        markPrompted(store, userId, day);
        setVisible(true);
      } catch {
        /* status unreadable: say nothing; Club Settings still offers setup */
      }
    })();
    return () => {
      cancelled = true;
    };
    // Re-checked when the person moves into a staff area.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staffArea, pathname]);

  const later = useCallback(() => setVisible(false), []);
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
      {visible && (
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
              <button type="button" onClick={later}>
                Later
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
