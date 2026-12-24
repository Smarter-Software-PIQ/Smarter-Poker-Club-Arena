import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');

describe('VIP promo settlement SLA and py_ charge hardening law', () => {
  it('accepts both ch_ and py_ Stripe charge prefixes in VIP settlement and reversal migrations', () => {
    const pyMigration = readFileSync(
      join(ROOT, 'supabase/migrations/20261223142406_a_vip_payment_made_through_link_is_a_payment.sql'),
      'utf8'
    );
    expect(pyMigration).toContain("^(ch|py)_[A-Za-z0-9]+$");
    expect(pyMigration).toContain('public.fn_sp_settle_vip_paid_invoice');
    expect(pyMigration).toContain('public.fn_sp_vip_promo_payment_reversed');
  });

  it('guards unsettled $1 VIP subscriptions (2-min SLA + auto-resolve) and Midway promo floor in fn_sp_critical_scan', () => {
    const slaMigration = readFileSync(
      join(ROOT, 'supabase/migrations/20261223174101_critical_scan_unsettled_vip_and_promo_floor.sql'),
      'utf8'
    );
    expect(slaMigration).toContain('@replaces-md5: public.fn_sp_critical_scan()=a21af4b3a9ac41ddad16dbf64f01d378');
    expect(slaMigration).toContain('vip_signup_unsettled');
    expect(slaMigration).toContain("interval '2 minutes'");
    expect(slaMigration).toContain('CriticalPage.vip_signup_unsettled');
    expect(slaMigration).toContain('midway_promo_wallet_low');
    expect(slaMigration).toContain('midway_promo_floor_chips');
    expect(slaMigration).toContain('REVOKE ALL ON FUNCTION public.fn_sp_critical_scan() FROM PUBLIC, anon, authenticated;');
    expect(slaMigration).toContain('GRANT EXECUTE ON FUNCTION public.fn_sp_critical_scan() TO service_role;');
  });
});
