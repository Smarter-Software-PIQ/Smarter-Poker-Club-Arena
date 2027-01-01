#!/usr/bin/env node
// A closed selection, not a full release or four-format certificate.
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
export function admitTournamentOnly(payload) {
  if (!payload || payload.tournament_only !== true || Object.keys(payload).length !== 1)
    throw new Error('tournament_only requires literal true and no other dispatch inputs');
  return true;
}
export const browserCases = [
  [
    'tournament-buy-in-dialog.spec.ts',
    'opens exactly ONE dialog, and it is centred on the screen',
    'chromium',
  ],
  ['tournament-buy-in-dialog.spec.ts', 'there is a real gap after every colon', 'chromium'],
  ['tournament-buy-in-dialog.spec.ts', 'nothing in the app can paint over it', 'chromium'],
  ['tournament-buy-in-dialog.spec.ts', 'Cancel closes it and takes nothing', 'chromium'],
  [
    'tournament-buy-in-dialog.spec.ts',
    'Escape closes it, and does not break the page behind it',
    'chromium',
  ],
  [
    'tournament-watch.spec.ts',
    'Watch on a live card lands on a real felt, never a dead end',
    'chromium',
  ],
  [
    'tournament-watch.spec.ts',
    'a tournament felt opens its lobby from the top action bar',
    'chromium',
  ],
  ['tournament-watch.spec.ts', 'table bookmark cannot reopen the retired game', 'chromium'],
  ['tournament-watch.spec.ts', 'event bookmark cannot reopen the retired game', 'chromium'],
];
export const liveCases = ['MTT', 'SPIN', 'SNG'].map((format) => [
  'production-live-table-realtime.spec.ts',
  `an already-running ${format} table stays realtime and recovers one owner`,
  'webkit-live-table-realtime',
]);
export function assertTournamentReport(report, mode) {
  const expected = mode === 'browser' ? browserCases : mode === 'live' ? liveCases : null;
  if (
    !expected ||
    !Array.isArray(report?.suites) ||
    !Array.isArray(report.errors) ||
    report.errors.length ||
    report.notRunReason
  )
    throw new Error('Missing or unreadable tournament report');
  const actual = [];
  function visit(suite) {
    if (
      !suite ||
      typeof suite !== 'object' ||
      (suite.specs !== undefined && !Array.isArray(suite.specs)) ||
      (suite.suites !== undefined && !Array.isArray(suite.suites))
    )
      throw new Error('Unreadable suite');
    for (const spec of suite.specs ?? []) {
      if (!Array.isArray(spec.tests) || spec.tests.length !== 1)
        throw new Error('Expected exactly one project per case');
      const test = spec.tests[0];
      if (
        spec.ok !== true ||
        test.status !== 'expected' ||
        test.expectedStatus !== 'passed' ||
        test.results?.length !== 1 ||
        test.results[0].status !== 'passed' ||
        test.results[0].retry !== 0
      )
        throw new Error(
          'Every tournament case must pass once without skips or retries; absent subjects remain unproven'
        );
      actual.push([
        (spec.file ?? suite.file)?.replace(/^tests\/e2e\//, ''),
        spec.title,
        test.projectName,
      ]);
    }
    for (const child of suite.suites ?? []) visit(child);
  }
  visit(report);
  const keys = (rows) => rows.map((row) => JSON.stringify(row)).sort();
  if (JSON.stringify(keys(actual)) !== JSON.stringify(keys(expected)))
    throw new Error('Tournament case set differs from the closed selection');
  return true;
}

/**
 * Classifies a `tournament-only` live-table report where the only non-passing
 * cases in the closed 3-case natural selection (MTT, SPIN, SNG) skipped with an
 * explicit `non-verdict` annotation (for example, no natural running SNG table
 * existed during the observation window) while at least one case executed and
 * passed without error or retry.
 *
 * Returns `{ verdict: 'certified' | 'absent-non-verdict', absentCases: string[] }`
 * or throws when any real failure, retry, missing case, extra case, or
 * unannotated skip occurred.
 */
export function classifyTournamentLiveReport(report) {
  try {
    assertTournamentReport(report, 'live');
    return { verdict: 'certified', absentCases: [] };
  } catch (strictError) {
    if (
      !Array.isArray(report?.suites) ||
      !Array.isArray(report.errors) ||
      report.errors.length ||
      report.notRunReason
    )
      throw strictError;
    const actual = [];
    const absentCases = [];
    let passedCount = 0;
    const hasNonVerdictAnnotation = (test, result) => {
      const anns = [...(test?.annotations ?? []), ...(result?.annotations ?? [])];
      return anns.some(
        (a) => a && a.type === 'non-verdict' && typeof a.description === 'string' && a.description.trim().length > 0
      );
    };
    const visit = (suite) => {
      if (
        !suite ||
        typeof suite !== 'object' ||
        (suite.specs !== undefined && !Array.isArray(suite.specs)) ||
        (suite.suites !== undefined && !Array.isArray(suite.suites))
      )
        throw strictError;
      for (const spec of suite.specs ?? []) {
        if (!Array.isArray(spec.tests) || spec.tests.length !== 1) throw strictError;
        const test = spec.tests[0];
        if (!Array.isArray(test.results) || test.results.length !== 1 || test.results[0].retry !== 0)
          throw strictError;
        const res = test.results[0];
        if (
          spec.ok === true &&
          test.status === 'expected' &&
          test.expectedStatus === 'passed' &&
          res.status === 'passed'
        ) {
          passedCount += 1;
        } else if (
          (test.status === 'skipped' || res.status === 'skipped') &&
          hasNonVerdictAnnotation(test, res)
        ) {
          absentCases.push(spec.title);
        } else {
          throw strictError;
        }
        actual.push([
          (spec.file ?? suite.file)?.replace(/^tests\/e2e\//, ''),
          spec.title,
          test.projectName,
        ]);
      }
      for (const child of suite.suites ?? []) visit(child);
    };
    visit(report);
    const keys = (rows) => rows.map((row) => JSON.stringify(row)).sort();
    if (
      passedCount < 1 ||
      absentCases.length < 1 ||
      JSON.stringify(keys(actual)) !== JSON.stringify(keys(liveCases))
    )
      throw strictError;
    return { verdict: 'absent-non-verdict', absentCases };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  if (mode === 'admit')
    admitTournamentOnly(JSON.parse(process.env.CLIENT_NAVIGATION_PAYLOAD || 'null'));
  else if (['browser', 'live'].includes(mode) && process.argv.length === 4) {
    assertTournamentReport(JSON.parse(readFileSync(process.argv[3], 'utf8')), mode);
    console.log(
      `Scoped tournament ${mode} cases passed once; no satellite or patch-specific failure-path certification.`
    );
  } else if (mode === 'live-or-absent-non-verdict' && process.argv.length === 4) {
    const outcome = classifyTournamentLiveReport(JSON.parse(readFileSync(process.argv[3], 'utf8')));
    const absent = outcome.verdict === 'absent-non-verdict';
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `absent_non_verdict=${absent}\n`);
    if (absent) {
      const msg = `NON-VERDICT: scoped tournament live cases stood down on proved absent natural subject(s) (${outcome.absentCases.join('; ')}); no certificate awarded and no defect reported.`;
      console.log(`::warning::UNKNOWN: ${msg}`);
      if (process.env.GITHUB_STEP_SUMMARY)
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${msg}\n`);
    } else {
      console.log(
        'Scoped tournament live cases passed once; no satellite or patch-specific failure-path certification.'
      );
    }
  } else
    throw new Error(
      'Usage: tournament-client-certificate.mjs admit | browser REPORT | live REPORT | live-or-absent-non-verdict REPORT'
    );
}
