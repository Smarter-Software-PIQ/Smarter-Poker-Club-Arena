#!/usr/bin/env node
/**
 * PR METADATA ADVISORY (2026-12-23).
 *
 * Read-only, zero-network helper run after `scripts/agent-push.sh` verifies a
 * branch push. Inspects the branch's changed files against `ops/ownership.json`
 * (locked areas) and the sensitive paths of `.github/CODEOWNERS`, read with the
 * required check's own functions (2026-12-26: a second list here knew only
 * `.github/`, and told a migration's author no gate applied), so agents include required
 * `Lane:` and `## Security review:` lines on the first PR open instead of
 * waiting 15-20 minutes for CI to fail and re-run.
 *
 * Pure advisory: never mutates state and never exits non-zero on findings.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseCodeowners, sensitiveTouches } from './check-sensitive-paths-reviewed.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function globToRegExp(pattern) {
  const clean = pattern.replace(/^\/+/, '');
  let re = '^';
  let i = 0;
  while (i < clean.length) {
    if (clean[i] === '*' && clean[i + 1] === '*') {
      re += '.*';
      i += 2;
      if (clean[i] === '/') i += 1;
    } else if (clean[i] === '*') {
      re += '[^/]*';
      i += 1;
    } else {
      re += clean[i].replace(/[.+^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }
  return new RegExp(`${re}$`);
}

function loadOwnership(rootDir = ROOT) {
  const p = join(rootDir, 'ops/ownership.json');
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

export function analyzePrMetadata(changedFiles, { rootDir = ROOT } = {}) {
  const files = (changedFiles ?? []).map((f) => String(f).replace(/^\/+/, '')).filter(Boolean);
  const lockedLanes = new Set();
  const lockedHits = [];

  const ownership = loadOwnership(rootDir);
  if (ownership && Array.isArray(ownership.areas)) {
    const compiled = ownership.areas.map((a) => ({
      lane: a.lane,
      locked: Boolean(a.locked),
      res: (a.paths ?? []).map(globToRegExp),
    }));
    for (const file of files) {
      const hit = compiled.find((a) => a.res.some((r) => r.test(file)));
      if (hit && hit.locked) {
        lockedLanes.add(hit.lane);
        lockedHits.push({ file, lane: hit.lane });
      }
    }
  }

  const register = join(rootDir, '.github/CODEOWNERS');
  const registerRead = existsSync(register);
  const sensitiveHits = registerRead
    ? sensitiveTouches(files, parseCodeowners(readFileSync(register, 'utf8'))).map((h) => h.file)
    : [];
  const needsSecurityReview = sensitiveHits.length > 0;
  const requiredLanes = [...lockedLanes].sort();

  const lines = [];
  if (requiredLanes.length > 0) {
    lines.push(
      `[pr-advisory] LOCKED ownership area touched (${lockedHits
        .map((h) => h.file)
        .slice(0, 3)
        .join(', ')}): include \`Lane: ${requiredLanes[0]}\` in the PR description.`
    );
  }
  if (needsSecurityReview) {
    lines.push(
      `[pr-advisory] Sensitive path touched (${sensitiveHits.slice(0, 3).join(', ')}): include a \`Security review:\` section in the commit message. The pull request is opened from it.`
    );
  }
  if (!registerRead) {
    lines.push(
      '[pr-advisory] Could not read .github/CODEOWNERS, so whether a `## Security review:` section is needed is unknown.'
    );
  }
  if (requiredLanes.length === 0 && registerRead && !needsSecurityReview && files.length > 0) {
    lines.push(
      `[pr-advisory] No locked ownership or sensitive path touched; arm \`gh pr merge --squash --auto --delete-branch\` once the PR is open.`
    );
  }

  // The full suite ran again on every push to unfinished work (2026-12-30).
  if (files.length > 0) {
    lines.push(
      '[pr-advisory] Going to push again? Open it with `gh pr create --draft` (or `gh pr ready <n> --undo`): a draft runs only the quick checks and cannot merge. `gh pr ready <n>` when finished runs everything once; arm auto-merge after that.'
    );
  }

  return { requiredLanes, lockedHits, needsSecurityReview, sensitiveHits, lines };
}

function main() {
  const base = process.argv[2] || 'origin/main';
  let out = '';
  try {
    out = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000,
    });
  } catch {
    return;
  }
  const files = out
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const res = analyzePrMetadata(files);
  for (const line of res.lines) {
    console.error(line);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
