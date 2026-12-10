/**
 * A RETIRED BOOKING GUARD NEVER TOUCHES PROTECTED EVENTS (2026-12-10).
 *
 * After the Dec 8 Midway calendar cut, horses decline paid entries into
 * bookings of retired series (20261210053018). The owner protected the
 * Sunday 200 Deep Stack and every satellite into it, the 7 PM Nightly 20K,
 * and every Free Buy (20261210063009). Fixed satellite feeders with no
 * schedule of their own are covered through their target (20261210152300).
 *
 * This law keeps every later redefinition of the predicate honest: the
 * newest definition still exempts the Sunday 200 on both its own schedule
 * and its satellites' target, still excludes Free Buys, still follows a
 * feeder to its target, and the horse registration path still asks it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const PREDICATE = 'smarter_private.fn_ca_tournament_is_retired_series_booking';
const SUNDAY_200 = '4a367d72-c992-44d1-a258-f093646e2c6f';
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();

function latestBody(): { file: string; body: string } {
  let found: { file: string; body: string } | null = null;
  for (const file of files) {
    const sql = readFileSync(join(DIR, file), 'utf8');
    const start = sql.indexOf(`CREATE OR REPLACE FUNCTION ${PREDICATE}(`);
    if (start < 0) continue;
    const end = sql.indexOf('$function$;', start);
    found = { file, body: sql.slice(start, end) };
  }
  expect(found, `${PREDICATE} is defined by a migration`).not.toBeNull();
  return found!;
}

describe('LAW: a retired booking guard never touches protected events', () => {
  it('the newest predicate exempts the Sunday 200 on its own schedule and as a satellite target', () => {
    const { file, body } = latestBody();
    expect(
      body.split(SUNDAY_200).length - 1,
      `${file}: Sunday 200 exemptions`
    ).toBeGreaterThanOrEqual(2);
    expect(body, `${file}: own schedule exemption`).toMatch(
      /t\.schedule_id IS DISTINCT FROM '4a367d72/
    );
    expect(body, `${file}: satellite target exemption`).toMatch(
      /target\.schedule_id IS DISTINCT FROM '4a367d72/
    );
  });

  it('the newest predicate never matches a Free Buy, as the event or as its target', () => {
    const { file, body } = latestBody();
    expect(body, `${file}: event Free Buy excluded`).toContain(
      'COALESCE(t.free_buy, false) = false'
    );
    expect(body, `${file}: target Free Buy excluded`).toContain(
      'COALESCE(target.free_buy, false) = false'
    );
  });

  it('the newest predicate follows a feeder with no schedule to its target', () => {
    const { file, body } = latestBody();
    expect(body, `${file}: feeder target join`).toMatch(
      /LEFT JOIN public\.tournaments target ON target\.id = t\.satellite_target_id/
    );
  });

  it('the newest predicate never names the Nightly 20K schedule as retired', () => {
    const { body } = latestBody();
    expect(body).not.toContain('099ac5a4-c866-4acb-917c-31337bf468b1');
  });

  it('the horse registration path asks the predicate', () => {
    const guard = readFileSync(
      join(DIR, '20261210053018_a_horse_does_not_buy_into_a_retired_series_booking.sql'),
      'utf8'
    );
    expect(guard).toContain(`AND ${PREDICATE}(p_tournament_id)`);
    expect(guard).toContain("'horse_skips_retired_series_booking'");
  });
});
