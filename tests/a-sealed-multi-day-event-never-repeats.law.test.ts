/**
 * LAW (MULTI-DAY-DESIGN.md section 9, R6 follow-up, 2026-12-17): a multi-day
 * event is never a restart series. The seal refuses a recurring event
 * (20261217060744, restart_series_not_multi_day) and, since 20261217152718, the
 * table refuses restart_every_minutes > 0 on any row that carries the badge or
 * has a sealed stage plan, for every caller. Before that, a restart setting
 * written after the seal was admitted, the restart clone was later refused at
 * INSERT by the badge guard, and the series silently stopped.
 *
 * Executed on a real PostgreSQL by scripts/ci/test-multi-day-stage-view.py
 * (case a_sealed_multi_day_event_never_becomes_a_restart_series); this law pins
 * the trigger shape that harness exercises.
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

const NO_SERIES = migration('20261217152718');
const SEAL = migration('20261217060744');

describe('a sealed multi-day event never becomes a restart series', () => {
  it('the trigger fires on the restart setting and both badge columns, for every UPDATE', () => {
    expect(code(NO_SERIES)).toMatch(
      /CREATE TRIGGER trg_tournaments_sealed_multi_day_never_repeats\s+BEFORE UPDATE OF restart_every_minutes, is_multi_day, total_days ON public\.tournaments\s+FOR EACH ROW EXECUTE FUNCTION public\.fn_tournaments_sealed_multi_day_never_repeats\(\);/
    );
    // No WHEN clause and no role exemption: the engine's service role is held to it too.
    const body = NO_SERIES.slice(
      NO_SERIES.indexOf('CREATE FUNCTION public.fn_tournaments_sealed_multi_day_never_repeats()'),
      NO_SERIES.indexOf('COMMENT ON FUNCTION public.fn_tournaments_sealed_multi_day_never_repeats()')
    );
    expect(body).not.toMatch(/service_role|auth\.role|current_user|session_user|is_horse/);
    expect(body).toMatch(/NEW\.is_multi_day IS TRUE/);
    expect(body).toMatch(/COALESCE\(NEW\.total_days, 1\) > 1/);
    expect(body).toMatch(/FROM public\.tournament_stage_plans p WHERE p\.tournament_id = NEW\.id/);
  });

  it('installs only inside the daily window, because CREATE TRIGGER locks tournaments', () => {
    expect(NO_SERIES).toMatch(/^-- @install-window: daily-maintenance$/m);
    expect(NO_SERIES).toMatch(/^-- @locks: public\.tournaments$/m);
    expect(code(NO_SERIES)).not.toMatch(/DROP TRIGGER|LOCK TABLE/);
  });

  it('the seal still refuses the other order', () => {
    expect(SEAL).toMatch(/'reason', 'restart_series_not_multi_day'/);
  });

  it('the harness executes the rule', () => {
    const harness = readFileSync(join(ROOT, 'scripts/ci/test-multi-day-stage-view.py'), 'utf8');
    expect(harness).toMatch(/sealed_event_never_repeats\(c\)/);
    expect(harness).toMatch(/a_sealed_multi_day_event_never_becomes_a_restart_series/);
  });
});
