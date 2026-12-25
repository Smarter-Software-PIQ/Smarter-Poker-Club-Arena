import { useEffect, useId, useState } from 'react';
import type { useRecipientTickets } from '../../hooks/useRecipientTickets';
import { readRecipientTickets, type TicketStatus } from '../../services/CashierRecipientTickets';
import { formatWalletChips } from '../../utils/format';
import { reportError } from '../../utils/errorReporter';
import styles from './CashierRecipientTickets.module.css';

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
  const ticketSummary = balance
    ? `${balance.issued.toLocaleString()} Available · ${formatWalletChips(balance.value)} Chips`
    : balance === null
      ? 'Unavailable'
      : 'Loading…';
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
        title={ticketSummary}
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        onClick={(e) => {
          e.stopPropagation();
          if (!open) select('issued');
          setOpen(!open);
        }}
      >
        <span className={styles.sr}>
          Tickets<span className={styles.sr}> For {name}</span>
        </span>
        <strong className={styles.sr}>{ticketSummary}</strong>
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <path d="M3 6h18v4a2 2 0 1 0 0 4v4H3v-4a2 2 0 1 0 0-4zm11 0v2m0 3v2m0 3v2" />
        </svg>
        <span aria-hidden="true">
          {balance ? balance.issued.toLocaleString() : balance === null ? '!' : '…'}
        </span>
      </button>
      {open && (
        <div
          className={styles.panel}
          id={panel}
          role="region"
          aria-label={`Tickets For ${name}`}
          onClick={(e) => e.stopPropagation()}
        >
          <strong>{ticketSummary}</strong>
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
