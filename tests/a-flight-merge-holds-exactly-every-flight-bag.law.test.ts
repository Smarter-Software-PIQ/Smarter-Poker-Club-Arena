/**
 * LAW (MULTI-DAY-DESIGN.md section 12, multi-flight-v1, 2026-12-17): flight
 * custody never mints and never loses a chip, and money never moves in it.
 *   - a flight bag counts only THAT flight's memberships, bags every survivor
 *     (one is enough: a flight never decides the event) into one entitlement
 *     for the merge day each, and proves bag = felt = entitlements = mirror;
 *   - a later flight starts only from its own registered memberships, each
 *     seated once with exactly the starting stack, never more than entries x
 *     starting stack on the felt;
 *   - the merge proves consumed = the sum of EVERY flight's bags = felt =
 *     mirror before the row runs again;
 *   - no escrow, obligation, rake, ledger, wallet or pool column is touched.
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
const CUSTODY = code(migration('20261217172635'));
const body = (name: string) => {
  const start = CUSTODY.indexOf('CREATE FUNCTION public.' + name + '(');
  if (start < 0) throw new Error(name + ' is missing');
  return CUSTODY.slice(start, CUSTODY.indexOf('$fn$;', start));
};

describe('a flight merge holds exactly every flight bag', () => {
  it('the flight bag is scoped to the flight and accepts one survivor', () => {
    const bag = body('fn_bag_flight');
    expect(bag).toMatch(/m\.flight_stage_no = p_stage_no/);
    expect(bag).toMatch(/IF v_seats < 1 THEN/);
    expect(bag).not.toMatch(/field_decided/);
    expect(bag).toMatch(/MULTI_FLIGHT_BAG_CONSERVATION_FAILED/);
    expect(bag).toMatch(/membership_id IS NULL\) <> 0/);
  });

  it('a flight start seats only fresh entries at the starting stack, with the mint check', () => {
    const seat = body('fn_seat_flight_entry');
    expect(seat).toMatch(/v_player\.chips IS DISTINCT FROM v_t\.starting_chips/);
    expect(seat).toMatch(/MULTI_FLIGHT_SEAT_WOULD_MINT/);
    expect(body('fn_begin_flight_start')).toMatch(/flight_too_thin/);
    expect(body('fn_begin_flight_start')).toMatch(/previous_flight_not_bagged/);
  });

  it('the merge proves the sum of every flight bag', () => {
    const merge = body('fn_complete_merge_resume');
    expect(merge).toMatch(/f\.kind = 'flight'/);
    expect(merge).toMatch(/v_bag_rows <> v_count OR v_bags <> v_total/);
    expect(body('fn_begin_merge_resume')).toMatch(/a_flight_is_still_open/);
  });

  it('custody never moves money', () => {
    expect(CUSTODY).not.toMatch(/prize_pool|total_rake|bounty_pool|chip_balance|chip_ledger|tournament_escrow|tournament_obligations|is_horse\s*=/);
  });

  it('the harness executes the rule on every boundary', () => {
    const harness = readFileSync(join(ROOT, 'scripts/ci/test-multi-flight-stages.py'), 'utf8');
    for (const name of ['flight_1a_bags_only_its_field_into_entitlements_for_the_merge',
      'flight_1b_starts_from_its_registrants_only_with_the_mint_check',
      'a_flight_with_one_survivor_still_qualifies_and_a_bust_re_enters_a_later_flight',
      'the_merge_seats_every_qualifier_and_proves_the_sum_of_every_flight_bag']) {
      expect(harness).toContain(name);
    }
    const workflow = readFileSync(join(ROOT, '.github/workflows/multi-flight-stages.yml'), 'utf8');
    expect(workflow).toContain('supabase/migrations/20261217172635_multi_flight_start_bag_and_merge_custody.sql');
  });
});
