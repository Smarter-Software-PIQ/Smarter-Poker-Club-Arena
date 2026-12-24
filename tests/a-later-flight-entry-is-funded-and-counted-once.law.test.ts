/**
 * LAW (MULTI-DAY-DESIGN.md sections 12.5 and 12.6, multi-flight-v1,
 * 2026-12-17):
 *   - a later flight takes entries only while the row is BAGGED and that
 *     flight is 'registering', through the existing funded doors (human core,
 *     human maintenance gate, horse core); every other event answers exactly
 *     as before, because each door changed by ONE pinned replacement adding
 *     "AND NOT fn_flight_registration_open(t)";
 *   - every entry and re-entry receipt writes its flight membership in the
 *     same transaction (horses identical); a player with a live entry or a
 *     qualifier is refused and nothing is charged; no entry into the merge day;
 *   - the guarantee and the pool's finalization wait for the last flight.
 *
 * Executed on a real PostgreSQL by scripts/ci/test-multi-flight-stages.py,
 * over the six production bodies captured in
 * scripts/ci/fixtures/multi-flight-door/production-preimages.json.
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
const DOOR = migration('20261217173915');
const TRIGGER = migration('20261217174003');

describe('a later flight entry is funded and counted once', () => {
  it('each pinned door changes by one replacement that only adds the flight answer', () => {
    const olds = [...DOOR.matchAll(/\$o\$([\s\S]*?)\$o\$/g)].map((m) => m[1]);
    const news = [...DOOR.matchAll(/\$n\$([\s\S]*?)\$n\$/g)].map((m) => m[1]);
    expect(olds).toHaveLength(6);
    expect(news).toHaveLength(6);
    for (let i = 0; i < 3; i += 1) {
      expect(news[i]).toContain('NOT public.fn_flight_registration_open(p_tournament_id)');
      expect(news[i].replace(/\s+AND NOT public\.fn_flight_registration_open\(p_tournament_id\)/, '').replace(/\s+/g, ' '))
        .toBe(olds[i].replace(/\s+/g, ' '));
    }
    expect(DOOR).toMatch(/MULTI_FLIGHT_DOOR_SOURCE_CHANGED/);
  });

  it('the registration window opens only between flights and only with the membership trigger attached', () => {
    expect(DOOR).toMatch(/t\.status = 'BAGGED'/);
    expect(DOOR).toMatch(/s\.kind = 'flight' AND s\.state = 'registering'/);
    expect(DOOR).toMatch(/tournament_participant_funding_receipts_flight_membership/);
  });

  it('one receipt, one membership; a live entry or a qualifier is refused', () => {
    expect(DOOR).toMatch(/MULTI_FLIGHT_ONE_LIVE_ENTRY/);
    expect(DOOR).toMatch(/MULTI_FLIGHT_NO_FLIGHT_TAKES_ENTRIES/);
    expect(DOOR).not.toMatch(/is_horse/);
    expect(TRIGGER).toMatch(/^-- @install-window: daily-maintenance$/m);
    expect(TRIGGER).toMatch(/WHEN \(NEW\.operation IN \('entry', 'reentry'\)\)/);
  });

  it('the guarantee and the pool wait for the last flight', () => {
    expect(DOOR).toMatch(/IF public\.fn_multi_flight_entry_period_pending\(t\.id\) THEN RETURN false; END IF;/);
    expect(DOOR).toMatch(/'reason','later_flight_pending'/);
  });

  it('the harness executes the rule over the production bodies', () => {
    const harness = readFileSync(join(ROOT, 'scripts/ci/test-multi-flight-stages.py'), 'utf8');
    expect(harness).toContain('the_door_patches_six_production_bodies_by_one_replacement_each');
    expect(harness).toContain("error='MULTI_FLIGHT_ONE_LIVE_ENTRY'");
    expect(harness).toContain("error='MULTI_FLIGHT_NO_FLIGHT_TAKES_ENTRIES'");
    expect(harness).toContain('later_flight_pending');
  });
});
