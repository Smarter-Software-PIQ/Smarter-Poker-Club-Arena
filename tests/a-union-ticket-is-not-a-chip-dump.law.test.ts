/**
 * LAW - A TICKET THE UNION PAID FOR IS NOT A CHIP DUMP (2026-12-22).
 *
 * The Kings Club offer's 35 chip ticket named the platform's own account as its
 * sender, and the union check reported it as one player dumping on another.
 * docs/changelog/2026-12-22-a-union-ticket-is-not-a-chip-dump.md
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase', 'migrations');
const NAME = '20261223003952_a_ticket_the_union_paid_for_is_not_a_chip_dump.sql';

describe('a ticket the union paid for is not a chip dump', () => {
  it('no later migration writes the rule again without the exclusion', () => {
    const define =
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_union_transfer_counts_as_dump\b/i;
    for (const file of readdirSync(DIR).filter((f) => /^\d{14}_.+\.sql$/.test(f) && f > NAME)) {
      const body = readFileSync(join(DIR, file), 'utf8');
      if (define.test(body)) expect(body, file).toContain("'union_promo_wallet'");
    }
  });

  it('only that ticket is left out, on PostgreSQL', () => {
    const res = spawnSync(
      'python3',
      ['-B', join(ROOT, 'scripts/ci/test-a-union-ticket-is-not-a-dump-postgres.py')],
      { encoding: 'utf8', timeout: 110_000 }
    );
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    expect(res.stdout).toContain('union ticket: 6 named checks passed');
  }, 120_000);
});
