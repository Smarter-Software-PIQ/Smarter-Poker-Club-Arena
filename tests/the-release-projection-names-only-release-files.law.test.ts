/**
 * LAW: the release-control projection hashes exactly the server/scripts files
 * the release reaches; nothing else under server/scripts can change it.
 *
 * Background. `projection(sha)` in scripts/ci/read-engine-prequalification.py
 * must be equal between a certified commit and the control commit or the
 * selector refuses the certificate ("qualification inputs differ from selected
 * control"). Until 2026-12-26 it hashed the whole of server/scripts minus a
 * deny-list of research families, so a script nobody had listed was a release
 * control by default, and an edit to one stranded every certificate:
 *   - O31, 2026-11-26 07:15 Chicago: #12085 edited the Horse research league
 *     server/scripts/oop-reraise-range/league.ts; the 10:00 cycle had nothing
 *     to ship. The fix added that family to the deny-list.
 *   - 2026-12-26, the 07:00 Chicago cycle: readiness refused 1db4df7ac88f with
 *     "CONTROL_INPUTS mismatch vs origin/main (RC=3):
 *     server/scripts/plo6-equity-scale.ts", a PLO6 table generator that no
 *     release surface reads, because nobody had added it to the deny-list.
 * The cause was the default, not a missing entry: a deny-list fails closed at
 * RELEASE time (an unknown script stops a cutover), the most expensive moment
 * to learn about it. The projection now reads an allow-list,
 * RELEASE_SERVER_SCRIPTS, and this law moves the fail-closed point to the pull
 * request that creates the reach:
 *   (a) every server/scripts file reached from the release surfaces (the four
 *       release workflows, server/Dockerfile, server/standby, the lifecycle
 *       scripts of server/package.json the qualification runs, the explicit
 *       CONTROL_INPUTS files and every scripts/ci, scripts/release or .github
 *       helper they name, transitively) is in RELEASE_SERVER_SCRIPTS, or this
 *       law fails naming the file and the surface that reached it;
 *   (b) RELEASE_SERVER_SCRIPTS names nothing the walk does not reach (a stale
 *       entry would quietly widen the projection again) and equals the closure;
 *   (c) on a real git repository, a commit adding or editing an unreached
 *       server/scripts file leaves projection() unchanged, and a commit to a
 *       listed release script changes it;
 *   (d) on a fixture tree, a release script that newly names an unlisted
 *       script is refused by the same verdict (a) applies, with the add-it
 *       instruction, so the failure mode is itself proven.
 * Pure test files stay outside by the earlier O4 rule and are not walked.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(__dirname, '..');
const PREQUAL_REL = 'scripts/ci/read-engine-prequalification.py';

const RELEASE_WORKFLOWS = [
  '.github/workflows/stage-engine-release.yml',
  '.github/workflows/auto-deploy-hetzner.yml',
  '.github/workflows/backup-engine.yml',
  '.github/workflows/engine-release-prequalification.yml',
];

/** npm lifecycle names the qualification can run: `npm ci`, `npm run build`, `npm test`. */
const QUALIFICATION_NPM_SCRIPTS = [
  'preinstall',
  'install',
  'postinstall',
  'prepare',
  'prebuild',
  'build',
  'postbuild',
  'pretest',
  'test',
  'posttest',
];

/** Files that are read as data and cannot run or import a script themselves. */
const DATA_FILE = /\.(json|md|sql|txt|csv|schema|lock|cc|node)$/;

interface Constants {
  CONTROL_INPUTS: string[];
  RELEASE_SERVER_SCRIPTS: string[];
  PURE_TEST_FILE_SUFFIXES: string[];
  stripLineRanges: Array<[number, number]>;
}

