import { useCallback, useEffect, useRef, useState } from 'react';
import { masterBus } from '../../core/MasterBus';
import { unreadDeposits } from '../../lib/depositInbox';
import './DepositInbox.css';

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

export function DepositBadge({ count }: { count: number }) {
  if (!count) return null;
  return (
    <span className="deposit-unread" aria-label={`${count} Unread Deposit Requests`}>
      {count > 99 ? '99+' : count}
    </span>
  );
}

/** Hidden owner panels and the lobby fetch only the unread count. No names,
 * notes or other private request details are preloaded on the player page. */
export function UnreadDepositBadge({ clubId }: { clubId: string }) {
  const [count, setCount] = useState(0);
  const generation = useRef(0);
  const refresh = useCallback(() => {
    const ticket = ++generation.current;
    unreadDeposits(clubId).then(
      (n) => {
        if (generation.current === ticket) setCount(n);
      },
      () => {
        if (generation.current === ticket) setCount(0);
      }
    );
  }, [clubId]);
  useEffect(() => {
    refresh();
    return () => {
      generation.current++;
    };
  }, [refresh]);
  useDepositUpdates(clubId, refresh);
  return <DepositBadge count={count} />;
}
