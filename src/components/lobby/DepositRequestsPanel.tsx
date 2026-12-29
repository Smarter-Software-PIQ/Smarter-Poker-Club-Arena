import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { IS_NATIVE_BUILD, WEB_ORIGIN } from '../../lib/appBase';
import {
  initialInboxQuery,
  loadInbox,
  type Inbox,
  type InboxAction,
  type InboxQuery,
  type HostedRequest,
} from '../../lib/depositInbox';
import { promoChips, requestStatusWords } from '../../lib/promoCampaigns';
import { useDepositUpdates } from './DepositBadge';
import './DepositInbox.css';

interface Props {
  clubId: string;
  round: number;
  onRead: (failed: boolean) => void;
  onCount?: (unread: number) => void;
}
type Run = (
  action: InboxAction,
  row?: HostedRequest,
  extra?: Record<string, unknown>
) => Promise<Inbox | null>;

function local(iso: string) {
  const d = new Date(iso);
  return Number.isFinite(d.getTime())
    ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    : 'Unavailable';
}
function duration(seconds: number) {
  if (!Number.isFinite(seconds)) return 'Unknown';
  if (seconds < 60) return '<1 Min';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} Min`;
  if (seconds < 86400)
    return `${Math.floor(seconds / 3600)} Hr ${Math.floor(seconds / 60) % 60} Min`;
  return `${Math.floor(seconds / 86400)} ${seconds < 172800 ? 'Day' : 'Days'} ${Math.floor(seconds / 3600) % 24} Hr`;
}
export function depositMessageHref(row: HostedRequest, suggestion?: string) {
  const params = new URLSearchParams();
  if (row.conversationId) params.set('conversation', row.conversationId);
  if (row.conversationId && row.messageId) params.set('message', row.messageId);
  if (row.userId) params.set('recipientId', row.userId);
  if (suggestion) params.set('suggest', suggestion);
  return (IS_NATIVE_BUILD ? WEB_ORIGIN : '') + '/hub/messenger?' + params.toString();
}

function ServicePanel({ view, run }: { view: Inbox; run: Run }) {
  const stats = view.stats;
  const state = (ok: boolean | null) => (ok == null ? 'Unknown' : ok ? 'Ready' : 'Check Setup');
  return (
    <details className="deposit-settings">
      <summary>
        Notifications And Results
        {(view.push === false || view.messenger === false) && <span> · Check Setup</span>}
      </summary>
      <p>Times Shown In {Intl.DateTimeFormat().resolvedOptions().timeZone}</p>
      <p>
        Messenger · {state(view.messenger)} · Push · {state(view.push)}
      </p>
      {view.canManageHost && (
        <div className="arena-switch">
          <button type="button" onClick={() => void run('test')}>
            Test My Notifications
          </button>
          {view.scope === 'club' && view.canManageBackup && (
            <button type="button" onClick={() => void run('summary')}>
              Send Missed Summary To My Inbox
            </button>
          )}
        </div>
      )}
      {view.canManageHost && view.available != null && (
        <label>
          My Availability
          <select
            value={view.available ? 'on' : 'off'}
            onChange={(e) =>
              void run('availability', undefined, { available: e.target.value === 'on' })
            }
          >
            <option value="on">Available</option>
            <option value="off">Away</option>
          </select>
        </label>
      )}
      {view.canManageBackup && view.scope === 'club' && view.canManageHost && (
        <label>
          Backup Recipient
          <select
            value={view.backupId ?? ''}
            onChange={(e) => void run('backup', undefined, { backup_id: e.target.value || null })}
          >
            <option value="">None</option>
            {view.staff
              .filter((s) => s.id !== view.actor)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </select>
        </label>
      )}
      {stats.requests != null && (
        <dl>
          {[
            ['Requests', promoChips(stats.requests)],
            ['Deposited', stats.deposited != null ? promoChips(stats.deposited) : null],
            [
              'Conversion',
              stats.requests && stats.deposited != null
                ? `${Math.round((100 * stats.deposited) / stats.requests)}%`
                : null,
            ],
            [
              'Chips Deposited',
              stats.depositAmount != null ? promoChips(stats.depositAmount) : null,
            ],
            ['Bonus Chips', stats.bonusAmount != null ? promoChips(stats.bonusAmount) : null],
            ['Avg Response', stats.avgSeconds != null ? duration(stats.avgSeconds) : null],
          ].map(
            ([title, value]) =>
              value != null && (
                <div key={title} className="arena-meter">
                  <dt>{title}</dt>
                  <dd>{value}</dd>
                </div>
              )
          )}
        </dl>
      )}
    </details>
  );
}

function RequestDetails({
  row,
  view,
  run,
  open,
}: {
  row: HostedRequest;
  view: Inbox;
  run: Run;
  open: (row: HostedRequest, suggestion?: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<{ note: string; original: string } | null>(null);
  const changed = draft != null && draft.original !== row.note;
  const owner = row.assignedId === view.actor && !!view.actor;
  const staffName = (id: string | null) => view.staff.find((s) => s.id === id)?.name;
  return (
    <div className="deposit-details">
      <p>
        {row.titleAtRequest ?? row.title} · Requested {local(row.askedAt)}
        {row.times > 1 && ` · ${row.times} Times`}
      </p>
      {row.match != null && (
        <p>
          Match · {row.match}%{row.min != null && <> · Minimum {promoChips(row.min)} Chips</>}
          {row.max != null && <> · Up To {promoChips(row.max)} Bonus Chips</>}
        </p>
      )}
      {row.deliveredAt && <p>Delivered {local(row.deliveredAt)}</p>}
      {row.readAt && <p>Read {local(row.readAt)}</p>}
      {row.paidAt && <p>Bonus Paid {local(row.paidAt)}</p>}
      {row.history.length > 0 && (
        <details>
          <summary>Request History</summary>
          {row.history.map((event, i) => (
            <p key={i}>
              {[local(event.at), event.event, staffName(event.actor), staffName(event.target)]
                .filter(Boolean)
                .join(' · ')}
            </p>
          ))}
        </details>
      )}
      {row.dismissedAt && <p>Put Away {local(row.dismissedAt)}</p>}
      {row.answeredAt && <p>Contacted {local(row.answeredAt)}</p>}
      {row.registeredAt && <p>Joined {local(row.registeredAt)}</p>}
      {row.agent && <p>Agent · {row.agent}</p>}
      {row.eligible !== null && <p>{row.eligible ? 'Eligible' : 'Not Currently Eligible'}</p>}
      {row.deposited != null && <p>Deposited · {promoChips(row.deposited)} Chips</p>}
      {row.bonus != null && <p>Bonus · {promoChips(row.bonus)} Chips</p>}
      {row.push && <p>Push · {row.push}</p>}
      {row.error && <p role="status">{row.error}</p>}
      {row.userId && <Link to={`/profile/${encodeURIComponent(row.userId)}`}>Player Profile</Link>}
      {!row.dismissedAt && owner && row.contact && row.userId && (
        <div className="arena-switch">
          <button
            type="button"
            onClick={() =>
              void open(
                row,
                'Please Review Your Deposit Offer Under Club Promotions And Let Me Know When You Are Ready. Keep Payment Details Out Of Chat.'
              )
            }
          >
            Deposit Instructions
          </button>
          <button
            type="button"
            onClick={() => void open(row, 'I Received Your Request. What Can I Help You With?')}
          >
            Acknowledge
          </button>
        </div>
      )}
      {!row.dismissedAt &&
        !row.contact &&
        row.assignedId === view.actor &&
        row.status === 'waiting' && <p>Messaging Unavailable</p>}
      {!row.dismissedAt && row.edit && (
        <div className="arena-switch">
          {row.status === 'waiting' && owner && row.contact && (
            <button type="button" onClick={() => void run('contacted', row)}>
              Mark Contacted
            </button>
          )}
          {row.retry && owner && row.contact && (
            <button type="button" onClick={() => void run('retry', row)}>
              Retry Delivery
            </button>
          )}
          <button type="button" onClick={() => void run('dismiss', row)}>
            Put Away
          </button>
        </div>
      )}
      {!row.dismissedAt &&
        row.edit &&
        view.scope === 'club' &&
        view.staff.length > 0 &&
        (view.staff.length > 1 || !owner) && (
          <label>
            Assigned To
            <select
              value={row.assignedId ?? ''}
              onChange={(e) => void run('assign', row, { assignee_id: e.target.value })}
            >
              {!row.assignedId && (
                <option value="" disabled>
                  Unassigned
                </option>
              )}
              {row.assignedId && !staffName(row.assignedId) && (
                <option value={row.assignedId} disabled>
                  Unavailable
                </option>
              )}
              {view.staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
      {!row.dismissedAt && row.edit ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!draft || changed) return;
            const updated = await run('note', row, { note: draft.note.trim() });
            if (updated?.requests.find((r) => r.id === row.id)?.note === draft.note.trim())
              setDraft(null);
          }}
        >
          <label>
            Private Note
            <textarea
              maxLength={500}
              rows={2}
              placeholder="No Payment Details"
              value={draft?.note ?? row.note}
              onChange={(e) =>
                setDraft({ note: e.target.value, original: draft?.original ?? row.note })
              }
            />
          </label>
          <small>Visible To Authorized Staff For 90 Days.</small>
          {changed && <p role="alert">Note Changed Elsewhere. Reload Before Editing.</p>}
          <div className="arena-switch">
            <button disabled={!draft || changed || draft.note.trim() === row.note} type="submit">
              {draft && !draft.note.trim() ? 'Delete Note' : 'Save Note'}
            </button>
            {draft && (
              <button type="button" onClick={() => setDraft(null)}>
                Reload Note
              </button>
            )}
          </div>
        </form>
      ) : (
        row.note && <p>Private Note · {row.note}</p>
      )}
    </div>
  );
}

export function DepositRequestsPanel(props: Props) {
  return <InboxPanel key={props.clubId} {...props} />;
}

function InboxPanel({ clubId, round, onRead, onCount }: Props) {
  const [view, setView] = useState<Inbox | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState(initialInboxQuery);
  const active = useRef(initialInboxQuery);
  const ticket = useRef(0);
  const writing = useRef(false);

  const execute = useCallback(
    async (action: InboxAction, next: InboxQuery, params: Record<string, unknown> = {}) => {
      if (writing.current) return null;
      const id = ++ticket.current;
      writing.current = action !== 'read';
      setBusy(true);
      try {
        const answer = await loadInbox(clubId, action, next, params);
        if (ticket.current !== id) return null;
        setView(answer);
        setError('');
        onRead(false);
        onCount?.(answer?.unread ?? 0);
        active.current = { ...next, offset: answer?.offset ?? 0 };
        setQuery(active.current);
        return answer;
      } catch (cause) {
        if (ticket.current === id) {
          if (
            cause &&
            typeof cause === 'object' &&
            'code' in cause &&
            ['42501', '28000', 'PGRST301', 'PGRST303'].includes(String(cause.code))
          ) {
            setView(null);
            onCount?.(0);
            setExpanded(null);
            setSearch('');
            active.current = initialInboxQuery;
          }
          onRead(true);
          setError(
            action === 'read'
              ? 'Could Not Refresh Requests.'
              : 'Change Unconfirmed. Refresh Before Trying Again.'
          );
        }
        return null;
      } finally {
        if (ticket.current === id) {
          writing.current = false;
          setBusy(false);
        }
      }
    },
    [clubId, onCount, onRead]
  );
  const refresh = useCallback(() => {
    void execute('read', active.current);
  }, [execute]);
  useEffect(() => {
    refresh();
  }, [refresh, round]);
  useEffect(
    () => () => {
      ticket.current++;
    },
    []
  );
  useDepositUpdates(clubId, refresh);

  const run: Run = (action, row, params) =>
    execute(action, active.current, {
      ...(row ? { request_id: row.id, updated_at: row.updatedAt } : {}),
      ...params,
    });
  function change(next: Partial<InboxQuery>) {
    setExpanded(null);
    void execute('read', { ...query, offset: 0, ...next });
  }
  async function open(row: HostedRequest, suggestion?: string) {
    if (!view?.actor || !row.contact) return;
    const answer = row.assignedId
      ? await run('seen', row)
      : await run('assign', row, { assignee_id: view.actor });
    if (!answer) return;
    const target = answer.requests.find((r) => r.id === row.id);
    if (
      target?.contact &&
      target.userId &&
      target.assignedId === view.actor &&
      !target.dismissedAt
    ) {
      window.location.assign(depositMessageHref(target, suggestion));
    } else setError('Request Changed. Refresh Before Messaging.');
  }
  if (!view && !error) return busy ? <p role="status">Loading Deposit Requests...</p> : null;
  return (
    <section
      className="arena-case arena-ops-case club-offers-owner deposit-inbox"
      aria-label="Deposit Requests"
    >
      <h2 className="arena-section-title">
        Deposit Requests {view && <small>{promoChips(view.waiting)} Waiting</small>}
      </h2>
      {error && <p role="alert">{error}</p>}
      {view?.feedback && !error && <p role="status">{view.feedback}</p>}
      <button type="button" className="deposit-refresh" disabled={busy} onClick={refresh}>
        Refresh
      </button>
      {view && (
        <fieldset disabled={busy || !!error} aria-busy={busy}>
          {view.legacy ? (
            <p>Read Only. Refresh For New Controls.</p>
          ) : (
            <>
              <ServicePanel view={view} run={run} />
              <form
                className="deposit-search"
                onSubmit={(e) => {
                  e.preventDefault();
                  change({ search: search.trim() });
                }}
              >
                <input
                  aria-label="Search Deposit Requests"
                  placeholder="Name Or Player ID"
                  type="search"
                  value={search}
                  maxLength={80}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <button type="submit">Search</button>
              </form>
              <div className="deposit-filter">
                <select
                  aria-label="Show Requests"
                  value={query.filter}
                  onChange={(e) => change({ filter: e.target.value as InboxQuery['filter'] })}
                >
                  <option value="open">Open</option>
                  <option value="archived">Archived</option>
                  <option value="all">All Requests</option>
                </select>
                <select
                  aria-label="Sort Requests"
                  value={query.sort}
                  onChange={(e) => change({ sort: e.target.value as InboxQuery['sort'] })}
                >
                  <option value="newest">Newest First</option>
                  <option value="oldest">Oldest First</option>
                </select>
              </div>
            </>
          )}
          {view.requests.length === 0 && (
            <p>
              {query.search || query.filter !== 'open'
                ? 'No Matching Requests.'
                : 'No Requests Here. Check Your Phone For Deposit Texts.'}
            </p>
          )}
          <ul aria-label="Request List">
            {view.requests.map((row) => {
              const showing = expanded === row.id;
              const mine = !!view.actor && view.actor === row.assignedId;
              const canTake = !row.assignedId && !!view.actor && row.edit && row.contact;
              return (
                <li key={row.id} data-status={row.status}>
                  <button
                    type="button"
                    className="deposit-summary"
                    aria-expanded={showing}
                    onClick={() => {
                      setExpanded(showing ? null : row.id);
                      if (!showing && row.unread) void run('seen', row);
                    }}
                  >
                    <strong>
                      {row.player}
                      {row.unread && <span className="deposit-unread">New</span>}
                    </strong>
                    {row.playerNumber && <span>Player {row.playerNumber}</span>}
                    <span className="deposit-status">
                      {row.dismissedAt
                        ? 'Archived'
                        : row.assignedId && !mine && row.status === 'waiting'
                          ? 'Waiting'
                          : requestStatusWords(row)}
                    </span>
                    {row.dm && <span>{row.dm}</span>}
                    <small>
                      {local(row.lastAskedAt)}
                      {!row.dismissedAt &&
                        row.status === 'waiting' &&
                        ` · Waiting ${duration((Date.now() - Date.parse(row.lastAskedAt)) / 1000)}`}
                    </small>
                    {row.assignedName && (
                      <small>Assigned To {mine ? 'You' : row.assignedName}</small>
                    )}
                    <small>{showing ? 'Hide Details' : 'View Details'}</small>
                  </button>
                  {row.dismissedAt
                    ? row.edit && (
                        <button type="button" onClick={() => void run('restore', row)}>
                          Restore
                        </button>
                      )
                    : row.userId &&
                      ((mine && row.contact) || canTake) && (
                        <button
                          type="button"
                          className="deposit-message"
                          onClick={() => void open(row)}
                        >
                          Message Player
                        </button>
                      )}
                  {showing && <RequestDetails row={row} view={view} run={run} open={open} />}
                </li>
              );
            })}
          </ul>
          {(view.offset > 0 || view.more) && (
            <div className="arena-switch">
              <button
                type="button"
                disabled={!view.offset}
                onClick={() => change({ offset: Math.max(0, view.offset - 100) })}
              >
                Previous
              </button>
              <button
                type="button"
                disabled={!view.more}
                onClick={() => change({ offset: view.offset + 100 })}
              >
                Next
              </button>
            </div>
          )}
        </fieldset>
      )}
    </section>
  );
}
