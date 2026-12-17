/**
 * LAW (MULTI-DAY-DESIGN.md sections 5 and 7, 2026-12-17): a multi-day bag
 * refusal the engine will not retry by itself is held as a durable `blocked`
 * stage with a receipt naming the failed proof, visible to the event's
 * operators as Needs Attention, and lifted only by the event's next lease
 * owner through a receipted reopen. The bag itself is not changed: it still
 * runs only from `day_ending`.
 *
 * Executed on a real PostgreSQL by scripts/ci/test-multi-day-stage-view.py
 * (case a_refused_bag_is_a_durable_blocked_stage_the_operator_sees_and_the_next_owner_reopens).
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
const BLOCKED = code(migration('20261217154119'));
const body = (name: string) =>
  BLOCKED.slice(BLOCKED.indexOf('CREATE FUNCTION public.' + name + '('), BLOCKED.indexOf('$fn$;', BLOCKED.indexOf('CREATE FUNCTION public.' + name + '(')));

describe('a refused stage bag is a durable blocked stage', () => {
  it('widens only the two cold stage CHECKs and never touches the bag', () => {
    expect(BLOCKED).toMatch(/'day_ending','blocked','bagged'/);
    expect(BLOCKED).toMatch(/'resume_complete','blocked','unblocked'/);
    expect(BLOCKED).not.toMatch(/fn_bag_tournament_stage/);
    expect(BLOCKED).not.toMatch(/ALTER TABLE public\.(tournaments|tables|table_seats|tournament_players)\b/);
  });

  it('the block and the reopen are lease fenced, receipted and service-role only', () => {
    for (const name of ['fn_record_stage_block', 'fn_reopen_blocked_stage']) {
      const fn = body(name);
      expect(fn).toMatch(/fn_multi_day_lease_is_current\(p_tournament_id, p_lease_generation\)/);
      expect(fn).toMatch(/INSERT INTO public\.tournament_stage_transitions/);
      expect(fn).not.toMatch(/is_horse|chip_balance|table_seats|tournament_players/);
    }
    expect(body('fn_record_stage_block')).toMatch(/v_stage\.state NOT IN \('day_ending', 'blocked'\)/);
    expect(body('fn_reopen_blocked_stage')).toMatch(/SET state = 'day_ending'/);
    expect(BLOCKED).toMatch(/GRANT EXECUTE ON FUNCTION public\.fn_record_stage_block\(uuid,uuid,integer,text,jsonb\) TO service_role;/);
    expect(BLOCKED).toMatch(/GRANT EXECUTE ON FUNCTION public\.fn_reopen_blocked_stage\(uuid,uuid,integer\) TO service_role;/);
    expect(BLOCKED).toMatch(/GRANT EXECUTE ON FUNCTION public\.fn_operator_stage_attention\(uuid\) TO authenticated;/);
  });

  it('only the event club operators read the reason', () => {
    const fn = body('fn_operator_stage_attention');
    expect(fn).toMatch(/fn_caller_session_is_live\(\)/);
    expect(fn).toMatch(/fn_can_create_games\(v_club, v_uid\)/);
  });

  it('the harness executes the rule', () => {
    const harness = readFileSync(join(ROOT, 'scripts/ci/test-multi-day-stage-view.py'), 'utf8');
    expect(harness).toMatch(/a_refused_bag_is_a_durable_blocked_stage\(c, bag_call\)/);
  });
});
