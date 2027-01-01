/**
 * LAW - LIGHTNING PRIME TIME REACHES ITS CROWD (Dan 2026-12-17, Chicago).
 *
 * 20:49 "LIGHTNING GAMES FOR HOLDEM AND PLO NEED TO BE RUNNING WITH 15+ PLAYERS
 * FROM 5PM CST UNTIL 11PM CST EVERY SINGLE DAY ... WITH MULTIPLE TABLES RUNNING
 * FOR BOTH GAMES. MAKE SURE THAT IS A STANDARD AND FULLY IMPLEMENTED."
 * The same night: "HOW ARE LIGHTNING GAMES STARTING WITH ONLY 5 PLAYERS AT THE
 * TABLE ANYWAYS?!"
 *
 * Both rulings were installed on 2026-12-18, thirteen minutes apart, and the
 * second moved the line the first was proven against: prime time was built
 * while the ruled games converted at 5, and the crowd switch made them convert
 * at 18. From 18 a ruled game could not get there: the must-move door for a
 * second table still refused a Horse-only table, eighteen seated of eighteen
 * is an exact match on every chair, and the fleet stopped a seeded game at
 * twelve. 20261218142726 and the fleet change beside it close all three. This
 * law refuses a later change that reopens any of them.
 * docs/changelog/2026-12-18-lightning-prime-time-reaches-its-crowd.md
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const ROOT = join(__dirname, '..');
const NAME = '20261218142726_lightning_prime_time_reaches_its_crowd.sql';
const MIGRATION = readFileSync(join(ROOT, 'supabase/migrations', NAME), 'utf8');
const CODE = MIGRATION.replace(/--[^\n]*/g, '');
const PRIME = readFileSync(
  join(ROOT, 'supabase/migrations/20261218031113_lightning_prime_time_and_no_lightning_bombs.sql'),
  'utf8'
);
const PLAN = readFileSync(join(ROOT, 'server/src/services/HorseUnionCashPlan.ts'), 'utf8');
const FLEET = readFileSync(join(ROOT, 'server/src/services/HorseFleetManager.ts'), 'utf8');
const SEEDED = JSON.parse(
  readFileSync(join(ROOT, 'server/src/services/horseUnionCashPlan.json'), 'utf8')
) as { lightningHorseSeeded?: Array<{ id: string }> };

/** Newest migration whose text carries `marker`. */
function newestTouching(marker: string): { name: string; sql: string } {
  const all = migrationCorpus().filter((m) => m.sql.includes(marker));
  return all[all.length - 1];
}

describe('a ruled game converts at the floor the owner ruled', () => {
  it('inside its window the ON line is min_players, above the OFF line and above one table', () => {
    expect(MIGRATION).toContain('v_prime := public.fn_lightning_prime_time_state(g.id);');
    expect(MIGRATION).toMatch(
      /IF v_floor < \(v ->> 'on'\)::integer\s+AND v_floor > \(v ->> 'off'\)::integer\s+AND v_floor > greatest\(2, coalesce\(g\.handedness, 6\)\) THEN/
    );
    expect(MIGRATION).toContain(
      "v := v || jsonb_build_object('spec_on', v -> 'on', 'on', v_floor, 'prime_time', true);"
    );
  });

  it('the specification and the pool room are not rewritten', () => {
    expect(CODE).not.toMatch(/FUNCTION public\.fn_cash_cluster_lightning_thresholds_probe/);
    expect(CODE).not.toMatch(/FUNCTION public\.fn_ca_horse_lightning_pool_room/);
    expect(CODE).not.toMatch(/FUNCTION public\.fn_lightning_horse_admit_paced/);
    expect(MIGRATION).toMatch(
      /@live-proof:.*fn_cash_cluster_lightning_thresholds_probe\('\{\}'::jsonb, 6\) ->> 'on'\) = '18'/
    );
  });

  it('the ruled floor sits above the six-max OFF line and at or under the pool target', () => {
    // The data the first migration seeds: floor 15, pool 18. The six-max
    // specification stands down at 12, so 15 holds with three chairs of slack
    // on each side; a floor at or under 12 would stand down at the floor.
    expect(PRIME).toContain('min_players    integer NOT NULL DEFAULT 15');
    expect(PRIME).toContain('target_players integer NOT NULL DEFAULT 18');
    expect(PRIME).toContain('CHECK (target_players >= min_players)');
    const probe = newestTouching('FUNCTION public.fn_cash_cluster_lightning_thresholds_probe');
    expect(probe.sql).toMatch(/v_on := 18; v_off := 12;/);
  });
});

