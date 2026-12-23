/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  VIP IS BOUGHT WITH MONEY ONLY, AND THE PRICES AGREE WITH THE RULING
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Dan's ruling: VIP is $1 for the first month, then $20 a month, and VIP is
 * only ever bought. Bought means money. Diamonds do not buy VIP.
 *
 * A production audit on 2026-12-22 found four places that disagreed:
 *
 *   A. Diamonds still bought VIP. This tab carried a "Pay N Diamonds" button
 *      on every plan, World Hub served /api/store/purchase-vip-with-diamonds,
 *      public.purchase_vip_with_diamonds_atomic debited the wallet and wrote
 *      the membership, and public.send_vip_gift_atomic took Diamonds for a
 *      gift a friend redeemed as VIP. One membership was sold that way
 *      (2026-11-02, 2,000 Diamonds). The 2026-12-18 "VIP Is Only Ever Bought"
 *      work kept the route because it read a Diamond debit as a purchase.
 *   B. public.iap_products sold VIP in the app stores at $9.99 a month and
 *      $99.99 a year, placeholder prices seeded on 2026-09-08.
 *   C. The emoji pack and the tag pack cost 1 Diamond for a permanent unlock,
 *      the January seed price, never reviewed.
 *   D. public.is_vip(uuid) answered from vip_subscriptions only (false for
 *      Lifetime and gifted members) and feature_pricing.vip_tiers_included
 *      still listed bronze / silver / gold.
 *
 * Migration 20261223045248 closes all four in the database and guards each
 * with a constraint or a refusing function. This law holds the code side, and
 * holds the migration to its word, so none of it can be undone by an edit
 * that looks harmless.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

/** Source with comments removed, so history may be quoted in a comment. */
function code(path: string): string {
  return read(path)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '');
}

