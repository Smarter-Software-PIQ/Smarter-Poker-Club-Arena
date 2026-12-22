#!/usr/bin/env node
// A MIGRATION KEEPS THE UNION LAW BEFORE IT MERGES (2026-12-22).
//
// On 2026-12-18 window migration 20261217193516 dropped the policy
// union_overseer_read from public.table_seats, on purpose and correctly: a
// wider policy already covered it. public.fn_union_law_selftest() still named
// that policy, nothing ran the self-test between the author and production,
// and the nightly run at 00:20 UTC raised a critical money-integrity alert
// (financial_alerts 33400283, fixed by 20261219040640). The law was never
// broken; the self-test and the schema had stopped agreeing.
//
// The pre-merge rehearsal already installs a pull request's migrations on a
// schema-only copy of production. This asks the copy's own self-test the same
// question before and after that install:
//
//   capture <file>   run the self-test on the copy and keep its answer
//   compare <file>   run it again and judge the two answers
//
// Three outcomes, never two (CLAUDE.md 10.86):
//   PASS     both answers were read and the install added no breach
//   REFUSED  the install added a breach the copy did not have before: exit 1
//   UNKNOWN  an answer could not be read: a warning annotation and a summary
//            line that says NOT JUDGED, exit 0
// UNKNOWN does not block. The self-test is production's own function running
// on a copy with no rows; if it cannot run there, refusing would stop every
// migration in the repository for a reason no author can repair. The nightly
// self-test on production is still the reader of last resort.
//
// A breach the copy already has (it has no rows and no cron jobs) is in both
// answers and is never held against the pull request. A pull request that
// changes what the law requires amends fn_union_law_selftest in the same
// pull request; the self-test on the copy then agrees and this passes.
//
// Pinned by tests/a-migration-keeps-the-union-law-before-merge.law.test.ts.

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const SELFTEST_SQL = 'SELECT public.fn_union_law_selftest()::text;';

/** Stable text for one breach, whatever order its keys were built in. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The breaches of one captured answer, or null when the answer cannot be read. */
export function breachesOf(capture) {
  if (!capture || capture.ok !== true) return null;
  const result = capture.result;
  if (!result || typeof result !== 'object' || !Array.isArray(result.breaches)) return null;
  return result.breaches.map(canonical);
}

/**
 * Judge the self-test's answer before and after the install.
 * @returns {{outcome: 'pass'|'refused'|'unknown', added: string[], reason: string}}
 */
export function judge(before, after) {
  const was = breachesOf(before);
  const is = breachesOf(after);
  if (was === null || is === null) {
    const side = was === null ? 'before' : 'after';
    const capture = was === null ? before : after;
    return {
      outcome: 'unknown',
      added: [],
      reason: `the self-test's answer ${side} the install could not be read: ${
        (capture && capture.error) || 'no result'
      }`,
    };
  }
  const known = new Set(was);
  const added = is.filter((b) => !known.has(b));
  return added.length
    ? { outcome: 'refused', added, reason: 'the install added a union law breach' }
    : { outcome: 'pass', added: [], reason: 'the install added no union law breach' };
}

/** Run the self-test on the copy. Never throws: a failure is a capture with ok false. */
export function capture(psqlArgv) {
  if (!psqlArgv.length) return { ok: false, error: 'REHEARSAL_PSQL is not set' };
  const run = spawnSync(psqlArgv[0], [...psqlArgv.slice(1), '-qAt', '-v', 'ON_ERROR_STOP=1'], {
    input: SELFTEST_SQL,
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (run.error) return { ok: false, error: String(run.error.message || run.error) };
  if (run.status !== 0) {
    return { ok: false, error: (run.stderr || `psql exited ${run.status}`).trim().slice(0, 600) };
  }
  const line = run.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .pop();
  try {
    return { ok: true, result: JSON.parse(line ?? '') };
  } catch {
    return { ok: false, error: `the self-test did not answer JSON: ${String(line).slice(0, 200)}` };
  }
}

function summary(text) {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

function main(argv) {
  const [mode, file] = argv;
  const psqlArgv = (process.env.REHEARSAL_PSQL || '').split(/\s+/).filter(Boolean);
  if (!file || (mode !== 'capture' && mode !== 'compare')) {
    console.error('usage: union-law-selftest-on-copy.mjs capture|compare <file>');
    return 2;
  }
  if (mode === 'capture') {
    const answer = capture(psqlArgv);
    writeFileSync(file, JSON.stringify(answer));
    console.log(
      answer.ok
        ? `union law self-test before the install: ${answer.result.breaches?.length ?? '?'} breach(es) on the copy`
        : `union law self-test before the install could not be read: ${answer.error}`
    );
    return 0;
  }
  let before = { ok: false, error: `${file} was not written by the capture step` };
  if (existsSync(file)) {
    try {
      before = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      before = { ok: false, error: `${file} is not JSON` };
    }
  }
  const verdict = judge(before, capture(psqlArgv));
  summary('### Union law self-test on the copy');
  if (verdict.outcome === 'pass') {
    summary("PASS: the pull request's migrations added no union law breach.");
    return 0;
  }
  if (verdict.outcome === 'unknown') {
    summary(`UNKNOWN, NOT JUDGED: ${verdict.reason}`);
    console.log(`::warning title=Union law self-test not judged::${verdict.reason}`);
    return 0;
  }
  summary(
    '**REFUSED**: after these migrations install, `public.fn_union_law_selftest()` reports a breach it did not report before:'
  );
  for (const b of verdict.added) summary(`- \`${b}\``);
  summary(
    'Either the migration removed something the union law requires, or the law changed and the self-test was not told. ' +
      'If the change is intended, amend `public.fn_union_law_selftest()` in this pull request so the two agree ' +
      '(20261219040640 is the worked example). On production this would have paged as a critical money-integrity alert at 00:20 UTC. ' +
      'This install also carries migrations that are on main and not yet installed in production: if nothing in this pull request ' +
      'touches what the breach names, the cause is one of those and is already on main.'
  );
  console.log(
    `::error title=A migration breaks the union law self-test::${verdict.added.join(' ')}`
  );
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
