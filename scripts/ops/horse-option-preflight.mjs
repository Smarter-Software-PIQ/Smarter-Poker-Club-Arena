#!/usr/bin/env node
// HORSE OPTION PREFLIGHT (2026-12-11): everything that would later block a Horse option pull request, in minutes,
// before the first push. Read docs/ops/horse-option-preflight.md.
//
//   node scripts/ops/horse-option-preflight.mjs <option> [--base origin/main] [--root <tree>]
//        [--no-tests] [--no-tsc] [--no-pins] [--flag-off-report <file>] [--run-flag-off --scratch <dir>]
//        [--workers <n>] [--json <report.json>] [--no-fetch]
//
// It only reads and runs tests: it edits no file, stages nothing, commits nothing and never touches the database. The
// one ref it moves is the base's remote-tracking branch (a git fetch, so the laws run against the CURRENT base; skip
// with --no-fetch, and the base is then still checked against the remote's tip), and the repo-wide laws
// (scripts/ops/horse-preflight-merged-laws.mjs) run on the merge of HEAD with that base, written out to a scratch folder
// by git archive when HEAD is behind it. `git merge-tree --write-tree` (the conflict check against the base) stores the would-be merge's
// objects in the object database without any ref; `git gc` drops them. Exit 0 when nothing would block, 1 when a
// FAIL was found, 2 when it could not run.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { platform } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as P from './horse-option-preflight-lib.mjs';
import * as M from './horse-preflight-merged-laws.mjs';

const USAGE =
  'usage: node scripts/ops/horse-option-preflight.mjs <option> [--base origin/main] [--root <tree>] [--no-tests] [--no-tsc] [--no-pins] [--flag-off-report <file>] [--run-flag-off --scratch <dir>] [--workers <n>] [--json <file>] [--no-fetch]';

function parseArgs(argv) {
  const a = { _: [], tests: true, tsc: true, pins: true, fetch: true, workers: '4' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--no-tests') a.tests = false;
    else if (k === '--no-tsc') a.tsc = false;
    else if (k === '--no-pins') a.pins = false;
    else if (k === '--no-fetch') a.fetch = false;
    else if (k === '--run-flag-off') a.runFlagOff = true;
    else if (k === '-h' || k === '--help') a.help = true;
    else if (['--base', '--root', '--json', '--flag-off-report', '--scratch', '--workers'].includes(k)) {
      if (argv[i + 1] === undefined) throw new Error(`${k} needs a value`);
      a[k.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = argv[++i];
    } else if (k.startsWith('--')) throw new Error(`unknown flag ${k}`);
    else a._.push(k);
  }
  return a;
}

const git = (root, args, opts = {}) => {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 256 << 20, ...opts });
  return { ok: r.status === 0, status: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
};

/** A read-only reader over a git tree object (the would-be merge of HEAD and the base). */
function gitTree(root, tree) {
  const cache = new Map();
  return {
    root: `${tree.slice(0, 12)} (merge of HEAD and the base)`,
    read(p) {
      if (cache.has(p)) return cache.get(p);
      const r = spawnSync('git', ['-C', root, 'cat-file', 'blob', `${tree}:${p}`], { encoding: 'utf8', maxBuffer: 256 << 20 });
      const v = r.status === 0 ? r.stdout : null;
      cache.set(p, v);
      return v;
    },
    exists: (p) => spawnSync('git', ['-C', root, 'cat-file', '-e', `${tree}:${p}`]).status === 0,
    list(dir) {
      const r = git(root, ['ls-tree', '--name-only', `${tree}:${dir}`]);
      return r.ok ? r.out.split('\n').filter(Boolean).sort() : null;
    },
    mtimeMs: () => null,
  };
}

function run(cmd, args, cwd, label, extraEnv = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 512 << 20,
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', ...extraEnv },
  });
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  return { label, status: r.status, out, secs: Math.round((Date.now() - t0) / 1000), error: r.error };
}

const tail = (s, n = 6) => s.trim().split('\n').slice(-n).join(' | ').replace(/\s+/g, ' ').slice(0, 600);

