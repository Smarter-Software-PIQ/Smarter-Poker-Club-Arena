import { useEffect } from 'react';
import { masterBus } from '../core/MasterBus';

/** Server counts only. Closing a tab, reconnecting, or receiving an alert
 * never infers a read or changes a request. */
export function useDepositUpdates(clubId: string, refresh: () => void) {
  useEffect(() => {
    const visible = () => {
      if (document.visibilityState !== 'hidden') refresh();
    };
    const off = masterBus.subscribe('NOTIFICATION_RECEIVED', ({ payload }) => {
      const data = payload.notification?.data as Record<string, unknown> | undefined;
      if (data?.club_id === clubId && data.source === 'promo_deposit_request') visible();
    });
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', visible);
    window.addEventListener('focus', visible);
    return () => {
      off();
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', visible);
      window.removeEventListener('focus', visible);
    };
  }, [clubId, refresh]);
}
