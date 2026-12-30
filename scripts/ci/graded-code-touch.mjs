// A PULL REQUEST THAT CHANGES THE GRADED CODE OF AN OPTION IS TOLD SO IN THE FIRST MINUTES (2026-12-24).
//
// An authority file that says "Evidence MET" names the source its grade ran on (the Graded-Code line,
// scripts/ops/horse-option-graded-code-lib.mjs), and tests/an-authority-doc-grade-is-not-older-than-its-code.law.test.ts
// fails the build when that source has changed. That law runs in the client unit suite, late in a run, and says only
// "the graded source changed". On 2026-12-24 #14042 added one line to server/src/services/TournamentBrainContext.ts,
// one of the seven graded files of holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole, which had been switched
// ON that night. Its author learned it from a red client shard hours into a merge train, with no word that the
// option was live or what could be done; the pull request missed its window.
//
// This step runs in the ungated compile job (behind the required TypeScript Check), in seconds, and reads only the
// tree: for every authority file that claims "Evidence MET" and carries a Graded-Code line, it recomputes the hash
// (the law's own function). When the code of a graded item this pull request touches no longer matches, it fails
// and names the option, whether it is ON, the files, and the author's choices. A touched graded file whose code is
// unchanged (a comment, formatting, or a change outside a graded region) is reported and passes. It is never
// stricter than the law: it fails only where the law will.
//
// "Could not tell" is not "nothing touched" (CLAUDE.md 10.86): when the changed files cannot be read, every stale
// file is reported, as the law would.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  UNUSUAL_LINE_END,
  gradedCodeLineCount,
  gradedCodeStatus,
  gradedItemPath,
  parseGradedCode,
  repoReader,
} from '../ops/horse-option-graded-code-lib.mjs';
import { parseAuthorityDocEvidence } from '../ops/horse-option-switch-lib.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const AUTHORITY_DIR = 'docs/horse-option-authority.d';
export const SWITCH_STATE_FILE = 'docs/horse-option-switch-state.json';

/** What the author of a pull request that changed graded code can do. Printed under every failure. */
export const CHOICES = Object.freeze([
  'Move the change out of the graded file: put the new code in its own module and leave the code of the graded file as it is on main (comments and formatting may change, code may not). This is the usual answer for an addition.',
  "If the addition has to live in that file: ask the lane lead for a graded REGION. The line can name `<path>#<region>` (markers `// graded-region:<region>:begin` / `:end`), so code outside the region no longer stales the grade; re-issuing a line is the lead's decision, on the graded commit, never the author's.",
  'If the change is meant to change what the option decides, it is a new build: bars written and hashed first, one grade, then the new line from `node scripts/ops/horse-option-graded-code.mjs`. For an option that is ON, the lead switches it off or rules first.',
  'Or the file stops claiming the grade: its status paragraph says "Evidence NOT MET" (an ON option must be switched off first; an acting option states its evidence).',
  'Never reprint the Graded-Code line yourself to make the hash match: the line says what was graded, not what is in the tree.',
]);

/** The authority files of a tree: { option: text }. Suffixed files (<option>.<PART>.md) are not option files. */
export function authorityDocsOf(root) {
  const dir = join(root, AUTHORITY_DIR);
  const docs = {};
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.md')) continue;
    const option = f.slice(0, -3);
    if (option.includes('.') || option === 'README') continue;
    docs[option] = readFileSync(join(dir, f), 'utf8');
  }
  return docs;
}

/** The committed switch states: { option: state }. An unreadable snapshot gives {} and the report says "state unknown". */
export function switchStatesOf(root) {
  try {
    const snap = JSON.parse(readFileSync(join(root, SWITCH_STATE_FILE), 'utf8'));
    return {
      known: true,
      states: Object.fromEntries(Object.entries(snap.rows ?? {}).map(([o, r]) => [o, r.state])),
    };
  } catch {
    return { known: false, states: {} };
  }
}

/**
 * Pure. The report of one tree against the paths a pull request changed.
 *   docs          { option: authority text }
 *   read          (path) => text of a tree file (throws when absent)
 *   changedPaths  the pull request's changed paths, or null when they could not be read
 *   states        { known, states: { option: state } }
 * Returns { ok, touched: [{ option, state, files, status, why }], failures: [same], checked }.
 */
