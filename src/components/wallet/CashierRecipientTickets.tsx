import { useEffect, useId, useMemo, useState } from 'react';
import { TICKETS_CHANGED_EVENT } from '../../hooks/useHeldTicketCount';
import {
  readRecipientTickets,
  type TicketBalance,
  type TicketStatus,
} from '../../services/CashierRecipientTickets';
import { formatWalletChips } from '../../utils/format';
import { reportError } from '../../utils/errorReporter';
import styles from './CashierRecipientTickets.module.css';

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

const labels = { issued: 'Available', redeemed: 'Used', cancelled: 'Cancelled' } as const;
type Page = Awaited<ReturnType<typeof readRecipientTickets>>;
type Request = { status: TicketStatus; after: string | null; previous: string[] };

export function CashierRecipientTickets({
  clubId,
  id,
  name,
  inventory,
}: {
  clubId: string;
  id: string;
  name: string;
  inventory: ReturnType<typeof useRecipientTickets>;
}) {
  const panel = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<Request>({ status: 'issued', after: null, previous: [] });
  const [answer, setAnswer] = useState<{
    scope: typeof inventory.scope;
    query: Request;
    page: Page | null;
  }>();
  const { scope } = inventory;
  const page = answer?.scope === scope && answer.query === query ? answer.page : undefined;
  const balance = page === null ? null : (page?.balances[0] ?? inventory.rows?.get(id));
  const select = (status: TicketStatus) => setQuery({ status, after: null, previous: [] });
  useEffect(() => {
    if (!open) return;
    let active = true;
    void readRecipientTickets(clubId, [id], query.status, query.after).then(
      (result) => {
        if (active) setAnswer({ scope, query, page: result });
      },
      (error) => {
        if (!active) return;
        reportError(error, 'CashierTradePage.recipientTicketDetails');
        setAnswer({ scope, query, page: null });
      }
    );
    return () => {
      active = false;
    };
  }, [clubId, id, open, query, scope]);

  return (
    <>
      <button
        type="button"
        data-recipient-tickets={balance ? 'ready' : balance === null ? 'error' : 'loading'}
        className={styles.balance}
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        onClick={(e) => {
          e.stopPropagation();
          if (!open) select('issued');
          setOpen(!open);
        }}
      >
        <span>
          Tickets<span className={styles.sr}> For {name}</span>
        </span>
        <strong>
          {balance
            ? `${balance.issued.toLocaleString()} Available · ${formatWalletChips(balance.value)} Chips`
            : balance === null
              ? 'Unavailable'
              : 'Loading…'}
        </strong>
        <span aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div
          className={styles.panel}
          id={panel}
          role="region"
          aria-label={`Tickets For ${name}`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className={styles.filters}>
            {(Object.keys(labels) as TicketStatus[]).map((status) => (
              <button
                type="button"
                key={status}
                aria-pressed={query.status === status}
                onClick={() => select(status)}
              >
                {labels[status]}
                {balance ? ' ' + balance[status].toLocaleString() : ''}
              </button>
            ))}
          </div>
          <div
            aria-live="polite"
            tabIndex={0}
            role="group"
            aria-label="Ticket Details"
            key={query.status + query.after}
          >
            {page === undefined
              ? 'Loading Tickets…'
              : !page
                ? 'Tickets Unavailable'
                : !page.tickets.length
                  ? `No ${labels[query.status]} Tickets`
                  : page.tickets.map((t) => (
                      <div className={styles.item} key={t.id}>
                        <strong>
                          {formatWalletChips(t.value)} Chips{t.promo ? ' · Promo Chip Play' : ''}
                        </strong>
                        <span>
                          {t.targeted
                            ? t.event_name || 'Tournament Ticket'
                            : t.entry_only
                              ? 'Tournament Entry Only'
                              : 'Wallet Or Matching Buy-In'}
                        </span>
                        {!t.targeted && t.event_name && <span>From {t.event_name}</span>}
                        <span>Issued {new Date(t.issued_at).toLocaleString()}</span>
                        {t.closed_at && (
                          <span>
                            {labels[t.status]} {new Date(t.closed_at).toLocaleString()}
                          </span>
                        )}
                      </div>
                    ))}
          </div>
          <div className={styles.filters}>
            {query.after && (
              <button
                type="button"
                onClick={() =>
                  setQuery({
                    ...query,
                    after: query.previous[query.previous.length - 1] ?? null,
                    previous: query.previous.slice(0, -1),
                  })
                }
              >
                Previous
              </button>
            )}
            <button type="button" onClick={() => select(query.status)}>
              {page === null ? 'Retry' : 'Refresh'}
            </button>
            {page?.more && (
              <button
                type="button"
                onClick={() =>
                  setQuery({
                    ...query,
                    after: page.tickets[page.tickets.length - 1].id,
                    previous: query.after ? [...query.previous, query.after] : [],
                  })
                }
              >
                Next
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
