import { afterAll, beforeAll, expect, it } from 'vitest';
import { memberPromoStory } from './helpers/memberPromoStory';
import type { PromoStory } from './helpers/promoStory';

let s: PromoStory;
beforeAll(() => {
  s = memberPromoStory();
  s.migrate('_promo_status_directory_and_agent_performance.sql');
  s.play(
    "select l_promo('player',60); select l_fee('player',220);select l_settle('player');select l_promo('other',50);"
  );
}, 240000);
afterAll(() => s?.stop());

const roster = "array[lu('other'),lu('player'),lu('player')]";
function read(viewer: string, users = 'null', explicit = true, after = 'null') {
  return JSON.parse(
    s.play(`select d_as('${viewer}'); set lab.role='authenticated';
    set request.headers='${explicit ? '{"x-ca-promo-request":"explicit"}' : '{}'}';
    select fn_ca_promo_status_directory(cl(),${users},${after});`)
  );
}

it('limits the report to staff with explicit scope and caps every roster batch', () => {
  expect(read('boss', 'null', false).success).toBe(false);
  expect(read('rep').success).toBe(false);
  expect(read('boss', "array_fill(lu('player'),array[21])").success).toBe(false);
  expect(read('boss', roster, true, "lu('player')").success).toBe(false);
  expect(read('other', roster).rows).toEqual([]);
});
it('keeps only one row for a downline member and omits money from ordinary flags', () => {
  const row = read('rep', roster);
  expect(row.rows).toHaveLength(1);
  expect(row.rows[0]).toMatchObject({
    id: s.play("select lu('player');"),
    verified: true,
    active: true,
    fees: true,
    near: true,
    eligible: false,
  });
  for (const flag of read('boss', roster).rows) {
    for (const k of ['agent_id', 'issued', 'locked', 'qualifying', 'remaining'])
      expect(flag).not.toHaveProperty(k);
  }
});
it('returns the same totals the staff member sees on each individual record', () => {
  const report = read('boss');
  expect(report.rows).toHaveLength(2);
  expect(report.rows).toContainEqual(
    expect.objectContaining({
      id: s.play("select lu('player');"),
      issued: 60,
      locked: 60,
      qualifying: 220,
      remaining: 20,
    })
  );
  expect(report.next).toBeNull();
});
