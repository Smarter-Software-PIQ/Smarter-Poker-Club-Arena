import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  contracts,
  incompleteIsNonVerdict,
  inspectPhase1CustomizationReports,
} from '../../scripts/ci/phase1-customization-certificate-coverage.mjs';

const ROOT = resolve(__dirname, '../..');
const WORKFLOW = readFileSync(join(ROOT, '.github/workflows/post-deploy-e2e.yml'), 'utf8');

function workflowStep(name: string): string {
  const at = WORKFLOW.indexOf(`- name: ${name}`);
  if (at < 0) throw new Error(`workflow step not found: ${name}`);
  const lineStart = WORKFLOW.lastIndexOf('\n', at) + 1;
  const indent = WORKFLOW.slice(lineStart, at);
  const next = WORKFLOW.indexOf(`\n${indent}- name: `, at + 1);
  return next < 0 ? WORKFLOW.slice(at) : WORKFLOW.slice(at, next);
}

function validReport(contract: (typeof contracts)[number]) {
  return {
    errors: [],
    stats: { expected: 1, skipped: 0, unexpected: 0, flaky: 0 },
    suites: [
      {
        specs: [
          {
            file: contract.file,
            title: contract.title,
            ok: true,
            tests: [
              {
                projectName: 'chromium',
                expectedStatus: 'passed',
                status: 'expected',
                results: [{ status: 'passed', retry: 0 }],
              },
            ],
          },
        ],
      },
    ],
  };
}