describe('every door a ruled game grows through reads the same ring need', () => {
  it('the must-move door opens the next table of a game whose pool needs its ring', () => {
    expect(MIGRATION).toContain('OR public.fn_ca_lightning_pool_needs_ring(p_game)');
    expect(MIGRATION).toContain(
      "RAISE EXCEPTION 'fn_cash_hourly_feeder_admissible does not read the pool ring need';"
    );
    // A later migration that rebuilds the door must keep the read.
    const later = migrationCorpus().filter(
      (m) => m.name > NAME && /FUNCTION public\.fn_cash_hourly_feeder_admissible/.test(m.sql)
    );
    for (const m of later) {
      expect(m.sql, m.name).toContain('fn_ca_lightning_pool_needs_ring(p_game)');
    }
  });

  it('before conversion the need stops at the target plus one ring', () => {
    expect(MIGRATION).toMatch(
      /cg\.cluster_mode IN \('must_move', 'pending_on'\)\s+AND public\.fn_lightning_prime_time_active\(cg\.id\)\s+AND coalesce\(\(SELECT r\.players\s+FROM public\.fn_ca_horse_lightning_pool_room\(p_game_id, p_exclude\) r\), 0\)\s+< public\.fn_lightning_prime_time_target\(p_game_id\)\s+\+ greatest\(2, coalesce\(cg\.handedness, 6\)\)/
    );
    const newest = newestTouching('FUNCTION public.fn_ca_lightning_pool_needs_ring');
    expect([
      NAME,
      '20261221174128_lightning_config_peak_afk_and_ring_expansion.sql',
      '20261225162410_a_lightning_clock_asked_by_every_cash_check_is_planned_once.sql',
    ]).toContain(newest.name);
    expect(newest.sql).toMatch(
      /cg\.cluster_mode IN \('must_move', 'pending_on'\)\s+AND public\.fn_lightning_prime_time_active\(cg\.id\)\s+AND coalesce\(\(SELECT r\.players\s+FROM public\.fn_ca_horse_lightning_pool_room\(p_game_id, p_exclude\) r\), 0\)\s+< public\.fn_lightning_prime_time_target\(p_game_id\)\s+\+ greatest\(2, coalesce\(cg\.handedness, 6\)\)/
    );
  });

  it('touches no table and no money path', () => {
    expect(CODE).not.toMatch(
      /\b(ALTER TABLE|CREATE TABLE|LOCK TABLE|CREATE TRIGGER|REFERENCES\s+public\.)/i
    );
    expect(CODE).not.toMatch(/chip_ledger|fn_cash_session_|wallet/i);
    expect(MIGRATION.match(/^BEGIN;$/gm)?.length).toBe(1);
    expect(MIGRATION.match(/^COMMIT;$/gm)?.length).toBe(1);
  });
});

describe('the fleet fills a ruled game to the pool the database rules', () => {
  it('the database lists the games in prime time now with their targets', () => {
    expect(MIGRATION).toContain('CREATE FUNCTION public.fn_lightning_prime_time_targets()');
    expect(MIGRATION).toContain(
      'WHERE r.enabled AND public.fn_lightning_prime_time_active(r.game_id)'
    );
    expect(MIGRATION).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_targets() TO service_role;'
    );
  });

  it('the fleet reads that list and raises a seeded game past two rings', () => {
    expect(FLEET).toContain("supabase.rpc('fn_lightning_prime_time_targets')");
    expect(FLEET).toMatch(
      /lightningEffectiveSeededAndTargets\(\s*LIGHTNING_HORSE_SEEDED,\s*lightningPrimeTargets,\s*cashPlanLightningHumanGames\s*\)/
    );
    expect(FLEET).toMatch(
      /lightningStarterGameSeats\(\s*tables,\s*\(tableId\) => \(seatsByTable\.get\(tableId\) \?\? \[\]\)\.length,\s*effectiveLightning\.seeded,\s*effectiveLightning\.targets\s*\)/
    );
    expect(FLEET).toMatch(
      /lightningPoolTargetFor\(\s*String\(table\.cluster_id \?\? ''\),\s*effectiveLightning\.targets\s*\)/
    );
    expect(PLAN).toContain('if (total >= lightningPoolTargetFor(gameId, primeTargets)) continue;');
  });

  it('every game the ruling names is one the fleet starts on its own', () => {
    const seeded = new Set((SEEDED.lightningHorseSeeded ?? []).map((g) => g.id));
    const ruled = [
      ...PRIME.matchAll(/\('([0-9a-f-]{36})'::uuid, '[^']+ Lightning \(Midway Union\)'\)/g),
    ].map((m) => m[1]);
    expect(ruled.length).toBeGreaterThanOrEqual(2);
    for (const id of ruled) expect(seeded.has(id), id).toBe(true);
  });
});

