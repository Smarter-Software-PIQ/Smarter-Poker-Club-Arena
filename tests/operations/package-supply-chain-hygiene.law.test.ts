/**
 * LAW: package manifests carry no floating tags and no install lifecycle hooks.
 * ===========================================================================
 * Supply-chain hygiene (2026-12-12):
 *   1. No tracked `package.json` may declare floating dependency tags
 *      (`latest`, `*`, `next`, `canary`, empty string, or unpinned URLs/git
 *      refs) in dependencies, devDependencies, optionalDependencies,
 *      peerDependencies or overrides.
 *   2. No tracked `package.json` may declare npm install lifecycle scripts
 *      (`preinstall`, `install`, `postinstall`, `preuninstall`, `postuninstall`),
 *      which execute arbitrary code automatically on dependency install.
 *
 * Registry: docs/laws.d/package-supply-chain-hygiene.md
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '../..');
const DEP_SECTIONS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
] as const;
const FORBIDDEN_LIFECYCLE_SCRIPTS = [
  'preinstall',
  'install',
  'postinstall',
  'preuninstall',
  'postuninstall',
] as const;
const FLOATING_SPEC_RE = /^(?:|\*|latest|next|canary|beta|alpha|rc|x|X|\*\.x|\*\.X)$/i;
const UNPINNED_REMOTE_RE = /^(?:git\+|https?:\/\/|github:|gitlab:|bitbucket:)/i;

function trackedPackageJsonFiles(): string[] {
  return execFileSync('git', ['ls-files', '--', 'package.json', '*package.json'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function collectOverrideSpecs(
  obj: Record<string, unknown>,
  prefix: string,
  out: Array<{ key: string; spec: string }>
): void {
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      out.push({ key: path, spec: v });
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      collectOverrideSpecs(v as Record<string, unknown>, path, out);
    }
  }
}

describe('LAW - package manifests pin dependencies and ban install lifecycle hooks', () => {
  const files = trackedPackageJsonFiles();

  it('finds the root and engine package manifests', () => {
    expect(files).toContain('package.json');
    expect(files).toContain('server/package.json');
  });

  it.each(files)('%s has no floating version tags or unpinned remote URLs', (relPath) => {
    const pkg = JSON.parse(readFileSync(join(ROOT, relPath), 'utf8')) as Record<string, unknown>;
    const violations: string[] = [];

    for (const section of DEP_SECTIONS) {
      const deps = pkg[section];
      if (!deps || typeof deps !== 'object') continue;
      for (const [name, rawSpec] of Object.entries(deps as Record<string, unknown>)) {
        const spec = String(rawSpec ?? '').trim();
        if (FLOATING_SPEC_RE.test(spec) || UNPINNED_REMOTE_RE.test(spec)) {
          violations.push(`${section}.${name} = ${JSON.stringify(rawSpec)}`);
        }
      }
    }

    if (pkg.overrides && typeof pkg.overrides === 'object') {
      const specs: Array<{ key: string; spec: string }> = [];
      collectOverrideSpecs(pkg.overrides as Record<string, unknown>, 'overrides', specs);
      for (const { key, spec } of specs) {
        const trimmed = spec.trim();
        if (FLOATING_SPEC_RE.test(trimmed) || UNPINNED_REMOTE_RE.test(trimmed)) {
          violations.push(`${key} = ${JSON.stringify(spec)}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it.each(files)('%s defines no forbidden install lifecycle scripts', (relPath) => {
    const pkg = JSON.parse(readFileSync(join(ROOT, relPath), 'utf8')) as {
      scripts?: Record<string, unknown>;
    };
    const scripts = pkg.scripts ?? {};
    const offenders = FORBIDDEN_LIFECYCLE_SCRIPTS.filter((hook) =>
      Object.prototype.hasOwnProperty.call(scripts, hook)
    );
    expect(offenders).toEqual([]);
  });
});
