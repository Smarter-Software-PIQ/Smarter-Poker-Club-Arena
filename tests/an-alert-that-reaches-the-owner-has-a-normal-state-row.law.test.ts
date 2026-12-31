import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * An alert that can reach the owner is limited per game, tried in silence
 * first, and proven silent in every normal state.
 *
 * On 2026-12-31 the owner was paged "Tournament Is Frozen" twice for games that
 * had finished, by an alert mapped to him that same night. Nothing had tried
 * it on a finished game, and after one more page the route would have held
 * every frozen tournament for six hours. Migration 20261231203636 put the limit
 * on each game, added the silent trial and made the route quiet for a game at
 * rest. tests/fixtures/owner-alert-matrix.json holds one row per alert name.
 *
 * tests/unit/anOwnerAlertIsLimitedPerGame.pg.test.ts reads the names from the
 * newest fn_ca_owner_page_kind itself, so a new name with no row fails there;
 * this law keeps every cell of the matrix pointing at a test that exists.
 *
 * Registry: docs/laws.d/tests-an-alert-that-reaches-the-owner-has-a-normal-state-row.md
 */
const root = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const dir = resolve(root, 'supabase/migrations');
const VERSION = '20261231203636';
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const sql = read(`supabase/migrations/${files.find((f) => f.startsWith(VERSION))}`);
const later = files
  .filter((f) => f.slice(0, 14) > VERSION)
  .map((f) => [f, read(`supabase/migrations/${f}`)] as const);
type Cell = {
  by: 'route' | 'rule' | 'test' | 'platform' | 'gap';
  file?: string;
  says?: string;
  why?: string;
};
const matrix = JSON.parse(read('tests/fixtures/owner-alert-matrix.json')) as {
  states: string[];
  alerts: Record<string, Record<string, Cell>>;
};
const rules = read('tests/monitoring/owner-alert-normal-states.test.yml');
const STATES = ['finished', 'cancelled', 'private_waiting', 'scheduled_break', 'just_restarted'];
/** Names nobody has proven in every state yet. This list may only get shorter. */
const GAPS = [
  'ca-stall-watch/TournamentStopNotSettled',
  'owner-operational-notifications/financial_incident:%',
];
/** The names mapped on 2026-12-31; every other one goes through a trial. */
const GRANDFATHERED = 39;

