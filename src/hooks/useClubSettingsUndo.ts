import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { RAKE_INHERIT } from '../config/RakeConfig';
import { reportError } from '../utils/errorReporter';

/**
 * WHAT AN OWNER SAVED BY MISTAKE, AND HOW IT WAS BEFORE (2027-01-02).
 *
 * The database already writes down every save of a club's settings with the values it replaced
 * (fn_audit_club_settings_change), and lets the club's owner read it. This turns those rows into
 * changes that can be put back, and puts one back through the same row update the page saves with.
 */
const LABELS = {
  name: 'Name',
  description: 'Description',
  tagline: 'Tag Line',
  lobby_message: 'Club Message',
  is_public: 'Public',
  requires_approval: 'Approval',
  default_rake_percent: 'Rake %',
  rake_cap: 'Rake Cap',
  logo_url: 'Logo',
} as const;
type Field = keyof typeof LABELS;
type Values = Partial<Record<Field, unknown>>;

export interface SettingsSave {
  id: string;
  at: string;
  /** What the save replaced, as the database had it. */
  before: Values;
  changes: { field: Field; label: string; was: string; now: string }[];
}

/** One value, whichever way an empty one was stored. */
const plain = (field: Field, value: unknown): string | number | boolean => {
  if (field === 'default_rake_percent' || field === 'rake_cap')
    return value == null ? RAKE_INHERIT : Number(value);
  return typeof value === 'boolean' ? value : value == null ? '' : String(value);
};

const words = (field: Field, value: unknown): string => {
  const v = plain(field, value);
  if (field === 'logo_url') return v ? 'Earlier Logo' : 'No Logo';
  if (typeof v === 'number') return v < 0 ? 'House Schedule' : v.toLocaleString();
  if (typeof v === 'boolean') return v ? 'On' : 'Off';
  return v || 'Blank';
};

/**
 * The saves that still stand, newest first. A field is offered only by the newest save that changed
 * it and only while the club still has what that save wrote, so nothing newer is ever undone unseen.
 */
export function savesToPutBack(rows: unknown, current: Values): SettingsSave[] {
  if (!Array.isArray(rows)) return [];
  const seen = new Set<Field>();
  const saves: SettingsSave[] = [];
  for (const row of rows) {
    const before = (row?.before_state ?? {}) as Values;
    const after = (row?.after_state ?? {}) as Values;
    const save: SettingsSave = {
      id: String(row?.id),
      at: String(row?.created_at),
      before: {},
      changes: [],
    };
    for (const field of Object.keys(LABELS) as Field[]) {
      if (!(field in before) || !(field in after) || seen.has(field)) continue;
      seen.add(field);
      if (plain(field, current[field]) !== plain(field, after[field])) continue;
      if (plain(field, before[field]) === plain(field, after[field])) continue;
      save.before[field] = before[field];
      save.changes.push({
        field,
        label: LABELS[field],
        was: words(field, before[field]),
        now: field === 'logo_url' && after[field] ? 'New Logo' : words(field, after[field]),
      });
    }
    if (save.changes.length > 0) saves.push(save);
  }
  return saves;
}

/**
 * The form and its saved copy once `save` has been put back. Only the fields that were put back move,
 * and one the owner has typed in since keeps what he typed: it is still his unsaved change. Without
 * this the form held the mistake beside his other edits, and his next Save would have made it again.
 */
export function afterPutBack<T extends object>(form: T, saved: T, save: SettingsSave) {
  const next = { form: { ...form }, saved: { ...saved } };
  for (const field of Object.keys(save.before) as Field[]) {
    if (!(field in saved)) continue;
    const key = field as unknown as keyof T;
    const value = plain(field, save.before[field]) as T[keyof T];
    if (form[key] === saved[key]) next.form[key] = value;
    next.saved[key] = value;
  }
  return next;
}

export async function putSettingsBack(clubUUID: string, save: SettingsSave): Promise<void> {
  const row: Record<string, unknown> = { ...save.before };
  if ('logo_url' in row) {
    if (row.logo_url) {
      const file = await fetch(String(row.logo_url), { method: 'HEAD' }).catch(() => null);
      if (!file?.ok) throw new Error('That Logo Is No Longer On File. Add It Again.');
    }
    row.avatar_url = row.logo_url;
  }
  if ('lobby_message' in row)
    row.lobby_message_updated_at = row.lobby_message ? new Date().toISOString() : null;
  const { data, error } = await supabase.from('clubs').update(row).eq('id', clubUUID).select('id');
  if (error) throw error;
  if (!data || data.length === 0) throw new Error('Only The Club Owner Can Change These Settings.');
  masterBus.emit('CLUB_UPDATED', { clubId: clubUUID });
  masterBus.emit('CLUB_SETTINGS_UPDATED', { clubId: clubUUID });
}

/** The saves of this club, read again whenever the page's own copy of the settings moves. */
export function useClubSettingsUndo(
  clubUUID: string | null,
  enabled: boolean,
  current: Values,
  revision: number
): SettingsSave[] {
  const [read, setRead] = useState<{ club: string; rows: unknown } | null>(null);
  const asked = useRef(0);
  const load = useCallback(async () => {
    if (!clubUUID || !enabled) return;
    const mine = ++asked.current;
    let rows: unknown = null;
    try {
      const { data, error } = await supabase
        .from('audit_trail')
        .select('id, created_at, before_state, after_state')
        .eq('club_id', clubUUID)
        .eq('action', 'update_club_settings')
        .order('created_at', { ascending: false })
        .limit(20);
      if (error) throw error;
      rows = data;
    } catch (error) {
      // Without the record there is nothing to offer; the settings themselves still work.
      reportError(error, 'useClubSettingsUndo.read');
    }
    if (mine === asked.current) setRead({ club: clubUUID, rows });
  }, [clubUUID, enabled]);
  useEffect(() => {
    void load();
  }, [load, revision]);
  return read && enabled && read.club === clubUUID ? savesToPutBack(read.rows, current) : [];
}
