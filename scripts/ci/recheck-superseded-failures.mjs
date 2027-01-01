#!/usr/bin/env node
/**
 * recheck-superseded-failures.mjs - a failure in a superseded post-deploy run
 * is re-run against the release production now serves before it may be called
 * a non-verdict.
 *
 * WHY (Post-Deploy E2E run 48661334986, 2026-12-10)
 *
 * classify-superseded-failure.mjs turns every failure of a run whose release was
 * superseded mid-run into a NON-VERDICT, because an older spec can legitimately
 * fail against a newer site. That also swallowed a real defect: "all visible
 * settings and category filters survive UI logout and a fresh device" failed in
 * Chromium and WebKit on f92efe31, production advanced to 433e9981 mid-run, and
 * the job reported success. The same test had failed the run before, for the
 * same reason (Color-Blind Safe Deck unchecked on the fresh device; fixed in
 * #13126 / #13127).
 *
 * THE RULE
 *   1. Run the existing classifier. Anything but "superseded" (exit 3) is the
 *      caller's real failure: exit 1.
 *   2. Superseded: re-run exactly the failed tests, by title, from the spec
 *      files AS WRITTEN AT THE RELEASE PRODUCTION NOW SERVES (git checkout of
 *      tests/e2e and playwright.config.ts at that SHA, restored afterwards), so
 *      a spec the newer release legitimately changed is not a false red.
 *      The re-run is also TOLD that release: every variable a spec reads as "the
 *      client release I must see" (CLIENT_RELEASE_ENV) is set to it. Until
 *      2026-12-17 the re-run inherited the superseded SHA, so a spec that checks
 *      build-info.json failed on the version it was told to expect, and a plain
 *      publish overlap was reported as a reproduced defect (run 50136677814:
 *      expected 8dfd2a73, production served cc6179b5).
 *   3. The re-run passes, or the failed tests no longer exist at that release:
 *      exit 3, a non-verdict exactly as before.
 *   4. If both failures prove only a publication change, confirm the next
 *      protected release and check that one case there once. It must pass.
 *   5. The re-run fails: exit 4. The failure reproduced on the newer release; it
 *      is a defect and the caller keeps its red. An ::error:: annotation and the
 *      step summary name the tests and both SHAs.
 *
 * usage: recheck-superseded-failures.mjs --report <playwright.json> --expected <sha>
 *   recheck-superseded-failures.mjs --start <report> --expected <sha> -- <specs and flags>
 *        [--build-info <file>] -- <playwright flags (project, reporter, workers)>
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const NON_VERDICT_EXIT = 3;
export const REPRODUCED_EXIT = 4;
const FAILED = new Set(['failed', 'timedOut', 'interrupted']);
// Keep the support imports on the same release during the recheck and
// restore them together on every exit, including a second publication.
// A spec may read a constant out of src so it cannot drift from the page.
// 2026-12-24 (run 51525010337): the newer spec came without the src it imports,
// loaded nothing, and the crash was reported as a reproduced defect.
const RESTORED_PATHS = [
  'tests/e2e',
  'src',
  'playwright.config.ts',
  'scripts/ci/await-engine-gameplay.mjs',
  'scripts/ci/platform-freeze-window.mjs',
];
/**
 * The re-run writes its pictures here. Playwright empties its output directory
 * when it starts, so sharing one with the first run deleted the only evidence of
 * the failure being re-checked (run 51561183494 kept no picture of it).
 */
export const RECHECK_OUTPUT = 'test-results/superseded-recheck';
/** Every variable a production spec reads as the client release it must find live. */
export const CLIENT_RELEASE_ENV = ['LIVE_SHA', 'DOWNLINE_JOURNEY_SHA', 'EXPECTED_CLIENT_SHA'];

/**
 * The environment of the re-run: each client release variable the caller set
 * names the release production now serves. A variable the caller left unset
 * stays unset, and the engine release (EXPECTED_ENGINE_SHA) is never touched.
 */
export function recheckEnv(env, live) {
  const out = { ...env };
  for (const name of CLIENT_RELEASE_ENV) if (out[name]) out[name] = live;
  // The question here is the release production serves NOW, so the browsers
  // must follow the public address, not the release the first run was kept on.
  delete out.CA_PINNED_CLIENT_RELEASE;
  return out;
}