describe('an alert that reaches the owner has a normal state row', () => {
  it('every cell of every row names a proof that exists', () => {
    expect(matrix.states).toEqual(STATES);
    for (const [key, row] of Object.entries(matrix.alerts)) {
      for (const state of [...STATES, 'real_fault']) {
        const cell = row[state];
        const at = `${key} / ${state}`;
        expect(cell, at).toBeDefined();
        if (cell.by === 'rule') {
          expect(rules, at).toContain(`  - name: '${cell.says}'\n`);
          expect(rules, at).toContain(key.slice(key.indexOf('/') + 1));
        } else if (cell.by === 'test') expect(read(cell.file!), at).toContain(cell.says!);
        else if (cell.by === 'route') expect(STATES.slice(0, 4), at).toContain(state);
        else expect(cell.why?.length ?? 0, at).toBeGreaterThan(20);
        if (cell.by === 'platform') expect(state, at).not.toBe('real_fault');
      }
    }
  });

  it('the names with an unproven state are these, and no others', () => {
    const gaps = Object.entries(matrix.alerts)
      .filter(([, row]) => Object.values(row).some((cell) => cell.by === 'gap'))
      .map(([key]) => key);
    expect(gaps).toEqual(GAPS);
  });

  it('the rule cases run in CI, and the rules they load are the live ones', () => {
    expect(read('scripts/ci/test-fleet-throughput.sh')).toContain(
      '\n  owner-alert-normal-states.test.yml\n'
    );
    for (const file of [
      'alert-rules',
      'engine-freeze-rules',
      'slo-alerts',
      'spin-rules',
      'tournament-rules',
    ])
      expect(rules).toContain(`../../infra/monitoring/${file}.yml`);
  });

  it('the mapping is replaced whole, so its names can be read, and a new name states its trial', () => {
    expect(Object.keys(matrix.alerts).length).toBeGreaterThanOrEqual(GRANDFATHERED);
    for (const [name, text] of later) {
      expect(
        text,
        `${name} patches fn_ca_owner_page_kind: write CREATE OR REPLACE FUNCTION in full`
      ).not.toMatch(
        /pg_get_functiondef\('public\.fn_ca_owner_page_kind\(text,\s*text,\s*text\)'::regprocedure\);/
      );
      // No later file may hand a name to the owner without its silent day.
      expect(text, `${name} graduates an alert name by hand`).not.toMatch(
        /(?:INSERT INTO|UPDATE) smarter_private\.ca_owner_alert_trials[^;]*(?:grandfathered|graduated_at)[^;]*;(?![\s\S]*probe-unwind)/
      );
    }
  });

  it('the route keeps the limit per game, the trial and the silence for a game at rest', () => {
    const MARKS = [
      'THE_LIMIT_IS_PER_GAME_20261231',
      'A_NEW_ALERT_IS_TRIED_IN_SILENCE_20261231',
      'A_GAME_WITH_NOTHING_TO_FREEZE_IS_NOT_PAGED_20261231',
      'AN_ALERT_ALREADY_CLEAR_IS_NOT_PAGED_20261231',
      'EVERY_PAGE_IS_ON_THE_LEDGER_20261231',
      'A_STOPPED_GAME_IS_LIMITED_ON_ITS_OWN_20261231',
      'A_STORM_IS_ONE_SUMMARY_20261231',
      'A_BROKEN_READER_NEVER_COSTS_A_PAGE_20261231',
      'A_BROKEN_ROUTE_SENDS_A_PLAIN_PAGE_20261231',
      'A_BROKEN_ROUTE_NEVER_WAITS_LONG_20261231',
      'A_SLOW_HAND_NAMES_ONLY_HIS_TABLES_20261231',
    ];
    for (const [name, text] of [['this', sql] as const, ...later])
      if (/CREATE OR REPLACE FUNCTION public\.fn_ca_a_real_alert_reaches_the_owner\(/.test(text))
        for (const mark of MARKS) expect(text, `${name} drops ${mark}`).toContain(mark);
    // The kind's own limit no longer decides for a frozen tournament or a
    // blocked settlement.
    const from = sql.indexOf("  IF v_kind IN ('dealing', 'stage_held') THEN\n    v_subject_key");
    expect(from).toBeGreaterThan(0);
    const rule = sql.slice(from, sql.indexOf('  IF NOT v_page THEN', from));
    expect(
      rule.match(/smarter_private\.ca_owner_games_may_page\(v_kind, v_keys, v_now[,)]/g)
    ).toHaveLength(3);
    expect(rule).not.toContain('v_dampened');
  });

  it('a stuck trial and a broken limit are heard by the agents every week', () => {
    for (const [name, text] of [['this', sql] as const, ...later])
      if (/CREATE OR REPLACE FUNCTION public\.fn_ca_alert_route_drill\(/.test(text))
        for (const arm of [
          'limit_is_per_tournament',
          'a_storm_is_one_summary',
          'a_finished_game_is_not_paged',
          'new_alert_trials_are_moving',
        ])
          expect(text, `${name} drops the drill arm ${arm}`).toContain(`'arm', '${arm}'`);
  });

  it('a name on trial is heard by the agents within the hour', () => {
    expect(sql).toContain('PERFORM smarter_private.ca_owner_alert_trial_watch();');
    for (const [name, text] of later)
      if (/CREATE OR REPLACE FUNCTION public\.fn_ca_guard_defs_watch\(/.test(text))
        expect(text, `${name} drops the hourly watch of the trials`).toContain(
          'PERFORM smarter_private.ca_owner_alert_trial_watch();'
        );
  });

  it('the drill reads the mapped names once, so the install stays inside its limit', () => {
    const at = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_alert_route_drill()');
    const drill = sql.slice(at, sql.indexOf('$function$;', at));
    const probe = sql.slice(sql.indexOf('DO $probe$'), sql.indexOf('END $probe$;'));
    expect(drill.match(/FROM smarter_private\.ca_owner_page_alerts\(\)/g)).toHaveLength(1);
    expect(probe).not.toMatch(/FROM smarter_private\.ca_owner_page_alerts\(\)/);
  });

  it('the clock is read after the page state is locked', () => {
    const route = sql.slice(
      sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()')
    );
    const lock = route.lastIndexOf(
      'WHERE kind = v_kind FOR UPDATE;',
      route.indexOf('v_page := v_state')
    );
    const clock = route.indexOf('  v_now := clock_timestamp();');
    expect(lock).toBeGreaterThan(0);
    expect(clock).toBeGreaterThan(lock);
    expect(clock).toBeLessThan(route.indexOf('v_page := v_state'));
  });

  it('is one transaction, pinned before and after, with nothing the browser can read', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.match(/^-- @replaces-md5: /gm)).toHaveLength(3);
    for (const [, name] of sql.matchAll(/^CREATE OR REPLACE FUNCTION (smarter_private\.\w+)\(/gm))
      expect(sql).toMatch(
        new RegExp(
          `REVOKE ALL ON FUNCTION ${name.replace('.', '\\.')}\\([^;]*FROM PUBLIC, anon, authenticated;`
        )
      );
    expect(sql).not.toMatch(/[\u2013\u2014]/);
    expect(sql).not.toMatch(/cron\.schedule/);
  });
});
