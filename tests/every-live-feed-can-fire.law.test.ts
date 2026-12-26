/**
 * LAW: EVERY LIVE FEED CAN FIRE.
 *
 * A `postgres_changes` channel on a table outside the `supabase_realtime`
 * publication joins, reports SUBSCRIBED and delivers nothing, for ever. On
 * 2026-12-25 four did, by two routes:
 *
 *  - useEntryFreeze.ts named a table that was never published and one that does
 *    not exist. Nothing compared a new subscription with the publication before
 *    it merged: check-realtime-publication.mjs asks production, on a schedule,
 *    inside an audit that was already red for other reasons.
 *  - 20261223151500 dropped `unions` and `audit_trail` because no browser held a
 *    subscription at that instant, while three pages still opened one.
 *
 * So the client is compared with the recorded membership here, on the pull
 * request, in both directions: a new subscription needs a published table, and
 * a dropped table needs no subscriber left in the source.
 *
 * A filter on a column its table does not have is worse: the database refuses
 * the join, so every other listener on that channel is dead too. The parked
 * flash pool page filtered on a club_id that flash_pools never had, on every
 * visit, until the same day.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const RECORD = JSON.parse(read('scripts/ci/realtime-published-tables.json')) as {
  asOfMigration: string;
  tables: string[];
};

/** Tables kept out by measurement; their pages have another delivery path. */
const measuredOut = (() => {
  const source = read('scripts/ci/check-realtime-publication.mjs');
  const names = new Set<string>();
  for (const m of source.matchAll(/\['([a-z_]+)',\s*'NOT PUBLISHED BY MEASUREMENT/g))
    names.add(m[1]);
  return names;
})();

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sources(path);
    return /\.(ts|tsx|js|jsx)$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name)
      ? [path]
      : [];
  });
}

const COLUMNS = (
  JSON.parse(read('scripts/ci/supabase-columns-manifest.json')) as {
    columns: Record<string, string[]>;
  }
).columns;

type Subscription = { table: string; at: string; filters: string[] };

/** Every table a Postgres Changes listener names, with where it is named. */
function subscriptions(name: string, text: string): Subscription[] {
  if (!/postgres_changes|useMasterBusChannel/.test(text)) return [];
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const found: Subscription[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const hook = node.expression.getText(file) === 'useMasterBusChannel';
      const row = node.arguments.some(
        (arg) => ts.isStringLiteralLike(arg) && arg.text === 'postgres_changes'
      );
      if (hook || row)
        for (const arg of node.arguments)
          if (ts.isObjectLiteralExpression(arg))
            for (const property of arg.properties)
              if (
                ts.isPropertyAssignment(property) &&
                property.name.getText(file) === 'table' &&
                ts.isStringLiteralLike(property.initializer)
              ) {
                const { line } = file.getLineAndCharacterOfPosition(property.getStart(file));
                // Written as a value, a template, a conditional or a spread.
                const filters = [
                  ...arg.getText(file).matchAll(/[`'"]([a-z_]+)=(?:eq|neq|gt|gte|lt|lte|in)\./g),
                ].map((m) => m[1]);
                found.push({
                  table: property.initializer.text,
                  at: `${name}:${line + 1}`,
                  filters,
                });
              }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe('every live feed can fire', () => {
  const all = sources('src').flatMap((path) => subscriptions(path, read(path)));

  it('finds the subscriptions it is meant to judge', () => {
    expect(all.length).toBeGreaterThan(40);
    expect(measuredOut.size).toBeGreaterThanOrEqual(11);
    expect(
      subscriptions('x.ts', "ch.on('postgres_changes', { event: '*', table: 'nope' }, f)")
    ).toEqual([{ table: 'nope', at: 'x.ts:1', filters: [] }]);
    // The shape the flash pool page used.
    expect(
      subscriptions(
        'x.ts',
        "ch.on('postgres_changes', { table: 'flash_pools', ...(c ? { filter: `club_id=eq.${c}` } : {}) }, f)"
      )[0].filters
    ).toEqual(['club_id']);
    expect(all.filter(({ filters }) => filters.length).length).toBeGreaterThan(25);
  });

  it('every table a page listens to is published, or was measured out and says so', () => {
    const published = new Set(RECORD.tables);
    const dead = all.filter(({ table }) => !published.has(table) && !measuredOut.has(table));
    expect(
      dead.map(({ table, at }) => `${at} listens to ${table}, which is not published`),
      'Use a broadcast signal, a visible-tab read, or publish the table in the same change.'
    ).toEqual([]);
  });

  it('every filter names a column its table has', () => {
    const refused = all.flatMap(({ table, at, filters }) =>
      filters
        .filter((column) => COLUMNS[table] && !COLUMNS[table].includes(column))
        .map((column) => `${at} filters ${table} on ${column}, which it does not have`)
    );
    expect(refused, 'The database refuses the whole channel, not just the filter.').toEqual([]);
  });

  it('a migration that changes the publication changes the record with it', () => {
    const wrong: string[] = [];
    for (const name of readdirSync(join(ROOT, 'supabase/migrations'))) {
      if (!/^\d{14}_.*\.sql$/.test(name) || name.slice(0, 14) <= RECORD.asOfMigration) continue;
      const sql = read(`supabase/migrations/${name}`).replace(/--[^\n]*/g, '');
      if (/ALTER\s+PUBLICATION\s+supabase_realtime\b/i.test(sql))
        wrong.push(
          `${name} changes supabase_realtime: update tables and asOfMigration in ` +
            'scripts/ci/realtime-published-tables.json in the same change'
        );
    }
    expect(wrong).toEqual([]);
  });

  it('an emergency money freeze reaches open screens by the signal its table sends', () => {
    const hook = read('src/hooks/useEntryFreeze.ts');
    const migration = readdirSync(join(ROOT, 'supabase/migrations')).find((name) =>
      name.startsWith('20261225175257_')
    );
    const sql = read(`supabase/migrations/${migration}`);
    expect(hook).toContain("EMERGENCY_FREEZE_TOPIC = 'platform-freeze'");
    expect(hook).toContain("EMERGENCY_FREEZE_EVENT = 'emergency_money_freeze'");
    expect(sql).toContain("'emergency_money_freeze', 'platform-freeze', true");
    // The signal carries nothing: no reason, no operator.
    expect(sql).toContain("realtime.send('{}'::jsonb");
    // And no client may send on it.
    expect(sql).not.toMatch(/FOR\s+INSERT/i);
  });
});
