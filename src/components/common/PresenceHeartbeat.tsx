/**
 * The presence heartbeat's one mount point (App.tsx). Renders nothing.
 * Lazy-loaded so the heartbeat never enters the entry chunk every player
 * downloads before first paint. See src/lib/presenceHeartbeat.ts.
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { usePresenceHeartbeat } from '../../hooks/usePresenceHeartbeat';
import { LOCATION_RESEND_MS, reportPresenceLocation } from '../../lib/presenceLocation';
import { useUserStore } from '../../stores/useUserStore';

export default function PresenceHeartbeat(): null {
  const userId = useUserStore((state) => state.user?.id);
  usePresenceHeartbeat(userId);
  /* Where this account is, for its club's Player Management (Dan,
     2026-12-31). Said a moment after a page settles, then on the resend
     clock while the tab is visible (src/lib/presenceLocation.ts). */
  const { pathname } = useLocation();
  useEffect(() => {
    if (!userId) return;
    const say = () => {
      if (document.visibilityState === 'hidden') return;
      void reportPresenceLocation(userId, pathname);
    };
    const settle = setTimeout(say, 2_000);
    const resend = setInterval(say, LOCATION_RESEND_MS);
    document.addEventListener('visibilitychange', say);
    return () => {
      clearTimeout(settle);
      clearInterval(resend);
      document.removeEventListener('visibilitychange', say);
    };
  }, [userId, pathname]);
  return null;
}
