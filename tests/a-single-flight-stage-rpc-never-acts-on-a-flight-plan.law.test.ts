/**
 * LAW (MULTI-DAY-DESIGN.md section 12, multi-flight-v1, 2026-12-17): the
 * single-flight stage RPCs bag and resume the WHOLE roster, so they must never
 * act on a multi-flight plan, whatever the single-flight capability's
 * readiness. Every receipt of a multi-flight plan is admitted only under the
 * flight RPCs' own transaction-local marker; every single-flight stage RPC
 * writes its receipt in the same transaction as its custody writes, so on a
 * flight plan it aborts whole. A flight plan is sealed only by its own seal,
 * gated by the multi-flight capability and the event's own accepted version,
 * and the single-flight continuation authority is not widened to flights.
 *
 * Executed on a real PostgreSQL by scripts/ci/test-multi-flight-stages.py.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIG = join(ROOT, 'supabase', 'migrations');
const migration = (version: string) => {
  const name = readdirSync(MIG).find((file) => file.startsWith(version + '_'));
  if (!name) throw new Error('migration ' + version + ' is missing');
  return readFileSync(join(MIG, name), 'utf8');
};
const code = (source: string) => source.replace(/--[^\n]*/g, ' ');
const SEAL = code(migration('20261217165525'));
const RPCS = code(migration('20260924043239'));
const body = (source: string, name: string) => {
  const start = source.indexOf('CREATE FUNCTION public.' + name + '(');
  if (start < 0) throw new Error(name + ' is missing');
  return source.slice(start, source.indexOf('$fn$;', start));
};

describe('a single-flight stage RPC never acts on a flight plan', () => {
  it('every receipt of a flight plan needs the flight marker', () => {
    const fence = body(SEAL, 'fn_multi_flight_receipts_need_the_flight_rpcs');
    expect(fence).toMatch(/p\.capability_id = 'tournament\.multi_day\.multi_flight'/);
    expect(fence).toMatch(/current_setting\('app\.multi_flight_stage_rpc', true\) IS DISTINCT FROM NEW\.tournament_id::text/);
    expect(SEAL).toMatch(/BEFORE INSERT ON public\.tournament_stage_transitions/);
  });

  it('every single-flight stage RPC that moves state writes a receipt', () => {
    for (const name of ['fn_begin_stage_end', 'fn_bag_tournament_stage', 'fn_reschedule_tournament_stage',
      'fn_begin_stage_resume', 'fn_complete_stage_resume']) {
      expect(body(RPCS, name)).toMatch(/INSERT INTO public\.tournament_stage_transitions/);
    }
  });

  it('the flight seal is its own door, gated by its own capability and acceptance', () => {
    const seal = body(SEAL, 'fn_seal_tournament_flight_plan');
    expect(seal).toMatch(/fn_capability_available\('tournament\.multi_day\.multi_flight'\)/);
    expect(seal).toMatch(/capability_versions ->> 'tournament\.multi_day\.multi_flight' = 'multi-flight-v1'/);
    expect(seal).toMatch(/flight_end_levels_differ/);
    expect(seal).toMatch(/v_start <= v_prev_start/);
    expect(seal).not.toMatch(/is_horse|chip_balance|table_seats/);
    expect(SEAL).not.toMatch(/CREATE OR REPLACE FUNCTION public\.fn_can_continue_multi_day/);
    expect(SEAL).not.toMatch(/ALTER TABLE public\.(tournaments|tournament_players|tables|table_seats)\b/);
    expect(SEAL).not.toMatch(/(DROP|CREATE) TRIGGER \w+ ON public\.tournaments\b/);
  });

  it('the harness executes the rule, in a workflow that runs when the rule changes', () => {
    const workflow = readFileSync(join(ROOT, '.github/workflows/multi-flight-stages.yml'), 'utf8');
    expect(workflow).toContain('supabase/migrations/20261217165525_multi_flight_seal_continuation_and_single_flight_fence.sql');
    expect(workflow).toContain('python3 -B scripts/ci/test-multi-flight-stages.py');
    const harness = readFileSync(join(ROOT, 'scripts/ci/test-multi-flight-stages.py'), 'utf8');
    for (const name of ['the_single_flight_stage_rpcs_cannot_act_on_a_flight_plan',
      'every_malformed_flight_plan_is_refused_whole', 'an_accepted_flight_event_keeps_its_continuation_after_withdrawal']) {
      expect(harness).toContain(name);
    }
  });
});
