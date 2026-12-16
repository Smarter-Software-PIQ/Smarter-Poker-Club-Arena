import { supabase } from '../lib/supabase';
import type { MttArtworkDraft } from '../lib/mttArtworkDraft';
import { runWithRequestDeadline } from '../utils/requestDeadline';

export type BrandingScope = { clubId: string; unionId?: string | null };
export type BrandingItem = {
  kind: 'event' | 'schedule' | 'design' | 'default';
  id: string;
  name: string;
  art: MttArtworkDraft;
  version: string;
  scheduleId: string | null;
  startTime: string | null;
  guaranteedPrize?: number | null;
  buyInAmount?: number | null;
  buyInFee?: number | null;
  gameType?: string | null;
  isPrivate?: boolean | null;
  daysOfWeek?: number[];
  wallTimes?: string[];
  timeZone?: string;
  intervalMinutes?: number | null;
  active?: boolean;
  status?: string;
  satelliteLink?: 'review' | 'conflict' | 'linked' | null;
};
export type BrandingChange = Pick<BrandingItem, 'kind' | 'id' | 'art' | 'version'> & {
  actorId: string | null;
  changedAt: string;
  previous: MttArtworkDraft;
};
export type BrandingSnapshot = {
  items: BrandingItem[];
  history: BrandingChange[];
  /** Staff-only linked alerts. This is not a reconciliation result. */
  health?: {
    entryAlerts?: number;
    overlayAlerts?: number;
    payoutAlerts?: number;
    feeAlerts?: number;
    conservationAlerts?: number;
    escrowIncidents?: number;
    openTournamentAlerts: number;
    missedScheduleAlerts: number;
    asOf: string;
  } | null;
};

async function request(scope: BrandingScope, action: Record<string, unknown>) {
  const { data, error } = await runWithRequestDeadline((signal) =>
    supabase
      .rpc('manage_mtt_branding', {
        p_club: scope.clubId,
        p_union: scope.unionId ?? null,
        p_request: action,
      })
      .abortSignal(signal)
  );
  if (error) {
    if (error.code === '42501')
      throw new Error('Sign in with management access to this club or union.');
    if (error.code === '23505') throw new Error('This design already exists. Reload the library.');
    if (error.code === '22023') throw new Error('Check the design settings and image ownership.');
    throw new Error('The selection may have changed. Reload the library before trying again.');
  }
  return data;
}

export async function loadBranding(scope: BrandingScope): Promise<BrandingSnapshot> {
  const result = await request(scope, { action: 'load' });
  if (!Array.isArray(result?.items) || !Array.isArray(result?.history))
    throw new Error('Artwork library unavailable.');
  return result;
}

// Send only presentation fields and opaque version identifiers. Never replay an uncertain write.
export async function applyBranding(
  scope: BrandingScope,
  items: BrandingItem[],
  art: MttArtworkDraft
): Promise<void> {
  const targets = items.map(({ kind, id, version }) => ({ kind, id, version }));
  if (
    !targets.length ||
    targets.length > 250 ||
    new Set(targets.map((t) => t.kind + ':' + t.id)).size !== targets.length ||
    targets.some((t) => t.kind !== 'event' && t.kind !== 'schedule')
  )
    throw new Error('Select 1 to 250 different events or schedules.');
  const result = await request(scope, { action: 'apply', targets, art });
  if (result?.updated !== targets.length)
    throw new Error('Reload the library to verify the changes.');
}

export async function saveDesign(
  scope: BrandingScope,
  name: string,
  art: MttArtworkDraft,
  existing?: BrandingItem
): Promise<void> {
  if (existing && existing.kind !== 'design' && existing.kind !== 'default')
    throw new Error('Select a saved design.');
  const label = existing?.name ?? name.trim();
  if (!label || label.length > 80) throw new Error('Enter a design name of up to 80 characters.');
  const result = await request(scope, {
    action: 'save',
    kind: existing?.kind ?? 'design',
    id: existing?.id ?? crypto.randomUUID(),
    name: label,
    version: existing?.version ?? '0',
    art,
  });
  if (result?.updated !== 1) throw new Error('Reload the library to verify the saved design.');
}

/** A schedule affects unbooked occurrences. Materialized events are separate snapshots. */
export function brandingTargets(
  items: BrandingItem[],
  anchor: BrandingItem,
  mode: 'event' | 'future' | 'series'
): BrandingItem[] {
  if (anchor.kind !== 'event' && anchor.kind !== 'schedule') return [];
  if (mode === 'event') return [anchor];
  const schedule = anchor.kind === 'schedule' ? anchor.id : anchor.scheduleId;
  if (!schedule || !items.some((item) => item.kind === 'schedule' && item.id === schedule))
    return [];
  const from = Date.parse(anchor.startTime ?? '');
  if (mode === 'future' && anchor.kind === 'event' && !Number.isFinite(from)) return [];
  return items.filter((item) =>
    item.kind === 'schedule'
      ? item.id === schedule
      : item.kind === 'event' &&
        item.scheduleId === schedule &&
        (mode === 'series' ||
          anchor.kind === 'schedule' ||
          Date.parse(item.startTime ?? '') >= from)
  );
}
