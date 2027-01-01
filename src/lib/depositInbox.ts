import { IS_NATIVE_BUILD, WEB_ORIGIN } from './appBase';
import { supabase } from './supabase';
import { readDepositRequests } from './clubPromoReady';
import { normaliseRequests, type DepositRequest } from './promoCampaigns';

export interface InboxQuery {
  filter: 'open' | 'archived' | 'all';
  sort: 'newest' | 'oldest';
  search: string;
  offset: number;
}
export const initialInboxQuery: InboxQuery = {
  filter: 'open',
  sort: 'newest',
  search: '',
  offset: 0,
};

export type InboxAction =
  | 'read'
  | 'dismiss'
  | 'restore'
  | 'seen'
  | 'assign'
  | 'contacted'
  | 'note'
  | 'retry'
  | 'availability'
  | 'backup'
  | 'test'
  | 'summary';

type Fields = Record<string, unknown>;
const fields = (v: unknown): Fields =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Fields) : {};
const string = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);
const amount = (v: unknown) =>
  (typeof v === 'number' || (typeof v === 'string' && v.trim())) &&
  Number.isFinite(Number(v)) &&
  Number(v) >= 0
    ? Number(v)
    : null;
const count = (v: unknown) => Math.floor(amount(v) ?? 0);
const flag = (v: unknown) => (typeof v === 'boolean' ? v : null);
const delivery = {
  legacy: 'SMS Draft',
  pending: 'DM Pending',
  failed: 'DM Failed',
  sent: 'DM Sent',
  delivered: 'Delivered',
  read: 'Read',
};
const push = { queued: 'Queued', sent: 'Sent', failed: 'Failed', off: 'Off', unknown: 'Unknown' };
function label(map: Record<string, string>, value: unknown) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(map, value)
    ? map[value]
    : null;
}

function enrich(r: DepositRequest, raw: Fields) {
  const terms = fields(raw.terms);
  const events = {
    requested: 'Requested',
    delivery_failed: 'Delivery Failed',
    delivered: 'Delivered',
    dismiss: 'Put Away',
    restore: 'Restored',
    assign: 'Assigned',
    contacted: 'Contacted',
    retry: 'Retried',
    note: 'Note Updated',
  };
  return {
    history: (Array.isArray(raw.history) ? raw.history : []).flatMap((item) => {
      const entry = fields(item);
      const at = string(entry.at),
        event = label(events, entry.event);
      return at && event
        ? [
            {
              event,
              at,
              actor: string(entry.actor),
              target: string(entry.target ?? entry.assigned),
            },
          ]
        : [];
    }),
    titleAtRequest: string(terms.title),
    min: amount(terms.min_deposit),
    max: amount(terms.max_bonus),
    match: amount(terms.match_percent),
    paidAt: string(raw.paid_at),
    readAt: string(raw.read_at),
    deliveredAt: string(raw.delivered_at),
    messageId: string(raw.message_id),
    ...r,
    userId: string(raw.user_id),
    conversationId: string(raw.conversation_id),
    assignedId: string(raw.assigned_id),
    assignedName: string(raw.assigned_name),
    contact: raw.can_contact === true,
    edit: raw.can_edit === true,
    unread: raw.unread === true,
    eligible: flag(raw.eligible),
    dm: label(delivery, raw.delivery),
    push: label(push, raw.push),
    retry: raw.can_retry === true && (raw.delivery === 'pending' || raw.delivery === 'failed'),
    error: string(raw.last_error),
    updatedAt: string(raw.updated_at),
    dismissedAt: string(raw.dismissed_at),
    answeredAt: string(raw.answered_at),
    registeredAt: string(raw.registered_at),
    agent: string(raw.agent_name),
    note: string(raw.note) ?? '',
    deposited: amount(raw.deposit_amount),
    bonus: amount(raw.bonus_amount),
  };
}
export type HostedRequest = ReturnType<typeof enrich>;

function parseInbox(data: unknown) {
  const raw = fields(data);
  if (raw.allowed === false) return null;
  const base = normaliseRequests(data);
  if (!base || !Array.isArray(raw.requests) || base.requests.length !== raw.requests.length)
    throw Error('Incomplete Deposit Inbox');
  const rows = raw.requests;
  const health = fields(raw.health);
  const stats = fields(raw.stats);
  return {
    ...base,
    canManageHost: raw.can_manage_host === true,
    actor: string(raw.actor_id),
    unread: count(raw.unread),
    available: flag(raw.available),
    feedback: string(raw.feedback),
    backupId: string(raw.backup_id),
    canManageBackup: raw.can_manage_backup === true,
    messenger: flag(health.messenger),
    push: flag(health.push),
    staff: (Array.isArray(raw.staff) ? raw.staff : []).flatMap((item: unknown) => {
      const row = fields(item),
        id = string(row.id),
        name = string(row.name);
      return id && name ? [{ id, name }] : [];
    }),
    stats: {
      requests: amount(stats.requests),
      deposited: amount(stats.deposited),
      depositAmount: amount(stats.deposit_amount),
      bonusAmount: amount(stats.bonus_amount),
      avgSeconds: amount(stats.avg_seconds),
    },
    total: count(raw.total ?? rows.length),
    offset: count(raw.offset),
    more: raw.has_more === true,
    requests: base.requests.map((r, i) => enrich(r, fields(rows[i]))),
    legacy: false,
  };
}
export type Inbox = NonNullable<ReturnType<typeof parseInbox>>;

export async function unreadDeposits(clubId: string) {
  const { data, error } = await supabase.rpc('fn_manage_deposit_requests', {
    p_club_id: clubId,
    p_action: 'count',
    p_payload: {},
  });
  if (error) throw error;
  return data?.allowed === true ? count(data.unread) : 0;
}

/** A missing RPC may mean that the database rollout still follows this client.
 * Never repeat a write through another RPC or treat an authorization failure as a missing RPC. */
export async function loadInbox(
  clubId: string,
  action: InboxAction,
  query: InboxQuery,
  params: Fields = {}
): Promise<Inbox | null> {
  const { data, error } = await supabase.rpc('fn_manage_deposit_requests', {
    p_club_id: clubId,
    p_action: action,
    p_payload: { ...query, ...params },
  });
  if (action === 'read' && (error?.code === 'PGRST202' || error?.code === '42883')) {
    const old = await readDepositRequests(clubId);
    if (!old) return null;
    const empty = parseInbox({ allowed: true, requests: [] })!;
    return {
      ...empty,
      ...old,
      legacy: true,
      total: old.requests.length,
      requests: old.requests.map((r) => enrich(r, {})),
    };
  }
  if (error) throw error;
  return parseInbox(data);
}

export function depositMessageHref(row: HostedRequest, suggestion?: string) {
  const params = new URLSearchParams();
  if (row.conversationId) params.set('conversation', row.conversationId);
  if (row.conversationId && row.messageId) params.set('message', row.messageId);
  if (row.userId) params.set('recipientId', row.userId);
  if (suggestion) params.set('suggest', suggestion);
  return (IS_NATIVE_BUILD ? WEB_ORIGIN : '') + '/hub/messenger?' + params.toString();
}
