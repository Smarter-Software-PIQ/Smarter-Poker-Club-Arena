/**
 * CLIENT LINT READS THE FILES A CHANGE TOUCHES (2026-12-27).
 *
 * A machine of its own linted all of src and refused more than 1,084 warnings in total. Any change
 * that merged past it by one warning made it red for every later change, with nothing wrong in
 * them: #14778, a logo, was refused for a file it never touched. Now an error in a changed file
 * fails, and so does a changed file with more warnings than it had before.
 *
 *   CHANGED_SINCE=<commit> node scripts/ci/client-lint-changed.mjs
 * exit 0 no worse; 1 worse; 3 could not tell.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
const list = (out) => out.split('\0').filter(Boolean);
const CLIENT_CODE = /^src\/.+\.(?:[cm]?[jt]sx?)$/;

/** What a file may not carry: every error, and its warnings when there are more than before. */
export function worse(before, after) {
  const errors = after.filter((m) => m.severity === 2);
  const warnings = (messages) => messages.filter((m) => m.severity === 1);
  const grew = warnings(after).length > warnings(before).length;
  return [...errors, ...(grew ? warnings(after) : [])];
}

async function main() {
  const since = process.env.CHANGED_SINCE || 'HEAD^1';
  const changed = list(
    git('diff', '--no-renames', '--name-only', '-z', '--diff-filter=ACM', since, 'HEAD')
  ).filter((file) => CLIENT_CODE.test(file));
  if (!changed.length) return console.log('No client code changed.');
  const { ESLint } = await import('eslint');
  const eslint = new ESLint();
  const base = git('merge-base', since, 'HEAD').trim();
  const known = new Set(list(git('ls-tree', '-z', '--name-only', base, '--', ...changed)));
  let bad = 0;
  for (const file of changed) {
    const [after] = await eslint.lintFiles([file]);
    const before = known.has(file)
      ? (await eslint.lintText(git('show', `${base}:${file}`), { filePath: file }))[0]
      : { messages: [] };
    for (const m of worse(before?.messages ?? [], after?.messages ?? [])) {
      bad++;
      console.error(
        `::error file=${file},line=${m.line ?? 1}::${m.ruleId ?? 'parse'}: ${m.message}`
      );
    }
  }
  console.log(`${changed.length} changed client file(s) linted; ${bad} problem(s) to fix.`);
  if (bad) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await main().catch((error) => {
    console.error(`Could not tell: ${error.message}`);
    process.exitCode = 3;
  });
