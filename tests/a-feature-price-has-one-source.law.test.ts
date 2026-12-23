/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW - A FEATURE PRICE HAS ONE SOURCE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Owner-approved 2026-12-22: a player without VIP pays more for a table
 * feature, and a VIP past the monthly allowance pays the member price. Before
 * this one function read feature_pricing, two fell back to a price of their
 * own, and throwables were a literal 30 free and 1 diamond on the server and
 * again on the client.
 *
 *   1. Both prices are columns of the feature_pricing row, and fn_feature_price
 *      picks between them.
 *   2. No later migration charges from feature_pricing.diamond_cost by itself.
 *      The wheel is the exception: it values a prize, it does not charge.
 *   3. A screen prints featureCost(feature, isVIP) or costWithoutVip. The
 *      member price alone is right for a VIP only.
 *
 * tests/unit/nonVipPrices.pg.test.ts buys every feature at both prices.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FEATURE_PRICING, featureCost } from '../src/services/VIPService';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

const NAME = '20261223071430_table_features_cost_more_without_vip.sql';
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
const SRC = resolve(__dirname, '../src');
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry) ? [path] : [];
  });

describe('a feature price has one source', () => {
  it('ships the approved prices, and the bundled copy agrees with the migration', () => {
    const sql = code(migrationText(NAME));
    const rows = [
      ['rabbit_hunt', 5, 10],
      ['time_bank_seconds', 5, 15],
      ['auto_time_bank', 0, 30],
      ['throwable', 1, 2],
      ['offline_protection', 0, 20],
      ['show_stack_bb', 0, 0],
    ] as const;
    for (const [feature, member, without] of rows) {
      expect(sql).toMatch(new RegExp(`\\('${feature}', ${member}, ${without}, `));
      expect(featureCost(feature, true), feature).toBe(member);
      expect(featureCost(feature, false), feature).toBe(without);
    }
    expect(sql).toContain("('throwable', 1, 2, 10,");
    expect(FEATURE_PRICING.throwable.monthlyFreeWithoutVip).toBe(10);
  });

  it('is not bypassed by a later migration', () => {
    const offenders = migrationNames()
      .filter((name) => name > NAME)
      .filter((name) =>
        code(migrationText(name))
          .split(/CREATE (?:OR REPLACE )?FUNCTION /i)
          .slice(1)
          .some(
            (body) =>
              /feature_pricing/.test(body) &&
              /deduct_diamonds/.test(body) &&
              !/fn_feature_price\(/.test(body) &&
              !/^public\.fn_wheel_/.test(body)
          )
      );
    expect(offenders).toEqual([]);
  });

  it('is read by viewer on every screen', () => {
    const offenders = sources(SRC)
      .filter((path) => !path.endsWith('services/VIPService.ts'))
      .filter((path) => /FEATURE_PRICING[^;\n]*\.cost\b/.test(readFileSync(path, 'utf8')))
      .map((path) => path.slice(SRC.length + 1));
    expect(offenders).toEqual([]);
    expect(readFileSync(join(SRC, 'services/ThrowableService.ts'), 'utf8')).not.toMatch(
      /DIAMOND_COST_PER_THROW|MEMBER_FREE_THROWS/
    );
  });
});
