/**
 * WHERE THIS CLUB'S ONLINE MEMBERS ARE (Dan, 2026-12-31)
 *
 * One read per open roster per minute, on the presence clock
 * (PRESENCE_RECHECK_MS), never a roster re-read. The answer comes from
 * `ca_club_online_locations`, which lists a viewer only the members the live
 * seats would list them. A hidden tab does not read; it reads when it returns.
 */
import { supabase } from './supabase';
import { PRESENCE_RECHECK_MS } from './profilePresence';
import { reportError } from '../utils/errorReporter';

export const ONLINE_LOCATIONS_RPC = 'ca_club_online_locations';

/** user id to "World Hub · Trivia". */
export type OnlineLocations = ReadonlyMap<string, string>;

/** A four-second bound where the client offers one (the roster's own pattern). */
function bounded<T>(request: T): T {
  const withSignal = request as { abortSignal?: (signal: AbortSignal) => T };
  return typeof withSignal.abortSignal === 'function'
    ? withSignal.abortSignal(AbortSignal.timeout(4000))
    : request;
}

export async function readClubOnlineLocations(clubId: string): Promise<OnlineLocations> {
  const { data, error } = await bounded(supabase.rpc(ONLINE_LOCATIONS_RPC, { p_club_id: clubId }));
  if (error) throw error;
  const out = new Map<string, string>();
  if (!Array.isArray(data)) return out;
  for (const row of data as { user_id?: unknown; area?: unknown; page?: unknown }[]) {
    if (!row || typeof row !== 'object') continue;
    if (typeof row.user_id !== 'string' || typeof row.area !== 'string') continue;
    if (typeof row.page !== 'string' || !row.area.trim() || !row.page.trim()) continue;
    out.set(row.user_id, `${row.area.trim()} \u00b7 ${row.page.trim()}`);
  }
  return out;
}

const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

export function watchClubOnlineLocations(
  clubId: string,
  listener: (answer: OnlineLocations) => void
): () => void {
  let stopped = false;
  let seq = 0;
  const ask = () => {
    if (stopped || hidden()) return;
    const mine = ++seq;
    readClubOnlineLocations(clubId).then(
      (answer) => {
        if (!stopped && mine === seq) listener(answer);
      },
      (cause) => reportError(cause, 'clubOnlineLocations.ask')
    );
  };
  const onVisibility = () => {
    if (!hidden()) ask();
  };
  ask();
  const timer = setInterval(ask, PRESENCE_RECHECK_MS);
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
