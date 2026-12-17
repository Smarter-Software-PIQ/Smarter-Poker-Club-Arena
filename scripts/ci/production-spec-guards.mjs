#!/usr/bin/env node
/**
 * PRODUCTION-ONLY SPECS AND THEIR PRE-MERGE GUARDS (2026-12-17).
 *
 * Some browser specs run only in post-deploy-e2e.yml, against production,
 * after a change has merged and published. On 2026-12-17 two of them failed
 * on changes that were green before merge: #13267 changed the header portrait
 * address and its unit test but not production-customization-realtime.spec.ts,
 * and #13456 broke the Lightning deal that gameplay-customization-runtime.spec.ts
 * asserts. Nothing before merge connected the touched source to the spec.
 *
 * tests/e2e/production-spec-guards.json declares, for each production-only
 * spec, the contracts it asserts, the source files each contract reads, and
 * the pre-merge guards (a unit pin or a pre-merge browser twin) that assert the
 * same contract. This script answers, for a change set:
 *
 *   - which declared contracts the change touches, and their guards;
 *   - which support modules of a production-only spec it touches (derived
 *     from the spec's own relative imports), and the pre-merge tests that read
 *     them;
 *
 * and with --run, runs the unit guards of the touched contracts (vitest).
 * Browser twins are not run here; it proves each one is a ci.yml step, so the
 * pull request runs it.
 *
 * Exit codes (CLAUDE.md 10.86): 0 nothing touched or every touched contract
 * is guarded (and its guards passed with --run); 1 a touched contract has no
 * pre-merge guard, a guard file is missing or a guard failed; 3 the change set
 * could not be read.
 *
 *   node scripts/ci/production-spec-guards.mjs --base origin/main [--run]
 *   node scripts/ci/production-spec-guards.mjs --files src/a.tsx src/b.ts [--run]
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MANIFEST = 'tests/e2e/production-spec-guards.json';
const ROOT_DEFAULT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SPEC_PATH = /tests\/(?:e2e|live-turn)\/[A-Za-z0-9_./-]+\.(?:spec|pw)\.ts/g;
const UNIT = /^tests\/(?!e2e\/|live-turn\/).+\.test\.tsx?$/;

const read = (root, path) => readFileSync(join(root, path), 'utf8');
const uncommented = (yaml) =>
  yaml
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');

/** Specs post-deploy-e2e.yml runs that no pull-request CI job (ci.yml) runs. */
export function productionOnlySpecs(root = ROOT_DEFAULT) {
  const postDeploy = new Set(uncommented(read(root, '.github/workflows/post-deploy-e2e.yml')).match(SPEC_PATH) ?? []);
  const ci = uncommented(read(root, '.github/workflows/ci.yml'));
  return [...postDeploy].filter((spec) => !ci.includes(spec)).sort();
}

export function loadManifest(root = ROOT_DEFAULT) {
  const manifest = JSON.parse(read(root, MANIFEST));
  if (manifest?.version !== 1 || !manifest.specs || !Array.isArray(manifest.unmapped))
    throw new Error(`${MANIFEST} is not a version 1 manifest`);
  return manifest;
}

/**
 * How a guard runs before merge: 'vitest' for a unit test the vitest include
 * picks up (the required unit shards run every one on every pull request),
 * 'ci' for a browser twin a ci.yml step names, or null.
 */
export function preMergeRunner(guard, root = ROOT_DEFAULT) {
  if (UNIT.test(guard)) return 'vitest';
  return uncommented(read(root, '.github/workflows/ci.yml')).includes(guard) ? 'ci' : null;
}

