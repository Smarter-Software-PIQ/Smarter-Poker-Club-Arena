/**
 * Dan, 2026-12-24: harden what was fixed so it cannot break again. A referral
 * reward told the inviter twice: midway_referral_pay wrote its own notice and
 * the play-through grant of the same transfer wrote another. Every payer that
 * also writes a notice now names its payment to the grant's notice, reads back
 * whether that one was sent, and only then may write its own. Behaviour, on the
 * old payer and the new, is proved by section 7c of tests/sql/promo-engine.sql.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const DIR = 'supabase/migrations/';
const bodies = new Map<string, string>();
for (const file of readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()) {
  const sql = readFileSync(DIR + file, 'utf8');
  if (!sql.includes('fn_promo_disburse')) continue;
  for (const part of sql.replace(/--[^\n]*/g, '').split(/(?=CREATE (?:OR REPLACE )?FUNCTION )/)) {
    const found =
      /^CREATE (?:OR REPLACE )?FUNCTION ([\w.]+)\s*\([\s\S]*?AS (\$\w*\$)([\s\S]*?)\2/.exec(part);
    if (found) bodies.set(found[1].replace(/^public\./, ''), found[3].replace(/\s+/g, ' '));
  }
}
const payers = [...bodies].filter(
  ([name, body]) =>
    name !== 'fn_promo_disburse' &&
    /fn_promo_disburse\s*\(/.test(body) &&
    /INSERT INTO (?:public\.)?notifications/.test(body)
);

it('finds the payers that also write a notice', () => {
  expect(payers.map(([name]) => name)).toEqual(
    expect.arrayContaining([
      'smarter_private.midway_referral_pay',
      'smarter_private.promo_campaign_pay',
    ])
  );
});

it('no payer sends its own notice beside the one its grant already sent', () => {
  for (const [name, body] of payers) {
    const names = body.indexOf("set_config('app.promo_campaign_title'");
    const pays = body.search(/fn_promo_disburse\s*\(/);
    const reads = body.indexOf(
      "v_told := COALESCE(current_setting('app.promo_campaign_told', true)"
    );
    const clears = body.lastIndexOf("set_config('app.promo_campaign_title', '', true)");
    const asks = body.search(/IF v_told THEN RETURN|IF NOT v_told THEN INSERT/);
    const writes = body.search(/INSERT INTO (?:public\.)?notifications/);
    const order = [names, pays, reads, clears, asks, writes];
    expect(names, name).toBeGreaterThan(-1);
    expect(order, name).toEqual([...order].sort((a, b) => a - b));
  }
});

it('the one referral notice names the friend, and a name never stops the chips', () => {
  const pay = bodies.get('smarter_private.midway_referral_pay') ?? '';
  expect(pay).toContain("'Your Referral' || COALESCE(' Of ' || v_friend, '')");
  expect(pay).toMatch(
    /BEGIN v_friend := [^;]*fn_player_display_name\(v\.referee_id\)[^;]*; EXCEPTION WHEN OTHERS THEN .*?RAISE WARNING/
  );
  expect(pay).not.toContain('is_horse');
});
