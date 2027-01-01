/**
 * THE MID-SOAK CHECK NAMES THE BUILD IT JUDGES (2026-12-28).
 *
 * Backup run 52252455095 stopped the soak of 146e885f01c9 at 08:24:01Z as "migrations_installed_after_copy". The two
 * files production had installed since its copy (20261226180208, 20261228050303) each only register an option name.
 * The selector leaves such engine-inert files out (O33); the mid-soak check asks the same tool, but did not say which
 * build it judged. Without `--sha` the tool counts every register-only file ever written (547 in production), which is
 * over INERT_FULL_DROP_LIMIT, so it leaves out none and calls the copy stale: the build lost a certificate the selector
 * would have accepted, and the 04:00 cycle its first candidate.
 *
 * The function under test is cut from the workflow and run as written, against the real tool; only the Backup host and
 * the production read are stood in for.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const TOOL = resolve(ROOT, 'server/scripts/engine-release-installed-migrations.py');
const workflow = parse(readFileSync(resolve(ROOT, '.github/workflows/backup-engine.yml'), 'utf8'));
const step = Object.values(workflow.jobs as Record<string, { steps?: Array<{ run?: string }> }>)
  .flatMap((job) => job.steps ?? [])
  .find((s) => s.run?.includes('o1_copy_state() {'))!;
const lines = step.run!.split('\n');
const from = lines.findIndex((l) => l.trim() === 'o1_copy_state() {');
const indent = lines[from]!.length - lines[from]!.trimStart().length;
const to = lines.findIndex((l, i) => i > from && l === `${' '.repeat(indent)}}`);
const COPY_STATE = lines.slice(from, to + 1).join('\n');

/** The shape gen-horse-option-switch-sql.ts writes; the tool knows no other as register-only. */
const register = (option: string, file: string) =>
  `BEGIN;\n\nSET LOCAL lock_timeout = '3s';\n\nSELECT public.fn_ca_horse_option_register('${option}', 'plain', false, 'shadow', '${file}');\n\nCOMMIT;\n`;
const ENGINE = 'BEGIN;\nALTER TABLE public.tables ADD COLUMN fixture integer;\nCOMMIT;\n';

let dir = '';
let box = ''; // the copy, production and the reason file: outside the repository, as on the runner's untracked files
let build = '';
const installed: Record<string, string> = {};
const git = (...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@invalid', ...args], {
    encoding: 'utf8',
  }).trim();
const add = (version: string, name: string, sql: string) =>
  writeFileSync(join(dir, 'supabase/migrations', `${version}_${name}.sql`), sql);

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'mid-soak-'));
  box = mkdtempSync(join(tmpdir(), 'mid-soak-box-'));
  mkdirSync(join(dir, 'supabase/migrations'), { recursive: true });
  git('init', '-q', '-b', 'main');
  // More register-only history than the tool may leave out at once (INERT_FULL_DROP_LIMIT), as production holds.
  const limit = Number(/^INERT_FULL_DROP_LIMIT = (\d+)$/m.exec(readFileSync(TOOL, 'utf8'))![1]);
  for (let i = 0; i <= limit; i++) {
    const version = String(20260101000000 + i);
    add(
      version,
      'horse_option_register',
      register(`oldOption${i}`, `${version}_horse_option_register`)
    );
    installed[version] = 'horse_option_register';
  }
  add('20260201000000', 'engine', ENGINE);
  installed['20260201000000'] = 'engine';
  git('add', '-A');
  git('commit', '-q', '-m', 'the build that soaks');
  build = git('rev-parse', 'HEAD');
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(box, { recursive: true, force: true });
});

/** main gains the files, production installs them, and the copy is the one taken before. */
function ask(
  merged: Array<[string, string, string]>,
  opts: {
    shell?: string;
    copyEvidence?: 'bound' | 'none' | 'other';
    production?: 'read' | 'fails';
    build?: string;
    raw?: boolean;
  } = {}
): string {
  git('checkout', '-q', '-B', 'main', build);
  for (const [version, name, sql] of merged) add(version, name, sql);
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'main moves on');
  const main = git('rev-parse', 'HEAD');
  const production = { ...installed, ...Object.fromEntries(merged.map(([v, n]) => [v, n])) };
  writeFileSync(
    join(box, 'rows.json'),
    JSON.stringify({ copy: Object.entries(installed), production: Object.entries(production) })
  );
  execFileSync(
    'python3',
    [
      '-B',
      '-c',
      `import hashlib, importlib.util, json, sys
spec = importlib.util.spec_from_file_location('m', sys.argv[1]); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
se = m.evidence_module(); rows = json.load(open('rows.json'))
doc = {'schema': se.SCHEMA, 'capturedAt': '2026-12-28T08:15:00Z', 'migrations': sorted(rows['copy']),
       'functions': {s: hashlib.sha256(s.encode()).hexdigest() for s in se.SIGNATURES}, 'dumpSha256': 'd' * 64}
data = json.dumps(doc, sort_keys=True).encode(); open('copy.json', 'wb').write(data)
open('copy.sha', 'w').write(hashlib.sha256(data).hexdigest())
json.dump({'migrations': sorted(rows['production']), 'functions': {s: s for s in se.SIGNATURES}}, open('production.json', 'w'))`,
      TOOL,
    ],
    { cwd: box }
  );
  const production_ = opts.production === 'fails' ? 'missing.json' : 'production.json';
  const evidence =
    opts.copyEvidence === 'none' ? ':' : `cat ${JSON.stringify(join(box, 'copy.json'))}`;
  const digest =
    opts.copyEvidence === 'other'
      ? `echo ${'0'.repeat(64)}`
      : `cat ${JSON.stringify(join(box, 'copy.sha'))}`;
  const r = spawnSync(
    'bash',
    [
      '-c',
      `set -euo pipefail
sb_ssh() { case "$1" in *schema-evidence.json*) ${evidence} ;; *database.json*) ${digest} ;; esac; }
python3() {
  [ "$1 $2 $3" = '-B server/scripts/engine-release-installed-migrations.py refresh-due' ] || { echo "unexpected: $*" >&2; return 9; }
  shift 3; command python3 -B ${JSON.stringify(TOOL)} refresh-due --repo ${JSON.stringify(dir)} --production ${production_} "$@"
}
${opts.shell ?? COPY_STATE}
${opts.raw ? 'o1_copy_state "$MAIN" > /dev/null; python3 -B server/scripts/engine-release-installed-migrations.py refresh-due --copy-evidence o1-copy-evidence.json --copy-evidence-sha "$(cat copy.sha)" --control "$MAIN" --sha "$SHA" 2> /dev/null' : 'o1_copy_state "$MAIN"'}`,
    ],
    {
      cwd: box,
      encoding: 'utf8',
      env: { ...process.env, SHA: opts.build ?? build, CONTROL_SHA: build, MAIN: main },
    }
  );
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trim();
}
const LATE_REGISTER: Array<[string, string, string]> = [
  [
    '20261226180208',
    'horse_option_register_one',
    register('lateOptionOne', '20261226180208_horse_option_register_one'),
  ],
  [
    '20261228050303',
    'horse_option_register_two',
    register('lateOptionTwo', '20261228050303_horse_option_register_two'),
  ],
];
const LATE_ENGINE: Array<[string, string, string]> = [['20261228060000', 'engine_late', ENGINE]];

