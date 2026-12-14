/**
 * A READ THE PAGE'S OWN NAVIGATION CANCELLED IS NOT A FAILURE (2026-11-27).
 *
 * When the document reloads or navigates away, the browser cancels every
 * fetch still in flight, and supabase-js hands the caller an ordinary error:
 * "TypeError: Failed to fetch" (Chrome), "Load failed" (Safari),
 * "NetworkError when attempting to fetch resource" (Firefox), or an
 * AbortError. React never unmounts on a reload, so a component's own
 * unmount/version guard cannot see it, and the catch block reports the
 * cancellation as an error. Post-deploy run 46063424139 failed on exactly
 * that: the Player Record reloaded while MemberAssignAgent was still reading,
 * and `[MemberAssignAgent.load] TypeError: Failed to fetch` was logged.
 *
 * This module records that the document is leaving (beforeunload, then
 * pagehide) so a loader can tell its own page's cancellation from a genuine
 * transport failure. Only a transport-shaped error that arrives while the
 * document is leaving is the page's own doing; every other failure, and every
 * error carrying a server code, is still reported as before.
 */

/** A beforeunload prompt can be cancelled; without a pagehide it lapses. */
const PROVISIONAL_MS = 10_000;

let leaving = false;
let provisionalTimer: ReturnType<typeof setTimeout> | null = null;

function clearProvisional(): void {
  if (provisionalTimer !== null) clearTimeout(provisionalTimer);
  provisionalTimer = null;
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    leaving = true;
    clearProvisional();
    provisionalTimer = setTimeout(() => {
      provisionalTimer = null;
      leaving = false;
    }, PROVISIONAL_MS);
  });
  window.addEventListener('pagehide', () => {
    leaving = true;
    clearProvisional();
  });
  // A page restored from the back/forward cache is live again.
  window.addEventListener('pageshow', () => {
    leaving = false;
    clearProvisional();
  });
}

/** True while this document is reloading or navigating away. */
export function isDocumentLeaving(): boolean {
  return leaving;
}

/**
 * A failure that never reached the server: no code, only the browser's transport text.
 *
 * A WRAPPED TRANSPORT FAILURE IS STILL ONE (2026-12-11). A caller that turns a
 * failed read into a player-facing message keeps the original as `cause`
 * (src/components/member-rewards/memberRewards.ts rewardsRpc). Without
 * following it, the smoke check "No console errors on critical pages" logged
 * "Daily Rewards Are Temporarily Unavailable" for the daily-rewards read its
 * own navigation cancelled, in two client certificates, while the API answered
 * every sp_daily_rewards_v1 call 200. One level of cause is read, only when the
 * wrapper itself carries no server code.
 */
export function isTransportFailure(error: unknown, depth = 0): boolean {
  try {
    if (!error || typeof error !== 'object') return false;
    const e = error as { code?: unknown; name?: unknown; message?: unknown; cause?: unknown };
    if (typeof e.code === 'string' && e.code !== '' && e.code !== '20') return false;
    if (e.name === 'AbortError') return true;
    const message = typeof e.message === 'string' ? e.message : '';
    if (
      /failed to fetch|load failed|networkerror when attempting|network connection was lost|fetch is aborted|signal is aborted|aborterror/i.test(
        message
      )
    )
      return true;
    return depth === 0 && e.cause !== undefined && e.cause !== error
      ? isTransportFailure(e.cause, 1)
      : false;
  } catch {
    return false;
  }
}

/** The read was cancelled by this page's own reload or navigation. */
export function wasCancelledByLeavingPage(error: unknown): boolean {
  return leaving && isTransportFailure(error);
}
