// THE CODE AN OPTION WAS GRADED ON (PLO lead-16 worker holdem-regrade, 2026-12-08).
//
// An authority doc that says "Evidence MET" names the decision source its grade ran on, as ONE line:
//
//   - Graded-Code: sha256 <64 hex>; files <path>[#<region>], <path>[#<region>] ...; graded <YYYY-MM-DD> on <commit>
//
// <path> is a repository path. `#<region>` limits the item to the lines between the markers
// `// graded-region:<region>:begin` and `// graded-region:<region>:end` in that file (for a call site inside a large
// shared file). The hash is over the listed items in the order written: for each item its name, a newline, its
// normalised text and a newline. Normalised = every line trimmed, blank lines and comment-only lines dropped (a line
// that starts with `//`, `/*`, `*` or `*/` AND holds nothing but comment: see normaliseGradedSource), so a comment or
// formatting edit does not stale a grade and any change of code does.
//
// tests/an-authority-doc-grade-is-not-older-than-its-code.law.test.ts recomputes the hash. A doc that still says
// "Evidence MET" while its graded source has changed fails the build: re-grade and write the new line, or change the
// doc to "Evidence NOT MET". Print a line with: node scripts/ops/horse-option-graded-code.mjs <item> [<item> ...]
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const GRADED_CODE_UNPINNED_FILE = 'docs/horse-option-graded-code-unpinned.json';
const LINE =
  /^- Graded-Code: sha256 ([0-9a-f]{64}); files ([^;]+); graded (\d{4}-\d{2}-\d{2}) on ([0-9a-f]{7,40})\b.*$/m;

/** The Graded-Code line of a doc: { sha256, items, graded, commit }, or null when it has none (or a malformed one). */
export function parseGradedCode(text) {
  const m = LINE.exec(String(text ?? ''));
  if (!m) return null;
  const items = m[2]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return { sha256: m[1], items, graded: m[3], commit: m[4] };
}

/** True when the doc carries a line that starts like a Graded-Code line (well formed or not). */
export function hasGradedCodeLine(text) {
  return /^- Graded-Code:/m.test(String(text ?? ''));
}

/**
 * CODE BEHIND A COMMENT TOKEN IS CODE (review29 / sat29, 2026-12-26).
 *
 * Until then a line was dropped whenever it STARTED with `//`, `/*`, `*` or `*\/`. So `/**\/ playersLeft = 1;` was a
 * "comment" in every graded file: the line could be added to the decision source of an option that is ON and the hash,
 * this law and the early check all stayed green (none existed: 0 such lines in the 46 graded files, 94,705 lines).
 * A line that starts with a comment token is now dropped only when it holds nothing else:
 *   - `/* ... *\/ code`, `*\/ code` and `* ... *\/ code` are code (the whole trimmed line is hashed);
 *   - a `*` line is a comment only inside a block comment that a line-leading `/*` opened and nothing closed yet;
 *     anywhere else it is code (a continued multiplication, or anything dressed as one).
 * Nothing that was hashed before is dropped now: a line the old rule kept is still kept, byte for byte, so every
 * Graded-Code line written before the change recomputes to the same sha256 (pinned by the law's own cases).
 * What this does not see: a block comment opened in the MIDDLE of a code line (the following `*` lines then count as
 * code: a comment edit there stales a grade, which is the safe side), and text inside a template literal.
 */
/**
 * A LINE ENDS WHERE JAVASCRIPT SAYS IT ENDS (review29 round 2 / sat29, 2026-12-26).
 *
 * The source was split on "\n" only. ECMAScript ends a line, and with it a `//` comment, at a carriage return alone
 * and at U+2028 and U+2029 too. So `// note<CR>playersLeft = 1;` was ONE comment line to the hash and two lines, the
 * second of them code, to the compiler: it passed the hash, the law and the slot law, and changed what deriveContext
 * returned (the reviewer's N06, N07, N11, N12, N13, N23). None existed: 0 such characters in the 46 graded files.
 * Lines are now split exactly as the language's LineTerminator does: CR LF, CR, LF, U+2028, U+2029.
 * tests/an-authority-doc-grade-is-not-older-than-its-code.law.test.ts also refuses any of the three unusual ones in a
 * file named on a Graded-Code line, so the two readings cannot differ again.
 */