describe('the mid-soak check names the build it judges', () => {
  it('register-only files installed after the copy keep the soak', () => {
    expect(ask(LATE_REGISTER)).toBe('current');
  });

  // The files of 2027-01-01, byte for byte: the selector, the cutover and this check give one answer about each.
  const real = (version: string): [string, string, string] => {
    const folder = resolve(ROOT, 'supabase/migrations');
    const file = readdirSync(folder).find((f) => f.startsWith(`${version}_`))!;
    return [version, file.slice(15, -4), readFileSync(join(folder, file), 'utf8')];
  };
  it('ordinary files that touch nothing of the engine keep the soak too; one that may still stops it', () => {
    const inert = ['20270101081506', '20270101085800', '20270101113055', '20270101153800'].map(
      real
    );
    for (const one of inert) expect(ask([one]), one[0]).toBe('current');
    expect(ask(inert)).toBe('current');
    expect(ask([real('20270101090559')])).toBe('stale');
    expect(ask([...inert, real('20270101090559')])).toBe('stale');
  });

  it('an engine migration installed after the copy still stops it, alone or beside register-only files', () => {
    expect(ask(LATE_ENGINE)).toBe('stale');
    expect(ask([...LATE_REGISTER, ...LATE_ENGINE])).toBe('stale');
  });

  it('an unreadable copy or production is unreadable, never current and never stale', () => {
    for (const merged of [LATE_REGISTER, LATE_ENGINE]) {
      expect(ask(merged, { copyEvidence: 'none' })).toBe('unreadable');
      expect(ask(merged, { copyEvidence: 'other' })).toBe('unreadable');
      expect(ask(merged, { production: 'fails' })).toBe('unreadable');
    }
  });

  it('with the build named the tool still prints its 64-digit production line, so an engine install reads stale and never unreadable', () => {
    for (const merged of [[], LATE_REGISTER, LATE_ENGINE, [...LATE_REGISTER, ...LATE_ENGINE]]) {
      const answer = ask(merged, { raw: true });
      expect(answer, JSON.stringify(merged)).toMatch(/^production=[0-9a-f]{64}$/m);
      expect(answer).toMatch(/^due=(true|false)$/m);
    }
    expect(ask(LATE_ENGINE)).toBe('stale');
  });

  it('a build main no longer holds is judged the same; one git cannot read answers as before, and the soak loop never asks about it', () => {
    git('checkout', '-q', '-B', 'side', build);
    git('commit', '-q', '--allow-empty', '-m', 'a build that is not on main');
    const aside = git('rev-parse', 'HEAD');
    const unnamed = COPY_STATE.replace(' --sha "$SHA"', '');
    expect(ask(LATE_REGISTER, { build: aside })).toBe('current');
    expect(ask(LATE_ENGINE, { build: aside })).toBe('stale');
    for (const merged of [[], LATE_REGISTER, LATE_ENGINE])
      expect(ask(merged, { build: 'f'.repeat(40) }), JSON.stringify(merged)).toBe(
        ask(merged, { shell: unnamed })
      );
    // The loop leaves the soak alone before this check unless git can read the build and main descends from it.
    const run = step.run!;
    const guard = run.indexOf(
      'git merge-base --is-ancestor "$SHA" "$main_sha" 2>/dev/null || continue'
    );
    expect(guard).toBeGreaterThan(-1);
    expect(run.indexOf('copy_state=$(o1_copy_state "$main_sha")')).toBeGreaterThan(guard);
  });

  it('without the build named, more register-only history than the limit makes the same copy stale: the fault of 2026-12-28', () => {
    const unnamed = COPY_STATE.replace(' --sha "$SHA"', '');
    expect(unnamed, 'the workflow names the build').not.toBe(COPY_STATE);
    expect(ask(LATE_REGISTER, { shell: unnamed })).toBe('stale');
    expect(ask(LATE_ENGINE, { shell: unnamed })).toBe('stale');
  });
});
