/**
 * Search counts the listed players in one read (2026-12-30, alert 465970).
 *
 * 20261230021509 made the "players" figure on /search ask
 * public.fn_ca_listed_player(uuid) once per profile: 11,283 calls and 8.1
 * seconds on every search. smarter_private.fn_ca_listed_player_ids() answers the
 * same question in one read. That leaves the rule written twice, so this law
 * holds the two texts equal and keeps the per-profile call out of search.
 * Behaviour is proved by scripts/ci/test-search-counts-listed-players-postgres.py.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const FIX = /_search_counts_listed_players_in_one_read\.sql$/;
const ONE = /create\s+(?:or\s+replace\s+)?function\s+smarter_private\.fn_ca_listed_player\s*\(/i;
const ALL =
  /create\s+(?:or\s+replace\s+)?function\s+smarter_private\.fn_ca_listed_player_ids\s*\(/i;

/** The newest definition's conditions, without spacing or the one-player key. */
function rule(defines: RegExp): string {
  const file = migrationCorpus()
    .filter(({ sql }) => defines.test(sql))
    .pop();
  expect(file, `no migration defines ${defines.source}`).toBeDefined();
  const from = file!.sql.slice(file!.sql.search(defines));
  const quote = /\$\w*\$/.exec(from)!;
  const start = quote.index + quote[0].length;
  const body = from.slice(start, from.indexOf(quote[0], start)).replace(/\s+/g, ' ');
  const conditions = body
    .slice(body.indexOf('WHERE') + 'WHERE'.length)
    .replace(/p\.id=p_id AND /, '');
  return conditions
    .replace(/\)\s*;?\s*$/, ')')
    .replace(/\s+/g, '')
    .replace(/;$/, '');
}

describe('search counts the listed players in one read', () => {
  it('spells the listing rule the same way for one player and for all of them', () => {
    const all = rule(ALL);
    expect(all).toContain("p.statusISDISTINCTFROM'deleted'");
    expect(all).toContain('fn_ca_reserved_certification_identity(p.id)');
    // The one-player form wraps the same conditions in EXISTS ( ... ).
    expect(rule(ONE).replace(/\)$/, '')).toBe(all);
  });

  it('never asks the rule once per profile inside search again', () => {
    const corpus = migrationCorpus();
    const from = corpus.findIndex(({ name }) => FIX.test(name));
    expect(from).toBeGreaterThan(-1);
    const back = corpus
      .slice(from + 1)
      .filter(
        ({ sql }) =>
          sql.includes('fn_community_search') && /fn_ca_listed_player\s*\(\s*p\.id\s*\)/.test(sql)
      );
    expect(back.map(({ name }) => name)).toEqual([]);
  });

  it('runs its database proof on every pull request that can break it', () => {
    const workflow = readFileSync(
      resolve(__dirname, '../.github/workflows/search-counts-listed-players-in-one-read.yml'),
      'utf8'
    );
    expect(workflow).toContain(
      'python3 -B scripts/ci/test-search-counts-listed-players-postgres.py'
    );
    expect(workflow).toContain('supabase/migrations/*listed_player*.sql');
    expect(workflow).toContain('supabase/migrations/*search*.sql');
  });
});
