/**
 * LAW - A LIGHTNING EVENING IS MEASURED BY ITS PEOPLE (2026-12-18).
 *
 * Dan 2026-12-17 20:49 Chicago: Lightning NLH and PLO "RUNNING WITH 15+
 * PLAYERS FROM 5PM CST UNTIL 11PM CST EVERY SINGLE DAY". Until 20261219003904
 * every prime-time number was a seat count, pooled over Horses and people: a
 * person who waited 90 seconds for a first hand, or left inside five minutes,
 * was in no table and could raise no alert, and nothing summed an evening.
 * This law refuses a later change that (1) lets a Horse into the person
 * tables, (2) puts the Horse flag inside an fn_lightning_ function (the
 * rollout readiness law_10_5 refuses that), (3) opens the report or the CI
 * notice door to a browser, (4) lets the person warning page on Horse
 * traffic, or (5) names a runbook section that does not exist.
 * docs/changelog/2026-12-18-a-lightning-evening-is-measured-by-its-people.md
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const NAME = '20261219003904_a_lightning_evening_is_measured_by_its_people.sql';
const SQL = read(`supabase/migrations/${NAME}`);
const CODE = SQL.replace(/--[^\n]*/g, '');
const RUNBOOK = read('docs/runbooks/lightning-prime-time.md');

