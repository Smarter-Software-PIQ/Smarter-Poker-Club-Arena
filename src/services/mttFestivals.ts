import { supabase } from '../lib/supabase';
import { isUnlimitedTournamentFormat } from '../utils/tournamentPresentation';
import { isUUID } from '../utils/clubIdResolver';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { isSatelliteEvent } from '../../server/src/tournament/isSatelliteEvent';
import { isRetiredTournament } from '../lib/retiredTournamentVisibility';
import { artworkDraft, type MttArtworkDraft } from '../lib/mttArtworkDraft';
import type { BrandingScope } from './mttBranding';

export type FestivalEvent = { id: string; name: string; start: string };
export type Festival = BrandingScope & {
  id: string;
  version: string;
  title: string;
  rules: string;
  trophy: string;
  art: MttArtworkDraft;
  published: boolean;
  events: FestivalEvent[];
  unavailable: number;
};
export const MAX_FESTIVAL_EVENTS = 96;
const validId = (v: unknown): v is string => typeof v === 'string' && isUUID(v);
const visibleId = (v: unknown): v is string => validId(v) && !isRetiredTournament(v.toLowerCase());

export function festivalScope(t: Record<string, unknown>): BrandingScope | null {
  if (
    !validId(t.club_id) ||
    (t.union_id !== null && t.union_id !== t.club_id) ||
    !visibleId(t.id) ||
    t.is_private !== false ||
    t.password_required ||
    isSatelliteEvent(t) ||
    !['MTT', 'XMTT'].includes(String(t.tournament_type)) ||
    !isUnlimitedTournamentFormat(t) ||
    ['spin', 'sng'].includes(String(t.variant).toLowerCase())
  )
    return null;
  return { clubId: t.club_id, unionId: t.union_id as string | null };
}

function checked(scope: BrandingScope, value: unknown): Festival {
  const row = value as Festival;
  if (
    !row ||
    row.clubId !== scope.clubId ||
    row.unionId !== (scope.unionId ?? null) ||
    !validId(row.id) ||
    typeof row.version !== 'string' ||
    !/^[1-9]\d{0,17}$/.test(row.version) ||
    typeof row.published !== 'boolean' ||
    !row.art ||
    typeof row.art !== 'object' ||
    Array.isArray(row.art) ||
    ![row.title, row.rules, row.trophy].every((v) => typeof v === 'string' && v.trim()) ||
    !Number.isSafeInteger(row.unavailable) ||
    row.unavailable < 0 ||
    !Array.isArray(row.events) ||
    row.events.length + row.unavailable > MAX_FESTIVAL_EVENTS ||
    !row.events.every(
      (e) =>
        e &&
        visibleId(e.id) &&
        typeof e.name === 'string' &&
        typeof e.start === 'string' &&
        Number.isFinite(Date.parse(e.start))
    ) ||
    new Set(row.events.map((e) => e.id)).size !== row.events.length
  )
    throw new Error('Incomplete Festival Record');
  return { ...row, art: artworkDraft(row.art) };
}

async function request(
  scope: BrandingScope,
  p_request: Record<string, unknown>,
  signal?: AbortSignal
) {
  return runWithRequestDeadline(
    (s) =>
      supabase
        .rpc('mtt_festivals', {
          p_club: scope.clubId,
          p_union: scope.unionId ?? null,
          p_request,
        })
        .abortSignal(s),
    { signal }
  );
}

export async function festivals(
  scope: BrandingScope,
  signal: AbortSignal,
  event?: string
): Promise<Festival[]> {
  if (event !== undefined && !visibleId(event)) throw new Error('Invalid Event');
  const { data, error } = await request(
    scope,
    event ? { action: 'event', event } : { action: 'list' },
    signal
  );
  if (error || !Array.isArray(data)) throw new Error('Festival Access Unavailable');
  const rows: Festival[] = data.map((row: unknown) => checked(scope, row));
  if (
    event &&
    (rows.length > 1 ||
      rows.some((f) => !f.published || f.unavailable || !f.events.some((e) => e.id === event)))
  )
    throw new Error('Unconfirmed Festival Membership');
  return rows;
}

export class FestivalRefusal extends Error {}
/** No automatic repeat after an interrupted response. Read back using the
 * original ID and version. An old version cannot overwrite an intervening edit. */
export async function saveFestival(row: Festival, action: 'save' | 'withdraw') {
  const { id, version, published, title, trophy, rules, art, events } = row;
  const { data, error } = await request(
    row,
    action === 'withdraw'
      ? { action, id, version }
      : {
          action,
          id,
          version,
          published,
          title: title.trim(),
          trophy: trophy.trim(),
          rules: rules.trim(),
          art: artworkDraft(art),
          events: events.map((e) => e.id),
        }
  );
  if (error?.code === '22023')
    throw new FestivalRefusal('Check The Series Name, Rules, Trophy And Club Artwork.');
  if (error?.code === '42501')
    throw new FestivalRefusal('Check Owner Access And Locked Artwork Settings.');
  if (error?.code === '55P03')
    throw new FestivalRefusal('An Event Is Busy. Reload Before Publishing.');
  if (error?.code === 'P0001')
    throw new FestivalRefusal(
      error.message === 'event_in_published_festival'
        ? 'An Event Already Belongs To Another Published Festival.'
        : 'The Festival Or Its Events Changed. Reload To Review The Latest Version.'
    );
  const expectedVersion = String(BigInt(version) + 1n);
  if (
    error ||
    data?.id !== id ||
    data.version !== expectedVersion ||
    data.published !== (action === 'save' && published)
  )
    throw new Error('Save Unconfirmed');
  return expectedVersion;
}

const BATCH = 48;
/** The picker uses ordinary public row access. The database separately
 * checks the same event set under lock at publication. */
export async function festivalChoices(
  scope: BrandingScope,
  month: Date,
  page: number,
  signal: AbortSignal
) {
  const end = new Date(month.getFullYear(), month.getMonth() + 1, 1);
  const { data, error } = await runWithRequestDeadline(
    (s) => {
      const q = supabase
        .from('tournaments')
        .select(
          'id,name,start_time,is_private,club_id,union_id,tournament_type,variant,format_contract,satellite_target_id,satellite_target'
        )
        .eq('club_id', scope.clubId)
        .eq('is_private', false)
        .in('tournament_type', ['MTT', 'XMTT'])
        .gte('start_time', month.toISOString())
        .lt('start_time', end.toISOString())
        .order('start_time')
        .order('id')
        .range(page * BATCH, (page + 1) * BATCH);
      return (scope.unionId ? q.eq('union_id', scope.unionId) : q.is('union_id', null)).abortSignal(
        s
      );
    },
    { signal }
  );
  if (error || !Array.isArray(data)) throw new Error('Event Schedule Unavailable');
  const rows: FestivalEvent[] = [];
  for (const row of data.slice(0, BATCH)) {
    const host = festivalScope(row);
    if (
      !host ||
      host.clubId !== scope.clubId ||
      host.unionId !== (scope.unionId ?? null) ||
      typeof row.name !== 'string' ||
      !Number.isFinite(Date.parse(row.start_time))
    )
      continue;
    rows.push({ id: row.id, name: row.name, start: row.start_time });
  }
  return { rows, more: data.length > BATCH };
}
