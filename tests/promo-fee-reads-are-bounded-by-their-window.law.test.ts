import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * PROMO FEE READS ARE BOUNDED BY THEIR WINDOW (2026-11-24, incident fix audit).
 * The cost of fn_ca_promo_fee_events grew with a member's whole rake history
 * twice: on 2026-11-17 (576 Lightning post-commit timeouts; fixed by #11229) and
 * on 2026-11-22 (incident 9408cfd4; fixed by 20261122203048). Both times the
 * reader of rake_attributions had no lower created_at bound. This law fails the
 * build when the newest definition of the reader reads rake_attributions without
 * a lower created_at bound, whatever form the bound takes.
 *
 * A BOUND THAT NEVER MOVES IS NOT A BOUND (2026-12-25). The bound of 20261122203048
 * was LEAST(p_from, enforced_from), and enforced_from is a fixed day, so the cost
 * still grew with every day the promo rules stayed on: 7,957 postings read to use
 * 715. Since 20261225021708 the bound is the interval's own start less one day.
 */
const DIR = join(__dirname, '..', 'supabase', 'migrations');
const FN = 'fn_ca_promo_fee_events';

export function newestDefinition(
  files: string[],
  read: (f: string) => string
): { file: string; sql: string } | null {
  let found: { file: string; sql: string } | null = null;
  for (const f of files) {
    const sql = read(f);
    if (
      new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+public\\.${FN}\\s*\\(`, 'i').test(sql)
    )
      found = { file: f, sql };
  }
  return found;
}

/** Every rake_attributions read in the body carries a lower created_at bound in its WHERE. */
export function rakeReadsAreBounded(sql: string): boolean {
  const reads = [
    ...sql.matchAll(
      /\bFROM\s+public\.rake_attributions\b[\s\S]*?(?=\)\s*,\s*\w+\s+AS\b|\)\s*SELECT\b|;)/gi
    ),
  ];
  if (!reads.length) return true;
  return reads.every((m) => /\bcreated_at\s*>=\s*/i.test(m[0]));
}

/** A lower bound taken as the earlier of the interval and some other instant. */
export function boundReachesPastItsInterval(sql: string): boolean {
  const code = sql.replace(/--[^\n]*/g, '');
  const at = code.search(new RegExp(`FUNCTION\\s+public\\.${FN}\\s*\\(`, 'i'));
  if (at < 0) return false;
  const tag = /\$[A-Za-z_]*\$/.exec(code.slice(at));
  if (!tag) return false;
  const open = at + tag.index + tag[0].length;
  const body = code.slice(open, code.indexOf(tag[0], open));
  return /\bLEAST\s*\([^;]*?\bp_from\b/i.test(body);
}

describe('promo fee reads are bounded by their window', () => {
  // git grep narrows the corpus to the migrations that name the reader at all.
  const files = execFileSync(
    'git',
    ['grep', '-lz', '--untracked', FN, '--', 'supabase/migrations'],
    {
      cwd: join(DIR, '..', '..'),
      encoding: 'utf8',
    }
  )
    .split('\0')
    .filter((f) => f.endsWith('.sql'))
    .map((f) => f.slice('supabase/migrations/'.length))
    .sort();
  const read = (f: string) => readFileSync(join(DIR, f), 'utf8');

  it('the newest reader bounds every rake_attributions read by created_at', () => {
    const def = newestDefinition(files, read);
    expect(def, `no migration defines ${FN}`).not.toBeNull();
    expect(
      rakeReadsAreBounded(def!.sql),
      `${def!.file} reads rake_attributions without a lower created_at bound`
    ).toBe(true);
  });

  it('would have failed on the unbounded reader of #11112', () => {
    const before = newestDefinition(
      files.filter((f) => f < '20261117000000'),
      read
    );
    expect(before).not.toBeNull();
    expect(rakeReadsAreBounded(before!.sql)).toBe(false);
  });

  it('the newest reader starts at its own interval, not at the enforcement date', () => {
    const def = newestDefinition(files, read);
    expect(
      boundReachesPastItsInterval(def!.sql),
      `${def!.file} reads postings from before the interval it was asked for`
    ).toBe(false);
    expect(def!.sql).toMatch(/p_from\s*-\s*interval '1 day' AS posted_from/);
  });

  it('would have failed on the enforcement-date bound of 20261122203048', () => {
    const before = newestDefinition(
      files.filter((f) => f < '20261225000000'),
      read
    );
    expect(boundReachesPastItsInterval(before!.sql)).toBe(true);
  });
});
