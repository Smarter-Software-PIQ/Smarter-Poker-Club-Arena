/**
 * LAW: the server/scripts files outside RELEASE_SERVER_SCRIPTS are never
 * referenced by any engine release surface, so projection() can leave them
 * out, and server/scripts stays a CONTROL_INPUTS directory.
 *
 * Background (O9, 2026-11-22; allow-list since 2026-12-26):
 * Edits to offline HUD/horse/benchmark/probe/generator scripts under
 * server/scripts/ (opponent-hud-build.ts, opponent-hud-asof.ts,
 * opponent-hud-dump.ts) twice falsely disqualified certified engine candidates
 * with RC=3 ("qualification inputs differ from selected control"). O9 answered
 * with a deny-list; O31 and the 2026-12-26 07:00 cycle (plo6-equity-scale.ts)
 * showed a deny-list always trails the next research script. projection() now
 * hashes only the allow-list RELEASE_SERVER_SCRIPTS, which
 * tests/the-release-projection-names-only-release-files.law.test.ts proves
 * equal to the transitive release closure.
 *
 * This law is the second, independent witness with a different scanner (a
 * direct whole-word reference search, no transitive walk):
 *   1. server/scripts stays in CONTROL_INPUTS and every top-level literal
 *      constant stays ast.literal_eval-parseable (PR #11732 compatibility).
 *   2. Zero server/scripts files outside RELEASE_SERVER_SCRIPTS are referenced
 *      anywhere across the engine release surfaces (workflows,
 *      server/Dockerfile, server/standby/**, scripts/ci release helpers, and
 *      every listed release script).
 *   3. The scripts the cutover itself runs stay listed, and
 *      tests/operations/engine-prequalification.test.py passes.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(__dirname, '..');
const PREQUAL_REL = 'scripts/ci/read-engine-prequalification.py';
const PREQUAL_PATH = join(ROOT, PREQUAL_REL);

interface ParsedConstants {
  CONTROL_INPUTS: string[];
  CONTROL_INPUT_TEST_EXCLUDED_DIRS: string[];
  PURE_TEST_FILE_SUFFIXES: string[];
  RELEASE_SERVER_SCRIPTS: string[];
  stripLineRanges: Array<[number, number]>;
}

function parsePrequalConstantsViaAst(): ParsedConstants {
  const py = [
    'import ast, json, pathlib, sys',
    'src = pathlib.Path(sys.argv[1]).read_text(encoding="utf-8")',
    'tree = ast.parse(src)',
    'wanted = {',
    '    "CONTROL_INPUTS",',
    '    "CONTROL_INPUT_TEST_EXCLUDED_DIRS",',
    '    "PURE_TEST_FILE_SUFFIXES",',
    '    "RELEASE_SERVER_SCRIPTS",',
    '}',
    'found = {}',
    'ranges = []',
    'for node in tree.body:',
    '    if isinstance(node, ast.Assign):',
    '        for target in node.targets:',
    '            if isinstance(target, ast.Name) and target.id in wanted:',
    '                found[target.id] = list(ast.literal_eval(node.value))',
    '                if target.id == "RELEASE_SERVER_SCRIPTS":',
    '                    ranges.append([node.lineno, node.end_lineno])',
    'missing = sorted(wanted - set(found))',
    'assert not missing, f"missing AST literal constants: {missing}"',
    'found["stripLineRanges"] = ranges',
    'print(json.dumps(found))',
  ].join('\n');

  const res = spawnSync('python3', ['-B', '-c', py, PREQUAL_PATH], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 15000,
  });
  expect(res.status, res.stderr || res.stdout).toBe(0);
  return JSON.parse(res.stdout) as ParsedConstants;
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(relative(ROOT, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

function listMatchingPrefixFiles(dirRel: string, prefixes: string[]): string[] {
  const dir = join(ROOT, dirRel);
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (prefixes.some((prefix) => entry.name.startsWith(prefix))) {
      out.push(`${dirRel}/${entry.name}`);
    }
  }
  return out.sort();
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripLineRanges(source: string, ranges: Array<[number, number]>): string {
  const lines = source.split('\n');
  return lines
    .map((line, index) => {
      const lineNo = index + 1;
      const inRange = ranges.some(([start, end]) => lineNo >= start && lineNo <= end);
      return inRange ? '' : line;
    })
    .join('\n');
}

function isOutsideRelease(relPath: string, releaseScripts: string[]): boolean {
  return relPath.startsWith('server/scripts/') && !releaseScripts.includes(relPath);
}

function isPureTestName(relPath: string, suffixes: string[]): boolean {
  const name = basename(relPath);
  if (suffixes.some((suffix) => name.endsWith(suffix) && name.length > suffix.length)) return true;
  return name.startsWith('test_') && name.endsWith('.py') && name.length > 'test_.py'.length;
}

describe('server scripts outside RELEASE_SERVER_SCRIPTS never enter release surfaces (O9, allow-list)', () => {
  const constants = parsePrequalConstantsViaAst();
  const allServerScripts = walkFiles(join(ROOT, 'server/scripts'));
  const unlistedScripts = allServerScripts.filter(
    (relPath) =>
      isOutsideRelease(relPath, constants.RELEASE_SERVER_SCRIPTS) &&
      !isPureTestName(relPath, constants.PURE_TEST_FILE_SUFFIXES)
  );

  it('keeps server/scripts, manifest, and workflows in CONTROL_INPUTS and preserves AST-parseable literal constants', () => {
    expect(constants.CONTROL_INPUTS).toContain('server/scripts');
    expect(constants.CONTROL_INPUTS).toContain('server/src/maintenance');
    expect(constants.CONTROL_INPUTS).toContain('scripts/ci/recorded-migrations.manifest.json');
    expect(constants.CONTROL_INPUTS).toContain(
      '.github/workflows/engine-release-prequalification.yml'
    );
    expect(constants.CONTROL_INPUTS).toContain('.github/workflows/stage-engine-release.yml');
    expect(constants.CONTROL_INPUTS).toContain('.github/workflows/auto-deploy-hetzner.yml');
    expect(constants.CONTROL_INPUTS).toContain('.github/workflows/backup-engine.yml');

    expect(constants.CONTROL_INPUT_TEST_EXCLUDED_DIRS).toEqual([
      'server/scripts/',
      'server/src/maintenance/',
    ]);
    expect(constants.PURE_TEST_FILE_SUFFIXES.length).toBeGreaterThan(0);

    expect(constants.RELEASE_SERVER_SCRIPTS.length).toBeGreaterThan(40);
    for (const listed of constants.RELEASE_SERVER_SCRIPTS) {
      expect(
        listed.startsWith('server/scripts/'),
        `listed path outside server/scripts/: ${listed}`
      ).toBe(true);
      expect(existsSync(join(ROOT, listed)), `listed release script missing: ${listed}`).toBe(true);
    }
    // The O9, O31 and 2026-12-26 incident scripts are outside the projection.
    for (const incident of [
      'server/scripts/opponent-hud-asof.ts',
      'server/scripts/opponent-hud-build.ts',
      'server/scripts/opponent-hud-dump.ts',
      'server/scripts/oop-reraise-range/league.ts',
      'server/scripts/plo6-equity-scale.ts',
    ]) {
      expect(unlistedScripts).toContain(incident);
    }
  });

  it('lists every script the cutover itself runs', () => {
    const cutoverScripts = [
      'server/scripts/build-engine-image.sh',
      'server/scripts/collect-monitoring-health.sh',
      'server/scripts/engine-release-activation-floor.py',
      'server/scripts/engine-release-database-proof.py',
      'server/scripts/engine-release-inflight-hands.py',
      'server/scripts/engine-release-installed-migrations.py',
      'server/scripts/engine-release-intake.sh',
      'server/scripts/engine-release-recover.sh',
      'server/scripts/engine-release-seal.py',
      'server/scripts/engine-release-transaction.sh',
      'server/scripts/engine-release-window-doors.py',
      'server/scripts/engine-supervisor.sh',
      'server/scripts/install-engine-supervisor.sh',
      'server/scripts/launch-engine-release.sh',
      'server/scripts/legacy-engine-checkpoint.sh',
      'server/scripts/observe-engine-release.sh',
      'server/scripts/prewarm-engine-image.sh',
      'server/scripts/retain-engine-images.sh',
      'server/scripts/verify-recovery-stack.sh',
    ];
    const missing = cutoverScripts.filter(
      (path) => !constants.RELEASE_SERVER_SCRIPTS.includes(path)
    );
    expect(missing).toEqual([]);
  });

  it('proves ZERO unlisted scripts are referenced by any engine release surface', () => {
    const releaseSurfaces = new Set<string>([
      '.github/workflows/auto-deploy-hetzner.yml',
      '.github/workflows/stage-engine-release.yml',
      '.github/workflows/backup-engine.yml',
      '.github/workflows/engine-release-prequalification.yml',
      'server/Dockerfile',
    ]);

    for (const file of walkFiles(join(ROOT, 'server/standby'))) {
      releaseSurfaces.add(file);
    }
    for (const file of listMatchingPrefixFiles('scripts/ci', [
      'select-daily-engine',
      'read-engine-prequalification',
      'prestage-engine-image',
      'check-engine-doors-exist',
      'window-migration-doors',
    ])) {
      releaseSurfaces.add(file);
    }
    for (const file of constants.RELEASE_SERVER_SCRIPTS) {
      releaseSurfaces.add(file);
    }

    expect(releaseSurfaces.size).toBeGreaterThan(25);
    expect(unlistedScripts.length).toBeGreaterThan(50);

    const violations: string[] = [];
    for (const surface of [...releaseSurfaces].sort()) {
      const fullPath = join(ROOT, surface);
      expect(
        existsSync(fullPath) && statSync(fullPath).isFile(),
        `missing release surface: ${surface}`
      ).toBe(true);
      let content = readFileSync(fullPath, 'utf8');
      if (surface === PREQUAL_REL) {
        content = stripLineRanges(content, constants.stripLineRanges);
      }
      for (const unlisted of unlistedScripts) {
        const serverRel = unlisted.replace(/^server\//, '');
        const base = basename(unlisted);
        const tokenRe = new RegExp(`(?<![A-Za-z0-9._-])${escapeRegex(base)}(?![A-Za-z0-9._-])`);
        if (content.includes(unlisted) || content.includes(serverRel) || tokenRe.test(content)) {
          violations.push(
            `${surface} references ${unlisted}, which RELEASE_SERVER_SCRIPTS does not list: ` +
              `add it to ${PREQUAL_REL}`
          );
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('passes the Python engine-prequalification regression suite including the projection checks', () => {
    const res = spawnSync('python3', ['-B', 'tests/operations/engine-prequalification.test.py'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30000,
    });
    expect(res.status, res.stderr || res.stdout).toBe(0);
  }, 30000);
});
