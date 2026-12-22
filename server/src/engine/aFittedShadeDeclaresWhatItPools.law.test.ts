/**
 * LAW: A FITTED SHADE DECLARES THE HAND CLASSES IT POOLS AND THE TEST THAT POOLING IS RIGHT
 * (PLO / NLH strategy lane lead-24 worker raisefold24, 2026-12-22; docs/horse-root-causes.d/one-shade-priced-two-hand-classes.md).
 *
 * V66 took 0.10 of equity off every flop or turn call of a raise, fitted on all one-pair hands together. Calls with
 * 60th-85th percentile hands gain +2.7 +/- 4.7 bb, with 85th-96th +33.5 +/- 11.9: two classes, one number, and nothing
 * said so for seven weeks while the strong class was folded.
 *  A  every *SHADE* constant of the brain is in docs/horse-fitted-shades.json; one without a pooling test is in the
 *     frozen list, which may only shrink;
 *  B  every declared pooling test holds up: the statistic is recomputed from its groups, "pooled" needs p >= 0.05,
 *     "kept apart" needs p < 0.05, and a pooling the test refutes names the option that replaces it;
 *  C  a new measured table of an option declares `pools` in the table (tables declared before the law are frozen);
 *  D  the check itself refuses each of those defects.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ENGINE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(ENGINE, '../../..');
const UNTESTED = [
  'V61_RIVER_SHADE_CAP',
  'V61_RIVER_SHADE_SHAPE',
  'V63_RIVER_SHADE_CAP',
  'V63_RIVER_SHADE_SHAPE',
  'V65_TURN_SHADE_CAP',
  'V65_TURN_SHADE_SLOPE',
  'V67_RIVER_RAISE_SHADE',
  'V67_RIVER_RAISE_SHADE_CAP',
  'V68_AIR_SHADE_SCALE',
];
const LEGACY_TABLES = 3;

interface Group {
  name: string;
  n: number;
  mean?: number;
  se?: number;
}
interface Pool {
  what: string;
  unit: string;
  groups: Group[];
  p?: number;
  pooled: boolean;
  refuted?: boolean;
  replacedBy?: string;
}
/** Upper tail of a chi-square: the p of "the groups share one mean". */
function sameMean(groups: readonly Group[]): number {
  const w = groups.map((g) => 1 / g.se! ** 2);
  const total = w.reduce((a, b) => a + b, 0);
  const mu = groups.reduce((a, g, i) => a + w[i]! * g.mean!, 0) / total;
  const x = groups.reduce((a, g, i) => a + w[i]! * (g.mean! - mu) ** 2, 0) / 2;
  const a = (groups.length - 1) / 2;
  if (!(x > 0)) return 1;
  // regularised lower incomplete gamma by its series; gamma(a + 1) from gamma(1/2) or gamma(1)
  let g = Number.isInteger(a) ? 1 : Math.sqrt(Math.PI);
  for (let k = Number.isInteger(a) ? 1 : 0.5; k <= a; k++) g *= k;
  let term = Math.exp(-x) * (x ** a / g);
  let sum = term;
  for (let i = 1; i < 2000 && term > 1e-14 * sum; i++) {
    term *= x / (a + i);
    sum += term;
  }
  return Math.max(0, 1 - sum);
}
function poolProblems(at: string, pools: unknown, options: ReadonlySet<string>): string[] {
  if (!Array.isArray(pools) || pools.length === 0) return [`${at}: no pools declared`];
  return (pools as Pool[]).flatMap((x) => {
    const id = `${at} / ${x.what}`;
    if (!x.what || !x.unit || !Array.isArray(x.groups) || x.groups.length < 2)
      return [`${id}: names what it pools, the unit and at least two groups`];
    const measured = x.groups.every((g) => Number.isFinite(g.mean) && Number(g.se) > 0);
    const p = measured ? sameMean(x.groups) : x.p;
    if (typeof p !== 'number') return [`${id}: no test`];
    const out: string[] = [];
    if (measured && x.p !== undefined && Math.abs(x.p - p) > 0.005)
      out.push(`${id}: p ${x.p} is not what its groups give (${p.toFixed(4)})`);
    if (x.pooled && p < 0.05 && !(x.refuted && options.has(x.replacedBy ?? '')))
      out.push(
        `${id}: pooled although the classes differ (p ${p.toFixed(4)}), nothing replaces it`
      );
    if (!x.pooled && p >= 0.05) out.push(`${id}: kept apart without evidence (p ${p.toFixed(4)})`);
    return out;
  });
}
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : /\.ts$/.test(e.name) && !/\.test(-support)?\.ts$/.test(e.name)
        ? [join(dir, e.name)]
        : []
  );
