/**
 * LAW - A DIAMOND PACK PAYS ONE BONUS, DECIDED BY THE SERVER
 *
 * Until 2026-12-23 the pack bonus was typed into diamond_packages.bonus_diamonds and copied into the
 * store code. It could not depend on the buyer, and settlement refused any paid purchase that was not
 * one single pack. The owner approved on 2026-12-22: 5 percent from $25, 10 percent from $50, 10
 * percent on every pack for a VIP, the better of the two and never both, and the first card purchase
 * doubled once per person, 2,500 extra at most or the percentage when that is more. This law keeps it in one place:
 *   1. the approved rules are the row the migration writes, and no version is ever edited;
 *   2. settlement asks diamond_pack_decide, under the member's profile lock, and stores what it
 *      credited in bonus_diamonds, which is what refunds and disputes take back;
 *   3. the double is one per person in the database itself;
 *   4. a later migration does not write a bonus of its own or settle without asking;
 *   5. the client works out no bonus: it shows and confirms the server's number.
 *
 * scripts/ci/test-diamond-pack-bonus-postgres.mjs runs the same rules on PostgreSQL.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FALLBACK_CATALOG } from '../src/pages/marketplace/marketplaceShared';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

const NAME = '20261223112304_a_diamond_pack_pays_one_bonus_decided_by_the_server.sql';
const MIG = migrationText(NAME);
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
const flat = (s: string) => code(s).replace(/\s+/g, ' ');
const sql = flat(MIG);
const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('LAW: a diamond pack pays one bonus, decided by the server', () => {
  it('writes the rules the owner approved, and never rewrites a version', () => {
    expect(sql).toContain('VALUES (1, 25, 5, 50, 10, 10, 100, 2500,');
    expect(sql).toContain('Pack Bonus Terms Are Never Rewritten');
  });

  it('pays the better percentage or the capped double, whichever is more, never a sum', () => {
    const body = MIG.slice(
      MIG.indexOf('CREATE FUNCTION smarter_private.diamond_pack_bonus('),
      MIG.indexOf('$first_bonus$;')
    );
    expect(flat(body)).toContain('* greatest( CASE WHEN price_usd >= t.step_two_from_usd');
    expect(flat(body)).toContain('SELECT least(');
    expect(flat(body)).toContain('t.first_purchase_max_bonus)::integer');
    expect(flat(body)).not.toMatch(/\+/);
    expect(sql).toContain('terms_version) > bonus, false);');
    expect(sql).toContain('greatest(b.percent_bonus, b.first_bonus)');
  });

  it('settles from the one decision, after the profile lock, and stores what it credited', () => {
    expect(MIG).toContain('v_pack := smarter_private.diamond_pack_decide(v_purchase.id, false);');
    expect(MIG).toContain("v_purchase.bonus_diamonds := (v_pack ->> 'bonus')::integer;");
    expect(MIG).toContain('         bonus_diamonds = v_purchase.bonus_diamonds,');
    expect(sql).not.toMatch(/FUNCTION public\.fn_diamond_purchase_(?:refund|dispute)\(/);
  });

  it('gives one double per person in the database itself', () => {
    expect(sql).toContain(
      'CREATE TABLE smarter_private.diamond_first_pack_doubles ( user_id uuid PRIMARY KEY,'
    );
    // After every refusal and before the credit, in the same transaction.
    const settled = MIG.slice(MIG.indexOf('(5,'));
    expect(settled.indexOf('INSERT INTO smarter_private.diamond_first_pack_doubles')).toBeLessThan(
      settled.lastIndexOf('v_credit := public.add_diamonds_to_balance(')
    );
  });

  it('keeps the rules and the freeze out of reach of a browser', () => {
    for (const fn of ['fn_diamond_pack_offers(uuid)', 'fn_diamond_pack_freeze(uuid,uuid)']) {
      expect(MIG).toContain(
        `REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated;`
      );
    }
  });

  it('no later migration writes a pack bonus of its own, or settles a card purchase without asking', () => {
    const offenders: string[] = [];
    for (const name of migrationNames().filter((n) => n > NAME)) {
      const text = code(migrationText(name));
      if (
        /CREATE OR REPLACE FUNCTION public\.settle_diamond_card_purchase_atomic\b/i.test(text) &&
        !text.includes('smarter_private.diamond_pack_decide(')
      )
        offenders.push(`${name}: settles a card purchase without diamond_pack_decide`);
      if (/UPDATE\s+public\.diamond_packages\s+SET[^;]*\bbonus_diamonds\s*=/i.test(text))
        offenders.push(`${name}: types a bonus into diamond_packages`);
      if (/DROP TRIGGER[^;]*pack_bonus_follows_the_terms/i.test(text))
        offenders.push(`${name}: lets diamond_packages disagree with the terms`);
    }
    expect(offenders, offenders.join('\n')).toEqual([]);
  });

  it('the offline display copy is the ladder, and the screens print the server number and label', () => {
    for (const pack of FALLBACK_CATALOG.diamondPackages) {
      const percent = pack.priceUsd >= 50 ? 10 : pack.priceUsd >= 25 ? 5 : 0;
      expect(pack.bonus, pack.id).toBe((pack.diamonds * percent) / 100);
      expect(pack.bonusLabel, pack.id).toBeUndefined();
    }
    for (const path of [
      'src/pages/marketplace/DiamondsTab.tsx',
      'src/components/vip/DiamondTopUpModal.tsx',
    ]) {
      const screen = read(path);
      expect(screen, path).toContain('pkg.bonusLabel');
      expect(screen, path).not.toMatch(/\.diamonds\s*\*|\* ?0?\.(?:05|1)\b/);
    }
  });

  it("asks for the signed-in account's catalog and never serves it to another account", () => {
    const shared = read('src/pages/marketplace/marketplaceShared.ts');
    const load = shared.slice(shared.indexOf('export async function loadStoreCatalog('));
    expect(load).toContain('Authorization: `Bearer ${viewer.token}`');
    expect(load).toContain('catalogAccount === account');
  });
});
