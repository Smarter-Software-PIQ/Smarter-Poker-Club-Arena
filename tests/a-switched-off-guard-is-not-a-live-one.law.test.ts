/**
 * LAW: RETIRED AUTOMATION STAYS RETIRED, AND ONE UNREADABLE REPO IS ONE FINDING
 *
 * CLAUDE.md 10.86, applied to the estate audit.
 *
 * WHY IT BROKE. The audit asserted that Agent Autopilot was ALIVE, two months
 * after the owner retired it. On 2026-12-02 GitHub began refusing
 * `pull_request_target` in public repositories. World Hub's and Commander's
 * copies then failed to start on every pull request for three weeks, and the
 * audit printed `startup_failure` as "active". At the same time PepNationLab,
 * a repo it could not read, answered every section with a failure of its own:
 * 17 findings from one cause, one of them ("main is unprotected") not known to
 * be true. The alarm was red from 2026-10-22 and nobody read it.
 *
 * So: a retired workflow that is switched on is the finding; a deleted or
 * switched-off one is not; an answer that cannot be read is never either; and a
 * repo that cannot be read at all is named once and asked nothing else.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const AUDIT = resolve(ROOT, '.github/scripts/estate-integrity.sh');
const sandboxes: string[] = [];
// The real multi-repository shell audit measured 24.3s in the 321-file push
// suite. Bound the child at 45s and reserve 15s for reporting and cleanup.
const AUDIT_CHILD_TIMEOUT_MS = 45_000;
const AUDIT_TEST_TIMEOUT_MS = 60_000;

/** base64 of "guard\n" - identical in every repo, so section 2 stays quiet. */
const GUARD_B64 = 'Z3VhcmQK';

/**
 * A fake `gh` giving each repo a different autopilot state. The state endpoint
 * is asked by file name, and a repo without the file answers with a real 404:
 * a body on STDOUT and exit 1.
 */
function runAudit() {
  const sandbox = mkdtempSync(join(tmpdir(), 'estate-integrity-off-'));
  sandboxes.push(sandbox);
  const bin = join(sandbox, 'bin');
  const summary = join(sandbox, 'summary.md');
  mkdirSync(bin);

  const fakeGh = join(bin, 'gh');
  writeFileSync(
    fakeGh,
    `#!/usr/bin/env bash
set -u
case "\${1:-}" in
  api)
    endpoint="\${2:-}"
    case "$endpoint" in
      *A-Repo-That-Moved*)
        printf '{"message":"Not Found","status":"404"}\\n'; exit 1 ;;
      */actions/workflows/agent-autopilot.yml)
        case "$endpoint" in
          *Smarter-Poker-Club-Arena*) printf 'disabled_manually\\n' ;;
          *Smarter-Poker-World-Hub*)  printf 'active\\n' ;;
          *smarter-poker-commander*)  printf '{"message":"Not Found","status":"404"}\\n'; exit 1 ;;
          *commander-shared*)         printf 'something_new\\n' ;;
          *) printf '{"message":"Resource not accessible by integration","status":"403"}\\n'; exit 1 ;;
        esac ;;
      */commits\\?path=*) printf '2026-10-01T00:00:00Z\\n' ;;
      */contents/*) printf '${GUARD_B64}\\n' ;;
      */rulesets) printf '[{"id":101,"target":"branch"}]\\n' ;;
      */rulesets/101)
        printf '{"id":101,"target":"branch","enforcement":"active","bypass_actors":[],"rules":[{"type":"non_fast_forward"},{"type":"deletion"},{"type":"pull_request"},{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"Build"}]}}]}\\n' ;;
      */git/trees/*) printf '{"tree":[]}\\n' ;;
      repos/Smarter-Poker/*) printf 'main\\n' ;;
      *) exit 64 ;;
    esac ;;
  issue) [ "\${2:-}" = list ] || printf 'fixture issue write accepted\\n' ;;
  *) exit 64 ;;
esac
`
  );
  chmodSync(fakeGh, 0o755);

  const result = spawnSync('bash', [AUDIT], {
    cwd: ROOT,
    timeout: AUDIT_CHILD_TIMEOUT_MS,
    encoding: 'utf8',
    env: {
      ESTATE_INJECT_REPO: 'A-Repo-That-Moved',
      ...process.env,
      GH_TOKEN: 'fixture-read-token',
      GH_TOKEN_ISSUES: 'fixture-issue-token',
      GITHUB_REPOSITORY: 'Smarter-Poker/Smarter-Poker-Club-Arena',
      GITHUB_STEP_SUMMARY: summary,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
    },
  });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`Estate audit terminated by ${result.signal}`);

  const report = existsSync(summary) ? readFileSync(summary, 'utf8') : '';
  return { result, combined: `${result.stdout}\n${result.stderr}\n${report}` };
}

afterEach(() => {
  for (const sandbox of sandboxes.splice(0)) rmSync(sandbox, { recursive: true, force: true });
});

describe('LAW - retired automation stays retired, and one unreadable repo is one finding', () => {
  it(
    'raises a retired autopilot that is switched on, and nothing else about it',
    () => {
      const { result, combined } = runAudit();
      expect(result.status).toBe(1);
      expect(combined).toMatch(
        /\*\*Smarter-Poker-World-Hub\*\* [^\n]*Agent Autopilot is switched on/
      );
      expect(combined).toContain(
        'Smarter-Poker-Club-Arena: autopilot is switched off there (disabled_manually)'
      );
      expect(combined).toContain('smarter-poker-commander: no autopilot, as the owner decided');
      for (const repo of ['Smarter-Poker-Club-Arena', 'smarter-poker-commander']) {
        expect(combined).not.toMatch(new RegExp(`\\*\\*${repo}\\*\\* [^\\n]*Autopilot`));
      }
    },
    AUDIT_TEST_TIMEOUT_MS
  );

  it(
    'calls an answer it cannot read COULD NOT TELL, never on, off or absent',
    () => {
      const { combined } = runAudit();
      for (const repo of ['commander-shared', 'smarter-poker-workers']) {
        expect(combined).toMatch(
          new RegExp(
            `\\*\\*${repo}\\*\\* [^\\n]*COULD NOT TELL whether the retired Agent Autopilot`
          )
        );
      }
    },
    AUDIT_TEST_TIMEOUT_MS
  );

  it(
    'names a repo it cannot read exactly once, and claims nothing else about it',
    () => {
      const { combined } = runAudit();
      const report = combined.slice(combined.indexOf('### Estate integrity'));
      const about = report.split('\n').filter((line) => line.includes('A-Repo-That-Moved'));
      expect(about).toHaveLength(1);
      expect(about[0]).toContain('COULD NOT READ this repository');
    },
    AUDIT_TEST_TIMEOUT_MS
  );

  it('audits no autopilot copy as a shared guard, and no repo outside Smarter.Poker', () => {
    const script = readFileSync(AUDIT, 'utf8');
    const list = (name: string) =>
      script.match(new RegExp(`\\n${name}=\\(\\n([\\s\\S]*?)\\n\\)`))![1];
    expect(list('SHARED_FILES')).not.toContain('agent-autopilot');
    expect(list('REPOS')).not.toContain('PepNationLab');
  });
});
