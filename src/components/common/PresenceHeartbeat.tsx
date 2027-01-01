/**
 * The presence heartbeat's one mount point (App.tsx). Renders nothing.
 * Lazy-loaded so the heartbeat never enters the entry chunk every player
 * downloads before first paint. See src/lib/presenceHeartbeat.ts.
 */
import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { usePresenceHeartbeat } from '../../hooks/usePresenceHeartbeat';
import {
  arenaLocation,
  currentPresenceScene,
  gestureClaims,
  isIdle,
  onPresenceSceneChange,
  PRESENCE_WINDOW_ID,
  readFocus,
  reportPresenceLocation,
  windowMayReport,
  writeFocus,
} from '../../lib/presenceLocation';
import { useUserStore } from '../../stores/useUserStore';

const INPUTS = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel', 'scroll'] as const;
const LISTEN = { passive: true, capture: true } as const;

function focusStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** One id per window (per document): a route change must not change it. */
const WINDOW_ID = PRESENCE_WINDOW_ID;
let lastInput = Date.now();

export default function PresenceHeartbeat(): null {
  const userId = useUserStore((state) => state.user?.id);
  usePresenceHeartbeat(userId);
  /* Where this account is, for its club's Player Management (Dan,
     2026-12-31). The rules are src/lib/presenceLocation.ts; this wires them
     to the browser exactly as the World Hub wires its own: the route and the
     table page's scene, the last input (for idle), and which window the
     person is looking at (only that one reports). */
  const { pathname } = useLocation();
  const pathRef = useRef(pathname);
  const settleRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    pathRef.current = pathname;
    settleRef.current?.();
  }, [pathname]);
  useEffect(() => {
    if (!userId) return;
    let stopped = false;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const visible = () => document.visibilityState !== 'hidden';
    // A hub page fills the active tab: it is a window of its own and reports itself.
    const silent = () => arenaLocation(pathRef.current, currentPresenceScene()) === null;
    let wasSilent = silent();
    const mine = () => readFocus(focusStorage())?.id === WINDOW_ID;
    const claim = () => {
      if (visible() && !silent()) writeFocus(focusStorage(), WINDOW_ID, Date.now());
    };
    const release = () => {
      if (mine()) writeFocus(focusStorage(), WINDOW_ID, 0);
    };
    const say = () => {
      if (stopped || !visible()) return;
      const now = Date.now();
      void reportPresenceLocation(userId, pathRef.current, {
        idle: isIdle(lastInput, now),
        mayReport: windowMayReport(readFocus(focusStorage()), WINDOW_ID, now),
      }).then((said) => {
        // The window that reports keeps its claim fresh while it is looked at.
        if (said && !stopped && mine()) claim();
      });
    };
    const settleThenSay = () => {
      clearTimeout(settle);
      settle = setTimeout(say, 2_000);
    };
    settleRef.current = settleThenSay;
    const onInput = (event: Event) => {
      const at = Date.now();
      if (at - lastInput < 1_000) return;
      const wasIdle = isIdle(lastInput, at);
      lastInput = at;
      if (silent()) return;
      const record = readFocus(focusStorage());
      const taken = event.type !== 'scroll' && (!record || record.id !== WINDOW_ID);
      if (gestureClaims(event.type, record, WINDOW_ID, at)) claim();
      if (wasIdle || taken) say();
    };
    const onFocus = () => {
      claim();
      say();
    };
    const onVisibility = () => {
      if (visible()) return onFocus();
      // Hidden: give the claim up so another window does not wait it out.
      release();
    };
    // A table taken or left, or a hub page opened in or closed from the active tab.
    const onScene = () => {
      const nowSilent = silent();
      if (nowSilent) release();
      // Leaving a hub tab is this person's own tap in this window.
      else if (wasSilent) claim();
      wasSilent = nowSilent;
      settleThenSay();
    };
    if (visible() && document.hasFocus()) claim();
    settleThenSay();
    // Short tick: the reporter decides whether anything changed (idle began,
    // the resend window passed); an unchanged tick sends nothing.
    const tick = setInterval(say, 15_000);
    const offScene = onPresenceSceneChange(onScene);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    INPUTS.forEach((type) => window.addEventListener(type, onInput, LISTEN));
    return () => {
      stopped = true;
      settleRef.current = null;
      clearTimeout(settle);
      clearInterval(tick);
      offScene();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      INPUTS.forEach((type) => window.removeEventListener(type, onInput, LISTEN));
    };
  }, [userId]);
  return null;
}
