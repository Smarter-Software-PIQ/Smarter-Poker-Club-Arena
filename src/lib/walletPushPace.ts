/** Between two announcements of pushed balances in one tab. */
export const WALLET_PUSH_EVERY_MS = 5_000;

/**
 * Announce pushed balances: the first at once, then at most one every WALLET_PUSH_EVERY_MS, and
 * always one after the last push. A hidden tab announces once, when it is shown again.
 */
export function paceWalletPushes(announce: () => void): { push: () => void; stop: () => void } {
  let waiting = false;
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const run = () => {
    if (!waiting || document.visibilityState === 'hidden') return;
    const wait = last + WALLET_PUSH_EVERY_MS - Date.now();
    if (wait > 0) {
      timer ??= setTimeout(() => {
        timer = null;
        run();
      }, wait);
      return;
    }
    waiting = false;
    last = Date.now();
    announce();
  };
  document.addEventListener('visibilitychange', run);
  return {
    push: () => {
      waiting = true;
      run();
    },
    stop: () => {
      document.removeEventListener('visibilitychange', run);
      if (timer) clearTimeout(timer);
      timer = null;
      waiting = false;
    },
  };
}
