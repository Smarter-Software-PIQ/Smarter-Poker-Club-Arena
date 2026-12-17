/**
 * THE 2XL DISK KEEPS ITS FLOOR (2026-12-17).
 *
 * The disk was cut to 4,000 IOPS / 150 MiB/s together with the 4XL -> 2XL
 * compute change on 2026-12-13, skipping the runbook's Stage 1 proof. Read
 * peaks of 4,080-4,433 IOPS and a throughput pinned at 150 MiB/s made every
 * full scan a stall for hand commits and seat writes ("Unintended Delay
 * Between Hands", 2026-12-16 and 2026-12-17). This law keeps the runbook's
 * refusal and the floor written down, and keeps the headroom script's live
 * gate (read peak at most 0.8 of the provisioned IOPS) from being loosened.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '..');
const runbook = readFileSync(join(ROOT, 'docs/ops/2XL-AND-CCX33-CUTOVER-RUNBOOK.md'), 'utf8');
const headroom = readFileSync(join(ROOT, 'scripts/ops/db-2xl-headroom-delta.mjs'), 'utf8');

describe('the 2XL disk keeps its floor', () => {
  it('the runbook records Stage 2 as refused for 2XL with the 6,000 IOPS / 300 MiB/s floor', () => {
    const stage2 = runbook.slice(runbook.indexOf('### Stage 2:'));
    expect(stage2).toMatch(/\*\*Stage 2 Is Refused For 2XL \(2026-12-17\)\.\*\*/);
    expect(stage2).toMatch(/the floor is `6,000 IOPS` and `300 MiB\/s`/);
    expect(stage2).toMatch(/seven consecutive days/);
  });

  it('the headroom gate still compares the read peak with 0.8 of the provisioned IOPS', () => {
    const m = /read_iops_provisioned_ratio:\s*([0-9.]+)/.exec(headroom);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeLessThanOrEqual(0.8);
  });
});
