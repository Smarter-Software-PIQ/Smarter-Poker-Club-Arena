#!/usr/bin/env node
/**
 * A REVIEWED NOTE REACHES THE ENGINE CUTOVER LOG (2026-12-31).
 *
 * Issue #11599 "Engine cutover log" is where every lane reads what happened to
 * the engine, and the custodian checklist says every custody decision is
 * posted there. Only workflows could: the release workflows post with the job
 * token, and an agent's own token is refused ("Resource not accessible by
 * personal access token (addComment)"). On 2026-12-30 at 21:25 Chicago the
 * owner ordered an emergency restart, an agent carried it out by hand, and the
 * only place it could be written was the runbook. The log itself still does
 * not say it happened.
 *
 * This module is the text half of .github/workflows/engine-cutover-log-note.yml.
 * A note is a file under docs/cutover-log-notes/ on main, so it was reviewed
 * and merged like any other change before anyone can post it. The workflow
 * posts that file, once, with the job token. Nothing typed into a dispatch
 * form reaches the issue except the file's name.
 *
 * What a note may never be: a line the cycle readers parse
 * (scripts/release/cycle-without-outcome.py RESULT_LINE and the receipt
 * readers match Cycle:, Result:, Sealed SHA: and Serving SHA: line heads), a
 * mention, or the same note twice.
 *
 * Run:  node scripts/ci/cutover-log-note.mjs render <name>
 *       gh api ... | node scripts/ci/cutover-log-note.mjs posted <name>
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const LOG_ISSUE = '11599';
export const NOTES_DIR = 'docs/cutover-log-notes';
export const MAX_NOTE_CHARS = 6000;

const NAME_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+){0,11}$/;
// The same line heads scripts/ci/migration-apply-refusal-alert.mjs keeps off
// the log, here with leading space and markup allowed for: a reader that
// trims, or one that sees a quoted or listed line, must not be fooled either.
const READER_LINE_RE = /^[\s>*\-#`_]*(?:Cycle|Result|Sealed SHA|Serving SHA)\s*:/i;
const MENTION_RE = /(^|[^A-Za-z0-9`/.])@[A-Za-z0-9]/;
const HEAD = 'Custody note (reviewed text, not a cycle result)';

/** The repository path of a note, or a thrown reason when the name is not one. */
export function notePath(name) {
  if (typeof name !== 'string' || !NAME_RE.test(name) || name.length > 100)
    throw new Error(
      'the note name is a date and a short slug, for example 2026-12-30-owner-ordered-hand-restart'
    );
  return `${NOTES_DIR}/${name}.md`;
}

/** The hidden line that says this note is already on the log. */
export const noteMarker = (name) =>
  `<!-- cutover-log-note:${notePath(name).slice(NOTES_DIR.length + 1, -3)} -->`;

/** Why this text may not go on the log, or null when it may. */
export function refusal(text) {
  if (typeof text !== 'string' || text.trim() === '') return 'the note is empty';
  if (text.length > MAX_NOTE_CHARS) return `the note is longer than ${MAX_NOTE_CHARS} characters`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))
    return 'the note holds a control character';
  if (text.includes('\u2014')) return 'the note holds an em dash';
  if (text.includes('<!--')) return 'the note holds a hidden comment';
  const lines = text.split(/\r?\n/);
  const parsed = lines.findIndex((line) => READER_LINE_RE.test(line));
  if (parsed !== -1)
    return `line ${parsed + 1} starts like a line the cycle readers parse (Cycle, Result, Sealed SHA, Serving SHA)`;
  const mention = lines.findIndex((line) => MENTION_RE.test(line));
  if (mention !== -1) return `line ${mention + 1} holds a mention`;
  return null;
}

/**
 * The comment body for one note. Throws with the reason when the name or the
 * text may not be posted. `sha` is the commit the text was read at.
 */
export function renderNote({ name, text, sha, sender, runUrl }) {
  const path = notePath(name);
  const why = refusal(text);
  if (why) throw new Error(why);
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha))
    throw new Error('the commit the note was read at is not a 40-hex sha');
  if (
    typeof runUrl !== 'string' ||
    !/^https:\/\/github\.com\/[A-Za-z0-9._/-]+\/actions\/runs\/[1-9][0-9]*$/.test(runUrl)
  )
    throw new Error('the run address is not a workflow run');
  const who = String(sender ?? '')
    .replace(/[^A-Za-z0-9[\]._-]/g, '')
    .slice(0, 100);
  return [
    HEAD,
    '',
    text.replace(/\r\n/g, '\n').trim(),
    '',
    `Source: \`${path}\` at \`${sha.slice(0, 12)}\` on main | Sent by: ${who || 'unknown'} | Run: ${runUrl}`,
    noteMarker(name),
  ].join('\n');
}

/** True when one of the issue's comments already carries this note's marker. */
export function alreadyPosted(comments, name) {
  const marker = noteMarker(name);
  if (!Array.isArray(comments)) throw new Error('the comment list is not a list');
  return comments.some((c) => typeof c?.body === 'string' && c.body.includes(marker));
}

/**
 * The pages of `gh api --paginate`: one JSON array per page, back to back or
 * one to a line. They are cut apart by walking the text once and counting
 * brackets outside strings. The log is over 1,500 comments and several
 * megabytes; rewriting that whole text with a pattern, as this once did, also
 * rewrote any "] [" inside a comment and brought the job's Node down (exit
 * 139) on the first real post, 2026-12-31. Anything that is not a run of
 * whole arrays throws: unreadable is never "not posted".
 */
export function splitPages(raw) {
  const pages = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charCodeAt(i);
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === 92) escaped = true;
      else if (ch === 34) inString = false;
      continue;
    }
    if (ch === 34) {
      if (depth === 0) throw new Error('the comment list could not be read');
      inString = true;
    } else if (ch === 91 || ch === 123) {
      if (depth === 0) {
        if (ch !== 91) throw new Error('the comment list could not be read');
        start = i;
      }
      depth += 1;
    } else if (ch === 93 || ch === 125) {
      depth -= 1;
      if (depth < 0) throw new Error('the comment list could not be read');
      if (depth === 0) {
        pages.push(JSON.parse(raw.slice(start, i + 1)));
        start = -1;
      }
    } else if (depth === 0 && ch !== 32 && ch !== 9 && ch !== 10 && ch !== 13) {
      throw new Error('the comment list could not be read');
    }
  }
  if (depth !== 0 || inString) throw new Error('the comment list could not be read');
  return pages;
}

function main(argv) {
  const [command, name] = argv;
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  if (command === 'render') {
    const text = readFileSync(join(root, notePath(name)), 'utf8');
    process.stdout.write(
      `${renderNote({
        name,
        text,
        sha: process.env.GITHUB_SHA,
        sender: process.env.SENDER,
        runUrl: process.env.RUN_URL,
      })}\n`
    );
    return 0;
  }
  if (command === 'posted') {
    // stdin: the issue's comments, one JSON array per page (gh api --paginate).
    const pages = splitPages(readFileSync(0, 'utf8'));
    // An error answer is an object, not a page: unreadable is never "not posted".
    if (!pages.every(Array.isArray)) throw new Error('the comment list could not be read');
    process.stdout.write(alreadyPosted(pages.flat(), name) ? 'yes\n' : 'no\n');
    return 0;
  }
  process.stderr.write('usage: cutover-log-note.mjs render <name> | posted <name>\n');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    process.stderr.write(`cutover-log-note: REFUSED: ${error.message}\n`);
    process.exit(1);
  }
}
