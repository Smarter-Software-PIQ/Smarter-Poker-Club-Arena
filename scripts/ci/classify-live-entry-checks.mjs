#!/usr/bin/env node
/**
 * Can a player get in, register and reach the cashier on the live client?
 *
 * On December 24 the published client asked for terms the database refused, so
 * nobody new could enter. Post-Deploy E2E met that refusal in a dozen suites
 * and filed it as one more red "Client browser verification", beside two lane
 * failures of no consequence. Three questions get their own answer here:
 *
 *   sign-in       a new player is let in, and a signed-in session is admitted
 *   registration  a tournament's buy-in dialog opens, is reachable and cancels
 *   cashier       the Cashier and its statements open and read real records
 *
 * Three answers, never two (CLAUDE.md 10.86):
 *
 *   success      the check ran and passed
 *   failure      the PRODUCT failed: this pages and holds the next publish
 *   non-verdict  it did not run, its test account or fixture was at fault, the
 *                release changed under it, or a second look passed. It neither
 *                pages nor clears anything.
 *
 * Only the named core tests count. A pixel or spacing assertion in the same
 * file still fails its own lane; it does not stop publishing for everyone.
 *
 * usage: classify-live-entry-checks.mjs verdict <report dir>
 *        classify-live-entry-checks.mjs recheck <report dir>
 *          prints the failed core tests to run once more: one spec path per
 *          line, then `--grep` and the pattern. Prints nothing when none failed.
 */
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { thrownLine } from './classify-fixture-absence.mjs';
import { grepFor, repoSpecPath } from './recheck-superseded-failures.mjs';

export const RECHECK_REPORT = 'entry-recheck.json';
const SUPERSEDED = 'superseded-non-verdicts.txt';

/** The tests whose failure means a player is shut out. Titles are pinned by the law test. */
export const CORE = Object.freeze({
  'sign-in': [
    {
      report: 'first-run-iphone.json',
      file: 'production-first-run-iphone.spec.ts',
      titles: ['a new iPhone player picks an avatar and ENTER ARENA lets them in'],
    },
  ],
  registration: [
    {
      report: 'sweep.json',
      file: 'tournament-buy-in-dialog.spec.ts',
      titles: [
        'opens exactly ONE dialog, and it is centred on the screen',
        'nothing in the app can paint over it',
        'Cancel closes it and takes nothing',
      ],
    },
  ],
  cashier: [
    {
      report: 'cashier.json',
      file: 'production-cashier.spec.ts',
      titles: [
        'serves the redesigned Trade surface and opens its first visible tab',
        'opens the legacy bookmark in the single Cashier and exercises its wallet forms without moving money',
        'reads Transaction History through the installed feed and scopes, with real receipts',
      ],
    },
    {
      report: 'cashier-statements.json',
      file: 'production-cashier-statements.spec.ts',
      titles: ['serves the Full Statement console and honors the server authorization verdict'],
    },
  ],
});
export const LANES = Object.keys(CORE);

/** The test's own account, its fixture or its runner, never the product. */
const HARNESS = [
  /invalid login credentials/i,
  /direct Supabase login failed \[HTTP 4\d\d\]/i,
  /Terms Of Service acceptance failed in production \((?:401|403)\)/,
  /Disposable fixture|E2E_REQUIRE_AUTH|SUPABASE_SERVICE_ROLE_KEY/,
  /PRODUCTION_LACKS_FIXTURE|SELECTOR_MISSED_FIXTURE|FIXTURE_ABSENCE_UNPROVEN/,
  /net::ERR_(?:INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NETWORK_CHANGED)|ENOTFOUND|EAI_AGAIN/,
  /browserType\.launch|browser has been closed|Executable doesn't exist/i,
  // Thrown only after production accepted this player's Terms: a newer release, not a refusal.
  /PRODUCTION_ADVANCED_DURING_PROOF/,
];
export const isHarnessFault = (message) => HARNESS.some((pattern) => pattern.test(message));

/** Setup messages that prove an ordinary signed-in player is refused at the door. */
const REFUSED_AT_THE_DOOR = [
  /Terms Of Service acceptance failed in production \(\d+\)/,
  /The production Terms Of Service query did not answer/,
  /direct Supabase login failed \[HTTP 5\d\d\]/i,
  /Production acceptance did not confirm the exact reviewed Terms revision/,
];

const read = (dir, name) => {
  try {
    return JSON.parse(readFileSync(join(dir, name), 'utf8'));
  } catch {
    return null;
  }
};

/** Every core test found in a report: { title, status, messages }. */
function coreResults(report, spec) {
  const found = [];
  const visit = (suite) => {
    for (const entry of suite?.specs || []) {
      const file = String(entry.file || suite.file || '');
      if (!file.endsWith(spec.file) || !spec.titles.includes(entry.title)) continue;
      for (const run of entry.tests || []) {
        const last = (run.results || []).at(-1);
        found.push({
          title: entry.title,
          file,
          status: run.status,
          messages: (last?.errors || []).map((e) => thrownLine(e?.message ?? e?.value)),
        });
      }
    }
    for (const child of suite?.suites || []) visit(child);
  };
  for (const suite of report?.suites || []) visit(suite);
  return found;
}

