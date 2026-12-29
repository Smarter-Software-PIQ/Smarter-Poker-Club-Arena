import { useCallback, useEffect, useRef, useState } from 'react';
import { useDepositUpdates } from '../../hooks/useDepositUpdates';
import { unreadDeposits } from '../../lib/depositInbox';
import './DepositInbox.css';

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
      generation.current = -1;
    };
  }, [refresh]);
  useDepositUpdates(clubId, refresh);
  return <DepositBadge count={count} />;
}