describe('the check pages before the evening is lost, and pages again tomorrow', () => {
  it('reads whether the ruling can be met at every run, whatever the hour', () => {
    const body = MIGRATION.slice(
      MIGRATION.indexOf('FUNCTION public.fn_lightning_prime_time_check()')
    );
    const config = body.indexOf("public.fn_lightning_alert_raise('prime_time_config'");
    const windowGate = body.indexOf(
      "IF NOT coalesce((v_state ->> 'active')::boolean, false) THEN CONTINUE; END IF;"
    );
    expect(config).toBeGreaterThan(0);
    expect(windowGate).toBeGreaterThan(config);
    expect(body).toContain("IF (v_th ->> 'off')::integer >= r.min_players THEN");
  });

  it('pages on the ramp half an hour before the window and on the floor inside it', () => {
    expect(MIGRATION).toContain("public.fn_lightning_alert_raise('prime_time_ramp'");
    expect(MIGRATION).toContain("v_local < r.starts_local - interval '30 minutes'");
    expect(MIGRATION).toContain("public.fn_lightning_alert_raise('prime_time_floor'");
    expect(MIGRATION).toContain('v_players >= r.min_players AND v_tables >= 2');
  });

  it('a healthy read closes its own alert, and only its own, so the next failure is raised', () => {
    expect(MIGRATION.match(/PERFORM public\.fn_lightning_alert_close\(v_key\);/g)?.length).toBe(3);
    expect(MIGRATION).toContain('CREATE FUNCTION public.fn_lightning_alert_close(p_key text)');
    expect(MIGRATION).toContain(
      "p_key !~ '^lightning_(prime_time_(config|ramp|floor)|bomb_pot):[0-9a-f-]{36}$'"
    );
    // 20261219005135 rewrote the check (the ramp alert reads the row's ramp);
    // tests/lightning-prime-time-peak-ramp-and-taper.law.test.ts holds it to
    // the three alerts and their own closes.
    expect([
      NAME,
      '20261219005135_lightning_prime_time_peak_ramp_and_taper.sql',
      '20261222204500_lightning_wave4_audit_hardening.sql',
    ]).toContain(newestTouching('FUNCTION public.fn_lightning_prime_time_check').name);
  });

  it('the check reads no Horse flag itself, so Lightning readiness (law 10.5) stays true', () => {
    const start = MIGRATION.indexOf('FUNCTION public.fn_lightning_prime_time_check()');
    const body = MIGRATION.slice(start, MIGRATION.indexOf('$function$;', start)).replace(
      /--[^\n]*/g,
      ''
    );
    expect(body).not.toMatch(/is_horse|horse_id/);
    expect(body).toContain('FROM public.fn_cash_prime_time_census(r.game_id) c;');
    expect(MIGRATION).toContain('CREATE FUNCTION public.fn_cash_prime_time_census(p_game_id uuid)');
  });

  it('the threshold reader is patched in place, so the rule itself stays in the probe', () => {
    expect(CODE).not.toContain(
      'CREATE OR REPLACE FUNCTION public.fn_cash_cluster_lightning_thresholds('
    );
    expect(MIGRATION).toContain(
      "RAISE EXCEPTION 'the threshold reader: a patch anchor was not found exactly once';"
    );
  });
});