/** Every test of a Playwright JSON report that ended unexpectedly, by file and title. */
export function failedTests(report) {
  const out = [];
  const seen = new Set();
  const walk = (suite, file) => {
    const here = suite?.file || file;
    for (const spec of suite?.specs || []) {
      for (const test of spec.tests || []) {
        const results = test.results || [];
        const last = results[results.length - 1];
        const unexpected =
          test.status === 'unexpected' || (test.status === undefined && last && FAILED.has(last.status));
        if (!unexpected) continue;
        const specFile = spec.file || here;
        const key = specFile + '\u0000' + spec.title;
        if (!specFile || !spec.title || seen.has(key)) continue;
        seen.add(key);
        out.push({ file: specFile, title: spec.title, project: test.projectName || null });
      }
    }
    for (const child of suite?.suites || []) walk(child, here);
  };
  for (const suite of report?.suites || []) walk(suite, suite?.file);
  return out;
}

/** True only when a report says the run stopped on an error with no test result at all. */
export function nothingRan(path) {
  let report;
  try {
    report = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return false;
  }
  const { expected = 0, unexpected = 0, flaky = 0 } = report.stats || {};
  return (report.errors?.length || 0) > 0 && expected + unexpected + flaky === 0;
}

/** A --grep pattern matching exactly these titles (regex metacharacters escaped). */
export function grepFor(titles) {
  const unique = [...new Set(titles)].filter(Boolean);
  if (!unique.length) return null;
  return unique.map((t) => t.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|');
}

/** Map a report-relative spec file to its repository path. */
export function repoSpecPath(file) {
  const clean = String(file).replace(/^\.\//, '');
  return clean.startsWith('tests/') ? clean : 'tests/e2e/' + clean;
}

/**
 * Decide from the pieces; pure so the rule is testable without a browser.
 *   classifierExit  exit code of classify-superseded-failure.mjs
 *   failed          failedTests(report)
 *   presentAtLive   repo paths that exist at the live SHA
 *   rerunExit       exit code of the re-run (undefined when none ran)
 */
export function decide({ classifierExit, failed, presentAtLive, rerunExit }) {
  if (classifierExit !== NON_VERDICT_EXIT) return { exit: 1, verdict: 'not-superseded' };
  const runnable = failed.filter((t) => presentAtLive.includes(repoSpecPath(t.file)));
  if (!runnable.length) return { exit: NON_VERDICT_EXIT, verdict: 'nothing-to-recheck' };
  if (rerunExit === undefined) return { exit: NON_VERDICT_EXIT, verdict: 'pending', runnable };
  if (rerunExit === 0) return { exit: NON_VERDICT_EXIT, verdict: 'did-not-reproduce', runnable };
  return { exit: REPRODUCED_EXIT, verdict: 'reproduced', runnable };
}

function parseArgs(argv) {
  const at = argv.indexOf('--');
  const own = at < 0 ? argv : argv.slice(0, at);
  const flags = at < 0 ? [] : argv.slice(at + 1);
  const args = {};
  for (let i = 0; i < own.length; i += 2) args[own[i].replace(/^--/, '')] = own[i + 1];
  return { ...args, flags };
}

function summary(line) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n');
}

// A publication can also overtake the recheck. Require a single failed
// result, no other errors, and the spec's post-cleanup receipt at both hops.
// Never infer version skew from assertion text or from the clock.
function releaseChange(report, expected) {
  try {
    const data = JSON.parse(readFileSync(report, 'utf8'));
    if (data.errors?.length) return null;
    const tests = [];
    function visit(suite) {
      for (const spec of suite.specs || []) tests.push(...spec.tests);
      for (const child of suite.suites || []) visit(child);
    }
    visit(data);
    const failed = tests.filter((test) => test.status === 'unexpected');
    if (tests.length !== 1 || failed.length !== 1 || failed[0].results.length !== 1) return null;
    const [result] = failed[0].results;
    if (result.status !== 'failed' || result.errors.length !== 1) return null;
    const proof = result.attachments.filter((a) => a.name === 'verified-client-release-change');
    if (proof.length !== 1) return null;
    const { before, after } = JSON.parse(Buffer.from(proof[0].body, 'base64').toString());
    return before === expected && after !== before && /^[0-9a-f]{40}$/.test(after) ? after : null;
  } catch {
    return null;
  }
}

function classify(expected, buildInfo) {
  const cls = spawnSync(
    process.execPath,
    ['scripts/ci/classify-superseded-failure.mjs', expected, ...(buildInfo ? [buildInfo] : [])],
    { encoding: 'utf8', timeout: 60_000 }
  );
  let live = null;
  try {
    live = JSON.parse((cls.stdout || '').trim().split('\n').pop()).actual || null;
  } catch {
    live = null;
  }
  return { status: cls.status, live };
}

function preserveInputs(expected) {
  // --expected is the runtime, not necessarily the previously aligned
  // assertions. Run 50854685609 restored an older Players spec after an
  // unrelated recheck. The workflow stages each selected path, including
  // mixed older assertions and newer support, so preserve that exact index.
  execFileSync('git', ['diff', '--quiet', '--', ...RESTORED_PATHS]);
  const untracked = execFileSync('git', [
    'ls-files', '--others', '--exclude-standard', '--', ...RESTORED_PATHS,
  ]);
  if (untracked.length) {
    throw new Error('Untracked verification inputs would be overwritten by the release recheck.');
  }
  const aligned = execFileSync('git', ['write-tree'], { encoding: 'utf8' }).trim();
  function selectInputs(tree) {
    // Restore removes tracked paths absent in the target. Overlay checkout
    // could leak a successor-only helper into every remaining suite.
    execFileSync(
      'git',
      ['restore', '--staged', '--worktree', '--source', tree, '--', ...RESTORED_PATHS],
      { stdio: 'inherit' }
    );
  }
  function restore() {
    selectInputs(aligned);
    execFileSync('git', ['clean', '-fdq', '--', 'tests/e2e'], { stdio: 'inherit' });
    execFileSync('git', ['diff', '--quiet', aligned, '--', ...RESTORED_PATHS]);
    console.log(`Restored verification inputs from aligned tree ${aligned} (runtime ${expected}).`);
  }
  return { selectInputs, restore };
}

// The broad sweep lasts longer than a publication. Start late journeys
// with the same qualified inputs a recheck would select, before opening
// a reserved account. Never change the job's original release bracket.
function startSuite(report, expected, cls, flags, buildInfo, successor = false) {
  const advanced = cls.status === NON_VERDICT_EXIT;
  const runtime = advanced ? cls.live : expected;
  const inputs = advanced ? preserveInputs(expected) : null;
  // Run 52221626345 lost the entire shard to 95 copies of the same
  // blocking Terms dialog. Bound the cascade. Only a proven forward
  // publication can start a second, complete directory with fresh setup.
  const routes = flags.includes('tests/e2e/routes');
  let status;
  try {
    inputs?.selectInputs(runtime);
    if (routes && !successor) flags = [...flags, '--max-failures=3'];
    const run = spawnSync('npx', ['playwright', 'test', ...flags], {
      stdio: 'inherit',
      env: {
        ...(advanced ? recheckEnv(process.env, runtime) : process.env),
        PLAYWRIGHT_JSON_OUTPUT_NAME: report,
      },
    });
    status = run.status ?? 1;
  } finally {
    inputs?.restore();
  }
  if (routes && !successor && status === 1 && existsSync(report)) {
    const next = classify(runtime, buildInfo);
    if (next.status === NON_VERDICT_EXIT && next.live !== runtime && /^[0-9a-f]{40}$/.test(next.live)) {
      renameSync(report, report + '.interrupted');
      summary(`Routes interrupted on \`${runtime}\`. Checking the entire directory on \`${next.live}\`.`);
      const full = flags.map((flag) =>
        flag.startsWith('--output=') ? flag + '-successor' : flag
      );
      return startSuite(report, runtime, next, full, buildInfo, true);
    }
  }
  if (successor && status === 0) {
    const { stats, errors } = JSON.parse(readFileSync(report, 'utf8'));
    if (!(stats?.expected > 0) || stats.skipped !== 0 || stats.unexpected !== 0 ||
        stats.flaky !== 0 || errors?.length !== 0) {
      console.error('The successor did not prove a clean route sweep.');
      status = 1;
    }
  }
  // Publish only after restoration. A failed suite can be rechecked only
  // against a successor of the version it actually tested.
  writeFileSync(report + '.runtime', runtime + '\n');
  if (advanced) summary(`Started \`${report}\` on \`${runtime}\` after \`${expected}\` was superseded. This cannot certify the earlier release.`);
  return status;
}

function main() {
  const { start, report = start, expected, 'build-info': buildInfo, flags } = parseArgs(process.argv.slice(2));
  if (!report || !/^[0-9a-f]{40}$/.test(expected || '')) {
    console.log(JSON.stringify({ verdict: 'invalid', reason: '--report and a 40-char --expected SHA are required' }));
    return 1;
  }
  const cls = classify(expected, buildInfo);
  let live = cls.live;
  if (cls.status === NON_VERDICT_EXIT && !/^[0-9a-f]{40}$/.test(live || '')) {
    console.log(JSON.stringify({ verdict: 'unreadable-live-sha' }));
    return 1;
  }
  if (start) {
    if (cls.status !== NON_VERDICT_EXIT && (cls.status !== 1 || live !== expected)) {
      console.error('Unable to verify the serving release before ' + report);
      return 1;
    }
    return startSuite(report, expected, cls, flags, buildInfo);
  }
  let failed = [];
  try {
    failed = existsSync(report) ? failedTests(JSON.parse(readFileSync(report, 'utf8'))) : [];
  } catch {
    failed = [];
  }
  const presentAtLive = [];
  if (cls.status === NON_VERDICT_EXIT) {
    for (const path of new Set(failed.map((t) => repoSpecPath(t.file)))) {
      try {
        execFileSync('git', ['cat-file', '-e', `${live}:${path}`], { stdio: 'ignore' });
        presentAtLive.push(path);
      } catch {
        /* removed at the newer release: cannot be re-checked */
      }
    }
  }
  let decision = decide({ classifierExit: cls.status, failed, presentAtLive });
  if (decision.verdict !== 'pending') {
    console.log(JSON.stringify({ ...decision, expected, live, failed }));
    if (decision.verdict === 'nothing-to-recheck')
      summary(`NON-VERDICT: \`${report}\` failed on superseded \`${expected}\`; none of its failed tests exist at \`${live}\` to re-check.`);
    return decision.exit;
  }
  const files = [...new Set(decision.runnable.map((t) => repoSpecPath(t.file)))];
  const grep = grepFor(decision.runnable.map((t) => t.title));
  const recheckReport = report.replace(/\.json$/, '') + '.superseded-recheck.json';
  const { selectInputs, restore } = preserveInputs(expected);
  function checkRelease(release, output, requireTest = false) {
    selectInputs(release);
    const run = spawnSync(
      'npx',
      ['playwright', 'test', ...files, ...flags, '--grep', grep, '--retries=0', `--output=${RECHECK_OUTPUT}`, ...(requireTest ? [] : ['--pass-with-no-tests'])],
      {
        stdio: 'inherit',
        env: { ...recheckEnv(process.env, release), PLAYWRIGHT_JSON_OUTPUT_NAME: output },
      }
    );
    return run.status ?? 1;
  }
  let rerunExit = 1;
  let lastReport = recheckReport;
  try {
    rerunExit = checkRelease(live, recheckReport);
    if (rerunExit === 1 && decision.runnable.length === 1 && releaseChange(report, expected) === live) {
      const observed = releaseChange(recheckReport, live);
      if (observed && observed !== expected) {
        const next = classify(live, buildInfo);
        if (next.status === NON_VERDICT_EXIT && next.live === observed) {
          summary(`Publication advanced again during the recheck from \`${live}\` to \`${observed}\`. Checking the same case once on the verified successor.`);
          live = observed;
          const finalReport = recheckReport.replace(/\.json$/, '.successor.json');
          lastReport = finalReport;
          rerunExit = checkRelease(live, finalReport, true);
          if (rerunExit === 0) {
            const { stats, errors } = JSON.parse(readFileSync(finalReport, 'utf8'));
            if (stats?.expected !== 1 || stats.skipped !== 0 || stats.unexpected !== 0 ||
                stats.flaky !== 0 || errors?.length !== 0) {
              console.log('::error::The successor report did not prove one passing test.');
              return 1;
            }
          }
        }
      }
    }
  } finally {
    restore();
  }
  if (rerunExit !== 0 && releaseChange(lastReport, live)) {
    const reason = `The release changed during verification of ${live}. No stable result for ${report}.`;
    console.log(`::error::${reason}`);
    summary(reason);
    return 1;
  }
  if (rerunExit !== 0 && nothingRan(lastReport)) {
    const reason = `COULD NOT TELL: the re-run of \`${report}\` at \`${live}\` stopped before any test ran.`;
    console.log(`::error::${reason}`);
    summary(reason);
    return 1;
  }
  decision = decide({ classifierExit: cls.status, failed, presentAtLive, rerunExit });
  const titles = decision.runnable.map((t) => t.title);
  console.log(JSON.stringify({ ...decision, expected, live, titles }));
  if (decision.exit === REPRODUCED_EXIT) {
    console.log(`::error::Reproduced on the release production now serves (${live}), not version skew: ${titles.join(' | ')}`);
    summary(`DEFECT: \`${report}\` failed on \`${expected}\` and the same tests failed again at \`${live}\`: ${titles.join('; ')}.`);
  } else {
    summary(`NON-VERDICT: \`${report}\` failed on superseded \`${expected}\` and passed when re-run at \`${live}\`.`);
  }
  return decision.exit;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
