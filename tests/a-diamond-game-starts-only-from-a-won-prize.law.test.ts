/**
 * LAW - no function a signed-in caller can execute starts a Diamond Spins game
 * outside a won wheel prize.
 *
 * Plinko, Crash, Mines and Donkey Cross are prizes of the wheel. Until
 * 2026-12-23 the admission they share refused an unwon game only while
 * diamond_wheel_release.enabled was true, and the inner starts were granted to
 * browsers. The active Plinko board returns more than the bet by design (the
 * wheel spin already paid for it), so that one setting was all that stood
 * between a direct caller and a board paying over 100%.
 *
 * Migration 20261223140842 makes the refusal unconditional and takes the inner
 * starts away from browser roles; its postimage asks the live catalogue the
 * question this law's title states. The behaviour is proven before and after on
 * production's own bodies by tests/sql/diamond-game-starts-only-from-a-won-prize.sql.
 *
 * WHAT FAILS HERE, for any later migration:
 *  - a grant of an inner start, or of the admission, to a browser role;
 *  - the release switch deciding again whether an unwon game is refused;
 *  - a new function that opens a round, or calls one that does, being granted
 *    to a browser role. If it is a door that takes a won prize, add it to
 *    PRIZE_DOORS with the check that proves it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { latestNamed, migrationFiles, readMigration } from './helpers/migrations';
import { runtimeFilesMatching } from './helpers/runtimeSourceSearch';
import { join } from 'node:path';
import { ROOT, statements } from './helpers/diamondSpinsVersionRegister';

const MIGRATION = latestNamed('_a_diamond_game_starts_only_from_a_won_wheel_prize.sql');
const SQL = statements(MIGRATION.sql);

/** They open a round. Nobody but the prize door reaches them. */
const INNER_STARTS = [
  'fn_plinko_drop',
  'fn_plinko_bonus_run',
  'fn_crash_start',
  'fn_choice_start',
  'fn_diamond_sealed_play',
];
const ROUND_TABLES = [
  'plinko_drops',
  'crash_rounds',
  'diamond_choice_rounds',
  'diamond_bonus_entries',
];
/** Browser doors that may reach a start, and why each one is safe. */
const PRIZE_DOORS: Record<string, string> = {
  fn_wheel_bonus_start: "takes a wheel_bonus_awards row that is the caller's own and pending",
  fn_wheel_plinko_begin: 'plays an award through fn_wheel_bonus_start',
  fn_wheel_plinko_release: 'releases the drops of an award already begun',
  fn_diamond_bonus_start: 'replays a stored entry; a new one is refused by the admission',
};

const BROWSER = '(?:PUBLIC|anon|authenticated)';
const grantsToBrowser = (sql: string, fn: string): boolean =>
  new RegExp(
    `GRANT\\s+(?:ALL(?:\\s+PRIVILEGES)?|EXECUTE)\\s+ON\\s+FUNCTION\\s+[^;]*\\b${fn}\\s*\\([^;]*\\bTO\\b[^;]*\\b${BROWSER}\\b`,
    'i'
  ).test(sql);
const opensARound = new RegExp(
  `INSERT\\s+INTO\\s+(?:public\\.)?(?:${ROUND_TABLES.join('|')})\\b|\\b(?:${INNER_STARTS.join('|')})\\s*\\(`,
  'i'
);