function readConstants(): Constants {
  const py = [
    'import ast, json, pathlib, sys',
    'tree = ast.parse(pathlib.Path(sys.argv[1]).read_text(encoding="utf-8"))',
    'wanted = {"CONTROL_INPUTS", "RELEASE_SERVER_SCRIPTS", "PURE_TEST_FILE_SUFFIXES"}',
    'found, ranges = {}, []',
    'for node in tree.body:',
    '    if isinstance(node, ast.Assign):',
    '        for target in node.targets:',
    '            if isinstance(target, ast.Name) and target.id in wanted:',
    '                found[target.id] = list(ast.literal_eval(node.value))',
    '                if target.id == "RELEASE_SERVER_SCRIPTS":',
    '                    ranges.append([node.lineno, node.end_lineno])',
    'assert set(found) == wanted, sorted(wanted - set(found))',
    'found["stripLineRanges"] = ranges',
    'print(json.dumps(found))',
  ].join('\n');
  const res = spawnSync('python3', ['-B', '-c', py, join(ROOT, PREQUAL_REL)], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 15000,
  });
  expect(res.status, res.stderr || res.stdout).toBe(0);
  return JSON.parse(res.stdout) as Constants;
}

function tracked(root: string, ...paths: string[]): string[] {
  const res = spawnSync('git', ['ls-files', '-z', '--', ...paths], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  expect(res.status, res.stderr).toBe(0);
  return res.stdout.split('\0').filter(Boolean).sort();
}

function isPureTest(path: string, suffixes: string[]): boolean {
  const name = basename(path);
  if (suffixes.some((suffix) => name.endsWith(suffix) && name.length > suffix.length)) return true;
  return name.startsWith('test_') && name.endsWith('.py') && name.length > 'test_.py'.length;
}

/** Mirrors _is_server_script_outside_release in read-engine-prequalification.py. */
function isOutsideRelease(path: string, constants: Constants): boolean {
  return path.startsWith('server/scripts/') && !constants.RELEASE_SERVER_SCRIPTS.includes(path);
}

function tokensOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const match of text.matchAll(/[A-Za-z0-9_@./-]+/g)) {
    const token = match[0].replace(/^[./]+/, '').replace(/[.]+$/, '');
    if (token) out.add(token);
  }
  return out;
}

function surfaceText(root: string, path: string, constants: Constants): string {
  const text = readFileSync(join(root, path), 'utf8');
  if (path === PREQUAL_REL) {
    // The allow-list names the release scripts; naming them there is not a
    // use, or the walk would reach every listed script because it is listed.
    return text
      .split('\n')
      .map((line, index) =>
        constants.stripLineRanges.some(([a, b]) => index + 1 >= a && index + 1 <= b) ? '' : line
      )
      .join('\n');
  }
  if (path === 'server/package.json') {
    const scripts = (JSON.parse(text).scripts ?? {}) as Record<string, string>;
    return QUALIFICATION_NPM_SCRIPTS.map((name) => scripts[name] ?? '').join('\n');
  }
  return text;
}

/** Every repository file the release surfaces reach, with the surface that named it. */
function releaseClosure(constants: Constants, root = ROOT): Map<string, string> {
  const serverScripts = tracked(root, 'server/scripts');
  const helpers = tracked(root, 'scripts', '.github/actions', '.github/scripts');
  const helperSet = new Set(helpers);
  const scriptDirs = new Map<string, string[]>();
  for (const file of serverScripts) {
    const rel = file.slice('server/scripts/'.length);
    if (rel.includes('/')) {
      const dir = rel.split('/')[0];
      scriptDirs.set(dir, [...(scriptDirs.get(dir) ?? []), file]);
    }
  }

  const reached = new Map<string, string>();
  const queue: string[] = [];
  const add = (path: string, via: string) => {
    if (!reached.has(path)) {
      reached.set(path, via);
      queue.push(path);
    }
  };
  for (const start of [
    ...RELEASE_WORKFLOWS,
    'server/Dockerfile',
    'server/package.json',
    ...tracked(root, 'server/standby'),
    ...constants.CONTROL_INPUTS.filter((entry) => helperSet.has(entry)),
  ]) {
    add(start, 'release root');
  }

  while (queue.length > 0) {
    const current = queue.pop() as string;
    // A pure test proves a script; it is not a step of the release.
    if (
      current.startsWith('server/scripts/') &&
      isPureTest(current, constants.PURE_TEST_FILE_SUFFIXES)
    ) {
      continue;
    }
    // A data file is read, never run: what it lists is an inventory, not a step.
    if (current !== 'server/package.json' && DATA_FILE.test(current)) continue;
    const tokens = tokensOf(surfaceText(root, current, constants));
    const names = new Set<string>();
    for (const token of tokens) names.add(token.slice(token.lastIndexOf('/') + 1));
    for (const file of serverScripts) {
      if (names.has(basename(file))) add(file, current);
    }
    // A whole directory named as scripts/<dir>, or as <dir>/... from a sibling script.
    const sibling = dirname(current) === 'server/scripts';
    for (const [dir, files] of scriptDirs) {
      const named = [...tokens].some(
        (token) =>
          token === `scripts/${dir}` ||
          token.includes(`scripts/${dir}/`) ||
          token.endsWith(`scripts/${dir}`) ||
          (sibling && (token === dir || token.startsWith(`${dir}/`)))
      );
      if (named) for (const file of files) add(file, current);
    }
    const sameDir = dirname(current);
    for (const token of tokens) {
      if (helperSet.has(token)) add(token, current);
      const beside = `${sameDir}/${token}`;
      if (!token.includes('/') && helperSet.has(beside)) add(beside, current);
    }
  }
  return reached;
}

