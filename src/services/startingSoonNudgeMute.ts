/*
 * HAS THIS PLAYER TURNED TOURNAMENT STARTING NOTIFICATIONS OFF? (2026-12-31)
 *
 * The starting-soon nudge (lib/startingSoonNudge) asks before it speaks. The
 * answer is the same switch the Notifications page writes, read the way the
 * bell reads it. `null` is "could not tell", and the nudge stays quiet on it:
 * a type a player turned off stays off, and a guess is not a reading.
 */
import { supabase } from '../lib/supabase';
import { fetchNotificationSwitches } from '../lib/notificationTypeMute';
import { STARTING_SOON_MUTE_KEY, type MuteAnswer } from '../lib/startingSoonNudge';

const TRUST_MS = 10 * 60_000;
let cached: { userId: string; answer: boolean; at: number } | null = null;

/** Test seam. */
export function resetStartingSoonMuteCache(): void {
  cached = null;
}

export async function readStartingSoonMuted(
  userId: string,
  now: number = Date.now()
): Promise<MuteAnswer> {
  if (!userId) return null;
  if (cached && cached.userId === userId && now - cached.at < TRUST_MS) return cached.answer;
  try {
    const { data, error } = await supabase.auth.getSession();
    const session = data?.session;
    if (error || !session?.access_token || session.user?.id !== userId) return null;
    const switches = await fetchNotificationSwitches(session.access_token);
    const answer = switches.off.has(STARTING_SOON_MUTE_KEY);
    cached = { userId, answer, at: now };
    return answer;
  } catch {
    return null;
  }
}
