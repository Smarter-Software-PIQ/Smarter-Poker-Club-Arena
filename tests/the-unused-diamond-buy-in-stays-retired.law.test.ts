/**
 * LAW: NOTHING TURNS DIAMONDS INTO CHIPS AT A RATE THE CALLER CHOOSES (2027-01-01).
 *
 * fn_atomic_buyin did, in any club, and never told the purchase records. It had no caller and no
 * payment, and is dropped. It may not come back, and nothing may call it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const DROP = '20270101090559_the_unused_diamond_buy_in_is_retired.sql';
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'node_modules' || name === 'dist') return [];
    return statSync(path).isDirectory() ? files(path) : /\.(tsx?|mjs|js)$/.test(name) ? [path] : [];
  });

it('the function is dropped, and no later migration creates it', () => {
  const corpus = migrationCorpus();
  expect(corpus.find((m) => m.name === DROP)?.sql).toMatch(
    /^DROP FUNCTION public\.fn_atomic_buyin\(uuid,uuid,integer,integer\);$/m
  );
  expect(
    corpus
      .filter(
        (m) =>
          m.name > DROP && /CREATE\s[^;]*FUNCTION\s+(?:public\.)?fn_atomic_buyin\b/i.test(m.sql)
      )
      .map((m) => m.name)
  ).toEqual([]);
});

it('no page and no engine file calls it', () => {
  expect(
    ['src', 'server/src', 'supabase/functions']
      .flatMap(files)
      .filter((path) => /rpc\(\s*['"]fn_atomic_buyin/.test(readFileSync(path, 'utf8')))
  ).toEqual([]);
});
