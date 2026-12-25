import { useEffect, useMemo, useState } from 'react';
import { TICKETS_CHANGED_EVENT } from './useHeldTicketCount';
import { readRecipientTickets, type TicketBalance } from '../services/CashierRecipientTickets';
import { reportError } from '../utils/errorReporter';

type Balances = Map<string, TicketBalance | null>;

// Same visible 25-member pages and refresh triggers as the Cashier roster.
// Missing means loading. A failed page stays explicitly unavailable.
export function useRecipientTickets(
  clubId: string | null,
  viewer: string | undefined,
  visibleIds: string,
  roster: unknown
) {
  const [version, refresh] = useState(0);
  const scope = useMemo(
    () => ({ clubId, viewer, visibleIds, roster, version }),
    [clubId, viewer, visibleIds, roster, version]
  );
  const [snapshot, setSnapshot] = useState<{ scope: typeof scope; rows: Balances }>();
  useEffect(() => {
    if (!clubId || !viewer) return;
    const changed = () => refresh((n) => n + 1);
    const visible = () => {
      if (document.visibilityState === 'visible') changed();
    };
    window.addEventListener(TICKETS_CHANGED_EVENT, changed);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener(TICKETS_CHANGED_EVENT, changed);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [clubId, viewer]);
  useEffect(() => {
    if (!scope.clubId || !scope.viewer) return;
    const club = scope.clubId;
    let active = true;
    void (async () => {
      const ids: string[] = JSON.parse(scope.visibleIds);
      const rows: Balances = new Map();
      for (let i = 0; i < ids.length && active; i += 25) {
        const batch = ids.slice(i, i + 25);
        try {
          const { balances } = await readRecipientTickets(club, batch);
          for (const b of balances) rows.set(b.user_id, b);
        } catch (error) {
          if (!active) return;
          reportError(error, 'CashierTradePage.recipientTickets');
          for (const id of batch) rows.set(id, null);
        }
        if (active) setSnapshot({ scope, rows: new Map(rows) });
      }
    })();
    return () => {
      active = false;
    };
  }, [scope]);
  return { scope, rows: snapshot?.scope === scope ? snapshot.rows : undefined };
}
