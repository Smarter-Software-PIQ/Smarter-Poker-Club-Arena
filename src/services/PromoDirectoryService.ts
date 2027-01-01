import { supabase } from '../lib/supabase';
import { isUUID } from '../utils/clubIdResolver';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { sumChips } from '../utils/cashierAmount';

export const promoFilters = {
  active: 'Active Promo',
  fees: 'Fees Remaining',
  near: 'Nearing Completion',
  eligible: 'Eligible To Cash Out',
  expiring: 'Expiring Soon',
  review: 'Under Review',
} as const;
export type PromoFlag = keyof typeof promoFilters;
type Badge =
  | { id: string; verified: false }
  | ({ id: string; verified: true } & Record<PromoFlag, boolean>);
export const metrics = {
  issued: 'Issued',
  locked: 'Pending',
  unlocked: 'Cleared',
  returned: 'Expired Or Returned',
  qualifying: 'Qualifying Fees',
  remaining: 'Fees Remaining',
} as const;
type Amounts = Record<keyof typeof metrics, number>;
type Recipient = Extract<Badge, { verified: true }> &
  Amounts & { agent_id: string | null; agent_name: string | null };

function requireFact(ok: unknown): asserts ok {
  if (!ok) throw new Error('Promo Directory Verification Required');
}

export function readPromoDirectory(clubId: string, ids: string[] | null, signal: AbortSignal) {
  return runWithRequestDeadline(
    async (request) => {
      requireFact(isUUID(clubId));
      const badges = new Map<string, Badge>();
      const recipients: Recipient[] = [];
      let after: string | null = null;
      let offset = 0;
      let computedAt = '';
      do {
        const batch = ids?.slice(offset, offset + 20) ?? null;
        const { data, error } = await supabase
          .rpc('fn_ca_promo_status_directory', {
            p_club_id: clubId,
            p_user_ids: batch,
            p_after: after,
          })
          .setHeader('x-ca-promo-request', 'explicit')
          .abortSignal(request);
        if (error) throw error;
        requireFact(
          data?.success === true &&
            Array.isArray(data.rows) &&
            data.rows.length <= 20 &&
            typeof data.computed_at === 'string' &&
            Number.isFinite(Date.parse(data.computed_at))
        );
        computedAt ||= data.computed_at;
        let cursor = after as string | null;
        for (const row of data.rows) {
          requireFact(
            typeof row?.id === 'string' &&
              isUUID(row.id) &&
              !badges.has(row.id) &&
              (batch ? batch.includes(row.id) : !cursor || row.id > cursor) &&
              typeof row.verified === 'boolean'
          );
          cursor = row.id;
          if (row.verified)
            requireFact(Object.keys(promoFilters).every((key) => typeof row[key] === 'boolean'));
          badges.set(row.id, row);
          // Missing roster rows have no visible grant. In a report every row must
          // be verified before presenting even one aggregate as a club total.
          if (!batch) {
            requireFact(
              row.verified &&
                (row.agent_id === null ||
                  (typeof row.agent_id === 'string' && isUUID(row.agent_id))) &&
                (row.agent_name === null || typeof row.agent_name === 'string') &&
                Object.keys(metrics).every(
                  (key) =>
                    Number.isFinite(row[key]) &&
                    row[key] >= 0 &&
                    Number.isSafeInteger(Math.round(row[key] * 100))
                )
            );
            recipients.push(row);
          }
        }
        requireFact(
          data.next === null || (!batch && data.rows.length === 20 && data.next === cursor)
        );
        after = data.next;
        offset += 20;
      } while (after || (ids && offset < ids.length));
      return { badges, recipients, computedAt };
    },
    { signal, timeoutMs: 60000 }
  );
}

export function summarizePromoDirectory(rows: Recipient[]) {
  function totals(group: Recipient[]) {
    const amounts = {} as Amounts;
    for (const key of Object.keys(metrics) as (keyof Amounts)[]) {
      amounts[key] = sumChips(group.map((row) => row[key]));
      requireFact(Number.isSafeInteger(Math.round(amounts[key] * 100)));
    }
    return {
      amounts,
      count: group.length,
      near: group.filter((row) => row.near).length,
      eligible: group.filter((row) => row.eligible).length,
    };
  }
  const groups = new Map<string | null, Recipient[]>();
  for (const row of rows) {
    const group = groups.get(row.agent_id) ?? [];
    group.push(row);
    groups.set(row.agent_id, group);
  }
  return {
    club: totals(rows),
    agents: Array.from(groups, ([id, group]) => ({
      id,
      name: id ? group[0].agent_name || 'Agent' : 'Unassigned',
      ...totals(group),
    })),
  };
}
