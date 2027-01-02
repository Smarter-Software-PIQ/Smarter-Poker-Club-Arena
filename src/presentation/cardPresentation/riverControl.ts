import { useSyncExternalStore } from 'react';
import { deadlineSignal } from '../../utils/runningDeadline';
import { supabase } from '../../lib/supabase';

export interface RiverControl {
  enabled: boolean;
  revision: number;
}

// One read per active tab, independent of hand count or number of tables.
// A failed read falls back to the original board. A recovery can only affect
// a future deal. Do not change a player's saved preference.
let current: RiverControl | null = null;
let sequence = 0;
const subscribers = new Set<() => void>();
let interval: ReturnType<typeof setInterval> | undefined;
function publish(next: RiverControl | null) {
  if (current?.revision === next?.revision && current?.enabled === next?.enabled) return;
  current = next;
  for (const notify of subscribers) notify();
}
export async function refreshRiverControl(change?: RiverControl): Promise<boolean> {
  const ticket = ++sequence;
  try {
    const { data, error } = await supabase
      .rpc(
        'fn_ca_river_peel_control',
        change
          ? {
              p_enabled: change.enabled,
              p_revision: change.revision,
            }
          : {}
      )
      .abortSignal(deadlineSignal(8000));
    if (ticket !== sequence) return false;
    if (
      error ||
      typeof data?.enabled !== 'boolean' ||
      !Number.isSafeInteger(data.revision) ||
      data.revision < 1 ||
      (change && (data.enabled !== change.enabled || data.revision !== change.revision + 1))
    ) {
      publish(null);
      return false;
    }
    publish({ enabled: data.enabled, revision: data.revision });
    return true;
  } catch {
    if (ticket === sequence) publish(null);
    return false;
  }
}
function onVisibility() {
  if (!document.hidden) void refreshRiverControl();
}
function subscribe(notify: () => void) {
  subscribers.add(notify);
  if (subscribers.size === 1) {
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    interval = setInterval(onVisibility, 60_000);
  }
  return () => {
    subscribers.delete(notify);
    if (!subscribers.size) {
      sequence++;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      current = null;
    }
  };
}
const idle = () => () => {};
const snapshot = () => current;
const unavailable = () => null;
export function useRiverControl(active: boolean) {
  return useSyncExternalStore(
    active ? subscribe : idle,
    active ? snapshot : unavailable,
    unavailable
  );
}
