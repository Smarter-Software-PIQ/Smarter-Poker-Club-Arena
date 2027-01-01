import { useEffect, useState } from 'react';
import {
  fetchTriviaLiveBannerSnapshot,
  TRIVIA_ACTIVE_ROUND_POLL_MS,
  TRIVIA_IDLE_POLL_MS,
  type TriviaBannerSnapshot,
} from './triviaLiveBannerModel';

// One schedule read for the Arena reminder and any mounted club lobby.
function startFeed(signedIn: boolean) {
  const listeners = new Set<(value: TriviaBannerSnapshot | null) => void>();
  let snapshot: TriviaBannerSnapshot | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  function publish(value: TriviaBannerSnapshot | null) {
    snapshot = value;
    listeners.forEach((notify) => notify(value));
  }
  async function refresh() {
    clearTimeout(timer);
    if (document.hidden) {
      publish(null);
      return;
    }
    if (busy) return;
    busy = true;
    const next = await fetchTriviaLiveBannerSnapshot({ signedIn });
    busy = false;
    if (!listeners.size || document.hidden) return;
    publish(next);
    const entered = next.event?.viewer?.entered;
    const live = entered && next.event?.state === 'live';
    const opens = live ? next.myRun?.current?.opensAt : next.event?.startsAt;
    const untilOpen = Date.parse(opens ?? '') - Date.now() - next.serverOffsetMs;
    let wait = live ? TRIVIA_ACTIVE_ROUND_POLL_MS : TRIVIA_IDLE_POLL_MS;
    if (entered && untilOpen > 0) wait = Math.min(wait, untilOpen + 400);
    if (entered && !live && untilOpen <= 0) wait = TRIVIA_ACTIVE_ROUND_POLL_MS;
    timer = setTimeout(refresh, wait);
  }
  return {
    subscribe(notify: (value: TriviaBannerSnapshot | null) => void) {
      listeners.add(notify);
      notify(snapshot);
      if (listeners.size === 1) {
        document.addEventListener('visibilitychange', refresh);
        window.addEventListener('focus', refresh);
        void refresh();
      }
      return () => {
        listeners.delete(notify);
        if (listeners.size) return false;
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', refresh);
        window.removeEventListener('focus', refresh);
        return true;
      };
    },
  };
}

const feeds = new Map<string, ReturnType<typeof startFeed>>();
export function useTriviaSnapshot(signedIn: boolean, userId: string | null) {
  const key = signedIn ? 'player:' + userId : 'guest';
  const [state, setState] = useState<{ key: string; value: TriviaBannerSnapshot | null }>();
  useEffect(() => {
    const feed = feeds.get(key) ?? startFeed(signedIn);
    feeds.set(key, feed);
    const unsubscribe = feed.subscribe((value) => setState({ key, value }));
    return () => {
      if (unsubscribe()) feeds.delete(key);
    };
  }, [key, signedIn]);
  return state?.key === key ? state.value : null;
}
