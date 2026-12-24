/**
 * AN OPS READ LOOKS A PLAYER AND A HAND UP BY KEY (2026-12-23).
 *
 * The read-only session of horse-exploit-report.mjs turns nested loops off. A
 * join that relies on one then walks the whole other table:
 * horse-opponent-memory-continuity.mjs walked hand_history's primary key and
 * timed out on every window (#14156). Seven files more joined the players of
 * each hand to profiles, so every hand of the page read all 9,453 profiles
 * (EXPLAIN, production, Dec 23). A scalar lookup keeps its index whatever the
 * session sets, and answers the same: a profile id is unique.
 *
 * So no script in scripts/ops, whichever session it uses, joins a hand's player
 * list to profiles inside a per-hand expression, and a join to hand_history by
 * id carries that table's own time bound.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const OPS = resolve(__dirname, '../../scripts/ops');
const sources = readdirSync(OPS, { recursive: true })
  .map(String)
  .filter((f) => /\.mjs$/.test(f) && !f.includes('node_modules'))
  .map((f) => ({ f, text: readFileSync(join(OPS, f), 'utf8') }));

/** Per-hand joins of a player list to profiles in the answer's own columns. */
const joinsPlayersToProfiles = (sql: string) =>
  [
    ...sql.matchAll(
      /jsonb_agg\((?:(?!jsonb_agg|;|\bwhere\b)[\s\S]){0,700}?from\s+jsonb_array_elements\(\w+\.players\)\s+(\w+)\s+(?:left\s+)?join\s+(?:public\.)?profiles\b/gi
    ),
  ].map((m) => m[0]);

/** Joins to hand_history by its id whose statement never bounds that alias in time. */
const unboundedHandJoins = (sql: string) =>
  [...sql.matchAll(/join\s+public\.hand_history\s+(\w+)\s+on\s+\1\.id\s*=[\s\S]{0,400}/gi)]
    .filter((m) => !new RegExp(`\\b${m[1]}\\.created_at\\s*>=`).test(m[0]))
    .map((m) => m[0].slice(0, 80));

describe('an ops read looks a player and a hand up by key', () => {
  it('sees the forms that walked a whole table', () => {
    const old = `(select jsonb_agg(jsonb_build_object('h', coalesce(pr.is_horse, false))) from jsonb_array_elements(h.players) p
      left join public.profiles pr on pr.id::text = p->>'userId')`;
    expect(joinsPlayersToProfiles(old)).toHaveLength(1);
    const walked = `FROM public.ca_horse_decision_records d JOIN public.hand_history h ON h.id = d.hand_id WHERE d.played_at >= '2026-12-23'`;
    expect(unboundedHandJoins(walked)).toHaveLength(1);
    expect(unboundedHandJoins(`${walked} AND h.created_at >= '2026-12-23'`)).toEqual([]);
  });

  it('finds the scripts', () => {
    expect(sources.map((s) => s.f)).toContain('horse-option-guard-v2-lib.mjs');
    expect(sources.length).toBeGreaterThan(80);
  });

  it.each([
    ['a player list joined to profiles', joinsPlayersToProfiles],
    ['a hand joined by id with no time bound', unboundedHandJoins],
  ])('no script has %s', (_, find) => {
    const found = sources.flatMap(({ f, text }) => find(text).map((at) => `${f}: ${at}`));
    expect(found).toEqual([]);
  });
});
