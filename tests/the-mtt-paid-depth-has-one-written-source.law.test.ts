/**
 * LAW: the MTT paid depth is one number everywhere it is written.
 *
 * Owner order 2026-10-29: every MTT pays the top 15% of the field, replacing the 12.5% of 2026-10-21.
 * A note kept outside the repository still said 12.5% weeks later while the code enforced 15%. The database
 * creation guard, the engine constant and the documented rule must agree, and no law description may state
 * 12.5% as the current depth without saying it is superseded.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MTT_DEFAULT_PAYOUT_DEPTH,
  MTT_PAYOUT_DEPTH_CHOICES,
  MTT_PAYOUT_DEPTH_REQUIRED,
} from '../server/src/tournament/mttPayoutDepth';

const MIGRATIONS = 'supabase/migrations';
const GUARD = /CREATE OR REPLACE FUNCTION public\.fn_ca_mtt_payout_depth_guard\(\)/;

function latestGuardMigration(): { file: string; text: string } {
  const files = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  let found: { file: string; text: string } | null = null;
  for (const file of files) {
    const text = readFileSync(`${MIGRATIONS}/${file}`, 'utf8');
    if (GUARD.test(text)) found = { file, text };
  }
  if (!found) throw new Error('no migration defines fn_ca_mtt_payout_depth_guard()');
  return found;
}

describe('the MTT paid depth has one written source', () => {
  const guard = latestGuardMigration();
  const guardDepths = [...guard.text.matchAll(/v_depth := (\d+(?:\.\d+)?);/g)].map((m) =>
    Number(m[1])
  );
  const guardColumn = [...guard.text.matchAll(/NEW\.payout_percent := (\d+);/g)].map((m) =>
    Number(m[1])
  );
  const rule = readFileSync('docs/laws.d/every-mtt-pays-the-top-fifteen-percent.md', 'utf8');
  const ruleDepth = Number(/paid depth: (\d+(?:\.\d+)?)%/.exec(rule)?.[1]);

  it('the creation guard, the engine constant and the documented rule name the same depth', () => {
    expect(guard.file).toBe(
      '20261029202310_all_new_mtt_tournaments_pay_the_top_fifteen_percent.sql'
    );
    expect(guardDepths.length).toBeGreaterThan(0);
    expect(new Set(guardDepths)).toEqual(new Set([MTT_DEFAULT_PAYOUT_DEPTH]));
    expect(new Set(guardColumn)).toEqual(new Set([MTT_DEFAULT_PAYOUT_DEPTH]));
    expect(ruleDepth).toBe(MTT_DEFAULT_PAYOUT_DEPTH);
    expect(MTT_PAYOUT_DEPTH_CHOICES.map((c) => c.percent)).toEqual([MTT_DEFAULT_PAYOUT_DEPTH]);
    expect(MTT_PAYOUT_DEPTH_REQUIRED).toContain(`${MTT_DEFAULT_PAYOUT_DEPTH}%`);
    expect(MTT_DEFAULT_PAYOUT_DEPTH).toBe(15);
  });

  it('no law description states 12.5% as the current paid depth', () => {
    const stale = readdirSync('docs/laws.d')
      .filter((f) => f.endsWith('.md'))
      .filter((f) => {
        const text = readFileSync(`docs/laws.d/${f}`, 'utf8');
        return (
          /12\.5%/.test(text) && /(pay|paid|ladder|depth)/i.test(text) && !/supersed/i.test(text)
        );
      });
    expect(stale).toEqual([]);
  });
});