/** The spec's relative imports under tests/, followed transitively. */
export function specSupportModules(spec, root = ROOT_DEFAULT) {
  const seen = new Set();
  const queue = [spec];
  while (queue.length) {
    const file = queue.shift();
    let text;
    try {
      text = read(root, file);
    } catch {
      continue;
    }
    for (const m of text.matchAll(/^\s*(?:import|export)[^'"]*?from\s+['"](\.{1,2}\/[^'"]+)['"]/gm)) {
      const base = posix.normalize(posix.join(posix.dirname(file), m[1]));
      const hit = ['', '.ts', '.tsx', '.mjs', '.js', '/index.ts']
        .map((ext) => base + ext)
        .find((p) => p.startsWith('tests/') && existsSync(join(root, p)));
      if (hit && !seen.has(hit)) {
        seen.add(hit);
        queue.push(hit);
      }
    }
  }
  return [...seen].sort();
}

/** Pre-merge unit tests that name a support module by path. */
function unitReaders(module, root) {
  const needle = module.replace(/^tests\//, '').replace(/\.(?:tsx?|mjs|js)$/, '');
  let out = '';
  try {
    out = execFileSync('git', ['grep', '-lF', needle, '--', 'tests/*.test.ts', 'tests/*.test.tsx'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (error) {
    if (error.status !== 1) throw error; // 1 = no match
  }
  return out
    .split('\n')
    .filter((p) => p && UNIT.test(p))
    .sort();
}

const matches = (path, source) => (source.endsWith('/') ? path.startsWith(source) : path === source);

/** What a change set touches. Pure apart from reading the tree. */
export function touched(changed, root = ROOT_DEFAULT, manifest = loadManifest(root)) {
  const files = changed.map((f) => normalize(f).split('\\').join('/'));
  const contracts = [];
  for (const [spec, entry] of Object.entries(manifest.specs)) {
    for (const contract of entry.contracts) {
      const hits = files.filter((f) => contract.sources.some((s) => matches(f, s)));
      if (hits.length === 0) continue;
      const guards = contract.guards.map((g) => ({
        path: g,
        exists: existsSync(join(root, g)),
        runner: existsSync(join(root, g)) ? preMergeRunner(g, root) : null,
      }));
      contracts.push({ spec, asserts: contract.asserts, hits, guards });
    }
  }
  const support = [];
  for (const spec of Object.keys(manifest.specs)) {
    for (const module of specSupportModules(spec, root)) {
      if (files.includes(module)) support.push({ spec, module, readers: unitReaders(module, root) });
    }
  }
  return { contracts, support };
}

/** The verdict: problems that make the change unguarded. */
export function problems(result) {
  const out = [];
  for (const c of result.contracts) {
    const usable = c.guards.filter((g) => g.exists && g.runner);
    if (usable.length === 0)
      out.push(`${c.spec}: "${c.asserts}" is touched by ${c.hits.join(', ')} and has no pre-merge guard`);
    for (const g of c.guards) {
      if (!g.exists) out.push(`${c.spec}: guard ${g.path} does not exist`);
      else if (!g.runner) out.push(`${c.spec}: guard ${g.path} runs in no pull-request job`);
    }
  }
  return out;
}

function changedSince(base, root) {
  const out = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return out.split('\n').filter(Boolean);
}

function main(argv) {
  const root = ROOT_DEFAULT;
  const run = argv.includes('--run');
  let changed;
  try {
    const b = argv.indexOf('--base');
    const f = argv.indexOf('--files');
    if (b >= 0) changed = changedSince(argv[b + 1], root);
    else if (f >= 0) changed = argv.slice(f + 1).filter((a) => !a.startsWith('--'));
    else throw new Error('pass --base <ref> or --files <paths...>');
  } catch (error) {
    console.error(`[production-spec-guards] UNKNOWN: could not read the change set: ${error.message}`);
    return 3;
  }
  const result = touched(changed, root);
  if (result.contracts.length === 0 && result.support.length === 0) return 0;

  for (const c of result.contracts) {
    console.log(`[production-spec-guards] ${c.spec} asserts: ${c.asserts}`);
    console.log(`  touched by: ${c.hits.join(', ')}`);
    for (const g of c.guards) console.log(`  guard: ${g.path} (${g.exists ? (g.runner ?? 'runs in no pull-request job') : 'missing'})`);
  }
  for (const s of result.support) {
    console.log(`[production-spec-guards] ${s.module} is read by production-only ${s.spec}`);
    console.log(
      s.readers.length
        ? `  pre-merge readers: ${s.readers.join(', ')}`
        : '  no pre-merge test reads it: a change here is first seen after publication; add a unit pin of what the spec expects'
    );
  }
  const bad = problems(result);
  for (const p of bad) console.error(`[production-spec-guards] UNGUARDED: ${p}`);
  if (bad.length) return 1;

  if (run) {
    const units = [
      ...new Set([
        ...result.contracts.flatMap((c) => c.guards.filter((g) => g.runner === 'vitest').map((g) => g.path)),
        ...result.support.flatMap((s) => s.readers),
      ]),
    ];
    if (units.length) {
      console.log(`[production-spec-guards] running ${units.length} pre-merge guard(s)`);
      const r = spawnSync('npx', ['vitest', 'run', ...units], { cwd: root, stdio: 'inherit' });
      if (r.status !== 0) {
        console.error('[production-spec-guards] BLOCKED: a guard of a production-only spec failed');
        return 1;
      }
    }
    const twins = result.contracts.flatMap((c) => c.guards.filter((g) => g.runner === 'ci').map((g) => g.path));
    for (const t of new Set(twins)) console.log(`[production-spec-guards] browser twin ${t} runs in ci.yml on the pull request`);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}