function inspect(
  edit?: (reports: ReturnType<typeof validReport>[]) => void,
  names = contracts.map((contract) => contract.report)
) {
  const directory = mkdtempSync(join(tmpdir(), 'phase1-customization-coverage-'));
  try {
    const reports = contracts.map(validReport);
    edit?.(reports);
    const paths = reports.map((report, index) => {
      const path = join(directory, names[index] ?? `unexpected-${index}.json`);
      writeFileSync(path, JSON.stringify(report));
      return path;
    });
    return inspectPhase1CustomizationReports(paths);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe('the Phase 1 customization cutover certificate', () => {
  it('accepts exactly one first-attempt Chromium pass for every affected journey', () => {
    expect(inspect()).toEqual({ complete: true, missing: [] });
  });

  it.each([
    'report error',
    'not-run reason',
    'extra spec',
    'wrong file',
    'wrong title',
    'failed spec',
    'wrong project',
    'expected failure',
    'failed test',
    'missing result',
    'multiple attempts',
    'retry index',
    'failed result',
  ])('refuses %s instead of weakening the cutover receipt', (reason) => {
    const result = inspect((reports) => {
      const report = reports[0];
      const spec = report.suites[0].specs[0];
      const test = spec.tests[0];
      if (reason === 'report error') report.errors.push({ message: 'runner failed' } as never);
      if (reason === 'not-run reason') Object.assign(report, { notRunReason: 'not invoked' });
      if (reason === 'extra spec') report.suites[0].specs.push(structuredClone(spec));
      if (reason === 'wrong file') spec.file = 'some-other.spec.ts';
      if (reason === 'wrong title') spec.title = 'a weaker journey';
      if (reason === 'failed spec') spec.ok = false;
      if (reason === 'wrong project') test.projectName = 'webkit';
      if (reason === 'expected failure') test.expectedStatus = 'failed';
      if (reason === 'failed test') test.status = 'unexpected';
      if (reason === 'missing result') test.results = [];
      if (reason === 'multiple attempts') test.results.push({ status: 'passed', retry: 1 });
      if (reason === 'retry index') test.results[0].retry = 1;
      if (reason === 'failed result') test.results[0].status = 'failed';
    });
    expect(result.complete).toBe(false);
    expect(result.missing).toContain(
      'customization-realtime.json did not contain its one exact first-attempt pass'
    );
  });

  it('refuses a missing, duplicated, renamed, malformed, or empty report set', () => {
    expect(inspectPhase1CustomizationReports([]).complete).toBe(false);
    expect(
      inspect(undefined, [
        'customization-realtime.json',
        'customization-realtime.json',
        'customization-commerce.json',
      ]).complete
    ).toBe(false);

    const directory = mkdtempSync(join(tmpdir(), 'phase1-customization-coverage-'));
    try {
      const paths = contracts.map((contract, index) => {
        const path = join(directory, contract.report);
        writeFileSync(path, index === 1 ? '{' : JSON.stringify(validReport(contract)));
        return path;
      });
      expect(inspectPhase1CustomizationReports(paths).complete).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('wires the narrow evidence into the seal without hiding the broad client verdict', () => {
    expect(WORKFLOW).toContain(
      "phase1_certified: ${{ steps.phase1_verdict.outcome == 'success' && steps.phase1_verdict.outputs.certified == 'true' }}"
    );
    expect(
      WORKFLOW.match(
        /certified: \$\{\{ steps\.release_window\.outcome == 'success' && steps\.release_window\.outputs\.certified == 'true' \}\}/g
      )
    ).toHaveLength(2);
    expect(WORKFLOW).toContain('id: phase1_coverage');
    expect(WORKFLOW).toContain('id: account_cleanup');
    expect(WORKFLOW).toContain(
      'CUSTOMIZATION_COVERAGE_OUTCOME: ${{ steps.phase1_coverage.outcome }}'
    );
    expect(WORKFLOW).toContain('RELEASE_WINDOW_OUTCOME: ${{ steps.release_window.outcome }}');
    expect(WORKFLOW).toContain(
      'PHASE1_RELEASE_CERTIFIED: ${{ steps.phase1_release.outputs.certified }}'
    );
    expect(WORKFLOW).toContain('PHASE1_RELEASE_OUTCOME: ${{ steps.phase1_release.outcome }}');
    expect(WORKFLOW).toContain('ACCOUNT_CLEANUP_OUTCOME: ${{ steps.account_cleanup.outcome }}');
    expect(WORKFLOW).toContain('phase1-customization-certificate-coverage.mjs');
    for (const contract of contracts) {
      expect(WORKFLOW).toContain(`e2e-report/${contract.report}`);
    }
    const sealStart = WORKFLOW.indexOf('  phase1-customization-cutover-seal:');
    const nextJob = WORKFLOW.indexOf('\n  post-deploy-verdict:', sealStart);
    const seal = WORKFLOW.slice(sealStart, nextJob > sealStart ? nextJob : undefined);
    expect(seal).toContain("needs.production-e2e.outputs.phase1_certified == 'true'");
    // The whole-job window is reported, never required: the seal's client
    // evidence is the bracket around its own three journeys (2026-10-07).
    expect(seal).not.toContain("needs.production-e2e.outputs.certified == 'true'");
    expect(seal).not.toContain("needs.production-e2e.result == 'success'");
    expect(workflowStep('Write the durable cutover receipt')).toContain(
      "if: steps.artifacts.outcome == 'success' && steps.artifacts.outputs.ready == 'true'"
    );
  });

  it.each([
    {
      coverage: 'true',
      coverageOutcome: 'success',
      cleanup: 'success',
      release: 'true',
      releaseOutcome: 'success',
      bracketOutcome: 'success',
      status: 0,
      certified: true,
    },
    {
      coverage: 'true',
      coverageOutcome: 'success',
      cleanup: 'success',
      release: 'false',
      releaseOutcome: 'success',
      bracketOutcome: 'success',
      status: 0,
      certified: false,
    },
    {
      coverage: 'true',
      coverageOutcome: 'failure',
      cleanup: 'success',
      release: 'true',
      releaseOutcome: 'success',
      bracketOutcome: 'success',
      status: 1,
      certified: false,
    },
    {
      coverage: 'true',
      coverageOutcome: 'success',
      cleanup: 'success',
      release: 'true',
      releaseOutcome: 'failure',
      bracketOutcome: 'success',
      status: 1,
      certified: false,
    },
    {
      coverage: 'false',
      coverageOutcome: 'success',
      cleanup: 'success',
      release: 'true',
      releaseOutcome: 'success',
      bracketOutcome: 'success',
      status: 1,
      certified: false,
    },
    {
      coverage: 'true',
      coverageOutcome: 'success',
      cleanup: 'failure',
      release: 'true',
      releaseOutcome: 'success',
      bracketOutcome: 'success',
      status: 1,
      certified: false,
    },
    {
      coverage: 'true',
      coverageOutcome: 'success',
      cleanup: 'success',
      release: 'true',
      releaseOutcome: 'success',
      bracketOutcome: 'failure',
      status: 1,
      certified: false,
    },
  ])(
    'classifies coverage=$coverage/$coverageOutcome cleanup=$cleanup bracket=$release/$bracketOutcome window=$releaseOutcome without inventing a seal',
    ({
      coverage,
      coverageOutcome,
      cleanup,
      release,
      releaseOutcome,
      bracketOutcome,
      status,
      certified,
    }) => {
      const block = workflowStep('Classify the Phase 1 customization certificate');
      const body = block.split('\n        run: |\n')[1];
      expect(body).toBeDefined();
      const directory = mkdtempSync(join(tmpdir(), 'phase1-customization-verdict-'));
      try {
        const output = join(directory, 'output.txt');
        const summary = join(directory, 'summary.md');
        writeFileSync(output, '');
        writeFileSync(summary, '');
        const result = spawnSync(
          'bash',
          ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', body.replace(/^ {10}/gm, '')],
          {
            cwd: ROOT,
            encoding: 'utf8',
            env: {
              ...process.env,
              CUSTOMIZATION_COVERAGE_COMPLETE: coverage,
              CUSTOMIZATION_COVERAGE_OUTCOME: coverageOutcome,
              ACCOUNT_CLEANUP_OUTCOME: cleanup,
              PHASE1_RELEASE_CERTIFIED: release,
              PHASE1_RELEASE_OUTCOME: bracketOutcome,
              RELEASE_WINDOW_OUTCOME: releaseOutcome,
              GITHUB_OUTPUT: output,
              GITHUB_STEP_SUMMARY: summary,
            },
          }
        );
        expect(result.status).toBe(status);
        expect(readFileSync(output, 'utf8')).toContain(`certified=${certified}`);
        if (coverage === 'true' && cleanup === 'success' && release === 'false') {
          expect(readFileSync(summary, 'utf8')).toContain('NON-VERDICT');
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );
});

describe('a journey a release change interrupted is not a second red (runs 51624313742, 51654896706)', () => {
  const cut = (...reports: string[]) => ({
    complete: false,
    missing: reports.map((r) => `${r} did not contain its one exact first-attempt pass`),
  });
  const judge = (result: { complete: boolean; missing: string[] }, listed: string) => {
    const directory = mkdtempSync(join(tmpdir(), 'phase1-non-verdict-'));
    try {
      if (listed) writeFileSync(join(directory, 'superseded-non-verdicts.txt'), listed);
      return incompleteIsNonVerdict(result, directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };
  const [first, second] = contracts.map((c) => c.report);

  it('needs every incomplete journey to be a proved non-verdict', () => {
    expect(judge(cut(first, second), `${first}\n${second}\n`)).toBe(true);
    expect(judge(cut(first, second), `${first}\n`)).toBe(false);
    expect(judge(cut(first), '')).toBe(false);
    expect(
      judge({ complete: false, missing: [`${first} is missing or unreadable`] }, `${first}\n`)
    ).toBe(false);
    expect(judge({ complete: true, missing: [] }, `${first}\n`)).toBe(false);
  });

  it.each([
    { nonVerdict: 'true', cleanup: 'success', window: 'success', status: 0 },
    { nonVerdict: 'false', cleanup: 'success', window: 'success', status: 1 },
    { nonVerdict: '', cleanup: 'success', window: 'success', status: 1 },
    { nonVerdict: 'true', cleanup: 'failure', window: 'success', status: 1 },
    { nonVerdict: 'true', cleanup: 'success', window: 'failure', status: 1 },
  ])('ends $status and never seals for %o', ({ nonVerdict, cleanup, window, status }) => {
    const body = workflowStep('Classify the Phase 1 customization certificate').split(
      '\n        run: |\n'
    )[1];
    const directory = mkdtempSync(join(tmpdir(), 'phase1-non-verdict-step-'));
    try {
      const output = join(directory, 'output.txt');
      writeFileSync(output, '');
      const result = spawnSync('bash', ['-e', '-c', body.replace(/^ {10}/gm, '')], {
        encoding: 'utf8',
        env: {
          ...process.env,
          CUSTOMIZATION_COVERAGE_COMPLETE: 'false',
          CUSTOMIZATION_COVERAGE_OUTCOME: 'success',
          CUSTOMIZATION_COVERAGE_NON_VERDICT: nonVerdict,
          ACCOUNT_CLEANUP_OUTCOME: cleanup,
          PHASE1_RELEASE_CERTIFIED: 'true',
          PHASE1_RELEASE_OUTCOME: 'success',
          RELEASE_WINDOW_OUTCOME: window,
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: join(directory, 'summary.md'),
        },
      });
      expect(result.status).toBe(status);
      expect(readFileSync(output, 'utf8')).toBe('certified=false\n');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('the Phase 1 seal is owed exactly when its own condition holds', () => {
  const condition = (text: string) =>
    text
      .replace(/\s+/g, ' ')
      .replace(/^.*?\$\{\{ (?:always\(\) && )?/, '')
      .replace(/ \}\}.*$/, '')
      .trim();

  it('keeps SEAL_OWED in the verdict recorder identical to the seal job if', () => {
    const sealJob = WORKFLOW.slice(WORKFLOW.indexOf('  phase1-customization-cutover-seal:'));
    const sealIf = sealJob.slice(sealJob.indexOf('    if: >-'), sealJob.indexOf('    name:'));
    const verdictJob = WORKFLOW.slice(WORKFLOW.indexOf('  post-deploy-verdict:'));
    const owed = verdictJob.slice(
      verdictJob.indexOf('SEAL_OWED: >-'),
      verdictJob.indexOf('        run: |', verdictJob.indexOf('SEAL_OWED: >-'))
    );
    expect(condition(sealIf)).toContain("needs.production-e2e.outputs.phase1_certified == 'true'");
    expect(condition(owed)).toBe(condition(sealIf));
    expect(verdictJob).toContain(
      "UNOWED_LANES+=$'Seal certified Phase 1 customization cutover\\n'"
    );
    // The SEO lane is owed only for a publisher event; an engine-triggered
    // certificate (run 37604057526, which sealed) skips it by design.
    const seoJob = WORKFLOW.slice(
      WORKFLOW.indexOf('  seo-contract:'),
      WORKFLOW.indexOf('  production-e2e:')
    );
    const seoIf = seoJob.match(/\n {4}if: (.+)\n/)?.[1];
    expect(seoIf).toBeDefined();
    expect(verdictJob).toContain(`SEO_OWED: \${{ ${seoIf} }}`);
    expect(verdictJob).toContain("UNOWED_LANES+=$'The Live SEO Contract Holds\\n'");
    expect(verdictJob).toMatch(/permissions:\n(?:\s+#.*\n)*\s+actions: read\n\s+contents: read/);
  });

  it('runs the gameplay journey alone: its grep selects the contracted case and no other', () => {
    // Post-Deploy E2E 43635213490, 43643304336 and 43652573106: the file ran
    // whole, so its report held two specs and the coverage contract (exactly
    // one) answered NON-VERDICT. In 43643304336 both cases passed; in the
    // other two the celebration case failed on a release-identity mismatch.
    // The celebration case now runs as its own suite in the same sweep.
    const sweep = workflowStep('Run the specs that need a deployed page');
    const line = sweep
      .split('\n')
      .find((text) => text.trim().startsWith('run_suite gameplay-customization-runtime.json'));
    const grep = /--grep=(\S+)/.exec(line ?? '')?.[1];
    expect(grep).toBeDefined();
    const pattern = new RegExp(grep!);
    const spec = readFileSync(
      join(ROOT, 'tests/e2e/gameplay-customization-runtime.spec.ts'),
      'utf8'
    );
    // Every case in the file, by its Playwright title path: describe, then test.
    const cases: string[] = [];
    let describe = '';
    for (const text of spec.split('\n')) {
      const d = /^test\.describe\('([^']+)'/.exec(text);
      if (d) describe = d[1];
      const t = /^ {2}test\('([^']+)'/.exec(text);
      if (t) cases.push(`${describe} ${t[1]}`);
    }
    expect(cases.length).toBeGreaterThanOrEqual(2);
    // Playwright greps the title path (project, file, describe, test) joined by
    // spaces, so the pattern is not anchored at the describe.
    const selected = cases.filter((title) => pattern.test(title));
    const contract = contracts.find((c) => c.report === 'gameplay-customization-runtime.json')!;
    expect(selected).toEqual([`production routed gameplay customization ${contract.title}`]);
    // The other case still runs on every publication: its own suite and
    // report, after the bracket, selecting only that case, and its failure
    // still fails the sweep.
    const other = sweep
      .split('\n')
      .find((text) => text.trim().startsWith('run_suite gameplay-hero-celebration.json'));
    const otherPattern = new RegExp(/--grep=(\S+)/.exec(other ?? '')?.[1] ?? '$^');
    expect(cases.filter((title) => otherPattern.test(title))).toEqual(
      cases.filter((title) => !pattern.test(title))
    );
    expect(cases.filter((title) => !pattern.test(title))).toHaveLength(1);
    expect(sweep.indexOf('run_suite gameplay-hero-celebration.json')).toBeGreaterThan(
      sweep.indexOf('read_release release-bracket/phase1-after.json')
    );
    expect(sweep).toContain(
      'gameplay_hero_celebration_rc=$?; [ $gameplay_hero_celebration_rc -ne 0 ] && rc=$gameplay_hero_celebration_rc'
    );
    // A skip exits 0 and the shared check counts by spec file, so this report
    // is also checked alone, in its own step with the shared check's condition,
    // after that shared check; a report that executed nothing fails the job.
    const alone = workflowStep('Did the hero celebration case actually execute?');
    expect(alone).toContain(
      'run: node scripts/ci/assert-e2e-actually-ran.mjs e2e-report/gameplay-hero-celebration.json'
    );
    expect(alone).not.toMatch(/continue-on-error|\|\| *(true|:)/);
    const shared = workflowStep('Did the suite actually verify production?');
    expect(/\n\s+if: (.*)/.exec(alone)?.[1]).toBe(/\n\s+if: (.*)/.exec(shared)?.[1]);
    expect(
      WORKFLOW.indexOf('- name: Did the hero celebration case actually execute?')
    ).toBeGreaterThan(WORKFLOW.indexOf('- name: Did the suite actually verify production?'));
    expect(workflowStep('Did the suite actually verify production?')).toContain(
      'e2e-report/gameplay-hero-celebration.json'
    );
  });

  it('brackets the three journeys, and runs them before every other sweep suite', () => {
    const sweep = workflowStep('Run the specs that need a deployed page');
    const before = sweep.indexOf('read_release release-bracket/phase1-before.json');
    const after = sweep.indexOf('read_release release-bracket/phase1-after.json');
    expect(before).toBeGreaterThan(0);
    expect(after).toBeGreaterThan(before);
    for (const contract of contracts) {
      const at = sweep.indexOf(`run_suite ${contract.report}`);
      expect(at).toBeGreaterThan(before);
      expect(at).toBeLessThan(after);
    }
    expect(after).toBeLessThan(sweep.indexOf('run_suite stats.json'));
    const classify = workflowStep('Classify the release the Phase 1 journeys ran against');
    expect(classify).toContain('production-e2e-provenance.mjs bracket "$EXPECTED_LIVE_SHA"');
    expect(classify).toContain(
      'release-bracket/phase1-before.json release-bracket/phase1-after.json'
    );
  });
});
