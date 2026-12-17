/**
 * Owner rules registry (docs/owner-rules.d/, one JSON file per owner rule).
 *
 * Owner item relayed 2026-12-17: "One written source for owner rules: each owner rule
 * should map to one law test that cites the owner's words and date, so a later
 * agent can't quietly change it." The 12.5% vs 15% MTT paid-depth drift is the
 * reason: the rule was written in one place and the code's law in another.
 *
 * One file per rule (not one big file) for the same reason docs/laws.d/ is one
 * file per law: every rule-bearing pull request appending to one shared file
 * conflicts with every other one.
 *
 * Shared by scripts/owner-rules.mjs and
 * tests/every-owner-rule-has-one-written-source.law.test.ts.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const RULES_DIR = 'docs/owner-rules.d';
export const LAW_ROOTS = ['tests', 'server/src'];

/**
 * A law test "claims an owner rule" when a line names Dan or the owner and,
 * within the same line, says the words that follow are verbatim. Every such law
 * must have a registry entry.
 */
export const OWNER_CLAIM = /\b(Dan|[Oo]wner)\b[^\n]{0,80}verbatim/;

export function lawFilesUnder(root, dir) {
  const out = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const rel = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...lawFilesUnder(root, rel));
    else if (/\.law\.test\.\w+$/.test(entry.name)) out.push(rel.replace(/\\/g, '/'));
  }
  return out;
}

export function claimingLaws(root) {
  return LAW_ROOTS.flatMap((d) => lawFilesUnder(root, d))
    .filter((f) => OWNER_CLAIM.test(readFileSync(join(root, f), 'utf8')))
    .sort();
}

/**
 * Comment wrapping is not part of the owner's words: drop comment markers and
 * collapse whitespace so a quote that wraps across `*` lines still matches.
 */
export function flatten(text) {
  return text
    .replace(/^\s*(\/\*\*?|\*\/|\*|\/\/)/gm, ' ')
    .replace(/\*\//g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function readRules(root) {
  const dir = join(root, RULES_DIR);
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ({ file: `${RULES_DIR}/${f}`, ...JSON.parse(readFileSync(join(dir, f), 'utf8')) }));
}

/** Draft an entry from a law test's header: the first verbatim quote and its date. */
export function draftEntry(root, lawPath) {
  const raw = readFileSync(join(root, lawPath), 'utf8');
  const lines = raw.split('\n');
  const at = lines.findIndex((l) => OWNER_CLAIM.test(l));
  if (at < 0) return null;
  const claimLine = lines[at];
  const tail = flatten(lines.slice(at, at + 40).join('\n'));
  const fromVerbatim = tail.slice(tail.indexOf('verbatim'));
  const open = fromVerbatim.indexOf('"');
  let words = null;
  if (open >= 0) {
    const close = fromVerbatim.indexOf('"', open + 1);
    if (close > open) words = fromVerbatim.slice(open + 1, close).trim();
  }
  const stated = /(\d{4}-\d{2}-\d{2})/.exec(claimLine)?.[1] ?? null;
  let date = stated;
  let dateSource = 'stated in the law';
  if (!date) {
    date = firstCommitDate(root, lawPath);
    dateSource = 'law first committed (the law does not state the date of the order)';
  }
  const base = lawPath
    .split('/')
    .pop()
    .replace(/\.law\.test\.\w+$/, '');
  const id = base
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .toLowerCase();
  return { id, rule: id.replace(/-/g, ' '), words, date, dateSource, law: lawPath };
}

export function firstCommitDate(root, path) {
  try {
    const out = execFileSync(
      'git',
      ['log', '--diff-filter=A', '--follow', '--format=%as', '--', path],
      { cwd: root, encoding: 'utf8' }
    )
      .trim()
      .split('\n')
      .filter(Boolean);
    return out.at(-1) ?? null;
  } catch {
    return null;
  }
}
