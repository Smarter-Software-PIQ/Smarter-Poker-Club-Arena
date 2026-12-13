import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
const read = (path: string) => readFileSync(path, 'utf8');
const sql = read(
  'supabase/migrations/20261116154719_promo_tickets_require_cashable_wallets_and_keep_entry_source.sql'
);
const reenableSql = read(
  'supabase/migrations/20261212182041_enable_promo_wallet_tickets_with_play_through_at_redemption.sql'
);
const workflow = read('.github/workflows/promo-play-through.yml');
const page = read('src/pages/CashierTradePage.tsx');

describe('Tickets use cashable player or agent chips; promo enters tournaments directly', () => {
  it('runs the original money owners and source fixtures in the maintained native workflow', () => {
    for (const path of [
      'scripts/ci/test-promo-ticket-play-through.py',
      'scripts/ci/fixtures/promo-ticket-play-through/**',
      'tests/fixtures/promo-ticket-play-through/**',
      'supabase/migrations/*_promo_tickets_*.sql',
      'supabase/migrations/*_promo_principal_*.sql',
    ])
      expect(workflow).toContain(path);
    expect(workflow).toContain(
      'python3 -B scripts/ci/test-promo-ticket-play-through.py --output artifacts/promo-ticket-play-through'
    );
    expect(workflow).toContain('packages: postgresql-17 postgresql-17-plpgsql-check');
    expect(workflow).toContain('--require-resolution-guard');
    expect(read('scripts/ci/test-promo-ticket-play-through.py')).toContain(
      'actual deferred production guard refuses the original missing H callback'
    );
  });
  it('preserves historical Nov 16 guard migration and enforces Promo Play Through on re-enabled promo tickets (2026-12-12)', () => {
    expect(sql).toContain('promo_ticket_purchase_forbidden');
    expect(sql).toContain('b6ff2586a9f6b58cd334e25367b40756');
    expect(sql).not.toContain('CREATE FUNCTION public.fn_ca_promo_ticket_principal');
    expect(sql).not.toContain('ca_promo_ticket_entry_bridges');
    // 2026-12-12 owner direction: owner, co_owner, super_agent, agent, sub_agent may send
    // tickets from their promo wallet, and redemption/entry attaches a promo_ticket_redeem grant.
    expect(reenableSql).toContain(
      "v_role not in ('owner', 'co_owner', 'super_agent', 'agent', 'sub_agent')"
    );
    expect(reenableSql).toContain("'promo_ticket_redeem'");
    expect(reenableSql).toContain('public.fn_ca_promo_play_through_record_grant(');
    expect(reenableSql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_cashier_promo_ticket_send(uuid, uuid, numeric, text)'
    );
    expect(page).toContain('canSendPromoTicket(myRole)');
    expect(page).toContain('value="promo_wallet"');
    expect(page).toContain('value="agent_wallet"');
    expect(page).toContain('(Cashable Chips Only)');
  });
  it('protects both original source wallets and exact entry refund provenance', () => {
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_issue_cashable_ticket_owned(uuid,uuid,numeric,text,text,text) FROM PUBLIC,anon,authenticated,service_role;'
    );
    expect(sql).toContain('funding_source');
    expect(sql).toContain('fn_ca_promo_integrity_locked_at');
    expect(sql).toContain('promo_refund_entitlement_does_not_match_credit');
    expect(sql).toContain('fn_ca_promo_lock_grant_funds');
    expect(sql).toContain('CREATE FUNCTION public.fn_cashier_agent_ticket_batch');
    expect(page).toContain("'fn_cashier_agent_ticket_batch'");
    expect(page).toContain(
      "else if (kind === 'ticket' && uncertainRecovery.source === 'agent_wallet')"
    );
  });
  it('records Free Buy principal only from its original actual funding transition', () => {
    expect(sql).toContain(
      'CREATE TRIGGER ca_promo_free_buy_funded AFTER INSERT ON public.chip_ledger'
    );
    expect(sql).toContain("NEW.from_label IS DISTINCT FROM 'union_wallets.promo_wallet'");
    expect(sql).toContain("'free_buy_funding:'||NEW.id||':'||r.id");
    expect(sql).not.toContain("'free_buy_ticket:'||NEW.registration_id");
    const native = read('scripts/ci/test-promo-ticket-play-through.py');
    expect(native).toContain('free-buy-funding-owners.json');
    expect(native).toContain('covered guarantee U zero creates no coupon debt');
    expect(native).toContain(
      'late mystery funding never attaches a new target to an already lost final registration'
    );
  });
});
