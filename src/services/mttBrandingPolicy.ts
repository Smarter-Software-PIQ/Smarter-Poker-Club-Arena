import { supabase } from '../lib/supabase';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import type { BrandingScope } from './mttBranding';

export type BrandingRules = { locked: boolean; editors: string[] | null };
export type BrandingPolicy = BrandingRules & {
  owner: boolean;
  canEdit: boolean;
  hasDefault: boolean;
  version: string;
  defaultVersion: string;
  staff: { id: string; name: string }[];
  history: (BrandingRules & {
    actorId: string;
    at: string;
    previous: BrandingRules;
    defaultVersion: string;
  })[];
};

function rules(value: unknown): value is BrandingRules {
  return (
    !!value &&
    typeof value === 'object' &&
    'locked' in value &&
    typeof value.locked === 'boolean' &&
    'editors' in value &&
    (value.editors === null ||
      (Array.isArray(value.editors) && value.editors.every((id) => typeof id === 'string')))
  );
}

export async function brandingPolicy(
  scope: BrandingScope,
  change: (BrandingRules & Pick<BrandingPolicy, 'version' | 'defaultVersion'>) | null = null,
  signal?: AbortSignal
): Promise<BrandingPolicy> {
  const { data, error } = await runWithRequestDeadline(
    (deadline) =>
      supabase
        .rpc('mtt_branding_policy', {
          p_club: scope.clubId,
          p_union: scope.unionId ?? null,
          p_change: change,
        })
        .abortSignal(deadline),
    { signal }
  );
  const result = data as BrandingPolicy | null;
  if (
    error ||
    !rules(result) ||
    typeof result.owner !== 'boolean' ||
    typeof result.canEdit !== 'boolean' ||
    typeof result.hasDefault !== 'boolean' ||
    typeof result.version !== 'string' ||
    typeof result.defaultVersion !== 'string' ||
    !Array.isArray(result.staff) ||
    !result.staff.every((item) => typeof item?.id === 'string' && typeof item?.name === 'string') ||
    !Array.isArray(result.history) ||
    !result.history.every(
      (item) =>
        rules(item) &&
        rules(item.previous) &&
        typeof item.at === 'string' &&
        typeof item.actorId === 'string'
    )
  )
    throw new Error('Branding Access Unverified. Reload The Library.');
  return result;
}
