import type { ClubWorkspaceValue } from '../contexts/ClubWorkspaceContext';
import { IS_NATIVE_BUILD } from './appBase';
import { supabase } from './supabase';

interface TutorialHost {
  open(options: {
    club: boolean;
    signal: AbortSignal;
    claim?: () => Promise<boolean>;
    onClose: () => void;
  }): Promise<boolean>;
}

declare global {
  interface Window {
    SmarterFirstTable?: TutorialHost;
  }
}

let loading: Promise<TutorialHost> | undefined;
export function loadHost(): Promise<TutorialHost> {
  if (window.SmarterFirstTable?.open) return Promise.resolve(window.SmarterFirstTable);
  if (loading) return loading;
  loading = new Promise<TutorialHost>((resolve, reject) => {
    const script = document.createElement('script');
    const finish = () => {
      clearTimeout(timer);
      script.onload = script.onerror = null;
      script.remove();
      if (window.SmarterFirstTable?.open) resolve(window.SmarterFirstTable);
      else reject(new Error('Poker tutorial unavailable'));
    };
    const timer = window.setTimeout(finish, 10000);
    script.onload = script.onerror = finish;
    script.src = '/first-table/host.js';
    document.head.appendChild(script);
  }).finally(() => {
    loading = undefined;
  });
  return loading;
}

interface Admission {
  request: Promise<boolean>;
  displayed: boolean;
}
const pending = new Map<string, Admission>();
const answered = new Set<string>();
const marker = (account: string) => `sp:tour:v1:poker:${account}`;

export function alreadyAnswered(account: string): boolean {
  if (answered.has(account)) return true;
  try {
    return localStorage.getItem(marker(account)) === '1';
  } catch {
    return false;
  }
}

// The Hub owns admission across tabs and devices. Finish a submitted claim even
// if React replaces the view. Only the still-current view can show the answer.
async function requestAdmission(account: string, current: () => boolean): Promise<boolean> {
  const {
    data: { session },
    error,
  } = await supabase.auth.getSession();
  if (error || !session?.access_token || session.user.id !== account || !current()) return false;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 8000);
  try {
    const result = await fetch('/api/hub/claim-tutorial', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ world: 'poker' }),
      redirect: 'error',
      signal: controller.signal,
    });
    if (result.status !== 200) return false;
    const response = await result.json();
    if (typeof response?.admitted !== 'boolean') return false;
    answered.add(account);
    try {
      localStorage.setItem(marker(account), '1');
    } catch {
      // Private browsing still deduplicates within this document.
    }
    return response.admitted;
  } finally {
    clearTimeout(timeout);
  }
}

export async function claim(account: string, current: () => boolean): Promise<boolean> {
  if (!current() || alreadyAnswered(account)) return false;
  let admission = pending.get(account);
  if (!admission) {
    admission = {
      request: requestAdmission(account, current).finally(() => pending.delete(account)),
      displayed: false,
    };
    pending.set(account, admission);
  }
  if (!(await admission.request) || admission.displayed || !current()) return false;
  admission.displayed = true;
  return true;
}

export function canWatchTutorial(pathname: string): boolean {
  return (
    !IS_NATIVE_BUILD &&
    typeof document !== 'undefined' &&
    !/^\/table(?:\/|$)/.test(pathname) &&
    !(Number(document.body.dataset.caLiveTables) > 0)
  );
}

export function isClubLanding(
  pathname: string,
  workspace: Pick<ClubWorkspaceValue, 'isMember' | 'isStale' | 'membershipStatus'>
): boolean {
  return (
    /^\/clubs\/[^/]+(?:\/lobby)?\/?$/.test(pathname) &&
    workspace.isMember &&
    !workspace.isStale &&
    ['active', 'approved'].includes(workspace.membershipStatus ?? '')
  );
}
