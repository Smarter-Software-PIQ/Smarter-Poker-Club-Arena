/**
 * LAW - the dead Diamond Spins versions are dropped, stay dropped, and every
 * version a stored round can carry keeps its replay path.
 *
 * Owner ruling, 2026-12-22: "clean up every single old dead version". The
 * classification of every candidate is
 * docs/audits/2026-12-22-diamond-spins-dead-versions.md.
 *
 * Migration 20261223021748 drops three functions: fn_wheel_v2_model and
 * fn_wheel_v2_segments (wheel contract 2: 0 stored rounds, 0 callers) and
 * claim_lucky_wheel_spin (the retired daily Lucky Wheel door: 0 recorded
 * spins, 0 callers). The same pull request removes the last reader of
 * user_lucky_wheel_spins; that empty table is dropped by a later migration,
 * because a table cannot be dropped while the serving client still reads it
 * (scripts/ci/check-migration-n-minus-1-compat.mjs).
 *
 * WHY EACH PIN EXISTS
 *  - a stored round is replayed under the version it was sealed with, so the
 *    first file replays the oldest and newest round of every version through
 *    its door AFTER the drops and before COMMIT: a round that stops answering
 *    rolls everything back;
 *  - the drops carry no CASCADE and no IF EXISTS, and the preimage refuses a
 *    new caller, a new browser grant, an unread overload or a round sealed
 *    under contract 2, so the estate that is dropped is the estate that was read;
 *  - nothing later recreates or names what was dropped, in SQL or in source;
 *  - no migration drops a door, a helper a door calls or a table a stored
 *    round lives in.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { latestNamed, migrationFiles, readMigration } from './helpers/migrations';
import { runtimeFilesMatching } from './helpers/runtimeSourceSearch';
import {
  ROOT,
  namedTogether,
  names,
  register,
  standsInSource,
  statements,
} from './helpers/diamondSpinsVersionRegister';

const FUNCTIONS = latestNamed('_diamond_spins_dead_versions_are_dropped.sql');
const body = (sql: string) => statements(sql.slice(sql.indexOf('\nBEGIN;\n')));
const F = body(FUNCTIONS.sql);
const REGISTER = register();

const DROPPED_FUNCTIONS = ['fn_wheel_v2_model', 'fn_wheel_v2_segments', 'claim_lucky_wheel_spin'];
/** Dead and no longer read; its DROP TABLE follows once this client is serving (N-1 rule). */
const TABLE_AWAITING_DROP = 'user_lucky_wheel_spins';

// The migration corpus is read once, outside any single assertion's time budget.
beforeAll(() => {
  standsInSource('fn_wheel_spin_result');
}, 180_000);