/**
 * The verdict (a) and (b) apply: which reached scripts the allow-list lacks,
 * and which listed scripts nothing reaches, each with the instruction an
 * author needs. Empty `problems` is the only passing answer.
 */
function allowListVerdict(
  closure: Map<string, string>,
  constants: Constants
): { reached: string[]; problems: string[] } {
  const reached = [...closure.keys()]
    .filter((path) => path.startsWith('server/scripts/'))
    .filter((path) => !isPureTest(path, constants.PURE_TEST_FILE_SUFFIXES))
    .sort();
  const problems: string[] = [];
  for (const path of reached) {
    if (isOutsideRelease(path, constants)) {
      problems.push(
        `${path} is reached by the release route (named by ${closure.get(path)}) but is not in ` +
          `RELEASE_SERVER_SCRIPTS: add it to RELEASE_SERVER_SCRIPTS in ${PREQUAL_REL} (sorted) ` +
          'in this pull request, or projection() will not hash it.'
      );
    }
  }
  for (const path of constants.RELEASE_SERVER_SCRIPTS) {
    if (!reached.includes(path)) {
      problems.push(
        `${path} is in RELEASE_SERVER_SCRIPTS but no release surface reaches it: remove it ` +
          `from ${PREQUAL_REL}, or an edit to it will strand every certified build.`
      );
    }
  }
  return { reached, problems };
}

