#!/usr/bin/env node
// Release certification requires every named subject, not merely one executed
// test in the shared spec file. Missing natural subjects remain non-verdicts.
import { appendFileSync, readFileSync } from 'node:fs';

const required = [
  ...['MTT', 'SPIN', 'SNG'].map(
    (format) => `an already-running ${format} table stays realtime and recovers one owner`
  ),
  'an already-running table stays live and recovers one owner after a network loss',
];
const layout = 'occupied six and nine seat cash layouts preserve mobile displays';
const phones = [320, 375, 393, 430].map((width) => `${width}px physical phone`);
const file = 'production-live-table-realtime.spec.ts';
const project = 'webkit-live-table-realtime';

function coverage(report) {
  const specs = [];
  function visit(suite) {
    if (!suite || typeof suite !== 'object') throw new Error('unreadable suite');
    if (suite.specs !== undefined && !Array.isArray(suite.specs))
      throw new Error('unreadable specs');
    if (suite.suites !== undefined && !Array.isArray(suite.suites))
      throw new Error('unreadable suites');
    for (const spec of suite.specs ?? []) specs.push({ spec, suite: suite.title });
    for (const child of suite.suites ?? []) visit(child);
  }
  if (!Array.isArray(report?.suites)) throw new Error('missing suites');
  visit(report);
  function missingCase(title, phone) {
    const matches = specs.filter(
      ({ spec, suite }) =>
        spec?.title === title &&
        (!phone || suite === phone) &&
        [file, `tests/e2e/${file}`].includes(spec.file)
    );
    if (matches.length !== 1) return true;
    const { spec } = matches[0];
    const tests = spec.tests;
    if (spec.ok !== true || !Array.isArray(tests) || tests.length !== 1) return true;
    const test = tests[0];
    return !(
      test.projectName === project &&
      test.expectedStatus === 'passed' &&
      test.status === 'expected' &&
      Array.isArray(test.results) &&
      test.results.length === 1 &&
      test.results[0]?.status === 'passed'
    );
  }
  const missing = required.filter((title) => missingCase(title));
  for (const phone of phones) {
    if (missingCase(layout, phone)) missing.push(`${phone}: ${layout}`);
  }
  // A recorded non-verdict anywhere in the certificate (a layout or format
  // production lacked) means it could not test that subject. It is never
  // certified around, whichever case carried it (support/nonVerdict.ts).
  for (const { spec } of specs) {
    for (const test of Array.isArray(spec?.tests) ? spec.tests : []) {
      const annotations = [
        ...(Array.isArray(test?.annotations) ? test.annotations : []),
        ...(Array.isArray(test?.results)
          ? test.results.flatMap((result) =>
              Array.isArray(result?.annotations) ? result.annotations : []
            )
          : []),
      ];
      const nonVerdict = annotations.find((annotation) => annotation?.type === 'non-verdict');
      if (nonVerdict) missing.push(`non-verdict: ${spec.title}: ${nonVerdict.description ?? ''}`);
    }
  }
  if (report.notRunReason || !Array.isArray(report.errors) || report.errors.length !== 0) {
    missing.push('report has no trustworthy error-free completion');
  }
  return { complete: missing.length === 0, missing };
}

let result;
try {
  result = coverage(JSON.parse(readFileSync(process.argv[2], 'utf8')));
} catch {
  result = { complete: false, missing: ['report is missing or unreadable'] };
}
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `complete=${result.complete}\n`);
}
const message = result.complete
  ? 'All four required games and four phone layouts passed in mobile WebKit.'
  : `NON-VERDICT: required live-table coverage is incomplete: ${result.missing.join('; ')}.`;
console.log(JSON.stringify(result));
console.log(message);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${message}\n`);
