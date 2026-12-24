/**
 * THE ALL IN SQUEEZE, BOUGHT FOR A SESSION (owner-approved 2026-12-22).
 *
 * A player the VIP features are not open to can buy the squeeze for one session.
 * public.fn_purchase_feature_v2 charges the 'all_in_squeeze' row of
 * feature_pricing and writes one feature_purchases row with an end time; this
 * hook reads that row. True only while the server says a session is running: a
 * read that failed keeps what was known and never opens anything.
 *
 * `enabled` false reads nothing. Pass false for a viewer the entitlement already
 * covers (useVIPStatus), and while that answer is unknown.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { reportError } from '../utils/errorReporter';

export const SQUEEZE_FEATURE = 'all_in_squeeze';

export function useSqueezeSession(userId: string | null | undefined, enabled: boolean): boolean {
  const reader = enabled && userId ? userId : null;
  const [session, setSession] = useState<{ userId: string; endsAt: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const requestRef = useRef(0);

  const read = useCallback(async () => {
    if (!reader) return;
    const request = ++requestRef.current;
    try {
      const { data, error } = await supabase
        .from('feature_purchases')
        .select('expires_at')
        .eq('user_id', reader)
        .eq('feature', SQUEEZE_FEATURE)
        .gt('expires_at', new Date().toISOString())
        .order('expires_at', { ascending: false })
        .limit(1);
      if (error) throw error;
      if (request !== requestRef.current) return;
      const endsAt = Date.parse(String(data?.[0]?.expires_at ?? ''));
      setNow(Date.now());
      setSession(Number.isFinite(endsAt) ? { userId: reader, endsAt } : null);
    } catch (err) {
      reportError(err, 'useSqueezeSession.read');
    }
  }, [reader]);

  useEffect(() => {
    if (!reader) return undefined;
    void read();
    const unsubscribe = masterBus.subscribe('ENTITLEMENTS_CHANGED', (event) => {
      if (event.payload.userId === reader && event.payload.assetId === SQUEEZE_FEATURE) void read();
    });
    return () => {
      requestRef.current += 1;
      unsubscribe();
    };
  }, [read, reader]);

  const endsAt = session !== null && session.userId === reader ? session.endsAt : null;
  useEffect(() => {
    if (endsAt === null) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, endsAt - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [endsAt]);

  return endsAt !== null && endsAt > now;
}
