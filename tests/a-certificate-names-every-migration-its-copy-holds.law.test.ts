/**
 * A CERTIFICATE NAMES EVERY MIGRATION ITS COPY HOLDS (2027-01-01).
 *
 * The 10:00 Chicago cutover of 2027-01-01 was refused with "INSTALLED
 * MIGRATIONS CHANGED AFTER CERTIFICATION" although production had installed
 * nothing since 13:22Z. Target 95aa79098cf0 was certified by its own push run
 * with itself as the control commit. Its copy was restored later and already
 * held 20270101090559, merged two minutes after the target. The certificate was
 * named with the target's tree, which has no such file, so the version was left
 * out as another repository's. The cutover read main's tree, compared it, and
 * refused a database that had not moved.
 *
 * These cases run the two real shell fragments of backup-engine.yml against a
 * real git remote, then the real cutover check (`status`).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const HELPER = 'server/scripts/engine-release-installed-migrations.py';
const workflow = parse(readFileSync(join(ROOT, '.github/workflows/backup-engine.yml'), 'utf8'));
const steps = workflow.jobs.certify.steps as { id?: string; run?: string }[];
const stepRun = (id: string) => steps.find((s) => s.id === id)?.run ?? '';

/** From the naming of the control commit (or the digest itself) to the digest's output line. */
function fragment(run: string): string {
  const call = run.indexOf('if [ "$rc" = 0 ] && installed=$(');
  const named = run.lastIndexOf('digest_control=$(', call);
  const end = run.indexOf('>> "$GITHUB_OUTPUT"', call);
  expect(call).toBeGreaterThan(-1);
  return `${run.slice(named === -1 ? call : named, end)}>> "$GITHUB_OUTPUT"\nfi\n`;
}

const env: NodeJS.ProcessEnv = { ...process.env };
for (const name of Object.keys(env)) if (name.startsWith('GIT_')) delete env[name];
Object.assign(env, {
  GIT_AUTHOR_NAME: 'law',
  GIT_AUTHOR_EMAIL: 'law@example.test',
  GIT_COMMITTER_NAME: 'law',
  GIT_COMMITTER_EMAIL: 'law@example.test',
});

const BASE = '20270101050000';
const TARGET = '20270101051111';
const HELD = '20270101090559'; // merged after the target, installed before the copy
const INERT = '20270101085800'; // merged after the target, installed after the copy
const WORLD_HUB = '20270101101625'; // no Club Arena file
const LATER = '20270101120000'; // an engine change merged and installed after certification
const ENGINE_SQL = 'ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS badge text;\n';
const INERT_SQL =
  "BEGIN;\nSET LOCAL lock_timeout = '5s';\n" +
  "SELECT public.fn_ca_horse_option_register('someOption', 'plain', false, 'none', '20270101085800_inert');\nCOMMIT;\n";

let dir = '';
let checkout = '';
let target = '';
let cutoverControl = '';
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { env, encoding: 'utf8', stdio: 'pipe' }).trim();

function commit(repo: string, version: string, name: string, sql: string): string {
  writeFileSync(join(repo, 'supabase/migrations', `${version}_${name}.sql`), sql);
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', name);
  return git(repo, 'rev-parse', 'HEAD');
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'certificate-names-'));
  const main = join(dir, 'main');
  checkout = join(dir, 'checkout');
  mkdirSync(join(main, 'supabase/migrations'), { recursive: true });
  git(main, 'init', '-q', '-b', 'main');
  commit(main, BASE, 'base', ENGINE_SQL);
  target = commit(main, TARGET, 'target', ENGINE_SQL);
  // The certify job checked out the target before the later merges.
  execFileSync('git', ['clone', '-q', main, checkout], { env, stdio: 'pipe' });
  commit(main, HELD, 'held', ENGINE_SQL);
  cutoverControl = commit(main, INERT, 'inert', INERT_SQL);
  for (const path of [HELPER, 'server/standby', 'scripts/release/backup-step-helpers.py']) {
    mkdirSync(dirname(join(checkout, path)), { recursive: true });
    symlinkSync(join(ROOT, path), join(checkout, path));
  }
  const signatures = JSON.parse(
    execFileSync(
      'python3',
      [
        '-B',
        '-c',
        'import json,runpy,sys;print(json.dumps(list(runpy.run_path(sys.argv[1])["SIGNATURES"])))',
        join(ROOT, 'server/standby/schema-evidence.py'),
      ],
      { encoding: 'utf8' }
    )
  ) as string[];
  const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
  const dump = sha256('dump');
  const evidence = JSON.stringify({
    schema: 'SCHEMA',
    migrations: [
      [BASE, 'base'],
      [TARGET, 'target'],
      [HELD, 'held'],
      [WORLD_HUB, 'trivia'],
    ],
    functions: Object.fromEntries(signatures.map((s) => [s, sha256(s)])),
    dumpSha256: dump,
  }).replace(
    'SCHEMA',
    /^SCHEMA\s*=\s*['"]([^'"]+)['"]/m.exec(
      readFileSync(join(ROOT, 'server/standby/schema-evidence.py'), 'utf8')
    )![1]
  );
  const certificate = JSON.stringify({
    sha: target,
    database: {
      dumpSha256: dump,
      schemaEvidenceValidated: true,
      schemaEvidenceSha256: sha256(evidence),
    },
  });
  mkdirSync(join(checkout, 'fallback-artifact'));
  for (const at of ['', 'fallback-artifact/']) {
    writeFileSync(join(checkout, `${at}schema-evidence.json`), evidence);
    writeFileSync(join(checkout, `${at}certificate.json`), certificate);
  }
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function certifiedDigest(stepId: string, control = target): string {
  const output = join(dir, 'output');
  writeFileSync(output, '');
  const run = spawnSync('bash', ['-uo', 'pipefail', '-c', `rc=0\n${fragment(stepRun(stepId))}`], {
    cwd: checkout,
    env: { ...env, SHA: target, FALLBACK_SHA: target, CONTROL_SHA: control, GITHUB_OUTPUT: output },
    encoding: 'utf8',
  });
  const digest = /^installed=([0-9a-f]{64}\+[0-9a-f]{32})$/m.exec(
    readFileSync(output, 'utf8')
  )?.[1];
  expect(digest, run.stderr).toBeTruthy();
  return digest!;
}

