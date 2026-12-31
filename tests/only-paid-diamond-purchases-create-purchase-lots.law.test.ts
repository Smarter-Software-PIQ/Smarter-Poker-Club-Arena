/**
 * LAW: ONLY VERIFIED PAID DIAMOND STORE PURCHASES MAY CREATE `diamond_purchase_lots` ROWS.
 *
 * Owner ruling (Dan, 2026-12-30):
 *   - Purchased diamonds from the Diamond Store pay Regular Unrestricted Chips on Diamond Spins.
 *   - Any and all free diamonds, earned diamonds, mission/streak rewards, daily bonuses,
 *     3-card Diamond Wheel wins, admin comps, and player-to-player diamond gifts MUST pay
 *     Promo Chips (4x play-through).
 *
 * Because `deduct_diamonds` determines purchased vs free diamonds from FIFO consumption of
 * `public.diamond_purchase_lots`, no migration outside the verified Diamond Store purchase
 * clearing paths may insert rows into `public.diamond_purchase_lots`.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(__dirname, '..', 'supabase', 'migrations');

const ALLOWED_PURCHASE_LOT_WRITERS = new Set([
  '20260903003327_diamond_d_purchase_clearing.sql',
  '20260907220229_diamond_review_the_alarms_measure_the_right_things.sql',
]);

describe('only verified paid Diamond Store purchases create diamond_purchase_lots rows', () => {
  it('no unreviewed migration inserts into public.diamond_purchase_lots', () => {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    const offenders: string[] = [];
    for (const file of files) {
      if (ALLOWED_PURCHASE_LOT_WRITERS.has(file)) continue;
      const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8').replace(/--[^\n]*/g, '');
      if (/\bINSERT\s+INTO\s+(?:public\.)?diamond_purchase_lots\b/i.test(sql)) {
        offenders.push(file);
      }
    }

    expect(
      offenders,
      'Unreviewed migration inserts into public.diamond_purchase_lots — free/earned/gifted diamonds must NEVER create purchase lots'
    ).toEqual([]);
  });

  it('the refund/chargeback guard trigger is installed on public.diamond_purchase_lots', () => {
    const guardSql = readFileSync(
      join(MIGRATIONS_DIR, '20261230231000_diamond_spin_refund_guard_and_cashout_snapshot.sql'),
      'utf8'
    );
    expect(guardSql).toContain('trg_ca_diamond_lot_refund_unrestricted_guard');
    expect(guardSql).toContain(
      'AFTER UPDATE OF refunded, frozen_at ON public.diamond_purchase_lots'
    );
    expect(guardSql).toContain('diamond_refund_unrestricted_spin_alerts');
    expect(guardSql).toContain("'recent_unrestricted_diamond_spin_wins'");
  });
});
