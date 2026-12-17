import { supabase } from '../lib/supabase';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { isUUID } from '../utils/clubIdResolver';
import type { BrandingScope } from './mttBranding';

export const permissions = {
  create: 'Create Tournaments',
  edit: 'Edit Event Details',
  guarantee: 'Change Guarantees',
  artwork: 'Manage Artwork',
  publish: 'Publish Events',
  cancel: 'Cancel Tournaments',
  refund: 'Authorize Refunds',
  recurring: 'Manage Recurring Schedules',
} as const;
export type Permission = keyof typeof permissions;
export const keys = Object.keys(permissions) as Permission[];
type Staff = { id: string; name: string; allowed: Permission[] };
type Snapshot = Record<string, unknown> | null;
export type Policy = {
  owner: boolean;
  version: number;
  staff: Staff[];
  history: {
    actor: string;
    at: string;
    action: string;
    target: string;
    before: Snapshot;
    after: Snapshot;
  }[];
};
export type Update = { version: number; userId: string; allowed: Permission[] };
const snapshot = (item: unknown) =>
  item === null || (!!item && typeof item === 'object' && !Array.isArray(item));
const identifier = (v: unknown) => typeof v === 'string' && isUUID(v);
function validPermissions(list: Permission[]) {
  return (
    Array.isArray(list) && list.every((k) => keys.includes(k)) && new Set(list).size === list.length
  );
}
export function checkPolicy(data: unknown, change: Update | null): Policy {
  const p = data as Policy;
  if (
    !p ||
    typeof p.owner !== 'boolean' ||
    !Number.isSafeInteger(p.version) ||
    p.version < 0 ||
    !Array.isArray(p.staff) ||
    !p.staff.every(
      (s) => identifier(s?.id) && typeof s.name === 'string' && validPermissions(s.allowed)
    ) ||
    new Set(p.staff.map((s) => s.id)).size !== p.staff.length ||
    !Array.isArray(p.history) ||
    (!p.owner && (p.history.length > 0 || p.staff.length > 1)) ||
    !p.history.every(
      (h) =>
        typeof h?.actor === 'string' &&
        typeof h.action === 'string' &&
        typeof h.target === 'string' &&
        typeof h.at === 'string' &&
        Number.isFinite(Date.parse(h.at)) &&
        snapshot(h.before) &&
        snapshot(h.after)
    )
  ) {
    throw new Error('Invalid Tournament Access Response');
  }
  if (change) {
    const updated = p.staff.find((s) => s.id === change.userId);
    if (
      !p.owner ||
      p.version <= change.version ||
      !updated ||
      !validPermissions(change.allowed) ||
      updated.allowed.length !== change.allowed.length ||
      !change.allowed.every((k) => updated.allowed.includes(k))
    )
      throw new Error('Tournament Access Change Unverified');
  }
  return p;
}

export async function operatorPolicy(
  scope: BrandingScope,
  change: Update | null,
  signal: AbortSignal
) {
  if (!identifier(scope.clubId) || (scope.unionId != null && !identifier(scope.unionId)))
    throw new Error('Invalid Scope');
  const { data, error } = await runWithRequestDeadline(
    (deadline) =>
      supabase
        .rpc('mtt_operator_policy', {
          p_club: scope.clubId,
          p_union: scope.unionId ?? null,
          p_change: change,
        })
        .abortSignal(deadline),
    { signal }
  );
  if (error) throw error;
  return checkPolicy(data, change);
}
