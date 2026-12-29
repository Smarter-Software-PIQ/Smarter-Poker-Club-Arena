import type { ClubWorkspaceValue } from '../contexts/ClubWorkspaceContext';
import { IS_NATIVE_BUILD } from './appBase';
import { supabase } from './supabase';

// Use the Hub's canonical device names for the controls, catalog keys and
// playback title so a swapped lesson cannot teach the wrong browser steps.
export const INSTALL_PLATFORMS = ['iPhone', 'Android'] as const;
export type InstallPlatform = (typeof INSTALL_PLATFORMS)[number];
interface InstallLesson {
  title: string;
  steps: {
    key: string;
    img: string;
    rect: number[];
    label: string;
    words: string;
    ms: number;
  }[];
}

// These lessons are public, read-only guides. A missing or malformed catalog
// must never turn a manual install request into the first-login poker lesson.
export async function loadInstallLesson(
  platform: InstallPlatform,
  signal: AbortSignal
): Promise<InstallLesson> {
  const request = new AbortController();
  const cancel = () => request.abort();
  if (signal.aborted) cancel();
  signal.addEventListener('abort', cancel, { once: true });
  const timer = window.setTimeout(cancel, 10000);
  try {
    const result = await fetch('/first-table/install.json?v=1', {
      credentials: 'omit',
      redirect: 'error',
      signal: request.signal,
    });
    if (result.status !== 200) throw new Error('Installation guide unavailable');
    const lesson: InstallLesson | undefined = (await result.json())?.[
      `arena-${platform.toLowerCase()}`
    ];
    const asset = /^install-[a-z0-9-]+$/;
    if (
      !lesson ||
      lesson.title !== `${platform} Web App` ||
      !Array.isArray(lesson.steps) ||
      !lesson.steps.length ||
      !lesson.steps.every(
        (step) =>
          step &&
          typeof step.key === 'string' &&
          asset.test(step.key) &&
          typeof step.img === 'string' &&
          asset.test(step.img) &&
          Array.isArray(step.rect) &&
          step.rect.length === 4 &&
          step.rect.every(Number.isFinite) &&
          step.rect[2] > 0 &&
          step.rect[3] > 0 &&
          typeof step.label === 'string' &&
          step.label.trim() &&
          typeof step.words === 'string' &&
          step.words.trim() &&
          Number.isFinite(step.ms) &&
          step.ms > 0
      )
    )
      throw new Error('Invalid installation guide');
    return lesson;
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

interface TutorialHost {
  open(options: {
    club: boolean;
    lesson?: InstallLesson;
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
    script.src = '/first-table/host.js?v=5';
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
