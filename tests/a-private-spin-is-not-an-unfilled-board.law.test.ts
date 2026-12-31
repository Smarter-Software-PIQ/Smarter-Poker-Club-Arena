/**
 * A PRIVATE SPIN IS NOT AN UNFILLED BOARD (2026-12-31).
 *
 * Six critical alerts in two hours came from one private Spin waiting for its
 * creator's friends. scripts/ci/test-a-private-spin-is-not-an-unfilled-board.py
 * proves the behaviour; this keeps a later rewrite from dropping it.
 *
 * Registry: docs/laws.d/tests-a-private-spin-is-not-an-unfilled-board.md
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const DIR = resolve(ROOT, 'supabase/migrations');
const DEFINES =
  /create or replace function public\.fn_spin_fill_waits\(\)[\s\S]*?\$function\$([\s\S]*?)\$function\$/i;

const newest = readdirSync(DIR)
  .filter((file) => file.endsWith('.sql') && file >= '20261110')
  .sort()
  .reverse()
  .map((file) => DEFINES.exec(readFileSync(resolve(DIR, file), 'utf8'))?.[1])
  .find(Boolean)!
  .replace(/--.*$/gm, '')
  .replace(/\s+/g, ' ');

describe('the Spin fill waits', () => {
  it('leave a private match out until its refund is overdue', () => {
    expect(newest).toContain('from public.private_seat_first_matches m');
    expect(newest).toContain('not is_private or min(joined_at) < now()');
    expect(newest, 'the limit is the refund sweep\u2019s own').toContain(
      'p.unfilled_timeout_minutes'
    );
  });

  it('are proved on PostgreSQL by every migration pull request', () => {
    const workflow = readFileSync(
      resolve(ROOT, '.github/workflows/migration-pg17-proofs.yml'),
      'utf8'
    );
    expect(workflow).toContain(
      'run: python3 -B scripts/ci/test-a-private-spin-is-not-an-unfilled-board.py'
    );
  });
});