function cutover(digest: string, installed: [string, string][], control = cutoverControl) {
  const listing = join(dir, 'listing.json');
  writeFileSync(listing, JSON.stringify(installed));
  return spawnSync(
    'python3',
    [
      '-B',
      join(ROOT, HELPER),
      'status',
      '--env-file',
      '/nonexistent',
      '--repo',
      join(dir, 'main'),
      '--sha',
      target,
      '--certified',
      digest,
      '--control',
      control,
    ],
    { env: { ...env, ENGINE_INSTALLED_MIGRATIONS_PRODUCTION_FIXTURE: listing }, encoding: 'utf8' }
  );
}

const COPY: [string, string][] = [
  [BASE, 'base'],
  [TARGET, 'target'],
  [HELD, 'held'],
  [WORLD_HUB, 'trivia'],
];

describe.each(['certify', 'fallback_certify'])('the %s step', (stepId) => {
  it('names a migration the copy holds, so an unchanged production is admitted', () => {
    const digest = certifiedDigest(stepId);
    const same = cutover(digest, COPY);
    expect(same.stdout).toMatch(/^READY/);
    // As on 2027-01-01: one engine-inert migration installed after the copy.
    const plusInert = cutover(digest, [...COPY, [INERT, 'inert']]);
    expect(plusInert.stdout).toMatch(/^READY .*left out as engine-inert: 20270101085800/);
  });

  it('still refuses an engine migration installed after certification', () => {
    const digest = certifiedDigest(stepId);
    const main = join(dir, 'main');
    const newer = commit(main, LATER, 'later', `${ENGINE_SQL}-- ${stepId}\n`);
    try {
      expect(cutover(digest, COPY, newer).stdout).toMatch(/^READY/);
      const changed = cutover(digest, [...COPY, [LATER, 'later']], newer);
      expect(changed.status).toBe(1);
      expect(changed.stdout).toContain('installed or changed after certification');
      // Gone from production, or under another name: refused too.
      expect(
        cutover(
          digest,
          COPY.filter(([v]) => v !== HELD)
        ).status
      ).toBe(1);
    } finally {
      git(main, 'reset', '-q', '--hard', cutoverControl);
    }
  });
});

describe('when main cannot be read', () => {
  const ask = (control: string) =>
    spawnSync(
      'python3',
      [
        '-B',
        '-c',
        'import runpy,sys;m=runpy.run_path(sys.argv[1]);print(*m["digest_control"](sys.argv[2],attempts=2,pause=0),sep="|")',
        join(ROOT, 'scripts/release/backup-step-helpers.py'),
        control,
      ],
      { cwd: checkout, env, encoding: 'utf8' }
    ).stdout.trim();

  it('keeps the control commit and says so; the cutover then refuses, never accepts more', () => {
    expect(ask(target)).toBe(`${cutoverControl}|`);
    git(checkout, 'remote', 'set-url', 'origin', join(dir, 'missing'));
    try {
      expect(ask(target)).toMatch(new RegExp(`^${target}\\|main could not be read`));
    } finally {
      git(checkout, 'remote', 'set-url', 'origin', join(dir, 'main'));
    }
    expect(ask('not-a-sha')).toContain('not an exact SHA');
  });
});

describe('an install that lands while a cutover is in flight', () => {
  it('cannot refuse it when its file merged after the release controls were chosen', () => {
    // Why no install hold was added: the cutover compares only files in the
    // target's and the chosen control's trees, and a later merge is in neither.
    const digest = certifiedDigest('certify');
    const later = cutover(digest, [
      ...COPY,
      [INERT, 'inert'],
      ['20270101130925', 'merged_mid_cutover'],
    ]);
    expect(later.stdout).toMatch(/^READY/);
  });
});
