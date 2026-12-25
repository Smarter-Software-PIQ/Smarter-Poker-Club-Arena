/**
 * LAW - THE WORLD HUB REWARD INTEGRITY READER IS NOT A SWEEP CHECK (2026-12-11)
 *
 * fn_ca_orphaned_checks() flagged public.reward_integrity_snapshot_v1 every day
 * from 2026-12-09 (drift incidents 778d0d84, e1bedf07), and the daily digest
 * reported the retired one as past its deadline. It is the World Hub owner
 * reporting reader (#3818/#3819), caller-driven, so it is exempted with its
 * reason, like the World Hub Trivia readers in 20261125163000.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIG = readFileSync(
  join(
    __dirname,
    '..',
    'supabase/migrations/20261211142843_reward_integrity_reader_is_not_a_sweep_check.sql'
  ),
  'utf8'
);

describe('the reward integrity reader is not a sweep check (2026-12-11)', () => {
  it('exempts exactly that reader, with a reason, idempotently', () => {
    expect(MIG).toContain('INSERT INTO public.ca_check_sweep_exemptions (proname, reason)');
    expect(MIG).toContain("'reward_integrity_snapshot_v1',");
    expect(MIG).toMatch(/World Hub owner reporting reader/);
    expect(MIG).toContain('ON CONFLICT (proname) DO NOTHING;');
  });

  it('changes nothing else and proves the watcher no longer flags it', () => {
    expect(MIG).not.toMatch(/CREATE OR REPLACE|UPDATE public\.|DELETE FROM/i);
    expect(MIG).toMatch(
      /^-- @live-proof: .*NOT EXISTS \(SELECT 1 FROM public\.fn_ca_orphaned_checks\(\) o WHERE o\.proname = 'reward_integrity_snapshot_v1'\)/m
    );
  });
});
