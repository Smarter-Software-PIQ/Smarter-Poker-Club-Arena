import { useEffect, useRef } from 'react';
import { masterBus } from '../core/MasterBus';
import { useUserStore } from '../stores/useUserStore';
import { useHeaderDataStore } from '../stores/useHeaderDataStore';
import { useMasterBusBroadcastChannel } from './useMasterBusBroadcastChannel';

/** One account signal for every route, including tables that hide the main header. */
export function HeaderAppearanceSync() {
  const userId = useUserStore((state) => state.user?.id);
  const subscribedOnceRef = useRef(false);
  const hadDisconnectRef = useRef(false);
  const lastUserIdRef = useRef<string | undefined>(userId);
  if (lastUserIdRef.current !== userId) {
    lastUserIdRef.current = userId;
    subscribedOnceRef.current = false;
    hadDisconnectRef.current = false;
  }

  useEffect(() => {
    subscribedOnceRef.current = false;
    hadDisconnectRef.current = false;
    if (!userId) return;
    useHeaderDataStore.getState().loadOnce(userId);
    return () => {
      subscribedOnceRef.current = false;
      hadDisconnectRef.current = false;
      const store = useHeaderDataStore.getState();
      if (store._userId === userId) store.teardown();
    };
  }, [userId]);

  const refresh = () => {
    const store = useHeaderDataStore.getState();
    if (userId && store._userId === userId) {
      masterBus.emit('PROFILE_UPDATED', { userId, updates: {}, source: 'appearance-signal' });
      void store.refreshAppearance();
    }
  };
  useMasterBusBroadcastChannel({
    channelName: userId ? `profile-appearance:${userId}` : null,
    event: 'appearance_changed',
    private: true,
    onPayload: (message) => {
      if ((message as { payload?: { user_id?: unknown } })?.payload?.user_id === userId) refresh();
    },
    onSubscriptionStatus: (status) => {
      if (status === 'SUBSCRIBED') {
        const isInitialCleanSubscribe = !subscribedOnceRef.current && !hadDisconnectRef.current;
        subscribedOnceRef.current = true;
        hadDisconnectRef.current = false;
        if (!isInitialCleanSubscribe) refresh();
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        hadDisconnectRef.current = true;
      }
    },
  });
  return null;
}
