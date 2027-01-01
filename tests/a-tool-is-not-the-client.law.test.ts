/**
 * 2026-12-26: 64 of 150 merges changed no client file and still rebuilt,
 * retested on sixteen machines and republished an unchanged client, because
 * every file under scripts/ counted as part of it, and every JSON name with the
 * letters "lock" ("unlock", "BlockBet") counted as a lock file.
 *
 * Tools are now named as tools. This law derives what the client build and the
 * publisher really run (package.json, vite, the publish workflows, and what
 * those files import or start) and fails if a named tool is among them. The
 * day a build needs one of these files, this test says so before it merges.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CI_ONLY_TOOLS,
  TOOL_FOLDERS,
  conservativeClientInput,
  isToolNotClient,
  separateComponentPath,
} from '../scripts/ci/client-runtime-inputs.mjs';

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};
const FOLDERS = String.raw`(?:\.github\/scripts|scripts|infra|operations|ops|server\/scripts|\.agent)\/[\w./@-]+`;
const PATHS = new RegExp(FOLDERS, 'g');
const code = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');

/** These two hold path lists as data (what is and is not an input); only their imports run. */
const LISTS = new Set([
  'scripts/ci/client-runtime-inputs.mjs',
  'scripts/ci/classify-ci-changes.mjs',
]);

function whatRuns(): Map<string, string> {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  const queue: [string, string][] = [
    ...(`${scripts.build} ${scripts['build:ci']}`.match(PATHS) ?? []),
    'vite.config.ts',
    'vite.prerender.config.ts',
  ].map((path) => [path, 'the client build']);
  const workflows = readdirSync('.github/workflows').filter((f) =>
    f.startsWith('publish-club-arena')
  );
  expect(workflows.length).toBe(3);
  for (const file of workflows) {
    const text = readFileSync(`.github/workflows/${file}`, 'utf8').replace(/^\s*#.*$/gm, '');
    const started = new RegExp(
      String.raw`\b(?:node|bash|sh|python3|source)\s+(?:-\S+\s+)*["']?(${FOLDERS})`,
      'g'
    );
    for (const match of text.matchAll(started)) queue.push([match[1], file]);
  }
  const seen = new Map<string, string>();
  while (queue.length) {
    const [path, by] = queue.pop()!;
    if (seen.has(path) || !isFile(path)) continue;
    seen.set(path, by);
    if (!/\.(?:mjs|cjs|js|ts)$/.test(path) || /^(?:src|tests)\//.test(path)) continue;
    const text = code(readFileSync(path, 'utf8'));
    for (const [, name] of text.matchAll(
      /(?:from|import|require)\s*\(?\s*['"`](\.{1,2}\/[^'"`]+)['"`]/g
    )) {
      const base = normalize(join(dirname(path), name));
      for (const file of [base, `${base}.ts`, `${base}.mjs`, `${base}.js`])
        if (isFile(file)) queue.push([file, path]);
    }
    if (!LISTS.has(path))
      for (const name of text.match(PATHS) ?? []) queue.push([name.replace(/[./]+$/, ''), path]);
  }
  return seen;
}

describe('a tool is not the client', () => {
  it('no named tool is run or imported by the client build or its publisher', () => {
    const runs = whatRuns();
    // The derivation itself works: the build's own scripts and the publisher's are found.
    for (const path of [
      'scripts/prerender-public-routes.mjs',
      'scripts/lib/sharp-loader.mjs',
      'scripts/ci/client-runtime-retention.mjs',
      'scripts/ci/ui-test-selection.mjs',
      'server/scripts/engine-release-activation-floor.py',
    ])
      expect(runs.has(path), path).toBe(true);
    expect(
      [...runs].filter(([path]) => isToolNotClient(path)).map(([path, by]) => `${path} <- ${by}`)
    ).toEqual([]);
  });

  it('everything the build and publisher do run under scripts/ still publishes', () => {
    const quiet = [...whatRuns().keys()].filter(
      (path) =>
        /^scripts\/(?!ci\/(?:agent|execution|source-contract|vendor))/.test(path) &&
        !conservativeClientInput(path)
    );
    expect(quiet).toEqual([]);
  });

  it('names tools that exist, and leaves an unknown neighbour as a client file', () => {
    expect([...CI_ONLY_TOOLS].filter((path) => !isFile(path))).toEqual([]);
    for (const folder of TOOL_FOLDERS) expect(statSync(folder).isDirectory(), folder).toBe(true);
    for (const path of [
      'scripts/ops/x.mjs',
      'infra/monitoring/x.yml',
      'scripts/ci/check-cron-health.mjs',
    ]) {
      expect(conservativeClientInput(path), path).toBe(false);
      expect(separateComponentPath(path), path).toBe(true);
    }
    for (const path of [
      'scripts/new-build-step.mjs',
      'scripts/ci/new-gate.mjs',
      'scripts/lib/new.mjs',
    ])
      expect(conservativeClientInput(path), path).toBe(true);
    for (const path of ['infra/ca-origin/Caddyfile', 'operations/release/x.sh'])
      expect(separateComponentPath(path), path).toBe(false);
  });

  it('reads a lock file by its ending, never by letters inside a name', () => {
    for (const path of [
      'package-lock.json',
      'server/package-lock.json',
      'pnpm-lock.yaml',
      'x/deps.lock.json',
    ])
      expect(conservativeClientInput(path), path).toBe(true);
    for (const path of [
      'scripts/ci/schema-manifest.d/promo-unlock-steps-20261225.json',
      'docs/horse-inline-measured-numbers.d/HorseRiverNoBlockerBet.json',
    ])
      expect(conservativeClientInput(path), path).toBe(false);
    expect(conservativeClientInput('server/tsconfig.json')).toBe(true);
    expect(conservativeClientInput('server/tsconfig.emit.json')).toBe(false);
  });
});