const setupErrors = (report) =>
  (report?.errors || []).map((e) => thrownLine(e?.message ?? e?.value)).filter(Boolean);

function setAside(dir) {
  try {
    return new Set(
      readFileSync(join(dir, SUPERSEDED), 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
    );
  } catch {
    return new Set();
  }
}

/** The product's own failures of one lane, and whether anything passed. */
function readLane(dir, lane) {
  const aside = setAside(dir);
  const failed = [];
  const setAsideFor = [];
  let passed = 0;
  let missing = 0;
  for (const spec of CORE[lane]) {
    const report = read(dir, spec.report);
    const results = report ? coreResults(report, spec) : [];
    if (!results.some((r) => r.status === 'expected' || r.status === 'unexpected')) missing += 1;
    for (const result of results) {
      if (result.status === 'expected') passed += 1;
      if (result.status !== 'unexpected') continue;
      if (aside.has(spec.report)) setAsideFor.push(`${result.title}: the release changed under it`);
      else if (result.messages.length > 0 && result.messages.every(isHarnessFault))
        setAsideFor.push(`${result.title}: ${result.messages[0]}`);
      else failed.push(result);
    }
  }
  return { failed, passed, missing, setAsideFor };
}

/** Failed core tests worth one more look. The first-run account is spent by its first run. */
export function planRecheck(dir) {
  const failed = ['registration', 'cashier'].flatMap((lane) => readLane(dir, lane).failed);
  if (failed.length === 0) return null;
  return {
    files: [...new Set(failed.map((r) => repoSpecPath(r.file)))],
    grep: grepFor(failed.map((r) => r.title)),
  };
}

const line = (result) =>
  `${result.title}: ${result.messages[0] || 'failed without a message'}`.slice(0, 260);

export function classifyEntry(dir) {
  const verdicts = {};
  const second = read(dir, RECHECK_REPORT);
  for (const lane of LANES) {
    const { failed, passed, missing, setAsideFor } = readLane(dir, lane);
    let stillFailed = failed;
    if (second && lane !== 'sign-in') {
      const again = CORE[lane].flatMap((spec) => coreResults(second, spec));
      stillFailed = failed.filter((f) => {
        const looked = again.filter((r) => r.title === f.title);
        // Only a proven pass clears it. A second look that never ran does not.
        return !(looked.length > 0 && looked.every((r) => r.status === 'expected'));
      });
      for (const f of failed)
        if (!stillFailed.includes(f)) setAsideFor.push(`${f.title}: passed on a second look`);
    }
    if (stillFailed.length > 0) {
      verdicts[lane] = { result: 'failure', detail: stillFailed.map(line) };
    } else if (setAsideFor.length > 0 || missing > 0 || passed === 0) {
      verdicts[lane] = {
        result: 'non-verdict',
        detail: setAsideFor.length ? setAsideFor : ['the check did not run in full'],
      };
    } else verdicts[lane] = { result: 'success', detail: [] };
  }

  // Every suite signs in before its first test. When the door refuses that,
  // no test exists to report it: the report carries only a setup error. Two
  // suites refused the same way is the door, one alone could be a blip.
  const reports = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.json')) : [];
  const refused = [];
  let otherSetupFault = false;
  for (const name of reports) {
    for (const message of setupErrors(read(dir, name))) {
      if (isHarnessFault(message)) otherSetupFault = true;
      else if (REFUSED_AT_THE_DOOR.some((pattern) => pattern.test(message))) refused.push(message);
    }
  }
  if (refused.length >= 2)
    verdicts['sign-in'] = {
      result: 'failure',
      detail: [`${refused.length} suites were refused at the door: ${refused[0]}`.slice(0, 260)],
    };
  else if ((refused.length === 1 || otherSetupFault) && verdicts['sign-in'].result === 'success')
    verdicts['sign-in'] = {
      result: 'non-verdict',
      detail: [refused[0] ?? 'a suite could not sign in with its test account'],
    };
  return verdicts;
}

function main() {
  const [mode, dir = 'e2e-report'] = process.argv.slice(2);
  if (mode === 'recheck') {
    const plan = planRecheck(dir);
    if (plan) console.log([...plan.files, '--grep', plan.grep].join('\n'));
    return;
  }
  if (mode !== 'verdict') throw new Error('expected verdict or recheck');
  const verdicts = classifyEntry(dir);
  const outputs = [];
  for (const lane of LANES) {
    const { result, detail } = verdicts[lane];
    outputs.push(`${lane.replace('-', '_')}=${result}`);
    console.log(
      `${result === 'failure' ? '::error::' : ''}${lane}: ${result}${detail.length ? ` (${detail.join('; ')})` : ''}`
    );
  }
  // One JSON line: an output value never carries a raw line break.
  outputs.push(
    `detail=${JSON.stringify(Object.fromEntries(LANES.map((l) => [l, verdicts[l].detail.slice(0, 4)])))}`
  );
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `${outputs.join('\n')}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
