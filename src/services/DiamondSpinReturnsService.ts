/**
 * WHAT DIAMOND SPINS COLLECTED AND PAID (owner ruling 2026-12-22: "aggregated by
 * how much was taken in to what was paid out"). Read by the host's owners and
 * admins only, from the daily rows the spins and games themselves write in the
 * transaction that moves the money. Nothing here scans the ledger.
 */
import { supabase } from '../lib/supabase';

export type ReturnsBook = 'paid' | 'free' | 'horse';
export type ReturnsComponent = 'wheel' | 'plinko' | 'crash' | 'crossing' | 'mines';
export const RETURNS_BOOKS: readonly ReturnsBook[] = ['paid', 'free', 'horse'];
export const RETURNS_COMPONENTS: readonly ReturnsComponent[] = [
  'wheel',
  'plinko',
  'crash',
  'crossing',
  'mines',
];

export interface ReturnsRow {
  /** The club day, in Central time, as YYYY-MM-DD. */
  day: string;
  book: ReturnsBook;
  component: ReturnsComponent;
  collected: number;
  paid: number;
  /** The part of `paid` the prize pool added. */
  extra: number;
  rounds: number;
}
export interface ReturnsPool {
  component: ReturnsComponent;
  collected: number;
  paid: number;
  owed: number;
  top_ups_paid: number;
  surplus: number;
  rounds: number;
}
export interface SpinReturns {
  today: string;
  days: number;
  contract_version: number;
  rows: ReturnsRow[];
  pool: ReturnsPool[];
  horse_daily_chip_cap: number;
  free_budget_chips: number;
  free_budget_days: number;
}

const figure = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n))
    throw new Error('The Returns Could Not Be Read');
  return n;
};
const known = <T extends string>(v: unknown, list: readonly T[]): v is T => list.includes(v as T);

export function parseSpinReturns(data: unknown): SpinReturns {
  const v = data as Record<string, unknown> | null;
  if (v?.ok === false && typeof v.error === 'string') throw new Error(v.error);
  if (v?.ok !== true || !Array.isArray(v.rows) || !Array.isArray(v.pool))
    throw new Error('The Returns Could Not Be Read');
  return {
    today: String(v.today),
    days: figure(v.days),
    contract_version: figure(v.contract_version),
    // Certification accounts keep a book of their own and are never reported here.
    rows: (v.rows as Record<string, unknown>[])
      .filter((r) => known(r.book, RETURNS_BOOKS) && known(r.component, RETURNS_COMPONENTS))
      .map((r) => ({
        day: String(r.day),
        book: r.book as ReturnsBook,
        component: r.component as ReturnsComponent,
        collected: figure(r.collected),
        paid: figure(r.paid),
        extra: figure(r.extra),
        rounds: figure(r.rounds),
      })),
    pool: (v.pool as Record<string, unknown>[])
      .filter((r) => known(r.component, RETURNS_COMPONENTS))
      .map((r) => ({
        component: r.component as ReturnsComponent,
        collected: figure(r.collected),
        paid: figure(r.paid),
        owed: figure(r.owed),
        top_ups_paid: figure(r.top_ups_paid),
        surplus: figure(r.surplus),
        rounds: figure(r.rounds),
      })),
    horse_daily_chip_cap: figure(v.horse_daily_chip_cap ?? 0),
    free_budget_chips: figure(v.free_budget_chips ?? 0),
    free_budget_days: figure(v.free_budget_days ?? 0),
  };
}

export interface ReturnsTotal {
  collected: number;
  paid: number;
  extra: number;
  rounds: number;
}
/** One book, one game (or every game), summed into the keys `by` names. */
export function sumReturns<K extends string>(
  rows: readonly ReturnsRow[],
  by: (row: ReturnsRow) => K
): Map<K, ReturnsTotal> {
  const out = new Map<K, ReturnsTotal>();
  for (const row of rows) {
    const key = by(row);
    const t = out.get(key) ?? { collected: 0, paid: 0, extra: 0, rounds: 0 };
    out.set(key, {
      collected: t.collected + row.collected,
      paid: t.paid + row.paid,
      extra: t.extra + row.extra,
      rounds: t.rounds + row.rounds,
    });
  }
  return out;
}
/** Paid as a share of collected, or null where nothing was collected. */
export const returnShare = (t: { collected: number; paid: number }): number | null =>
  t.collected > 0 ? t.paid / t.collected : null;

export const DiamondSpinReturnsService = {
  async read(clubId: string, days: number): Promise<SpinReturns> {
    const { data, error } = await supabase.rpc(
      'fn_diamond_spin_returns' as never,
      { p_club_id: clubId, p_days: days } as never
    );
    if (error) throw error;
    return parseSpinReturns(data);
  },
  /** What this host's horses may be paid in a day before they stop spinning. */
  async setHorseCap(clubId: string, chips: number): Promise<number> {
    const { data, error } = await supabase.rpc(
      'fn_diamond_spins_set_horse_cap' as never,
      { p_club_id: clubId, p_chips: chips } as never
    );
    if (error) throw error;
    const v = data as { ok?: boolean; error?: string; horse_daily_chip_cap?: unknown } | null;
    if (v?.ok !== true) throw new Error(v?.error ?? 'The Horse Limit Was Not Saved');
    return figure(v.horse_daily_chip_cap);
  },
};
