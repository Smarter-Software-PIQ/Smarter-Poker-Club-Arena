/**
 * LAW (MULTI-DAY-DESIGN.md section 12.9, multi-flight-v1, 2026-12-17): the
 * atomic create-plus-seal request seals a plan whose first stage is a flight
 * with the flight seal and every other plan with the single-flight seal
 * exactly as before; a refused seal leaves no tournament behind; a retried
 * request after a withdrawal answers from its original receipt for either
 * kind of plan.
 *
 * Executed on a real PostgreSQL by scripts/ci/test-multi-flight-stages.py.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIG = join(ROOT, 'supabase', 'migrations');
const name = readdirSync(MIG).find((file) => file.startsWith('20261217180843_'));
const CREATE = readFileSync(join(MIG, name ?? 'missing'), 'utf8');

describe('a staged create seals a flight plan or creates nothing', () => {
  it('routes by the first stage and keeps the single-flight path', () => {
    expect(CREATE).toMatch(/p_plan->'stages'->0->>'kind' = 'flight'/);
    expect(CREATE).toMatch(/THEN public\.fn_operator_seal_flight_plan\(v_id,p_plan\)/);
    expect(CREATE).toMatch(/ELSE public\.fn_operator_seal_stage_plan\(v_id,p_plan\) END;/);
    expect(CREATE).toMatch(/md5\(p\.prosrc\) = 'bd4765c82e2a4449bfbabbba1d25cc7e'/);
  });

  it('the harness executes the rule', () => {
    const harness = readFileSync(join(ROOT, 'scripts/ci/test-multi-flight-stages.py'), 'utf8');
    expect(harness).toContain('staged_creation_seals_a_flight_plan_atomically');
  });
});
