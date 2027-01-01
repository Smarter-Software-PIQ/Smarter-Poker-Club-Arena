/**
 * Reads the server's refund promise for a waiting private match: on arrival,
 * when a seat fills or empties, when a maintenance break starts or ends, when
 * the phone comes back online or the page comes back on screen, and once when
 * the promised time passes. Never on a timer loop; the table's own roster read
 * is what sees the match start or end.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  readPrivateMatchPromise,
  refundRemainingMs,
  type PrivateMatchPromise,
} from '../lib/privateMatchWait';

export interface PrivateMatchWait {
  promise: PrivateMatchPromise | null;
  status: 'loading' | 'ready' | 'unavailable' | 'error';
  online: boolean;
  reload: () => void;
}

export function usePrivateMatchWait(
  tournamentId: string | null | undefined,
  active: boolean,
  seatedCount: number,
  maintenance: boolean
): PrivateMatchWait {
  const [promise, setPromise] = useState<PrivateMatchPromise | null>(null);
  const [status, setStatus] = useState<PrivateMatchWait['status']>('loading');
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  const [asked, setAsked] = useState(0);
  const reload = useCallback(() => setAsked((n) => n + 1), []);
  const shownForRef = useRef<string | null>(null);

  useEffect(() => {
    if (!active || !tournamentId) return;
    let cancelled = false;
    if (shownForRef.current !== tournamentId) {
      shownForRef.current = tournamentId;
      setPromise(null);
      setStatus('loading');
    }
    void readPrivateMatchPromise(tournamentId)
      .catch(() => ({ ok: false as const, unavailable: false }))
      .then((read) => {
        if (cancelled) return;
        if (read.ok) {
          setPromise(read.promise);
          setStatus('ready');
        } else if (read.unavailable) {
          setPromise(null);
          setStatus('unavailable');
        } else {
          // A failed read never blanks a promise already on screen: the instant still stands.
          setStatus((prev) => (prev === 'ready' ? 'ready' : 'error'));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [tournamentId, active, seatedCount, maintenance, asked]);

  useEffect(() => {
    if (!active) return;
    const onOnline = () => {
      setOnline(true);
      reload();
    };
    const onOffline = () => setOnline(false);
    const onVisible = () => {
      if (document.visibilityState === 'visible') reload();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [active, reload]);

  useEffect(() => {
    const left = active ? refundRemainingMs(promise, Date.now()) : null;
    if (left === null || left === 0) return;
    const timer = window.setTimeout(reload, left + 1500);
    return () => window.clearTimeout(timer);
  }, [active, promise, reload]);

  return { promise, status, online, reload };
}