/** Functions a migration declares, each with its body. */
function declared(sql: string): Array<{ fn: string; body: string }> {
  const out: Array<{ fn: string; body: string }> = [];
  const header = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?([a-z_][a-z0-9_]*)\s*\(/gi;
  for (const match of sql.matchAll(header)) {
    const rest = sql.slice(match.index);
    const tag = /\$[A-Za-z_]*\$/.exec(rest);
    if (!tag) continue;
    const from = tag.index + tag[0].length;
    const to = rest.indexOf(tag[0], from);
    out.push({ fn: match[1], body: rest.slice(from, to < 0 ? undefined : to) });
  }
  return out;
}

let later: Array<{ name: string; sql: string }> = [];
beforeAll(() => {
  later = migrationFiles()
    .filter((name) => name > MIGRATION.name)
    .map((name) => ({ name, sql: statements(readMigration(name)) }));
}, 180_000);

describe('the migration closes the doors', () => {
  it('takes the release switch out of the refusal, and nothing else', () => {
    expect(SQL).toContain(
      "v_old constant text := 'IF public.fn_wheel_v2_enabled() AND award.id IS NULL THEN';"
    );
    expect(SQL).toContain("v_new constant text := 'IF award.id IS NULL THEN';");
    expect(SQL).toContain('EXECUTE replace(v_def, v_old, v_new);');
    expect(SQL).toContain("'f559bb5dcd16513a42ce0354ed1abf80'");
    expect(SQL).toContain("'c1bbeaf57d624a18dab337e5ca3bc64e'");
  });

  it('revokes the three inner starts browsers held', () => {
    for (const fn of ['fn_plinko_drop', 'fn_crash_start', 'fn_choice_start'])
      expect(SQL).toMatch(
        new RegExp(
          `REVOKE ALL ON FUNCTION public\\.${fn}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`
        )
      );
  });

  it('asks the live catalogue whether any browser door still opens a round', () => {
    const post = SQL.slice(SQL.indexOf('DO $postimage$'));
    for (const table of ROUND_TABLES) expect(post).toContain(table);
    for (const fn of INNER_STARTS) expect(post).toContain(fn);
    for (const door of Object.keys(PRIZE_DOORS)) expect(post).toContain(`'${door}'`);
    expect(post).toContain("has_function_privilege('authenticated', p.oid, 'EXECUTE')");
    expect(post).toContain("has_function_privilege('anon', p.oid, 'EXECUTE')");
  });

  it('drops the two functions nothing calls', () => {
    expect(SQL.match(/^DROP\s.*$/gm)).toEqual([
      'DROP FUNCTION public.fn_wheel_card_values(integer, integer, smallint);',
      'DROP FUNCTION public.fn_wheel_activate_segments(integer);',
    ]);
  });
});

describe('no later migration opens a door again', () => {
  it('grants no inner start, and no admission, to a browser role', () => {
    for (const { name, sql } of later)
      for (const fn of [...INNER_STARTS, 'fn_diamond_game_admit'])
        expect(grantsToBrowser(sql, fn), `${name} grants ${fn} to a browser role`).toBe(false);
  });

  it('never lets the release switch decide the refusal of an unwon game', () => {
    for (const { name, sql } of later)
      expect(
        /fn_wheel_v2_enabled\(\)\s+AND\s+award\.id\s+IS\s+NULL/i.test(sql),
        `${name} ties the refusal of an unwon game to the release switch again`
      ).toBe(false);
  });

  it('grants no new function that opens a round to a browser role', () => {
    for (const { name, sql } of later)
      for (const { fn, body } of declared(sql))
        if (opensARound.test(body) && !(fn in PRIZE_DOORS))
          expect(
            grantsToBrowser(sql, fn),
            `${name}: ${fn} opens a game round and is granted to a browser role; only a door that takes a won prize may be`
          ).toBe(false);
  });

  it('sees what it is meant to refuse', () => {
    const bad = `CREATE FUNCTION public.fn_new_game(p uuid) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.crash_rounds(id) VALUES (p); RETURN NULL; END $$;
      GRANT EXECUTE ON FUNCTION public.fn_new_game(uuid) TO authenticated, service_role;
      GRANT EXECUTE ON FUNCTION public.fn_crash_start(uuid,uuid,text,bigint,integer) TO service_role;`;
    expect(declared(bad)[0].fn).toBe('fn_new_game');
    expect(opensARound.test(declared(bad)[0].body)).toBe(true);
    expect(grantsToBrowser(bad, 'fn_new_game')).toBe(true);
    expect(grantsToBrowser(bad, 'fn_crash_start')).toBe(false);
  });
});

describe('the app asks only the prize door', () => {
  it('calls no inner start from client or engine source', () => {
    const call = new RegExp(`['"\`](?:${INNER_STARTS.join('|')})['"\`]`);
    const hits = runtimeFilesMatching([join(ROOT, 'src'), join(ROOT, 'server', 'src')], call);
    expect(hits.map((path) => path.slice(ROOT.length + 1))).toEqual([]);
  }, 120_000);
});
