/**
 * LAW: ONLY VERIFIED PAID DIAMOND STORE PURCHASES MAY CREATE `diamond_purchase_lots` ROWS.
 *
 * Owner ruling (Dan, 2026-12-30):
 *   - Purchased diamonds from the Diamond Store pay Regular Unrestricted Chips on Diamond Spins.
 *   - Any and all free diamonds, earned diamonds, mission/streak rewards, daily bonuses,
 *     3-card Diamond Wheel wins, admin comps, and player-to-player diamond gifts MUST pay
 *     Promo Chips (4x play-through).
 *
 * Owner ruling (Dan, 2026-12-31): every Diamond in a purchased pack counts as purchased, its bonus
 * included; Diamonds received in a $1 VIP month or a VIP renewal are restricted.
 *
 * Because `deduct_diamonds` determines purchased vs free diamonds from FIFO consumption of
 * `public.diamond_purchase_lots`, no migration outside the verified Diamond Store purchase
 * clearing paths may insert rows into `public.diamond_purchase_lots`.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(__dirname, '..', 'supabase', 'migrations');

const VIP_GRANTS = join(__dirname, 'fixtures/promo-scenarios/vip-diamond-grants-2026-12-31.sql');

const ALLOWED_PURCHASE_LOT_WRITERS = new Set([
  '20260903003327_diamond_d_purchase_clearing.sql',
  '20260907220229_diamond_review_the_alarms_measure_the_right_things.sql',
]);

/** Gives Diamonds a purchase lot: a new row, or more Diamonds on one that exists. */
const GIVES_A_LOT =
  /\b(?:INSERT\s+INTO|MERGE\s+INTO|COPY)\s+(?:ONLY\s+)?(?:public\.)?"?diamond_purchase_lots\b|\bUPDATE\s+(?:ONLY\s+)?(?:public\.)?"?diamond_purchase_lots\b[^;]*?\bSET\b[^;]*?\bissued\s*=/i;
const givesALot = (sql: string) => GIVES_A_LOT.test(sql.replace(/--[^\n]*/g, ''));

describe('only verified paid Diamond Store purchases create diamond_purchase_lots rows', () => {
  it('no unreviewed migration gives Diamonds a purchase lot', () => {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    const offenders = files.filter(
      (file) =>
        !ALLOWED_PURCHASE_LOT_WRITERS.has(file) &&
        givesALot(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    );

    expect(
      offenders,
      'Unreviewed migration gives Diamonds a row in public.diamond_purchase_lots: free, earned, gifted and VIP Diamonds must NEVER have a purchase lot'
    ).toEqual([]);
  });

  /**
   * Dan, 2026-12-31: Diamonds "received in a $1 vip or vip renewal are restricted".
   * The World Hub installs these functions, so production's bodies are read here.
   */
  it('no VIP grant gives its Diamonds a purchase lot, or settles a purchase', () => {
    const grants = readFileSync(VIP_GRANTS, 'utf8');
    for (const name of [
      'fn_sp_vip_signup_promo_award',
      'fn_sp_vip_renewal_promo_award',
      'grant_lifetime_vip_monthly_diamonds',
    ])
      expect(grants).toContain(`FUNCTION public.${name}(`);
    expect(grants).not.toMatch(/diamond_purchase_lots|diamond_purchases|settle_diamond_card/);
  });

  it('sees a VIP grant that does', () => {
    const grants = readFileSync(VIP_GRANTS, 'utf8');
    const planted = (line: string) => grants.replace('v_mint := public.fn_ca_mint(', `${line}\n$&`);
    expect(givesALot(grants)).toBe(false);
    for (const line of [
      'INSERT INTO public.diamond_purchase_lots (user_id, issued) VALUES (p_user_id, 500);',
      'insert into diamond_purchase_lots(user_id, issued) values (p_user_id, 500);',
      'UPDATE public.diamond_purchase_lots SET issued = issued + 500 WHERE user_id = p_user_id;',
      'MERGE INTO public.diamond_purchase_lots l USING x ON false WHEN NOT MATCHED THEN INSERT DEFAULT VALUES;',
    ])
      expect(givesALot(planted(line)), line).toBe(true);
    // Spending from a lot is not giving one.
    expect(givesALot('UPDATE public.diamond_purchase_lots SET consumed = consumed + v_take;')).toBe(
      false
    );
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
