/**
 * THE SHOWN RE-JAM RECORD'S BACKFILL, the pure part (rejam38, 2026-12-25; operators only, scripts/shown-jam-backfill.ts).
 *
 * The record (ShownJamRecord.ts) starts counting with the first engine release that carries its writer. Every hand
 * before that was applied to the lifetime profiles without it. This adds those hands' shown re-jams to a stored
 * profile, ADDITIVELY: only the record's own field is written. It is never a rebuild: hand_history no longer holds
 * most Horse-only hands older than about eight days, so a profile rebuilt from it would lose lifetime history.
 *
 * ONCE PER PROFILE. A filled profile carries `sjFill` (the cutoff it was filled to and how many events were added); a
 * profile that carries one is refused, so a second run adds nothing. The cutoff must be at or before the last hand
 * the PREVIOUS release applied: a hand the writer's release applied itself is already counted (never passed twice).
 * A stored record of a shape this code does not recognise is refused untouched.
 */
import { SHOWN_JAM_FIELDS, shownJamCellsOfHand, validShownJams } from './ShownJamRecord.js';

export interface ShownJamBackfillTotals {
  hands: number;
  tournamentHands: number;
  handsStatingAllInOrFold: number;
  handsWithShownJam: number;
  events: number;
}
const rec = (x: unknown): Record<string, unknown> | null =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null;

/** One page of hands-page rows into the running per-player additions. Hands at or after `beforeMs` are skipped. */
export function addShownJamBackfillRows(
  into: Map<string, number[]>,
  totals: ShownJamBackfillTotals,
  seen: Set<string>,
  rows: readonly unknown[],
  beforeMs: number
): void {
  for (const row of rows) {
    const r = rec(row);
    const id = typeof r?.id === 'string' ? r.id : null;
    const at = typeof r?.created_at === 'string' ? Date.parse(r.created_at) : NaN;
    if (!r || !id || !Number.isFinite(at) || at >= beforeMs || seen.has(id)) continue;
    seen.add(id);
    totals.hands++;
    if (r.tournament_id == null || String(r.game_variant ?? '').toLowerCase() !== 'nlh') continue;
    totals.tournamentHands++;
    if (
      Array.isArray(r.actions) &&
      r.actions.some((a) => typeof rec(rec(a)?.publicNode)?.allInOrFold === 'boolean')
    )
      totals.handsStatingAllInOrFold++;
    const cells = shownJamCellsOfHand(r);
    if (!cells) continue;
    totals.handsWithShownJam++;
    for (const [user, cell] of Object.entries(cells)) {
      let v = into.get(user);
      if (!v) into.set(user, (v = new Array<number>(SHOWN_JAM_FIELDS).fill(0)));
      v[cell] = v[cell]! + 1;
      totals.events++;
    }
  }
}

export type ShownJamFillRefusal = 'already_filled' | 'unknown_shape' | 'bad_addition' | 'nothing';
/**
 * The stored profile with the additions merged, or why not. The input is not changed. Everything but `sj` and
 * `sjFill` is returned exactly as it was.
 */
export function fillShownJams(
  profile: Record<string, unknown>,
  add: readonly number[],
  beforeMs: number
): { profile: Record<string, unknown> } | { refused: ShownJamFillRefusal } {
  if (!validShownJams(add)) return { refused: 'bad_addition' };
  const n = add.reduce((a, b) => a + b, 0);
  if (n === 0) return { refused: 'nothing' };
  if (profile.sjFill !== undefined) return { refused: 'already_filled' };
  if (profile.sj !== undefined && !validShownJams(profile.sj)) return { refused: 'unknown_shape' };
  const cur = (profile.sj as number[] | undefined) ?? new Array<number>(SHOWN_JAM_FIELDS).fill(0);
  return {
    profile: {
      ...profile,
      sj: cur.map((x, i) => x + add[i]!),
      sjFill: { before: beforeMs, n },
    },
  };
}
