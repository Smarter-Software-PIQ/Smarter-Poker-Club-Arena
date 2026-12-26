/**
 * A PUBLISH SENDS ONLY WHAT CHANGED (2026-12-25, owner order: find and
 * permanently fix why push to live is slow).
 *
 * The transfer to the origin asked rsync to link unchanged files to the release
 * already served. It never did. `-a` compares and sets file times, and a build
 * gives every file a new time, so all 2,486 files (290 MB of artwork) were
 * rewritten and flushed on every publish. Players paid too: the origin's ETag is
 * made of a file's time and size, so a playing card that had not changed for
 * months looked new to every browser after every publish.
 *
 * The same job checked out 90,000 files to read about forty.
 *
 * What is pinned, on a real rsync and a real sparse checkout:
 *   - an unchanged file is linked, and keeps its time (and so its ETag);
 *   - a changed file is sent and gets a new time, also when its size is the same;
 *   - the release holds exactly the built bytes, and the served one is untouched;
 *   - every file this job names or imports is in its checkout.
 *
 * Registry: docs/laws.d/a-publish-sends-only-what-changed.md
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import { payoutMigrations, requirements } from '../scripts/ci/check-mtt-payout-publication.mjs';
import { gitFixtureEnvironment } from './helpers/gitFixtureEnvironment';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const root = resolve(__dirname, '..');
const job = parse(
  readFileSync(join(root, '.github/workflows/publish-club-arena-transaction.yml'), 'utf8')
).jobs['publish-to-origin'] as { steps: Array<Record<string, any>> };
const send = String(job.steps.find((step) => step.id === 'immutable_publish')?.run);
const flags = /timeout 240s rsync (.+?) --link-dest=/.exec(send)?.[1].split(' ') ?? [];

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'sends-only-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const rsync = spawnSync('rsync', ['--version'], { encoding: 'utf8' });
// macOS ships another program under this name, which has no --fsync. Hosted runners and the origin have this one.
const real = /rsync +version 3\./.test(rsync.stdout ?? '');

describe('the transfer to the origin', () => {
  it('compares bytes and never a file time', () => {
    expect(flags).toEqual(['-rlpz', '--checksum', '--delete', '--fsync']);
    expect(send).toContain('--link-dest="$ORIGIN_ROOT/current/"');
  });

  it('is proved here on a hosted runner, never skipped there', () => {
    if (process.env.GITHUB_ACTIONS === 'true') expect(real).toBe(true);
  });

  it.skipIf(!real)('links what did not change, sends what did, and touches nothing served', () => {
    // The far side is this machine: the real protocol, without a network.
    const shell = join(dir, 'rsh');
    writeFileSync(shell, '#!/bin/bash\nshift\nexec bash -c "$*"\n');
    chmodSync(shell, 0o755);
    const origin = join(dir, 'origin');
    mkdirSync(join(origin, 'incoming'), { recursive: true });
    mkdirSync(join(origin, 'releases'));
    const build = (name: string, files: Record<string, string>, at: number) => {
      const dist = join(dir, name);
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dist, path)), { recursive: true });
        writeFileSync(join(dist, path), text);
        utimesSync(join(dist, path), at, at);
      }
      return dist;
    };
    const transfer = (dist: string, stage: string, extra: string[]) =>
      execFileSync(
        'rsync',
        [...flags, ...extra, '-e', shell, `${dist}/`, `origin:${join(origin, 'incoming', stage)}/`],
        { encoding: 'utf8' }
      );
    const one = build(
      'one',
      { 'cards/q.png': 'queen', 'cards/k.png': 'kings', 'index.html': 'v1', 'old.js': 'gone' },
      1_700_000_000
    );
    transfer(one, 'one', []);
    execFileSync('mv', [join(origin, 'incoming/one'), join(origin, 'releases/one')]);
    symlinkSync(join(origin, 'releases/one'), join(origin, 'current'));
    const past = 1_760_000_000;
    for (const f of ['cards/q.png', 'cards/k.png', 'index.html', 'old.js'])
      utimesSync(join(origin, 'releases/one', f), past, past);

    // A new build: new times on everything, one picture redrawn at the same size.
    const two = build(
      'two',
      { 'cards/q.png': 'queen', 'cards/k.png': 'KINGS', 'index.html': 'v2' },
      past // the worst case: the redrawn picture even carries the served one's time
    );
    transfer(two, 'two', [`--link-dest=${join(origin, 'current')}/`]);
    const served = (f: string) => statSync(join(origin, 'current', f));
    const next = (f: string) => statSync(join(origin, 'incoming/two', f));

    expect(next('cards/q.png').ino).toBe(served('cards/q.png').ino);
    expect(next('cards/q.png').mtimeMs).toBe(past * 1000);
    expect(next('cards/k.png').ino).not.toBe(served('cards/k.png').ino);
    expect(next('cards/k.png').mtimeMs).toBeGreaterThan(past * 1000);
    expect(readFileSync(join(origin, 'incoming/two/cards/k.png'), 'utf8')).toBe('KINGS');
    expect(readFileSync(join(origin, 'incoming/two/index.html'), 'utf8')).toBe('v2');
    expect(existsSync(join(origin, 'incoming/two/old.js'))).toBe(false);
    // What players are served has not moved.
    expect(readFileSync(join(origin, 'current/cards/k.png'), 'utf8')).toBe('kings');
    expect(readFileSync(join(origin, 'current/index.html'), 'utf8')).toBe('v1');
    expect(existsSync(join(origin, 'current/old.js'))).toBe(true);
    // The control: the retired flags link nothing, which is what made every publish a full rewrite.
    execFileSync('rsync', [
      '-az',
      '--delete',
      '--fsync',
      `--link-dest=${join(origin, 'current')}/`,
      '-e',
      shell,
      `${one}/`,
      `origin:${join(origin, 'incoming/retired')}/`,
    ]);
    expect(statSync(join(origin, 'incoming/retired/cards/q.png')).ino).not.toBe(
      served('cards/q.png').ino
    );
  });
});

describe('the checkout of the job that publishes', () => {
  const checkout = job.steps[0];
  const patterns = String(checkout.with['sparse-checkout']).trim().split('\n');
  let sparse: string;
  beforeAll(() => {
    // Only the listed paths, exactly as Git reads these patterns.
    sparse = join(dir, 'sparse');
    mkdirSync(sparse);
    const env = gitFixtureEnvironment();
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: sparse, env, encoding: 'utf8', maxBuffer: 1 << 28 });
    git('init', '-q');
    const listed = execFileSync(
      'git',
      ['ls-files', '-z', '--', ...patterns.map((p) => p.slice(1))],
      {
        cwd: root,
        env,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
      }
    );
    const decoy = ['src/App.tsx', 'docs/LAWS.md', 'server/src/index.ts'];
    for (const f of [...listed.split('\0').filter(Boolean), ...decoy]) {
      mkdirSync(dirname(join(sparse, f)), { recursive: true });
      if (existsSync(join(root, f))) writeFileSync(join(sparse, f), readFileSync(join(root, f)));
    }
    git('add', '-A', '-f');
    git('-c', 'user.name=f', '-c', 'user.email=f@example.test', 'commit', '-q', '-m', 'f');
    git('sparse-checkout', 'set', '--no-cone', ...patterns);
    for (const f of decoy) expect(existsSync(join(sparse, f)), f).toBe(false);
  });

  it('is one commit, by exact path, with no credential kept', () => {
    expect(checkout.uses).toMatch(/^actions\/checkout@/);
    expect(checkout.with['fetch-depth']).toBe(1);
    expect(checkout.with['persist-credentials']).toBe(false);
    expect(checkout.with['sparse-checkout-cone-mode']).toBe(false);
    for (const p of patterns) expect(p).toMatch(/^\/[^*!]+$/);
  });

  it('holds every file its commands name, and everything those files import', () => {
    const text = job.steps.map((step) => String(step.run ?? '')).join('\n');
    const named = [
      ...text.matchAll(
        /(?<![\w./-])((?:\.github|scripts|infra|ops|server|src|docs)\/[\w./-]+\.\w[\w-]*)/g
      ),
    ]
      .map((m) => m[1])
      // The caller's own identity, compared as text and never opened.
      .filter((f) => !f.startsWith('.github/workflows/'));
    expect(named.length).toBeGreaterThan(8);
    const queue = [...new Set([...named, 'server/package.json', 'server/package-lock.json'])];
    const seen = new Set<string>();
    while (queue.length) {
      const f = queue.pop() as string;
      if (seen.has(f)) continue;
      seen.add(f);
      expect(existsSync(join(sparse, f)), `${f} is not in the checkout of this job`).toBe(true);
      if (!f.endsWith('.mjs')) continue;
      const source = readFileSync(join(sparse, f), 'utf8');
      const imports = [
        ...source.matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g),
        ...source.matchAll(/new URL\('(\.[^']+)', import\.meta\.url\)/g),
      ];
      for (const [, path] of imports)
        queue.push(relative(sparse, resolve(sparse, dirname(f), path)));
    }
    expect(seen).toContain('scripts/ci/certificates/supabase-prod-ca-2021.crt');
    expect(seen).toContain('src/components/legal/legalDates.ts');
    expect(existsSync(join(sparse, 'ops/live-check-fixes.json'))).toBe(true);
  });

  it('still asks the database for both payout migrations, never for none', () => {
    // This check answers "nothing required" when the first file is absent.
    expect(requirements(sparse)).toEqual(requirements(root));
    expect(requirements(sparse)).toHaveLength(payoutMigrations.length);
  });
});
