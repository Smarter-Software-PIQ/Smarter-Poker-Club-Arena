/**
 * THE DURABLE OWN-RECORD HANDS (2026-12-01, PLO-OWNER lead-12 lane INFRA; engine/HorseOwnRecordLongWindow.ts).
 *
 * The long layer of the per-opponent bet records is kept as the learners' own per-hand increments in
 * public.horse_own_record_hands (one row per hand a person was dealt into; public increments only). Two database
 * functions reach it, service_role only:
 *  - fn_horse_own_record_append(p_rows jsonb): insert, a hand already stored is left as it is;
 *  - fn_horse_own_record_page(p_from, p_through, p_after_at, p_after_key, p_limit): one keyset page of the hands
 *    accepted in (p_from, p_through], oldest first.
 * Nothing here throws to a caller: a failure is reported and counted by the caller, and a decision never waits.
 */
import { supabase } from './supabase.js';
import type { OwnRecordRow } from '../engine/HorseOwnRecordLongWindow.js';

/** Rows per append call (the function refuses more). */
export const OWN_RECORD_APPEND_MAX = 200;
/** Rows per page read. */
export const OWN_RECORD_PAGE_ROWS = 2000;

/** Appends rows (at most OWN_RECORD_APPEND_MAX); resolves to the rows the database newly stored, or null on failure. */
export async function appendOwnRecordRows(rows: readonly OwnRecordRow[]): Promise<number | null> {
  if (rows.length === 0) return 0;
  if (rows.length > OWN_RECORD_APPEND_MAX) return null;
  try {
    const { data, error } = await supabase.rpc('fn_horse_own_record_append', {
      p_rows: rows.map((r) => ({
        hand_key: r.hand_key,
        family: r.family,
        accepted_at: new Date(r.at_ms).toISOString(),
        speed: r.speed,
        version: r.version,
        increments: r.increments,
      })),
    });
    if (error) return null;
    const n = Number(data);
    return Number.isInteger(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

/**
 * One page of stored hands accepted in (fromMs, throughMs], after the keyset cursor; null on failure.
 *
 * ONE GAME'S PAGE (lead-19 record19 2026-12-11): with `family`, the page holds that game's hands only
 * (fn_horse_own_record_family_page, keyset on (family, accepted_at, hand_key)), so a game's lifetime chain receives
 * its own rows and its load time grows with its own lifetime, not every game's (before: each chain paged every family
 * and discarded the others: about 55 MB a chain on Dec 11, 165 MB at three times the volume). Until that function is
 * installed (an engine ahead of its migration), the call falls back to the shared page and keeps the game's rows: the
 * cursor still moves on the shared page's last row, so no hand is skipped.
 */
export async function readOwnRecordPage(
  fromMs: number,
  throughMs: number,
  after: { atMs: number; key: string } | null,
  limit = OWN_RECORD_PAGE_ROWS,
  family?: 'plo4' | 'plo5' | 'nlh'
): Promise<OwnRecordRow[] | null> {
  try {
    const args = {
      p_from: new Date(fromMs).toISOString(),
      p_through: new Date(throughMs).toISOString(),
      p_after_at: after ? new Date(after.atMs).toISOString() : null,
      p_after_key: after ? after.key : null,
      p_limit: limit,
    };
    let { data, error } = family
      ? await supabase.rpc('fn_horse_own_record_family_page', { ...args, p_family: family })
      : await supabase.rpc('fn_horse_own_record_page', args);
    if (family && error) ({ data, error } = await supabase.rpc('fn_horse_own_record_page', args));
    if (error || !Array.isArray(data)) return null;
    return (data as Array<Record<string, unknown>>).map((r) => ({
      hand_key: String(r.hand_key ?? ''),
      family: r.family as OwnRecordRow['family'],
      at_ms: Date.parse(String(r.accepted_at ?? '')),
      speed: (r.speed ?? null) as OwnRecordRow['speed'],
      version: Number(r.version),
      increments: r.increments as OwnRecordRow['increments'],
    }));
  } catch {
    return null;
  }
}
