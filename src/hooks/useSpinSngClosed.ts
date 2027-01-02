import { useEffect, useState } from 'react';
import { spinSngClosed } from '../utils/spinSngHours';

const CHECK_MS = 5_000;

/**
 * True while new Spin and Sit & Go seats are not sold. Draws again only when the
 * answer changes, so a table page can hold it without a render every second.
 */
export function useSpinSngClosed(active = true): boolean {
  const [closed, setClosed] = useState(() => active && spinSngClosed());
  useEffect(() => {
    const check = () => setClosed(active && spinSngClosed());
    check();
    if (!active) return;
    const timer = setInterval(check, CHECK_MS);
    return () => clearInterval(timer);
  }, [active]);
  return closed;
}