/** Failing test files and the vitest summary of a run's output. */
function vitestSummary(out) {
  const failing = [...new Set([...out.matchAll(/^\s*FAIL\s+(\S+\.test\.\S+)/gm)].map((m) => m[1]))];
  const files = /Test Files\s+([^\n]+)/.exec(out)?.[1]?.trim() ?? '';
  const tests = /\n\s*Tests\s+([^\n]+)/.exec(out)?.[1]?.trim() ?? '';
  return { failing, files, tests };
}

async function main() {
  let a;
  try {
    a = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`${e.message}\n${USAGE}`);
    return 2;
  }
  if (a.help || a._.length !== 1) {
    console.error(USAGE);
    return a.help ? 0 : 2;
  }
  const option = a._[0];
  if (!/^[1-9]\d*$/.test(a.workers)) {
    console.error('--workers takes a whole number');
    return 2;
  }
  if (!/^[a-z][A-Za-z0-9]*$/.test(option)) {
    console.error(`"${option}" is not an option name (lowerCamelCase)`);
    return 2;
  }
  const top = git(a.root ? resolve(a.root) : process.cwd(), ['rev-parse', '--show-toplevel']);
  if (!top.ok) {
    console.error('not inside a git checkout (use --root <tree>)');
    return 2;
  }
  const root = top.out;
  const tree = P.fsTree(root);
  const results = [];
  const header = [];
  const head = git(root, ['rev-parse', 'HEAD']).out;
  const baseRef = a.base ?? (git(root, ['rev-parse', '--verify', '-q', 'origin/main']).ok ? 'origin/main' : null);
  // the base as it is NOW on the remote: a law that landed on it since the last fetch binds this change too
  const fresh = baseRef ? M.refreshBase(root, baseRef, { fetch: a.fetch }) : null;
  const base = baseRef ? git(root, ['rev-parse', '--verify', '-q', `${baseRef}^{commit}`]) : { ok: false };
  const t0 = Date.now();

  // ── git facts: the change, and how it sits on the base ──
  let changed = [];
  let mergeTree = null;
  let behind = 0;
  let optionOnBase = null;
  if (base.ok) {
    const mb = git(root, ['merge-base', 'HEAD', base.out]).out;
    changed = [
      ...git(root, ['diff', '--name-only', mb]).out.split('\n'),
      ...git(root, ['ls-files', '--others', '--exclude-standard']).out.split('\n'),
    ].filter(Boolean);
    changed = [...new Set(changed)].sort();
    behind = Number(git(root, ['rev-list', '--count', `HEAD..${base.out}`]).out || 0);
    optionOnBase = git(root, ['grep', '-q', '-w', option, base.out, '--', P.PATHS.switch, P.PATHS.declaredDir]).ok;
    const dirty = git(root, ['status', '--porcelain', '--untracked-files=no']).out !== '';
    const mt = git(root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', 'HEAD', base.out]);
    const lines = mt.out.split('\n').filter(Boolean);
    const T = `merges cleanly with ${baseRef} (CI runs the merge)`;
    if (mt.status === 1) {
      results.push(
          { id: 'base-merge', title: T, status: P.FAIL, detail: `conflicts in ${lines.slice(1).join(', ')}`, remedy: `git merge ${baseRef}; at a registry insertion point keep both sides (main's entries, then yours); regenerate the acted-receipts json; rerun this preflight.`, files: lines.slice(1) }
      );
    } else if (mt.status === 0) {
      mergeTree = lines[0];
      const gl = !tree.exists(P.PATHS.gitleaks) && git(root, ['cat-file', '-e', `${base.out}:${P.PATHS.gitleaks}`]).ok;
      if (gl)
        results.push({ id: 'base-merge', title: T, status: P.FAIL, detail: `${baseRef} has ${P.PATHS.gitleaks} (the credential gate's gitleaks step) and HEAD does not: 'No live credential in the change' exits 127 on this head`, remedy: `git merge ${baseRef}, then rerun.`, files: [] });
      else if (behind > 0)
        results.push({ id: 'base-merge', title: T, status: P.WARN, detail: `clean, but HEAD is ${behind} commit(s) behind ${baseRef}: the laws below ran on HEAD, CI runs them on the merge (the merged tree's option checks are listed separately)`, remedy: `git merge ${baseRef} before the push so the hook and CI test the same tree.`, files: [] });
      else results.push({ id: 'base-merge', title: T, status: P.PASS, detail: `HEAD contains ${baseRef}${dirty ? ' (uncommitted changes present)' : ''}`, remedy: '', files: [] });
    } else results.push({ id: 'base-merge', title: T, status: P.NOT_RUN, detail: `git merge-tree failed: ${tail(mt.err, 2)}`, remedy: '', files: [] });
  } else results.push({ id: 'base-merge', title: 'merges cleanly with the base', status: P.NOT_RUN, detail: `no base ref (${baseRef ?? 'origin/main missing'}); pass --base`, remedy: '', files: [] });
  if (fresh && M.remoteOf(baseRef)) {
    const f = M.baseFreshness({ baseRef, local: fresh.local, remote: fresh.remote });
    results.push({ id: 'base-fresh', title: `${baseRef} is the remote's current tip (the laws run against today's base)`, status: f.status, detail: `${f.detail}${fresh.fetched ? ' (fetched now)' : a.fetch ? ' (the fetch failed)' : ' (--no-fetch)'}`, remedy: f.status === P.PASS ? '' : `git fetch ${M.remoteOf(baseRef).remote} ${M.remoteOf(baseRef).branch}, then rerun this preflight.`, files: [] });
  }

  header.push(`Horse option preflight: ${option}`);
  header.push(`  tree ${root}  HEAD ${head.slice(0, 12)}  base ${baseRef ?? '-'} ${base.ok ? base.out.slice(0, 12) : ''}`);
  const facts = P.registrationFacts(tree, option);
  header.push(
    `  registration path: ${facts.mode === 'declared' ? 'declared/<option>.json (CLAUDE.md 10.89)' : 'legacy shared lists'}; ` +
      `${changed.length} file(s) changed vs the merge base; option ${optionOnBase === null ? '?' : optionOnBase ? 'already on the base' : 'new in this change'}`
  );
  header.push('');

  // ── static checks on the working tree ──
  results.push(P.checkRegistration(tree, option, facts));
  results.push(P.checkLeagueCard(tree, option, facts));
  results.push(P.checkShadowStage(tree, option, facts));
  results.push(P.checkCostLaw(tree, option, facts));
  results.push(P.checkPriorAnchor(tree, option));
  results.push(P.checkAuthorityDoc(tree, option));
  results.push(P.checkGradedCode(tree, option, { commit: head.slice(0, 12) }));
  results.push(P.checkActedReceipts(tree, option, facts));
  results.push(P.checkRegisterMigration(tree, option, facts));
  const namingTests = git(root, ['grep', '-l', '--untracked', '-w', option, '--', 'tests/*.test.ts', 'tests/*.test.tsx', 'tests/*.test.mjs', 'server/src/*.test.ts', 'server/src/*.test.mjs'])
    .out.split('\n')
    .filter(Boolean);
  const pre = P.selectTests({ tree, changedFiles: changed, testsNamingOption: namingTests });
  results.push(P.checkLawRegistry(tree, pre.lawFiles));
  results.push(P.checkRootCause(tree, option));
  results.push(P.checkChangelog(tree, option, changed));
  results.push(P.checkEngineEmitsImports(tree, changed));

  // ── the same option checks on the merge with the base, when HEAD is behind it ──
  if (mergeTree && behind > 0) {
    const mtree = gitTree(root, mergeTree);
    const mfacts = P.registrationFacts(mtree, option);
    const merged = [
      P.checkRegistration(mtree, option, mfacts),
      P.checkLeagueCard(mtree, option, mfacts),
      P.checkCostLaw(mtree, option, mfacts),
      P.checkPriorAnchor(mtree, option),
      P.checkAuthorityDoc(mtree, option),
      P.checkGradedCode(mtree, option),
    ];
    for (const r of merged) {
      const own = results.find((x) => x.id === r.id);
      if (r.status === P.FAIL && own?.status !== P.FAIL)
        results.push({ ...r, id: `${r.id}@merge`, title: `${r.title} [after merging ${baseRef}]`, detail: `passes on HEAD, fails on the merge CI will test: ${r.detail}` });
    }
  }

  // ── dependencies the pre-push hook requires ──
  {
    const T = 'local dependencies complete for the pre-push hook (root + server)';
    const lib = join(root, 'scripts/local-dependency-policy.mjs');
    if (!existsSync(lib)) results.push({ id: 'deps', title: T, status: P.NOT_RUN, detail: 'this tree has no scripts/local-dependency-policy.mjs', remedy: '', files: [] });
    else {
      try {
        const { localDependencyPolicy } = await import(pathToFileURL(lib).href);
        const bad = [];
        for (const dir of [root, join(root, 'server')]) {
          if (!existsSync(join(dir, 'package.json'))) continue;
          const r = localDependencyPolicy(dir);
          if (r.mode !== 'local') bad.push(`${dir === root ? 'root' : 'server'}: ${r.missing.length} missing or differ from package-lock.json (${r.missing.slice(0, 3).join(', ')})`);
        }
        results.push(
          bad.length
            ? { id: 'deps', title: T, status: P.FAIL, detail: `${bad.join('; ')}: the hook refuses ("required local ... dependencies are incomplete")`, remedy: `(cd ${root} && npm ci --ignore-scripts --no-audit --no-fund) and (cd ${root}/server && npm ci --ignore-scripts --no-audit --no-fund); a lockfile change on main needs this after every merge. Never symlink node_modules.`, files: ['package-lock.json', 'server/package-lock.json'] }
            : { id: 'deps', title: T, status: P.PASS, detail: 'root and server installs match their lockfiles', remedy: '', files: [] }
        );
      } catch (e) {
        results.push({ id: 'deps', title: T, status: P.NOT_RUN, detail: `the probe failed: ${String(e?.message ?? e).slice(0, 200)}`, remedy: '', files: [] });
      }
    }
  }

  // ── GNU coreutils on macOS ──
  if (platform() === 'darwin') {
    const T = 'GNU coreutils first on PATH (macOS)';
    const gnu = spawnSync('chown', ['--version'], { encoding: 'utf8' });
    if (gnu.status === 0 && /GNU/.test(gnu.stdout))
      results.push({ id: 'coreutils', title: T, status: P.PASS, detail: 'chown is GNU', remedy: '', files: [] });
    else
      results.push({ id: 'coreutils', title: T, status: P.WARN, detail: "chown is BSD: tests/the-static-origin-sends-its-security-headers.law.test.ts (.github/scripts/origin-config-install.sh uses chown/chmod --reference) fails on this Mac when the hook selects it, whatever the change", remedy: 'export PATH="/opt/homebrew/opt/coreutils/libexec/gnubin:$PATH" before the push (scripts/ops/horse-option-preflight.sh does it); environment only, no hook skipped.', files: [] });
  }

  // ── generators, compiler and the targeted laws ──
  const pinPatterns = P.pinPatterns(pre.serverSources);
  let pinTests = [];
  if (a.pins && pinPatterns.length) {
    const args = ['grep', '-lF', '--untracked'];
    for (const p of pinPatterns) args.push('-e', p);
    args.push('--', 'server/src/*.test.ts', 'server/src/*.test.mjs');
    pinTests = git(root, args).out.split('\n').filter(Boolean);
  }
  const sel = P.selectTests({ tree, changedFiles: changed, testsNamingOption: namingTests, pinTests, pinsSkipped: !a.pins });
  const serverBin = (b) => join(root, 'server/node_modules/.bin', b);
  const rootBin = (b) => join(root, 'node_modules/.bin', b);
  if (!a.tests) {
    results.push({ id: 'tools', title: 'generator checks, server compiler and targeted laws', status: P.NOT_RUN, detail: '--no-tests given', remedy: 'Run without --no-tests before the push.', files: [] });
  } else {
    if (existsSync(serverBin('tsx'))) {
      for (const [id, script, T, remedy] of [
        ['acted-check', 'scripts/gen-horse-option-acted-receipts.ts', 'acted-receipts generator --check (current, no duplicate key)', 'cd server && npx tsx scripts/gen-horse-option-acted-receipts.ts && commit the regenerated file'],
        ['whitelist', 'scripts/gen-horse-option-switch-sql.ts', 'whitelist of the migrations == engine registry (gen-horse-option-switch-sql --check)', 'cd server && npx tsx scripts/gen-horse-option-switch-sql.ts --register <your register migration> ' + option],
      ]) {
        if (!existsSync(join(root, 'server', script))) continue;
        const r = run(serverBin('tsx'), [script, '--check'], join(root, 'server'), id);
        results.push({ id, title: T, status: r.status === 0 ? P.PASS : P.FAIL, detail: `${r.status === 0 ? 'exit 0' : `exit ${r.status}`} in ${r.secs}s${r.status === 0 ? '' : `: ${tail(r.out, 4)}`}`, remedy: r.status === 0 ? '' : remedy, files: [] });
      }
      if (a.tsc && existsSync(serverBin('tsc'))) {
        const r = run(serverBin('tsc'), ['--noEmit'], join(root, 'server'), 'tsc');
        const errs = (r.out.match(/error TS\d+/g) ?? []).length;
        results.push({ id: 'tsc', title: 'server type-check (tsc --noEmit; the hook runs it for any server change)', status: r.status === 0 ? P.PASS : P.FAIL, detail: r.status === 0 ? `0 errors in ${r.secs}s` : `${errs} error(s): ${tail(r.out.split('\n').filter((l) => /error TS/.test(l)).slice(0, 3).join('\n'), 3)}`, remedy: r.status === 0 ? '' : 'Fix the type errors (a merge keeps both sides of an import or export: keep one).', files: [] });
      }
      // The scripts type-check (hosted CI "TypeScript Check (server scripts)"): tsconfig.scripts.json compiles
      // server/scripts and only the src files they import, so a declared option's HorseDecideOpts augmentation
      // (horseOptions/declared/<option>.opts.ts, imported by nothing) is missing there unless the config includes it
      // (#13224 went red on TS2339 after a clean preflight).
      if (a.tsc && existsSync(serverBin('tsc')) && existsSync(join(root, 'server', 'tsconfig.scripts.json'))) {
        const r = run(serverBin('tsc'), ['-p', 'tsconfig.scripts.json', '--noEmit'], join(root, 'server'), 'tsc-scripts');
        const errs = (r.out.match(/error TS\d+/g) ?? []).length;
        results.push({ id: 'tsc-scripts', title: 'server scripts type-check (tsc -p tsconfig.scripts.json; hosted CI runs it)', status: r.status === 0 ? P.PASS : P.FAIL, detail: r.status === 0 ? `0 errors in ${r.secs}s` : `${errs} error(s): ${tail(r.out.split('\n').filter((l) => /error TS/.test(l)).slice(0, 3).join('\n'), 3)}`, remedy: r.status === 0 ? '' : 'Fix the type errors; a declared option field missing here means server/tsconfig.scripts.json does not include src/engine/horseOptions/declared/*.opts.ts.', files: [] });
      }
    } else results.push({ id: 'acted-check', title: 'generator checks and server compiler', status: P.NOT_RUN, detail: 'server/node_modules/.bin/tsx is missing', remedy: '(cd server && npm ci --ignore-scripts --no-audit --no-fund)', files: [] });

    const reasons = (m) => {
      const by = {};
      for (const why of m.values()) by[why] = (by[why] ?? 0) + 1;
      return Object.entries(by).map(([k, v]) => `${v} ${k}`).join(', ');
    };
    for (const [id, map, bin, cwd, T] of [
      ['laws-server', sel.server, serverBin('vitest'), join(root, 'server'), 'targeted server laws for this option run green'],
      ['laws-root', sel.root, rootBin('vitest'), root, 'targeted root laws for this option run green'],
    ]) {
      if (map.size === 0) continue;
      if (!existsSync(bin)) {
        results.push({ id, title: T, status: P.NOT_RUN, detail: `${bin} is missing`, remedy: 'npm ci in that package', files: [] });
        continue;
      }
      const files = [...map.keys()];
      // a bounded pool (both vitest configs read VITEST_MAX_THREADS): the laws run beside other lanes' replays
      const r = run(bin, ['run', ...files], cwd, id, { VITEST_MAX_THREADS: a.workers });
      const s = vitestSummary(r.out);
      const ok = r.status === 0;
      results.push({
        id,
        title: T,
        status: ok ? P.PASS : P.FAIL,
        detail: `${files.length} file(s) (${reasons(map)}${sel.pinsSkipped ? '; source pins skipped by --no-pins' : ''}) in ${r.secs}s: ${s.files || tail(r.out, 2)}${ok ? '' : `; failing: ${s.failing.join(', ') || tail(r.out, 8)}`}`,
        remedy: ok ? '' : `Read the failure (cd ${cwd === root ? '.' : 'server'} && npx vitest run ${s.failing[0] ?? files[0]}); fix it at its source, never weaken the test.`,
        files: s.failing.map((f) => (cwd === root ? f : `server/${f}`)),
      });
    }
  }

  // ── the repo-wide laws on the merge with the current base (a law that landed on the base after this branch's last
  //    check run fails here, not on main after the merge: #13875 / #13899, 2026-12-21) ──
  if (!a.tests) results.push({ id: 'merged-laws', title: 'repo-wide laws on the merge with the current base', status: P.NOT_RUN, detail: '--no-tests given', remedy: 'Run without --no-tests before the push.', files: [] });
  else if (!base.ok) results.push({ id: 'merged-laws', title: 'repo-wide laws on the merge with the current base', status: P.NOT_RUN, detail: 'no base ref', remedy: 'pass --base', files: [] });
  else if (behind === 0) results.push(M.runMergedLaws({ root, where: root, label: `HEAD contains ${baseRef}`, run, workers: a.workers }));
  else if (!mergeTree) results.push({ id: 'merged-laws', title: 'repo-wide laws on the merge with the current base', status: P.NOT_RUN, detail: 'HEAD does not merge cleanly with the base (see base-merge)', remedy: `git merge ${baseRef}, then rerun.`, files: [] });
  else {
    let dir = null;
    try {
      dir = M.materializeTree(root, mergeTree, a.scratch ?? process.env.TMPDIR ?? undefined);
      results.push(M.runMergedLaws({ root, where: dir, label: `merge of HEAD and ${baseRef} ${base.out.slice(0, 12)}`, run, workers: a.workers }));
    } catch (e) {
      results.push({ id: 'merged-laws', title: 'repo-wide laws on the merge with the current base', status: P.NOT_RUN, detail: String(e?.message ?? e).slice(0, 300), remedy: `git merge ${baseRef} and rerun (the laws then run on the working tree).`, files: [] });
    } finally {
      if (dir) spawnSync('rm', ['-rf', dir]);
    }
  }

  // ── flag-off identity ──
  {
    const T = 'flag-off identity (0 differences with the option off)';
    const codeChanged = changed.some((f) => /^server\/src\/.*\.ts$/.test(f) && !/\.test\.ts$/.test(f));
    if (base.ok && !codeChanged) results.push({ id: 'flag-off', title: T, status: P.PASS, detail: 'no server source differs from the base: nothing to compare', remedy: '', files: [] });
    else if (a.runFlagOff) {
      const scratch = a.scratch ?? process.env.HORSE_FLAG_OFF_SCRATCH;
      const json = join(scratch ?? '/tmp', `preflight-flagoff-${process.pid}.json`);
      const r = scratch
        ? run('bash', [join(root, 'scripts/ops/horse-flag-off-check.sh'), base.out, 'HEAD', '--scratch', scratch, '--set', 'full', '--json', json], root, 'flag-off')
        : null;
      if (!r) results.push({ id: 'flag-off', title: T, status: P.NOT_RUN, detail: '--run-flag-off needs --scratch <dir on the external SSD>', remedy: '', files: [] });
      else {
        // Three answers: CLEAN, DIFFERENCES, UNKNOWN. A refusal (UNKNOWN) is NOT RUN with its reason, never a FAIL.
        const v = P.flagOffVerdict({ status: r.status, out: r.out });
        results.push({ id: 'flag-off', title: T, status: v.status, detail: `${v.verdict} (exit ${r.status} in ${r.secs}s): ${v.verdict === 'UNKNOWN' ? v.reason : tail(r.out, 2)}`, remedy: v.verdict === 'UNKNOWN' ? `The flag-off check gave no answer: ${v.reason}. Fix that and run it again; this is not a difference.` : v.status === P.PASS ? '' : 'A difference with the option off is a behaviour change: find it (the report groups by receipt) and gate it on the option.', files: [] });
      }
    } else if (a.flagOffReport) {
      const f = resolve(a.flagOffReport);
      const text = existsSync(f) ? readFileSync(f, 'utf8') : null;
      const headTime = Number(git(root, ['log', '-1', '--format=%ct', 'HEAD']).out) * 1000;
      const fresh = text !== null && statSync(f).mtimeMs >= headTime;
      const zero = text !== null && /(^|[^\d])0 differences\b|"differences"\s*:\s*0\b/.test(text);
      const v = text === null ? null : P.flagOffVerdict({ report: text });
      if (v && v.verdict === 'UNKNOWN') {
        results.push({ id: 'flag-off', title: T, status: P.NOT_RUN, detail: `the report says the check gave no answer (UNKNOWN): ${v.reason}`, remedy: 'Fix the cause and run the flag-off check again; an UNKNOWN report is not a difference.', files: [] });
      } else
      results.push({
        id: 'flag-off',
        title: T,
        status: zero && fresh ? P.PASS : P.FAIL,
        detail: text === null ? `${f} does not exist` : `${zero ? '0 differences' : 'no "0 differences" in the report'}; ${fresh ? 'written after the HEAD commit' : 'OLDER than the HEAD commit (stale)'}`,
        remedy: zero && fresh ? '' : `scripts/ops/horse-flag-off-check.sh ${baseRef ?? 'origin/main'} HEAD --scratch <dir> --set full --json <file>, then pass --flag-off-report <file>`,
        files: [],
      });
    } else
      results.push({ id: 'flag-off', title: T, status: P.NOT_RUN, detail: 'owed: server code changed and no report was given', remedy: `scripts/ops/horse-flag-off-check.sh ${baseRef ?? 'origin/main'} HEAD --scratch <dir on the external SSD> --set full --json <file> (about 4 minutes), then rerun with --flag-off-report <file>; or pass --run-flag-off --scratch <dir>.`, files: [] });
  }

  const order = { FAIL: 0, 'NOT RUN': 1, WARN: 2, PASS: 3 };
  results.sort((x, y) => order[x.status] - order[y.status]);
  header.push(`  ran in ${Math.round((Date.now() - t0) / 1000)}s`);
  header.push('');
  console.log(P.formatReport(results, { option, header }));
  if (a.json)
    writeFileSync(
      a.json,
      `${JSON.stringify({ schema: 'horse-option-preflight/v1', option, root, head, base: base.ok ? base.out : null, baseRef, mode: facts.mode, changed, tests: { server: Object.fromEntries(sel.server), root: Object.fromEntries(sel.root) }, results }, null, 2)}\n`
    );
  return results.some((r) => r.status === P.FAIL) ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`horse-option-preflight could not run: ${e?.stack ?? e}`);
    process.exit(2);
  }
);
