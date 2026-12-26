import { runWithRequestDeadline } from '../utils/requestDeadline';
import { supabase } from './supabase';

/**
 * The player's own yes or no to low chips texts, kept by World Hub
 * (pages/api/notifications/low-chip-texts.js). The words a player agrees to
 * come from that same answer with their version, and are never written in this
 * repository: the version sent back is always the version that was on screen.
 */
export interface LowChipTexts {
  on: boolean;
  phoneVerified: boolean;
  phoneEnding: string | null;
  wording: { version: string; label: string; terms: string };
}

const ROUTE = '/api/notifications/low-chip-texts';
const TRY_AGAIN = 'Could Not Reach Your Settings. Try Again.';

/** Null unless the answer carries everything a player has to be shown. */
function readAnswer(body: unknown): LowChipTexts | null {
  const b = body as Partial<LowChipTexts> | null;
  const w = b?.wording;
  if (typeof b?.on !== 'boolean' || typeof b.phoneVerified !== 'boolean') return null;
  if (!w?.version || !w.label || !w.terms) return null;
  return {
    on: b.on,
    phoneVerified: b.phoneVerified,
    phoneEnding: b.phoneEnding || null,
    wording: { version: w.version, label: w.label, terms: w.terms },
  };
}

/** Bounded from the session to the last byte, so a stalled phone never waits forever. */
function ask(init: RequestInit = {}): Promise<{ ok: boolean; body: unknown }> {
  return runWithRequestDeadline(async (signal) => {
    const { data, error } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (error || !token) return { ok: false, body: null };
    const res = await fetch(ROUTE, {
      ...init,
      signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    });
    return { ok: res.ok, body: (await res.json().catch(() => null)) as unknown };
  });
}

/** Null when it cannot be read: the choice is then not offered at all. */
export async function readLowChipTexts(): Promise<LowChipTexts | null> {
  try {
    const { ok, body } = await ask();
    return ok ? readAnswer(body) : null;
  } catch {
    return null;
  }
}

/** Records the choice. Throws words the player can read when it was not recorded. */
export async function saveLowChipTexts(on: boolean, wordingVersion: string): Promise<LowChipTexts> {
  const { ok, body } = await ask({
    method: 'POST',
    body: JSON.stringify({ on, wordingVersion }),
  }).catch(() => ({ ok: false, body: null }));
  const saved = ok ? readAnswer(body) : null;
  if (!saved) throw new Error((body as { error?: string } | null)?.error || TRY_AGAIN);
  return saved;
}

/** Shown once in the out-of-chips popup, then left alone this long. */
export const ASK_AGAIN_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
const askedKey = (userId: string) => `low-chip-texts-asked:${userId}`;
const askedHere = new Map<string, number>();

export function rememberAsked(userId: string): void {
  askedHere.set(userId, Date.now());
  try {
    localStorage.setItem(askedKey(userId), String(Date.now()));
  } catch {
    /* Remembered for this visit when the device keeps nothing. */
  }
}

export function wasAskedLately(userId: string): boolean {
  let at = askedHere.get(userId) ?? 0;
  try {
    at = Math.max(at, Number(localStorage.getItem(askedKey(userId))) || 0);
  } catch {
    /* This visit's own memory still answers. */
  }
  return Date.now() - at < ASK_AGAIN_AFTER_MS;
}