export function gradedCodeTouchReport({ docs, read, changedPaths, states }) {
  const changed = changedPaths === null ? null : new Set(changedPaths);
  const touched = [];
  let checked = 0;
  // WHAT THE LAW REFUSES, THIS REFUSES (n08, 2026-12-26). Two things the law fails on were silent here, so the first
  // word an author got was still the late red shard this step exists to replace:
  //   - a lone carriage return, U+2028 or U+2029 in a file named on ANY Graded-Code line (the law reads every line,
  //     whether or not its doc still claims the grade: a comment ends at each of them and no editor shows it);
  //   - a doc that says MET and carries more than one Graded-Code line (only the first was ever read).
  for (const option of Object.keys(docs).sort()) {
    const text = docs[option];
    const docPath = `${AUTHORITY_DIR}/${option}.md`;
    const state = states.known ? (states.states[option] ?? 'no row') : 'unknown';
    const lines = gradedCodeLineCount(text);
    if (
      lines > 1 &&
      parseAuthorityDocEvidence(text) === 'met' &&
      (changed === null || changed.has(docPath))
    ) {
      touched.push({
        option,
        state,
        files: [docPath],
        regions: [],
        graded: 'more than one line',
        status: 'stale',
        kind: 'two_lines',
        why: gradedCodeStatus({ evidence: 'met', text, read }).why,
      });
      continue;
    }
    const any = parseGradedCode(text);
    if (!any) continue;
    for (const file of [...new Set(any.items.map((i) => gradedItemPath(i)))]) {
      if (changed !== null && !changed.has(file)) continue;
      let source;
      try {
        source = read(file);
      } catch {
        continue; // a file a stale line names and the tree no longer has: not the line-end law's subject either
      }
      const at = UNUSUAL_LINE_END.exec(source);
      if (!at) continue;
      touched.push({
        option,
        state,
        files: [file],
        regions: [],
        graded: `${any.graded} on ${any.commit}`,
        status: 'stale',
        kind: 'line_end',
        why: `${file} holds U+${at[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')} at character ${at.index}: a line end that is not LF or CR LF. A // comment ends there and an editor does not show it; replace it with a line feed.`,
      });
    }
  }
  for (const option of Object.keys(docs).sort()) {
    const text = docs[option];
    if (parseAuthorityDocEvidence(text) !== 'met') continue;
    const line = parseGradedCode(text);
    if (!line) continue; // no line, a malformed one, or two (named above): the law's own tests speak for those
    checked++;
    const paths = [...new Set(line.items.map((i) => gradedItemPath(i)))];
    const docPath = `${AUTHORITY_DIR}/${option}.md`;
    const files = changed === null ? paths : paths.filter((p) => changed.has(p));
    const docChanged = changed !== null && changed.has(docPath);
    if (changed !== null && files.length === 0 && !docChanged) continue;
    const status = gradedCodeStatus({ evidence: 'met', text, read });
    if (changed === null && status.status === 'pinned') continue;
    touched.push({
      option,
      state: states.known ? (states.states[option] ?? 'no row') : 'unknown',
      files: files.length ? files : [docPath],
      regions: line.items.filter((i) => i.includes('#')),
      graded: `${line.graded} on ${line.commit}`,
      status: status.status,
      why: status.status === 'stale' ? status.why : '',
    });
  }
  const failures = touched.filter((t) => t.status === 'stale');
  return { ok: failures.length === 0, touched, failures, checked };
}

const live = (state) => state === 'on' || state === 'on_shadow';

/** The report as lines for the job log. */
export function formatGradedCodeTouch(report, { changedKnown = true } = {}) {
  const lines = [];
  if (!changedKnown)
    lines.push(
      'The changed files could not be read: every stale graded file is reported, as the law would.'
    );
  if (report.touched.length === 0) {
    lines.push(
      `No graded code touched (${report.checked} authority file(s) claim "Evidence MET" with a Graded-Code line).`
    );
    return lines;
  }
  for (const t of report.touched) {
    const head = `${t.option} [${live(t.state) ? `LIVE: switch state ${t.state}` : `switch state ${t.state}`}; graded ${t.graded}]`;
    if (t.status === 'pinned')
      lines.push(
        `ok    ${head}: this change touches ${t.files.join(', ')} and the graded code is unchanged (comments, formatting or code outside a graded region).`
      );
    else if (t.kind === 'line_end' || t.kind === 'two_lines') {
      lines.push(
        t.kind === 'line_end'
          ? `STOP  ${head}: a graded file holds a line end the hash law refuses.`
          : `STOP  ${head}: its authority file carries more than one Graded-Code line.`
      );
      lines.push(`      ${t.why}`);
    } else {
      lines.push(
        `STOP  ${head}: this change touches ${t.files.join(', ')} and the graded code no longer matches.`
      );
      lines.push(`      ${t.why}`);
      if (live(t.state))
        lines.push(
          `      The option is deciding hands in production on this evidence. Merging this would leave a live option whose file says "Evidence MET" for code that is no longer the code.`
        );
    }
  }
  if (report.failures.length > 0) {
    lines.push(
      '',
      'What you can do (tests/an-authority-doc-grade-is-not-older-than-its-code.law.test.ts fails later on the same thing):'
    );
    CHOICES.forEach((c, i) => lines.push(`  ${i + 1}. ${c}`));
  }
  return lines;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { classifyGitChanges, testedBaseOfStep } = await import('./classify-ci-changes.mjs');
  let changedPaths = null;
  try {
    const result = classifyGitChanges({
      cwd: REPO_ROOT,
      base: testedBaseOfStep(REPO_ROOT),
      head: process.env.CI_HEAD_SHA,
    });
    if (result.complete) changedPaths = result.paths;
  } catch {
    changedPaths = null;
  }
  if (!existsSync(join(REPO_ROOT, AUTHORITY_DIR))) {
    console.error(`${AUTHORITY_DIR} is missing: the graded code cannot be checked`);
    process.exit(1);
  }
  const report = gradedCodeTouchReport({
    docs: authorityDocsOf(REPO_ROOT),
    read: repoReader(REPO_ROOT),
    changedPaths,
    states: switchStatesOf(REPO_ROOT),
  });
  for (const line of formatGradedCodeTouch(report, { changedKnown: changedPaths !== null }))
    console.log(line);
  process.exit(report.ok ? 0 : 1);
}