function filesUnder(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(ROOT, dir))) {
    const path = join(dir, name);
    if (statSync(join(ROOT, path)).isDirectory()) filesUnder(path, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

const MIGRATION =
  'supabase/migrations/20261223045248_vip_is_only_bought_with_money_and_four_pricing_leftovers_are.sql';

describe('A. no Club Arena surface turns Diamonds into VIP', () => {
  const sources = filesUnder('src').map((path) => ({ path, text: code(path) }));

  it('no source file calls the retired World Hub route or a Diamond-for-VIP database function', () => {
    const offenders = sources
      .filter(({ text }) =>
        /purchase-vip-with-diamonds|purchase_vip_with_diamonds|fn_purchase_vip_card/.test(text)
      )
      .map(({ path }) => relative(ROOT, join(ROOT, path)));
    expect(offenders).toEqual([]);
  });

  it('the membership tab has no Diamond purchase: no button, no request, no recovery', () => {
    const tab = code('src/pages/marketplace/MembershipTab.tsx');
    for (const gone of [
      'buyWithDiamonds',
      'diamondCheckoutReady',
      'vip-diamonds',
      'Diamond-Paid',
      'priceDiamonds)} Diamonds',
      'wallet.diamonds',
    ]) {
      expect(tab, `MembershipTab still carries "${gone}"`).not.toContain(gone);
    }
    expect(tab).not.toMatch(/Pay \$\{[^}]*\} Diamonds/);
  });

  it('the shared marketplace module has no Diamond-for-VIP helper and never requires Diamond checkout', () => {
    const shared = code('src/pages/marketplace/marketplaceShared.ts');
    expect(shared).not.toContain('vipDiamondOfferConfirmation');
    expect(shared).not.toContain('verifiedVipDiamondPurchaseReceipt');
    expect(shared).not.toContain('isVerifiedVipPurchasePrecommitRefusal');
    expect(shared).not.toContain("'vip_diamonds'");
    // The catalog is accepted whichever way World Hub answers, so the two
    // repos never have to deploy in a fixed order, and the field decides
    // nothing here.
    expect(shared).not.toMatch(/diamondCheckoutReady\s*[!=]==\s*true/);
    expect(shared).not.toContain('Or Pay With Diamonds');
  });

  it('the database function that debited Diamonds for VIP refuses and touches nothing', () => {
    const sql = read(MIGRATION);
    const start = sql.indexOf(
      'CREATE OR REPLACE FUNCTION public.purchase_vip_with_diamonds_atomic('
    );
    expect(start).toBeGreaterThan(-1);
    const body = sql.slice(start, sql.indexOf('$function$;', start));
    expect(body).toContain("'error', 'vip_is_only_bought_with_money'");
    expect(body).not.toMatch(
      /add_diamonds_to_balance|deduct_diamonds|UPDATE\s+public\.profiles|INSERT\s+INTO/i
    );
  });

  it('a VIP gift paid with Diamonds is refused before the wallet is touched', () => {
    const sql = read(MIGRATION);
    // The live function is rewritten in place: production's text with one
    // refusal put in front of the price check, which stands after the replay
    // of an existing gift and before every lock and the debit.
    expect(sql).not.toContain('CREATE OR REPLACE FUNCTION public.send_vip_gift_atomic(');
    expect(sql).toContain('v_new := replace(v_def, v_anchor, v_refusal || v_anchor);');
    expect(sql).toContain("E' IF p_method=''diamonds'' THEN\\n'");
    expect(sql).toContain(
      "RETURN jsonb_build_object(''success'',false,''error'',''vip_is_only_bought_with_money'');"
    );
    expect(sql).toContain(
      "E' IF p_amount IS DISTINCT FROM (CASE p_plan WHEN ''monthly'' THEN 2000 WHEN ''yearly'' THEN 20000 ELSE 50000 END) THEN\\n'"
    );
    // The file proves the order against the installed function before it commits,
    // runs a Diamond gift and a card gift, and requires the card path to survive.
    expect(sql).toContain(
      "'vip-money-only-20261222: send_vip_gift_atomic does not refuse a Diamond gift before the wallet'"
    );
    expect(sql).toContain("'send_vip_gift_atomic accepted a Diamond-paid gift: %'");
    expect(sql).toContain("'send_vip_gift_atomic no longer reaches the card path: %'");
  });

  it('the migration keeps Card checkout open and switches the Diamond price list off for good', () => {
    const sql = read(MIGRATION);
    // _v3 is read by Card checkout's own health answer: it is never redefined or dropped here.
    expect(sql).not.toMatch(
      /(CREATE OR REPLACE|DROP) FUNCTION[^\n]*purchase_vip_with_diamonds_atomic_v[23]/
    );
    expect(sql).toContain("'vip-money-only-20261222: Card checkout mutex answer changed'");
    expect(sql).toContain('ADD CONSTRAINT vip_pricing_no_diamond_price_is_active');
    expect(sql).toContain('DROP FUNCTION public.fn_purchase_vip_card(uuid, text, integer);');
    // Nobody's membership is touched: outside the two function bodies the file writes no profile.
    const outsideFunctions = sql
      .replace(/AS \$function\$[\s\S]*?\$function\$;/g, '')
      .replace(/^\s*--.*$/gm, '');
    expect(outsideFunctions).not.toMatch(/(UPDATE|DELETE FROM|INSERT INTO)\s+public\.profiles/i);
    expect(outsideFunctions).not.toMatch(/vip_expires_at|is_vip\s*=/);
  });

  it('no later migration brings a Diamond-for-VIP body back', () => {
    const later = readdirSync(join(ROOT, 'supabase/migrations'))
      .filter((name) => name.endsWith('.sql') && name.slice(0, 14) > '20261223045248')
      .filter((name) => {
        const sql = read(`supabase/migrations/${name}`);
        return /CREATE (OR REPLACE )?FUNCTION\s+(public\.)?(purchase_vip_with_diamonds_atomic\w*|fn_purchase_vip_card|is_vip)\s*\(/i.test(
          sql
        );
      });
    expect(
      later,
      'A later migration redefines a retired Diamond-for-VIP or dead VIP function. VIP is bought with money only.'
    ).toEqual([]);
  });

  // The database refuses an active Diamond price by constraint. Undoing the fix
  // therefore starts with dropping that constraint, or switching a price on.
  it('no later migration lifts the pricing constraints or switches a Diamond VIP price on', () => {
    const lifts =
      /DROP\s+CONSTRAINT\s+(?:IF\s+EXISTS\s+)?(?:vip_pricing_no_diamond_price_is_active|iap_products_vip_is_the_ruled_monthly_price)|(?:UPDATE|INSERT\s+INTO)\s+(?:ONLY\s+)?(?:public\.)?vip_pricing\b[^;]*\btrue\b/i;
    expect(lifts.test('UPDATE public.vip_pricing SET is_active = true;')).toBe(true);
    const later = readdirSync(join(ROOT, 'supabase/migrations'))
      .filter((name) => name.endsWith('.sql') && name.slice(0, 14) > '20261223045248')
      .filter((name) => lifts.test(read(`supabase/migrations/${name}`).replace(/--[^\n]*/g, ' ')));
    expect(later, 'VIP is bought with money only.').toEqual([]);
  });
});

describe('B. no store path sells VIP at a price the ruling does not name', () => {
  it('the app never asks a store for a VIP product', () => {
    const shared = code('src/pages/marketplace/marketplaceShared.ts');
    const start = shared.indexOf('export function nativePurchaseRequestFor(');
    const fn = shared.slice(start, shared.indexOf('\n}\n', start));
    expect(fn).not.toContain("kind: 'vip'");
    const purchases = code('src/lib/native/purchases.ts');
    expect(purchases).not.toContain('vipProductId');
    expect(purchases).not.toContain('PRODUCT_CATEGORY.SUBSCRIPTION');
    expect(purchases).toContain("error: 'vip_is_not_a_store_product'");
  });

  it('the store products for VIP are removed, and only the ruled price can be seeded again', () => {
    const sql = read(MIGRATION);
    expect(sql).toContain("DELETE FROM public.iap_products WHERE kind = 'vip';");
    expect(sql).toContain(
      "CHECK (kind <> 'vip' OR (vip_tier = 'monthly' AND price_usd = 20)) NOT VALID;"
    );
    // The settlement function is not edited: with the rows gone it answers unknown_product.
    expect(sql).not.toMatch(/FUNCTION\s+public\.fn_iap_settle_event/);
  });
});

describe('C. the emoji pack and the tag pack cost 200 Diamonds', () => {
  it('the client price cache agrees with the database', async () => {
    const { FEATURE_PRICING } = await import('../src/services/VIPService');
    expect(FEATURE_PRICING.emoji_pack).toMatchObject({ cost: 200, usageType: 'permanent' });
    expect(FEATURE_PRICING.tag_pack).toMatchObject({ cost: 200, usageType: 'permanent' });
  });

  it('no permanent unlock in the client price cache is priced like a per-use item', async () => {
    const { FEATURE_PRICING } = await import('../src/services/VIPService');
    const cheap = Object.entries(FEATURE_PRICING)
      .filter(([, price]) => price.usageType === 'permanent' && price.cost < 25)
      .map(([feature]) => feature);
    expect(cheap).toEqual([]);
  });

  it('the migration reprices both rows, keeps what was bought, and sets a floor', () => {
    const sql = read(MIGRATION);
    expect(sql).toMatch(
      /UPDATE public\.feature_pricing\s+SET diamond_cost = 200\s+WHERE feature IN \('emoji_pack', 'tag_pack'\)/
    );
    expect(sql).toContain("CHECK (usage_type <> 'permanent' OR diamond_cost >= 25) NOT VALID;");
    // Ownership lives in feature_purchases. The file never writes it.
    expect(sql).not.toMatch(/(UPDATE|DELETE FROM|INSERT INTO)\s+public\.feature_purchases/i);
  });
});

describe('D. the dead VIP definitions stay dead', () => {
  it('nothing in the client or the engine calls is_vip() as a database function', () => {
    const callers = [...filesUnder('src'), ...filesUnder('server/src')].filter((path) =>
      /rpc\(\s*['"`]is_vip['"`]/.test(code(path))
    );
    expect(callers).toEqual([]);
  });

  it('the migration drops is_vip(uuid) and retires vip_tiers_included', () => {
    const sql = read(MIGRATION);
    expect(sql).toContain('DROP FUNCTION public.is_vip(uuid);');
    expect(sql).toContain('ADD CONSTRAINT feature_pricing_vip_tiers_included_is_retired');
    expect(sql).toContain('COMMENT ON COLUMN public.feature_pricing.vip_tiers_included IS');
  });

  it('no source file reads vip_tiers_included', () => {
    const readers = [...filesUnder('src'), ...filesUnder('server/src')].filter((path) =>
      code(path).includes('vip_tiers_included')
    );
    expect(readers).toEqual([]);
  });
});
