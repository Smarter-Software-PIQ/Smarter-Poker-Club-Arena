/**
 * LAW (owner decision, MULTI-DAY-DESIGN.md section 1; R6, 2026-12-17): one
 * surviving qualification per player per event, consumed exactly once, and one
 * door to the multi-day badge: a sealed plan (the stage-plan seal, or the
 * flight-plan seal of a multi-flight event). No stack aggregation, no second
 * seat, no event badged Multi-Day without a sealed plan, and none of the
 * multi-flight structure columns, ever.
 *
 * Executed on a real PostgreSQL by scripts/ci/test-multi-day-stage-view.py and
 * scripts/ci/test-multi-day-stage-foundation.py; this law pins the constraints
 * and the guard those harnesses exercise.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIG = join(ROOT, 'supabase', 'migrations');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const migration = (version: string) => {
  const name = readdirSync(MIG).find((file) => file.startsWith(version + '_'));
  if (!name) throw new Error('migration ' + version + ' is missing');
  return readFileSync(join(MIG, name), 'utf8');
};
const sqlCode = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');

const TABLES = migration('20260924043217');
const RPCS = migration('20260924043239');
const BADGE = migration('20261217060744');
const GUARD = BADGE.slice(
  BADGE.indexOf('CREATE OR REPLACE FUNCTION public.fn_tournaments_refuse_unbuilt_multi_day()'),
  BADGE.indexOf('COMMENT ON FUNCTION public.fn_tournaments_refuse_unbuilt_multi_day()')
);

describe('one qualification per player, one door to the badge', () => {
  it('a player holds at most one bag and one entitlement per stage, tied to one bag row', () => {
    const bags = TABLES.slice(
      TABLES.indexOf('CREATE TABLE public.tournament_stage_bags'),
      TABLES.indexOf('CREATE TABLE public.tournament_qualification_entitlements')
    );
    expect(bags).toContain('UNIQUE (tournament_id, stage_no, registration_id)');
    expect(bags).toContain('UNIQUE (tournament_id, stage_no, user_id)');
    const entitlements = TABLES.slice(
      TABLES.indexOf('CREATE TABLE public.tournament_qualification_entitlements'),
      TABLES.indexOf('CREATE TABLE public.tournament_stage_resume_receipts')
    );
    expect(entitlements).toContain('source_bag_row_id      uuid NOT NULL UNIQUE');
    expect(entitlements).toContain('UNIQUE (tournament_id, user_id, target_stage_no)');
    expect(entitlements).toContain('CHECK (target_stage_no = source_stage_no + 1)');
    expect(entitlements).toContain("CHECK (state IN ('active','consumed'))");
  });

  it('an entitlement is written only by the bag and consumed only once, by the seat', () => {
    expect(TABLES).toContain("RAISE EXCEPTION 'MULTI_DAY_ENTITLEMENT_IS_CONSUMED_ONCE'");
    const writers = [
      ...sqlCode(RPCS).matchAll(/INSERT INTO public\.tournament_qualification_entitlements/g),
    ];
    expect(writers).toHaveLength(1);
    const bagStart = RPCS.indexOf('CREATE FUNCTION public.fn_bag_tournament_stage(');
    const bagEnd = RPCS.indexOf('$fn$;', bagStart);
    const at = RPCS.indexOf('INSERT INTO public.tournament_qualification_entitlements');
    expect(at).toBeGreaterThan(bagStart);
    expect(at).toBeLessThan(bagEnd);
    const seat = RPCS.slice(
      RPCS.indexOf('CREATE FUNCTION public.fn_seat_stage_entitlement('),
      RPCS.indexOf('CREATE FUNCTION public.fn_complete_stage_resume(')
    );
    expect(seat).toContain("'reason', 'entitlement_already_consumed'");
    expect(seat).toContain("'reason', 'player_already_seated'");
    expect(seat).toContain("SET state = 'consumed'");
  });

  it('the five multi-flight structure columns are refused before anything else, for every caller', () => {
    const structure = GUARD.slice(0, GUARD.indexOf("IF TG_OP = 'UPDATE' THEN"));
    for (const column of [
      'day_number',
      'parent_tournament_id',
      'survivors_advance_to',
      'flight_number',
      'flight_end_chips_snapshot',
    ]) {
      expect(structure).toContain("v_field := '" + column + "';");
    }
    expect(structure).toContain("USING ERRCODE = '0A000'");
    // No marker, role or capability is read before the structure refusal.
    expect(sqlCode(structure)).not.toMatch(
      /current_setting|auth\.|fn_capability_available|RETURN NEW/
    );
  });

  it('the badge is admitted only on UPDATE, under the seal marker, with a sealed plan of the same day count', () => {
    const admit = GUARD.slice(
      GUARD.indexOf("IF TG_OP = 'UPDATE'\n     AND NEW.is_multi_day IS TRUE")
    );
    expect(admit).toContain(
      "current_setting('app.multi_day_stage_seal', true), '') = NEW.id::text"
    );
    expect(admit).toContain('FROM public.tournament_stage_plans p');
    expect(admit).toContain("s.kind = 'seal'");
    expect(admit).toContain('p.plan_hash = md5(p.plan::text)');
    expect(admit).toContain('p.stage_count = NEW.total_days');
    expect(admit).toContain('public.fn_capability_available(p.capability_id)');
    expect(admit).toContain('FROM public.tournament_stages g');
    // Everything that is not that one case ends in the refusal.
    expect(admit.trimEnd()).toMatch(/USING ERRCODE = '0A000';\nEND\n\$function\$;$/);
    expect(admit.match(/RETURN NEW;/g)).toHaveLength(1);
    expect(admit).toContain('The multi day badge is written only by a sealed stage plan');
    expect(GUARD).toContain('The multi day badge of a sealed event is permanent');
  });

  it('the guard function is replaced without touching its trigger, and never as security definer', () => {
    const code = sqlCode(BADGE);
    expect(code).not.toMatch(/\b(DROP|CREATE|ALTER)\s+(CONSTRAINT\s+)?TRIGGER\b/i);
    expect(code).not.toMatch(/\bALTER\s+TABLE\b|\bCREATE\s+TABLE\b|\bLOCK\s+TABLE\b/i);
    expect(GUARD).not.toMatch(/SECURITY DEFINER/);
    expect(GUARD).toContain('SET search_path = public, pg_temp');
    expect(code).not.toMatch(/platform_capabilities|fn_set_capability_readiness/);
    expect(code.match(/\bBEGIN;/g)).toHaveLength(1);
    expect(code.match(/\bCOMMIT;/g)).toHaveLength(1);
  });

  it('only the seal sets the marker, and it clears it in the same statement block', () => {
    const patch = BADGE.slice(BADGE.indexOf('DO $install$'), BADGE.indexOf('$install$;'));
    expect(patch).toContain(
      "PERFORM set_config('app.multi_day_stage_seal', p_tournament_id::text, true);"
    );
    expect(patch).toContain("PERFORM set_config('app.multi_day_stage_seal', '', true);");
    expect(patch).toContain("md5(p.prosrc) = 'af99631497291f3264a7c9d02d1bc24b'");
    expect(patch).toContain("'reason', 'restart_series_not_multi_day'");
    // The seal marker has exactly two writers: the single-flight stage-plan seal
    // (20261217060744) and the multi-flight flight-plan seal (20261217165525,
    // MULTI-DAY-DESIGN.md section 12), which seals a flight plan the same way
    // under the same marker. Any other migration that names the marker is a
    // second door to the badge.
    const SEAL_DOORS = ['20261217060744_', '20261217165525_'];
    const others = readdirSync(MIG).filter(
      (file) =>
        !SEAL_DOORS.some((prefix) => file.startsWith(prefix)) &&
        readFileSync(join(MIG, file), 'utf8').includes('app.multi_day_stage_seal')
    );
    expect(others).toEqual([]);
    // In the flight-plan seal the marker is named twice, set and cleared around
    // the one badge UPDATE, and only inside fn_seal_tournament_flight_plan.
    const FLIGHT = migration('20261217165525');
    const flightCode = sqlCode(FLIGHT);
    expect(flightCode.match(/app\.multi_day_stage_seal/g)).toHaveLength(2);
    const sealStart = FLIGHT.indexOf('CREATE FUNCTION public.fn_seal_tournament_flight_plan(');
    const sealEnd = FLIGHT.indexOf('$fn$;', sealStart);
    expect(sealStart).toBeGreaterThan(-1);
    expect(FLIGHT.slice(sealStart, sealEnd)).toContain(
      "PERFORM set_config('app.multi_day_stage_seal', p_tournament_id::text, true);\n" +
        '  UPDATE public.tournaments SET is_multi_day = true, total_days = v_day WHERE id = p_tournament_id;\n' +
        "  PERFORM set_config('app.multi_day_stage_seal', '', true);"
    );
    for (const dir of ['src', 'server/src']) {
      const hits: string[] = [];
      const walk = (path: string) => {
        for (const entry of readdirSync(join(ROOT, path), { withFileTypes: true })) {
          if (entry.name === 'node_modules') continue;
          const next = path + '/' + entry.name;
          if (entry.isDirectory()) walk(next);
          else if (/\.(ts|tsx)$/.test(entry.name) && read(next).includes('multi_day_stage_seal'))
            hits.push(next);
        }
      };
      walk(dir);
      expect(hits).toEqual([]);
    }
  });

  it('the database proof keeps its cases', () => {
    const harness = read('scripts/ci/test-multi-day-stage-view.py');
    for (const name of [
      'badge_door_installs_over_the_exact_production_bodies_only',
      'badge_refused_without_a_sealed_plan_admitted_with_one_structure_always_refused',
      'seal_refuses_a_restart_series_and_a_day_end_inside_the_add_on_window',
    ]) {
      expect(harness).toContain("F.ok('" + name + "'");
    }
    expect(read('scripts/ci/test-multi-day-stage-foundation.py')).toContain(
      "ok('an_entitlement_is_consumed_exactly_once')"
    );
  });
});
