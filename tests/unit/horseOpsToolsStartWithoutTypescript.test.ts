// The Horse ops tools start without node_modules (review31 on N08, 2026-12-26). The switch tool is how an option is
// turned OFF. It imports the readiness report, which imports the graded-code hash, which parses with `typescript`: a
// static import there stopped the switch tool, the error reader, the shadow watch, the preflight and the early check
// before their first line in a checkout without the package. Here each tool runs as its own process from a copy of its
// import closure in a folder with no node_modules above it; the repository's docs are linked beside it.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..', '..');
const TOOLS = ['switch', 'shadow-watch', 'preflight', 'graded-code'].map(
  (t) => `scripts/ops/horse-option-${t}.mjs`
);
const ENTRIES = [...TOOLS, 'scripts/ops/horse-errors.mjs', 'scripts/ci/graded-code-touch.mjs'];

/** The files a script imports, directly or not (static and dynamic relative imports). */
function closure(entries: string[]): string[] {
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.m?js$/.test(file)) continue;
    for (const m of readFileSync(join(ROOT, file), 'utf8').matchAll(
      /(?:from\s+|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g
    )) {
      const target = relative(ROOT, resolve(ROOT, dirname(file), m[1]));
      if (existsSync(join(ROOT, target))) queue.push(target);
    }
  }
  return [...seen];
}

describe('the Horse ops tools start without the typescript package', () => {
  let bare = '';
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, args, {
      cwd: bare,
      encoding: 'utf8',
      timeout: 60_000,
      env: { PATH: process.env.PATH, HOME: bare },
    });
    return { code: r.status, text: `${r.stdout}${r.stderr}` };
  };
  beforeAll(() => {
    bare = mkdtempSync(join(tmpdir(), 'horse-ops-bare-'));
    for (const file of closure(ENTRIES)) {
      mkdirSync(join(bare, dirname(file)), { recursive: true });
      cpSync(join(ROOT, file), join(bare, file));
    }
    // the data files the tools read beside themselves
    for (const f of readdirSync(join(ROOT, 'scripts/ops')))
      if (f.endsWith('.json')) cpSync(join(ROOT, 'scripts/ops', f), join(bare, 'scripts/ops', f));
    symlinkSync(join(ROOT, 'docs'), join(bare, 'docs'));
    symlinkSync(join(ROOT, 'server'), join(bare, 'server'));
  });
  afterAll(() => rmSync(bare, { recursive: true, force: true }));

  it('the folder really has no typescript', () => {
    // Asked of the process the tools run in: this one may reach a global package through NODE_PATH.
    const r = run('-e', "require('typescript')");
    expect(r.code).not.toBe(0);
    expect(r.text).toMatch(/Cannot find module 'typescript'/);
  });

  it('each tool prints its usage', () => {
    for (const tool of [
      'horse-option-switch',
      'horse-option-shadow-watch',
      'horse-option-preflight',
      'horse-errors',
    ]) {
      const r = run(`scripts/ops/${tool}.mjs`, '--help');
      expect(r.text, tool).toMatch(/usage:/i);
      expect(r.text, tool).not.toMatch(/ERR_MODULE_NOT_FOUND|typescript/);
    }
  });

  it('turning an option OFF computes no graded hash: the whole path runs, and names the row it would write', () => {
    const doc =
      'docs/horse-option-authority.d/holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole.md';
    const option = 'holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole';
    const sha = '1a0a6047e1acb1a037cd43b36d9907a00103c5e4';
    writeFileSync(
      join(bare, 'off.mjs'),
      `import { readFileSync } from 'node:fs';
import { runCli } from './scripts/ops/horse-option-switch.mjs';
const sent = [];
const states = ['off', 'shadow', 'on_shadow', 'on'];
const queryDb = (sql) => {
  sent.push(sql);
  if (sql.includes('FROM public.ca_horse_style_switch ORDER BY')) return [{ option: '${option}', state: 'on', updated_at: '2026-11-21T10:00:00Z' }];
  if (sql.includes('FROM public.ca_horse_option_registry_serving')) return [{ release_sha: '${sha}', registry: { ${option}: states }, seen_at: '2026-11-21T15:19:45Z' }];
  if (sql.includes('fn_ca_horse_option_registry_refusal')) return [{ refusal: null }];
  if (sql.includes('fn_ca_horse_option_switch_states')) return [{ states: '{off,shadow,on_shadow,on}' }];
  if (sql.includes('fn_platform_frozen()')) return [{ platform_frozen: false, has_break_table: true, has_windows_table: false }];
  return [];
};
const r = await runCli(['set', '${option}', 'off', '--reason', 'test', '--authority', '${doc}', '--changed-by', 'Horse SWITCH lane (test)', '--dry-run'], {
  queryDb,
  // the real files, but no owner window: that is another refusal and not this test's subject
  readFile: (p) => (/windows/.test(p) ? '{"version":1,"windows":[]}' : readFileSync(p, 'utf8')),
  now: () => new Date('2026-11-21T15:20:00Z'),
  fetchHealth: async () => ({ status: 'ok', liveness: 'ok', releaseSha: '${sha}', maintenance: { active: false, phase: 'idle', durableConfirmed: false, readyForRestart: false }, liveHorseDecision: { phase: 'ready', upgradeManifest: { sourceRevision: '${sha}' } } }),
  runSnapshotReaders: async () => ({ ran: true, commit: 'f'.repeat(40), files: ['x'], total: 1, passed: 1, failed: [], durationMs: 1 }),
  appendLogLine: () => { throw new Error('a dry run writes nothing'); },
  writeStateFile: () => { throw new Error('a dry run writes nothing'); },
});
console.log('EXIT', r.exitCode, 'WROTE', sent.some((s) => s.includes('fn_ca_horse_option_switch_set(')));
`
    );
    const r = run('off.mjs');
    expect(r.text).toContain('EXIT 0 WROTE false');
    expect(r.text).not.toMatch(/typescript/);
  });

  it('what does compute a hash says plainly what is missing, and never says the code matches', () => {
    const touch = run('scripts/ci/graded-code-touch.mjs');
    expect(touch.code).toBe(1);
    expect(touch.text).toContain('needs the repository\'s "typescript" package');
    expect(touch.text).toContain('Turning an option off does not need it.');
    const print = run(
      'scripts/ops/horse-option-graded-code.mjs',
      'server/src/engine/HorseHuBbDefence.ts'
    );
    expect(print.code).not.toBe(0);
    expect(print.text).toContain('run npm ci');
  });
});