const registry = JSON.parse(readFileSync(join(ROOT, 'docs/horse-fitted-shades.json'), 'utf8')) as {
  untestedFrozen: string[];
  legacyTables: string[];
  shades: Record<string, { pools?: Pool[]; untested?: string }>;
};
const options = new Set(
  readdirSync(join(ENGINE, 'horseOptions/declared')).map((f) => f.replace(/\.json$/, ''))
);

describe('LAW: a fitted shade declares what it pools', () => {
  it('A: every shade constant is declared; the untested list only shrinks', () => {
    const found = new Set<string>();
    for (const f of sources(ENGINE))
      for (const m of readFileSync(f, 'utf8').matchAll(
        /^(?:export )?const ([A-Z0-9_]*SHADE[A-Z0-9_]*)\b/gm
      ))
        found.add(m[1]!);
    expect(found.has('V66_RAISE_SHADE')).toBe(true);
    expect(Object.keys(registry.shades).sort()).toEqual([...found].sort());
    const untested = Object.keys(registry.shades).filter((k) => !registry.shades[k]!.pools);
    expect(untested.sort()).toEqual([...registry.untestedFrozen].sort());
    for (const k of untested) expect(UNTESTED, `${k} needs a pooling test`).toContain(k);
  });

  it('B: every declared pooling test holds up', () => {
    const problems = Object.entries(registry.shades).flatMap(([k, v]) =>
      v.pools ? poolProblems(k, v.pools, options) : []
    );
    expect(problems).toEqual([]);
  });

  it('C: a new measured table of an option declares its pools', () => {
    expect(registry.legacyTables.length).toBeLessThanOrEqual(LEGACY_TABLES);
    const dir = join(ENGINE, 'horseOptions/declared');
    let checked = 0;
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      const d = JSON.parse(readFileSync(join(dir, f), 'utf8')) as {
        measuredTables?: Record<string, { pools?: unknown; notMeasured?: string }>;
      };
      for (const [path, rec] of Object.entries(d.measuredTables ?? {})) {
        if (registry.legacyTables.includes(path) || rec.notMeasured) continue;
        const file = join(ROOT, 'server', path);
        expect(existsSync(file), path).toBe(true);
        const pools = path.endsWith('.json')
          ? (JSON.parse(readFileSync(file, 'utf8')) as { pools?: unknown }).pools
          : rec.pools;
        expect(poolProblems(path, pools, options)).toEqual([]);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('D: the check refuses a refuted pooling, a false p, a split without evidence and a missing test', () => {
    const v66 = registry.shades.V66_RAISE_SHADE!.pools![0]!;
    expect(sameMean(v66.groups)).toBeLessThan(0.05);
    expect(poolProblems('x', [{ ...v66, replacedBy: undefined }], options)).toHaveLength(1);
    expect(poolProblems('x', [{ ...v66, p: 0.5 }], options)).toHaveLength(1);
    const alike = v66.groups.map((g) => ({ ...g, mean: 5 }));
    expect(poolProblems('x', [{ ...v66, groups: alike, pooled: false }], options)).toHaveLength(1);
    expect(
      poolProblems(
        'x',
        [
          {
            ...v66,
            groups: [
              { name: 'a', n: 9 },
              { name: 'b', n: 9 },
            ],
          },
        ],
        options
      )
    ).toHaveLength(1);
    expect(poolProblems('x', undefined, options)).toHaveLength(1);
  });
});