export const SOURCE_LINE_END = /\r\n|[\r\n\u2028\u2029]/;
/** A carriage return that no line feed follows, U+2028 or U+2029: a line end an editor does not show as one. */
export const UNUSUAL_LINE_END = /\r(?!\n)|[\u2028\u2029]/;
export function splitSourceLines(text) {
  return String(text).split(SOURCE_LINE_END);
}

function codeAfterComments(rest, state) {
  let s = rest.trim();
  for (;;) {
    if (s === '' || s.startsWith('//')) return false;
    if (!s.startsWith('/*')) return true;
    const e = s.indexOf('*/', 2);
    if (e < 0) {
      state.open = true;
      return false;
    }
    s = s.slice(e + 2).trim();
  }
}

export function normaliseGradedSource(text) {
  const state = { open: false };
  const kept = [];
  for (const raw of splitSourceLines(text)) {
    const l = raw.trim();
    if (l === '') continue;
    const comment = /^(\/\/|\/\*|\*\/|\*)/.test(l);
    let code = !comment;
    if (state.open) {
      const e = l.indexOf('*/');
      if (e >= 0) {
        state.open = false;
        if (codeAfterComments(l.slice(e + 2), state)) code = true;
      }
    } else if (l.startsWith('//')) {
      code = false;
    } else if (l.startsWith('/*')) {
      const e = l.indexOf('*/', 2);
      if (e < 0) state.open = true;
      else if (codeAfterComments(l.slice(e + 2), state)) code = true;
    } else if (l.startsWith('*')) {
      code = true;
    }
    if (code) kept.push(l);
  }
  return kept.join('\n');
}

/** The text of one item (`path` or `path#region`), normalised. Throws when the file or the region is missing. */
export function gradedItemText(item, read) {
  const [path, region] = item.split('#');
  const text = read(path);
  if (region === undefined) return normaliseGradedSource(text);
  const begin = `// graded-region:${region}:begin`;
  const end = `// graded-region:${region}:end`;
  const lines = splitSourceLines(text);
  const a = lines.findIndex((l) => l.trim() === begin);
  const b = lines.findIndex((l) => l.trim() === end);
  if (a < 0 || b < 0 || b <= a)
    throw new Error(
      `graded region "${region}" not found (or empty) in ${path}: expected "${begin}" ... "${end}"`
    );
  if (
    lines.filter((l) => l.trim() === begin).length !== 1 ||
    lines.filter((l) => l.trim() === end).length !== 1
  )
    throw new Error(`graded region "${region}" is marked more than once in ${path}`);
  const body = normaliseGradedSource(lines.slice(a + 1, b).join('\n'));
  if (body === '') throw new Error(`graded region "${region}" in ${path} holds no code`);
  return body;
}

export function gradedCodeHash(items, read) {
  const h = createHash('sha256');
  for (const item of items) h.update(`${item}\n${gradedItemText(item, read)}\n`);
  return h.digest('hex');
}

export const repoReader = (root) => (path) => readFileSync(join(root, path), 'utf8');

/**
 * The verdict for one doc: 'not_claimed' (the doc does not say Evidence MET), 'pinned' (MET and the line matches
 * today's source), 'stale' (MET, a line, and the source differs or cannot be read), 'unpinned' (MET and no line).
 */
export function gradedCodeStatus({ evidence, text, read }) {
  if (evidence !== 'met') return { status: 'not_claimed' };
  if (!hasGradedCodeLine(text)) return { status: 'unpinned' };
  const line = parseGradedCode(text);
  if (!line) return { status: 'stale', why: 'the Graded-Code line is malformed' };
  if (line.items.length === 0)
    return { status: 'stale', why: 'the Graded-Code line names no file' };
  let now;
  try {
    now = gradedCodeHash(line.items, read);
  } catch (e) {
    return { status: 'stale', why: String(e?.message ?? e) };
  }
  if (now !== line.sha256)
    return {
      status: 'stale',
      why: `graded source changed after the grade of ${line.graded} on ${line.commit}: recorded ${line.sha256.slice(0, 12)}, today ${now.slice(0, 12)} (${line.items.join(', ')})`,
    };
  return { status: 'pinned', line };
}
