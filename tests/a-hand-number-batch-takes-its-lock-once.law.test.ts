/**
 * A HAND NUMBER BATCH TAKES ITS LOCK ONCE (2026-12-24, alert row 463447)
 *
 * fn_f06_allocate_hand_numbers_batch asked f06_allocate_number_above for every
 * number, raising the floor each time. The first ask took the global
 * hand-number lock shared; the second always took the setval path and asked
 * for it exclusive. Two batches at once deadlocked, and the refused table got
 * no hand. The floor is settled once, then the rest is plain nextval.
 *
 * Reads the LATEST migration defining the function. Real concurrency:
 * scripts/ci/test-hand-number-batch-lock-postgres.py.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const REPLACED = '20261223151500_primetime_batch_doors_f06_fusion_triggers_and_rule_holds.sql';

function definitionIn(file: string): string | null {
  const m = readFileSync(join(MIGRATIONS, file), 'utf8').match(
    /CREATE (?:OR REPLACE )?FUNCTION public\.fn_f06_allocate_hand_numbers_batch\([\s\S]*?AS (\$[a-z_]*\$)([\s\S]*?)\1;/
  );
  return m ? m[2].replace(/--.*$/gm, '') : null;
}

function violations(body: string): string[] {
  const out: string[] = [];
  const asks = [...body.matchAll(/f06_allocate_number_above\(/g)].map((m) => m.index ?? -1);
  const loop = body.indexOf('LOOP');
  const next = body.indexOf("nextval('public.global_hand_number_seq')");
  if (asks.length !== 1) out.push(`the allocator is asked at ${asks.length} places, not one`);
  if (asks.some((at) => loop >= 0 && at > loop)) out.push('the allocator is asked inside the loop');
  if (next >= 0 && next < asks[0]) out.push('nextval runs before the allocator holds the lock');
  if (next < 0) out.push('the rest of the batch is not plain nextval');
  if (/setval\(|ALTER\s+SEQUENCE/i.test(body)) out.push('the batch moves the sequence itself');
  if (/pg_(?:try_)?advisory/.test(body)) out.push('the batch takes a lock of its own');
  if (!/v_n <= v_prev OR v_n > 9007199254740991/.test(body))
    out.push('a number that does not rise, or is out of range, is not refused');
  return out;
}

describe('a hand number batch takes its lock once', () => {
  const latest = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .reverse()
    .map(definitionIn)
    .find((body) => body !== null)!;

  it('the latest definition settles the floor once, then takes plain numbers', () => {
    expect(violations(latest)).toEqual([]);
  });

  it('refuses the body that deadlocked', () => {
    expect(violations(definitionIn(REPLACED)!)).toContain('the allocator is asked inside the loop');
  });

  it('is proved under real concurrency on every pull request that touches it', () => {
    const workflow = readFileSync(
      join(ROOT, '.github/workflows/a-hand-number-batch-never-deadlocks.yml'),
      'utf8'
    );
    expect(workflow).toContain('scripts/ci/test-hand-number-batch-lock-postgres.py');
    expect(workflow).toContain("- 'supabase/migrations/**'");
  });
});
