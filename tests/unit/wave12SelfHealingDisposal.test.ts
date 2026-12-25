import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIG_PATH = resolve(
  __dirname,
  '../../supabase/migrations/20261215195800_self_healing_cashout_race_disposal_and_snapshot_close.sql'
);

describe('Wave 12: self-healing cashout-race disposal and stale snapshot closeout', () => {
  it('extends hand_submission_dispose_refused_vacated for cashout-before-deal seat-generation rejections', () => {
    const sql = readFileSync(MIG_PATH, 'utf8');
    expect(sql).toContain('exact seat generation missing or replaced%');
    expect(sql).toContain('refused_cashout_race_seat_generation_missing');
    expect(sql).toContain('UPDATE public.hand_state_snapshots');
    expect(sql).toContain('-- @probe-for: smarter_private.hand_submission_dispose_refused_vacated');
    expect(sql).toContain('-- @probe-for: public.fn_ca_dispose_superseded_hand_submissions');
  });

  it('keeps PK-scoped receipt_id lookups and zero dynamic temp tables in fn_ca_dispose_superseded_hand_submissions', () => {
    const clean = readFileSync(MIG_PATH, 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
    const pkMatches =
      clean.match(/WHERE\s+table_id\s*=\s*p_table_id\s+AND\s+receipt_id\s*=\s*p_receipt_id/g) ?? [];
    expect(pkMatches).toHaveLength(2);
    expect(clean).not.toMatch(/WHERE\s+receipt_id\s*=\s*p_receipt_id/);
    expect(clean).not.toMatch(/CREATE\s+TEMP\s+TABLE\b/i);
  });
});