describe('three dead functions are dropped in one guarded transaction', () => {
  it('is one transaction that fails fast on a lock', () => {
    expect(F.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(F.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(F).toContain("SET LOCAL lock_timeout = '1s';");
  });

  it('drops exactly the three, with no CASCADE and no IF EXISTS', () => {
    expect(F.match(/^DROP\s.*$/gm)).toEqual([
      'DROP FUNCTION public.fn_wheel_v2_segments(integer, integer, boolean);',
      'DROP FUNCTION public.fn_wheel_v2_model();',
      'DROP FUNCTION public.claim_lucky_wheel_spin(uuid);',
    ]);
    expect(F).not.toMatch(/\bCASCADE\b/i);
    expect(F).not.toMatch(/\bDROP\s+\w+\s+IF\s+EXISTS\b/i);
    expect(F).not.toMatch(/\bCREATE\s+(OR\s+REPLACE\s+)?FUNCTION\b/i);
  });

  it('names the three signatures it read and refuses an overload it did not', () => {
    expect(F).toContain('WHERE to_regprocedure(x.sig) IS NULL;');
    expect(F).toContain('an unread overload of a function this file drops exists');
    // A pinned body must declare its post-image, and a dropped function has
    // none (tests/a-patched-function-declares-its-post-image.law.test.ts).
    expect(F).not.toContain('pg_get_functiondef');
  });

  it('refuses when a caller, a browser grant or a dependent round appeared', () => {
    expect(F).toContain(
      "p.prosrc ~ '\\m(fn_wheel_v2_model|fn_wheel_v2_segments|claim_lucky_wheel_spin)\\M'"
    );
    expect(F).toContain('a caller appeared');
    for (const reader of [
      'a view names',
      'a policy names',
      'a trigger runs',
      'a column default names',
      'a scheduled command names',
    ])
      expect(F).toContain(`preimage: ${reader} a dropped function`);
    expect(F).toContain("has_function_privilege(g.role, to_regprocedure(x.sig), 'EXECUTE')");
    expect(F).toContain(
      "WHERE s.segment_version = 2 OR s.receipt_v2 ->> 'contract_version' = '2';"
    );
    expect(F).toContain('its prize table is history, not dead');
    expect(F).toContain('SELECT count(*) INTO v_n FROM public.user_lucky_wheel_spins;');
  });

  it('replays every stored version through its door after the drops and before COMMIT', () => {
    const lastDrop = F.lastIndexOf('DROP FUNCTION');
    const replay = F.indexOf('DO $replay$');
    const commit = F.indexOf('\nCOMMIT;');
    expect(lastDrop).toBeGreaterThan(0);
    expect(replay).toBeGreaterThan(lastDrop);
    expect(commit).toBeGreaterThan(replay);
    const block = F.slice(replay, F.indexOf('END $replay$'));
    for (const game of Object.values(REGISTER.games)) {
      expect(block).toContain(`public.${game.replay_door}(`);
      for (const table of game.replay_tables.filter((t) => t !== 'wheel_segments'))
        expect(block).toContain(`FROM public.${table} `);
    }
    // Per version, the oldest and the newest: a partition for each game.
    expect(block.match(/PARTITION BY/g)!.length).toBeGreaterThanOrEqual(8);
    expect(block).toContain('q.first_n = 1 OR q.last_n = 1');
    expect(block).toContain(
      'a stored round no longer replays through its door after the drops; nothing is applied'
    );
  });

  it('asserts the doors and their helpers are still there', () => {
    const post = F.slice(F.indexOf('DO $post$'));
    for (const game of Object.values(REGISTER.games)) {
      expect(post).toContain(`'public.${game.replay_door}(`);
      for (const helper of game.replay_needs) expect(post).toContain(`'public.${helper}(`);
    }
    expect(post).toContain("to_regclass('public.wheel_segments') IS NULL");
  });
});

describe('what was dropped stays dropped', () => {
  it('is recorded as dropped in the register, by the files that drop it', () => {
    for (const fn of ['fn_wheel_v2_model', 'fn_wheel_v2_segments']) {
      expect(REGISTER.objects[fn].status).toBe('dropped');
      expect(REGISTER.objects[fn].dropped_by).toBe(FUNCTIONS.name);
    }
    expect(REGISTER.dropped_unversioned_functions.claim_lucky_wheel_spin).toBe(FUNCTIONS.name);
    expect(REGISTER.tables_awaiting_drop[TABLE_AWAITING_DROP]).toMatch(/0 rows/);
    expect(REGISTER.games.wheel.stored_versions['2']).toBeUndefined();
  });

  it('is not recreated or named by any later migration', () => {
    for (const fn of DROPPED_FUNCTIONS)
      expect(standsInSource(fn), `${fn} was declared again`).toBe(false);
    for (const name of migrationFiles().filter((f) => f > FUNCTIONS.name)) {
      const sql = statements(readMigration(name));
      for (const fn of DROPPED_FUNCTIONS)
        expect(names(fn).test(sql), `${name} names ${fn}, which was dropped`).toBe(false);
    }
  });

  it('is not named by client or engine source, and neither is the table that waits', () => {
    // The table can only be dropped once no serving client reads it, so the
    // read must never come back.
    const dropped = new RegExp(
      `(?<![A-Za-z0-9_])(?:${[...DROPPED_FUNCTIONS, TABLE_AWAITING_DROP].join('|')})(?![A-Za-z0-9_])`
    );
    const hits = runtimeFilesMatching([join(ROOT, 'src'), join(ROOT, 'server', 'src')], dropped);
    expect(hits.map((path) => path.slice(ROOT.length + 1))).toEqual([]);
  }, 120_000);
});

describe('every version a stored round can carry keeps its replay path', () => {
  it('knows a door for every game that holds stored rounds', () => {
    for (const [game, entry] of Object.entries(REGISTER.games)) {
      expect(
        Object.keys(entry.stored_versions).length,
        `${game} lists no stored version`
      ).toBeGreaterThan(0);
      for (const [version, rounds] of Object.entries(entry.stored_versions))
        expect(rounds, `${game} ${version} is listed as stored with no rounds`).toBeGreaterThan(0);
      expect(
        standsInSource(entry.replay_door),
        `${game}: the door ${entry.replay_door} was dropped`
      ).toBe(true);
    }
  });

  it('keeps every helper a door calls', () => {
    for (const [game, entry] of Object.entries(REGISTER.games)) {
      for (const helper of entry.replay_needs) {
        expect(
          standsInSource(helper),
          `${game}: ${helper} was dropped but ${entry.replay_door} needs it`
        ).toBe(true);
        expect(
          namedTogether(entry.replay_door, helper),
          `${game}: no migration wires ${entry.replay_door} to ${helper}; update the register`
        ).toBe(true);
      }
    }
    // The road coins of contracts 6, 7 and 8 are read through one helper.
    for (const coin of [
      'fn_choice_road_coin_v6',
      'fn_choice_road_coin_v7',
      'fn_choice_road_coin_v8',
    ]) {
      expect(namedTogether('fn_choice_road_coins_vn', coin)).toBe(true);
      expect(standsInSource(coin)).toBe(true);
    }
  });

  it('lets no migration drop a table a stored round lives in', () => {
    const tables = [...new Set(Object.values(REGISTER.games).flatMap((g) => g.replay_tables))];
    for (const name of migrationFiles().filter((f) => f >= FUNCTIONS.name)) {
      const sql = statements(readMigration(name));
      for (const table of tables)
        expect(
          new RegExp(`DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?public\\.${table}\\b`, 'i').test(sql),
          `${name} drops ${table}, which holds stored rounds`
        ).toBe(false);
    }
  });
});