/** The body of one CREATE FUNCTION in this file, comments removed. */
function body(name: string): string {
  const start = CODE.indexOf(`FUNCTION public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const end = CODE.indexOf('$function$;', start);
  return CODE.slice(start, end);
}

describe('people are measured, Horses are not', () => {
  it('both person writers keep the census test for a person', () => {
    const rollup = body('fn_cash_lightning_experience_rollup');
    const writes = rollup.match(/pr\.is_horse IS DISTINCT FROM true/g) ?? [];
    expect(writes.length).toBe(2); // person hands, person sessions
    expect(rollup).not.toMatch(/is_horse\s*=\s*false|NOT\s+pr\.is_horse/);
  });

  it('the Horse flag stays outside the fn_lightning_ family (readiness law_10_5)', () => {
    expect(CODE).toMatch(/CREATE FUNCTION public\.fn_cash_lightning_experience_rollup\(/);
    for (const fn of ['fn_lightning_prime_time_evening_report', 'fn_lightning_ops_notice'])
      expect(body(fn)).not.toMatch(/is_horse|horse_id/);
    expect(SQL.split('\n')[0]).toContain(
      "regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_evening_report(date)'::regprocedure), '--[^\\n]*', '', 'g') !~ 'is_horse|horse_id'"
    );
  });

  it('the probe proves no Horse row was written', () => {
    expect(SQL).toContain('probe_a_horse_was_counted_as_a_person');
  });
});

describe('every read is bounded and the tables are kept sixty days', () => {
  const rollup = () => body('fn_cash_lightning_experience_rollup');
  it('hands are read by formed_at range and cluster, sessions by entered_at or the open index', () => {
    expect(rollup()).toMatch(
      /h\.formed_at >= v_from AND h\.formed_at < v_to AND h\.cluster_id = r\.game_id/
    );
    expect(rollup()).toContain("d.entered_at >= clock_timestamp() - interval '24 hours'");
    expect(rollup()).toContain('o.exited_at IS NULL');
    expect(rollup()).toContain('least(greatest(coalesce(p_minutes, 15), 1), 360)');
    expect(rollup()).toContain("v_to - interval '6 hours'");
  });
  it('a missed run is caught up from where the last one stopped', () => {
    expect(SQL).toContain('CREATE TABLE public.cash_lightning_experience_state');
    expect(rollup()).toContain(
      "greatest(st.read_to - interval '2 minutes', v_to - interval '6 hours')"
    );
  });
  it('retention is sixty days on all three tables', () => {
    for (const t of [
      'cash_lightning_game_minute',
      'cash_lightning_person_hand',
      'cash_lightning_person_session',
    ])
      expect(rollup()).toMatch(
        new RegExp(
          `DELETE FROM public\\.${t} WHERE \\w+ < clock_timestamp\\(\\) - interval '60 days'`
        )
      );
  });
});

describe('the person warning', () => {
  const rollup = () => body('fn_cash_lightning_experience_rollup');
  it('is a warning on its own key, raised only inside the window, closed otherwise', () => {
    expect(rollup()).toContain("v_key := 'lightning_person_experience:' || r.game_id;");
    expect(rollup()).toMatch(/IF coalesce\(\(v_state ->> 'in_window'\)::boolean, false\) THEN/);
    expect(rollup()).toMatch(
      /fn_lightning_alert_raise\('person_experience', r\.game_id, v_key, 'warning'/
    );
    expect(rollup().match(/fn_cash_lightning_person_alert_close\(v_key\)/g)?.length).toBe(2);
  });
  it('judges first hand, waits and early leaves with their thresholds', () => {
    expect(rollup()).toContain("- ps.entered_at > interval '60 seconds'");
    expect(rollup()).toContain('coalesce(v_wait_n, 0) >= 10 AND v_wait_p95 > 10000');
    expect(rollup()).toContain('coalesce(v_early, 0) >= 2');
    expect(rollup()).toContain("ps.exit_reason IS DISTINCT FROM 'lightning_off'");
  });
  it('its closer closes nothing but its own key', () => {
    expect(body('fn_cash_lightning_person_alert_close')).toContain(
      "p_key !~ '^lightning_person_experience:[0-9a-f-]{36}$'"
    );
    expect(SQL).toContain('probe_person_close_touched_a_key_it_does_not_own');
  });
});

describe('the nightly report and the CI door are service-role only', () => {
  for (const sig of [
    'fn_lightning_prime_time_evening_report(date)',
    'fn_lightning_ops_notice(text, text, text, text)',
    'fn_cash_lightning_experience_rollup(integer)',
    'fn_cash_lightning_person_alert_close(text)',
  ]) {
    it(sig, () => {
      expect(SQL).toContain(
        `REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon, authenticated;`
      );
      expect(SQL).toContain(`GRANT EXECUTE ON FUNCTION public.${sig} TO service_role;`);
    });
  }
  it('the report answers every ruled game with floor, play, hourly, people and alerts', () => {
    const r = body('fn_lightning_prime_time_evening_report');
    for (const k of [
      "'floor', v_checks",
      "'play', v_hands",
      "'hourly', v_hourly",
      "'people', v_people",
      "'alerts', v_alerts",
    ])
      expect(r).toContain(k);
    expect(r).toContain("'minutes_at_floor'");
    expect(r).toContain("'hands_per_hour'");
    expect(r).toContain("'wagered'");
    expect(r).toContain("'join_to_first_hand_s_p95'");
    expect(r).toContain("'early_leaves'");
  });
  it('the notice door takes two kinds, validated refs and one line of detail', () => {
    const n = body('fn_lightning_ops_notice');
    expect(n).toContain("p_ref !~ '^\\d{4}-\\d{2}-\\d{2}$'");
    expect(n).toContain("p_ref !~ '^[0-9a-f]{40}$'");
    expect(n).toContain("RAISE EXCEPTION 'unknown notice kind'");
    expect(n).toContain("regexp_replace(coalesce(p_detail, ''), '[[:cntrl:]]+', ' ', 'g')), 500)");
  });
});

describe('every Lightning alert names a runbook section that exists', () => {
  const listed = (/CASE WHEN p_check IN \(([^)]*)\)/.exec(SQL)?.[1] ?? '')
    .split(',')
    .map((s) => s.trim().replace(/'/g, ''))
    .filter(Boolean);

  it('fn_lightning_alert_raise is patched from the md5-pinned production body', () => {
    expect(SQL).toContain("IS DISTINCT FROM 'd9de3a68c04f27156747d5750bedc23c' THEN");
    expect(SQL).toContain(
      "jsonb_build_object('runbook', 'docs/runbooks/lightning-prime-time.md#' || p_check)"
    );
    expect(listed.length).toBeGreaterThanOrEqual(9);
  });

  it.each([
    'prime_time_config',
    'prime_time_ramp',
    'prime_time_floor',
    'bomb_pot',
    'latency_regression',
    'stranded_anchor_seat',
    'person_experience',
    'evening_rehearsal',
    'backup_certification',
  ])('%s has a section and is mapped', (check) => {
    expect(listed).toContain(check);
    expect(RUNBOOK).toMatch(new RegExp(`^## ${check}$`, 'm'));
  });

  it('the eviction-invariants refusal and the Hetzner block are covered too', () => {
    expect(RUNBOOK).toMatch(/^### eviction invariants refusal$/m);
    expect(RUNBOOK).toMatch(/^## Hetzner block$/m);
    expect(RUNBOOK).toContain('check_lightning_eviction_invariants');
    expect(RUNBOOK).toContain('HetznerPublicIpBlocked');
  });

  it('every section names queries, an owner lane and a fix path', () => {
    const sections = RUNBOOK.split(/^## /m)
      .slice(1)
      .filter((s) => !/^(The evening|The nightly)/.test(s));
    for (const sec of sections) {
      const title = sec.split('\n')[0];
      expect(sec, title).toContain('**Means:**');
      expect(sec, title).toMatch(/\*\*Queries:\*\*/);
      expect(sec, title).toContain('**Owner lane:**');
      expect(sec, title).toContain('**Fix path:**');
    }
  });
});

describe('it runs every five minutes and is listed', () => {
  it('cron, roster and schema manifest agree', () => {
    expect(SQL).toContain("cron.schedule('lightning-experience-rollup-5m', '3-58/5 * * * *',");
    expect(SQL).toMatch(/^-- periodic-work: \S/m);
    expect(read('docs/attestation/cron-roster.tsv')).toContain(
      'lightning-experience-rollup-5m\t3-58/5 * * * *'
    );
    const manifest = JSON.parse(
      read('scripts/ci/schema-manifest.d/a-lightning-evening-is-measured-by-its-people.json')
    );
    expect(manifest.functions).toEqual(
      expect.arrayContaining([
        'fn_cash_lightning_experience_rollup',
        'fn_cash_lightning_person_alert_close',
        'fn_lightning_prime_time_evening_report',
        'fn_lightning_ops_notice',
      ])
    );
    expect(manifest.tables).toEqual(
      expect.arrayContaining([
        'cash_lightning_person_hand',
        'cash_lightning_person_session',
        'cash_lightning_game_minute',
        'cash_lightning_experience_state',
      ])
    );
  });
});
