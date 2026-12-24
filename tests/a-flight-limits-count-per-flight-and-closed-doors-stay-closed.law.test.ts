/**
 * LAW (MULTI-DAY-DESIGN.md section 12.8, multi-flight-v1, 2026-12-17):
 *   - a flight down to one player bags early only when nobody can come back in
 *     (late registration and rebuy window closed); the merge opens at the
 *     flights' common end level + 1 whatever level a flight bagged at;
 *   - re-entry and rebuy limits count the current flight's purchases; every
 *     other event keeps the event-wide tournament_players.rebuys count;
 *   - the flight seal refuses add-on events, and the ticket door answers
 *     tickets_not_offered_for_flights for a flight event (a ticket entry has no
 *     funding receipt, so it would have no flight membership).
 *
 * Executed on a real PostgreSQL by scripts/ci/test-multi-flight-stages.py over
 * the production bodies in scripts/ci/fixtures/multi-flight-door/production-preimages.json.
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
const GAPS = migration('20261217180325');

describe('flight limits count per flight and closed doors stay closed', () => {
  it('a decided flight bags early only when nobody can come back', () => {
    expect(GAPS).toMatch(/s\.left_at IS NULL\) = 1/);
    expect(GAPS).toMatch(/NOT public\.fn_tournament_late_registration_open\(p_tournament_id\)/);
    expect(GAPS).toMatch(/fn_ca_tournament_rebuy_window\(p_tournament_id\) ->> 'open'/);
    expect(GAPS).toMatch(/SELECT max\(f\.end_after_level\) \+ 1/);
  });

  it('limits count per flight and fall back to the event count elsewhere', () => {
    expect(GAPS).toMatch(/RETURN p_event_count;/);
    expect(GAPS.match(/fn_flight_purchase_count\(p_tournament_id,p_user_id,'(rebuy|reentry)',COALESCE\(v_p\.rebuys,0\)\)/g)).toHaveLength(2);
  });

  it('add-on events and tickets are closed for flights', () => {
    expect(GAPS).toMatch(/addon_not_offered_for_flights/);
    expect(GAPS).toMatch(/tickets_not_offered_for_flights/);
    expect(GAPS).toMatch(/MULTI_FLIGHT_GAPS_SOURCE_CHANGED/);
  });

  it('the harness executes the rule', () => {
    const harness = readFileSync(join(ROOT, 'scripts/ci/test-multi-flight-stages.py'), 'utf8');
    for (const name of ['the_gaps_patch_five_bodies_by_their_replacements_only', 'the_flight_seal_refuses_an_add_on_event',
      'a_decided_flight_bags_early_once_nobody_can_come_back']) {
      expect(harness).toContain(name);
    }
  });
});
