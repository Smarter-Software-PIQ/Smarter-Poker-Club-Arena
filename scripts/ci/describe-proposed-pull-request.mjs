#!/usr/bin/env node
/**
 * THE PULL REQUEST AN AUTOMATION OPENS SAYS WHAT THE COMMITS SAY (2026-12-26).
 *
 * Agent Open PR opened every pushed branch within seconds under one fixed line of
 * text. The Ownership map check then refused each branch that touches a sensitive
 * path, because the description had no "Security review:" section, before its
 * author could write one: #14584, #14588, #14596 and #14599 in one morning.
 *
 * The description is now the commit messages, so an author who writes the review in
 * the commit is done. When a review is needed and no commit has one, the workflow
 * waits a few minutes for the author's own pull request before it opens this one.
 *
 * usage: node scripts/ci/describe-proposed-pull-request.mjs <compare.json> <signal sha>
 *   compare.json   GitHub's answer to compare/<main>...<branch>
 * Prints the description. Exit 0 ready, 7 a Security review is still missing,
 * 2 could not tell (the caller opens it with what was printed).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate } from './check-sensitive-paths-reviewed.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const NEEDS_REVIEW = 7;
/** A pull request description holds 65,536 characters. */
const MAX = 60_000;
const TRAILER = /^(?:co-authored-by|signed-off-by|claude-session|generated-by):/i;

/** One commit message without its merge noise and trailers, or an empty string. */
export function messageOf(commit) {
  const text = String(commit?.commit?.message ?? '').trim();
  if ((commit?.parents?.length ?? 1) > 1 || /^merge (?:branch|remote|origin|main)/i.test(text))
    return '';
  return text
    .split('\n')
    .filter((line) => !TRAILER.test(line.trim()))
    .join('\n')
    .trim();
}

export function describe(comparison, signal, codeowners) {
  const messages = (comparison?.commits ?? []).map(messageOf).filter(Boolean);
  const [subject, ...rest] = (messages[0] ?? '').split('\n');
  // One commit: its subject is already the title. Several: each keeps its own.
  const told =
    messages.length === 1
      ? rest.join('\n').trim() || subject
      : messages
          .map((text) => {
            const [first, ...body] = text.split('\n');
            return `**${first}**\n\n${body.join('\n').trim()}`.trim();
          })
          .join('\n\n');
  const note = `Opened from the commit messages of this branch (proposal ${signal}). Edit it freely.`;
  // The note comes first: after an empty "Security review:" it would read as one.
  const body = `${note}\n\n${told.slice(0, MAX)}`.trim();
  const files = (comparison?.files ?? []).flatMap((f) =>
    [f.filename, f.previous_filename].filter(Boolean)
  );
  // GitHub lists at most 300 files; past that a sensitive one could be hidden.
  if (!codeowners || !Array.isArray(comparison?.files) || files.length >= 300)
    return { body, code: 2 };
  const { verdict } = evaluate({ files, body, codeowners });
  return { body, code: { pass: 0, fail: NEEDS_REVIEW }[verdict] ?? 2 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, signal] = process.argv.slice(2);
  let comparison = null;
  try {
    comparison = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    console.error(`could not read the comparison: ${error.message}`);
  }
  const register = join(ROOT, '.github/CODEOWNERS');
  const { body, code } = describe(
    comparison,
    signal,
    existsSync(register) ? readFileSync(register, 'utf8') : ''
  );
  console.log(body);
  process.exitCode = code;
}