describe('the release projection hashes exactly the release-reached server/scripts files', () => {
  const constants = readConstants();
  const closure = releaseClosure(constants);
  const verdict = allowListVerdict(closure, constants);

  it('(a) every server/scripts file the release surfaces reach is in RELEASE_SERVER_SCRIPTS', () => {
    expect(constants.CONTROL_INPUTS).toContain('server/scripts');
    expect(constants.CONTROL_INPUTS).toContain('server/src/maintenance');
    for (const workflow of RELEASE_WORKFLOWS) {
      expect(constants.CONTROL_INPUTS).toContain(workflow);
      expect(existsSync(join(ROOT, workflow)), workflow).toBe(true);
    }
    // The walk is alive: it finds the transaction and what the transaction runs.
    expect(verdict.reached).toContain('server/scripts/engine-release-transaction.sh');
    expect(verdict.reached).toContain('server/scripts/install-engine-supervisor.sh');
    expect(verdict.reached).toContain('server/scripts/engine-release-seal.py');
    expect(verdict.reached).toContain('server/scripts/engine-release-activation-floor.py');
    expect(verdict.reached.length).toBeGreaterThan(40);
    expect(
      verdict.problems.filter((line) => line.includes('is reached by the release route')),
      'A script the release route reaches is missing from the allow-list.'
    ).toEqual([]);
  });

  it('(b) RELEASE_SERVER_SCRIPTS is sorted, unique, tracked, test-free and equals the closure', () => {
    const list = constants.RELEASE_SERVER_SCRIPTS;
    expect(list.length).toBeGreaterThan(40);
    expect([...list].sort()).toEqual(list);
    expect(new Set(list).size).toBe(list.length);
    const trackedScripts = new Set(tracked(ROOT, 'server/scripts'));
    for (const path of list) {
      expect(path.startsWith('server/scripts/'), path).toBe(true);
      expect(trackedScripts.has(path), `listed release script is not tracked: ${path}`).toBe(true);
      expect(isPureTest(path, constants.PURE_TEST_FILE_SUFFIXES), path).toBe(false);
    }
    expect(verdict.problems).toEqual([]);
    expect(list).toEqual(verdict.reached);

    // The two scripts that cost a cycle are outside the projection, by the rule.
    for (const incident of [
      'server/scripts/plo6-equity-scale.ts',
      'server/scripts/oop-reraise-range/league.ts',
      'server/scripts/opponent-hud-build.ts',
    ]) {
      expect(trackedScripts.has(incident), incident).toBe(true);
      expect(isOutsideRelease(incident, constants), incident).toBe(true);
    }
  });

  it('(c) an unreached server/scripts file never changes projection(); a listed release script does', () => {
    const repo = mkdtempSync(join(tmpdir(), 'projection-allow-list-'));
    const git = (...args: string[]) => {
      const res = spawnSync(
        'git',
        [
          '-c',
          'user.name=law',
          '-c',
          'user.email=law@example.invalid',
          '-c',
          'commit.gpgsign=false',
          ...args,
        ],
        { cwd: repo, encoding: 'utf8' }
      );
      expect(res.status, `git ${args.join(' ')}: ${res.stderr}`).toBe(0);
      return res.stdout.trim();
    };
    const write = (path: string, body: string) => {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), body);
    };
    const commit = (message: string) => {
      git('add', '-A');
      git('commit', '-q', '--no-verify', '-m', message);
      return git('rev-parse', 'HEAD');
    };
    try {
      git('init', '-q');
      for (const entry of constants.CONTROL_INPUTS) {
        if (!entry.startsWith('server/')) write(entry, `fixture ${entry}\n`);
      }
      write('server/src/maintenance/maintenanceSchedulePolicy.json', '{}\n');
      write('server/scripts/engine-release-transaction.sh', '#!/usr/bin/env bash\n');
      write('server/scripts/engine-release-seal.py', '# seal\n');
      write('server/scripts/plo6-equity-scale.ts', 'export {};\n');
      write('server/scripts/oop-reraise-range/league.ts', 'export {};\n');
      const base = commit('base');

      // The 2026-12-26 07:00 incident and the O31 incident, replayed.
      write('server/scripts/plo6-equity-scale.ts', 'export const scale = 2;\n');
      write('server/scripts/oop-reraise-range/league.ts', 'export const b = 2;\n');
      const research = commit('research scripts only');

      // A script nobody has classified: no release surface names it.
      write('server/scripts/brand-new-unknown-script.ts', 'export const c = 3;\n');
      write('server/scripts/new-family/deep/tool.py', 'print(1)\n');
      const unknown = commit('a brand new unreached script');

      write('server/scripts/engine-release-transaction.sh', '#!/usr/bin/env bash\ntrue\n');
      const release = commit('release transaction');

      const py = [
        'import importlib.util, json, sys',
        'spec = importlib.util.spec_from_file_location("reader", sys.argv[1])',
        'reader = importlib.util.module_from_spec(spec)',
        'spec.loader.exec_module(reader)',
        'print(json.dumps([[reader.projection(sha), reader.projection(sha, release_authority=True)] for sha in sys.argv[2:]]))',
      ].join('\n');
      const res = spawnSync(
        'python3',
        ['-B', '-c', py, join(ROOT, PREQUAL_REL), base, research, unknown, release],
        { cwd: repo, encoding: 'utf8', timeout: 30000 }
      );
      expect(res.status, res.stderr || res.stdout).toBe(0);
      const [atBase, atResearch, atUnknown, atRelease] = JSON.parse(res.stdout) as string[][];

      expect(atBase[0]).toContain('server/scripts/engine-release-transaction.sh');
      expect(atBase[0]).toContain('server/scripts/engine-release-seal.py');
      expect(atBase[0]).not.toContain('plo6-equity-scale');
      expect(atBase[0]).not.toContain('oop-reraise-range');
      expect(atResearch[0]).toEqual(atBase[0]);
      expect(atResearch[1]).toEqual(atBase[1]);
      expect(atUnknown[0]).toEqual(atBase[0]);
      expect(atUnknown[1]).toEqual(atBase[1]);
      expect(atUnknown[0]).not.toContain('brand-new-unknown-script');
      expect(atRelease[0]).not.toEqual(atUnknown[0]);
      expect(atRelease[1]).not.toEqual(atUnknown[1]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 60000);

  it('(d) a release surface that newly reaches an unlisted script is refused, naming it and the fix', () => {
    const repo = mkdtempSync(join(tmpdir(), 'projection-new-reach-'));
    const write = (path: string, body: string) => {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), body);
    };
    try {
      expect(spawnSync('git', ['init', '-q'], { cwd: repo }).status).toBe(0);
      for (const workflow of RELEASE_WORKFLOWS) write(workflow, 'name: fixture\n');
      write(
        '.github/workflows/stage-engine-release.yml',
        'steps:\n  - run: bash server/scripts/engine-release-transaction.sh\n'
      );
      write('server/Dockerfile', 'FROM scratch\n');
      write('server/package.json', '{"scripts":{"test":"vitest run"}}\n');
      // The transaction now runs a helper that has never been listed.
      write(
        'server/scripts/engine-release-transaction.sh',
        '#!/usr/bin/env bash\npython3 scripts/engine-release-new-proof.py\n'
      );
      write('server/scripts/engine-release-new-proof.py', 'print("proof")\n');
      write('server/scripts/plo6-equity-scale.ts', 'export {};\n');
      expect(spawnSync('git', ['add', '-A'], { cwd: repo }).status).toBe(0);

      const fixture: Constants = {
        ...constants,
        RELEASE_SERVER_SCRIPTS: ['server/scripts/engine-release-transaction.sh'],
      };
      const refused = allowListVerdict(releaseClosure(fixture, repo), fixture);
      expect(refused.reached).toEqual([
        'server/scripts/engine-release-new-proof.py',
        'server/scripts/engine-release-transaction.sh',
      ]);
      expect(refused.problems).toHaveLength(1);
      expect(refused.problems[0]).toContain('server/scripts/engine-release-new-proof.py');
      expect(refused.problems[0]).toContain('server/scripts/engine-release-transaction.sh');
      expect(refused.problems[0]).toContain(`add it to RELEASE_SERVER_SCRIPTS in ${PREQUAL_REL}`);

      // A listed script nothing reaches is refused too, with the remove instruction.
      const stale: Constants = {
        ...constants,
        RELEASE_SERVER_SCRIPTS: [
          'server/scripts/engine-release-new-proof.py',
          'server/scripts/engine-release-transaction.sh',
          'server/scripts/plo6-equity-scale.ts',
        ],
      };
      const staleVerdict = allowListVerdict(releaseClosure(stale, repo), stale);
      expect(staleVerdict.problems).toHaveLength(1);
      expect(staleVerdict.problems[0]).toContain('server/scripts/plo6-equity-scale.ts');
      expect(staleVerdict.problems[0]).toContain('no release surface reaches it: remove it');

      // Listing it is the whole fix.
      const fixed: Constants = {
        ...constants,
        RELEASE_SERVER_SCRIPTS: [
          'server/scripts/engine-release-new-proof.py',
          'server/scripts/engine-release-transaction.sh',
        ],
      };
      expect(allowListVerdict(releaseClosure(fixed, repo), fixed).problems).toEqual([]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 60000);
});
