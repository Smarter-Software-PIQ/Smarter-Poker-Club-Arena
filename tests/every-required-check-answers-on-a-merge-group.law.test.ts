/**
 * EVERY REQUIRED CHECK ANSWERS ON A MERGE GROUP (2026-12-31).
 *
 * The merge queue was prepared on 2026-11-11 and never switched on. From
 * 2026-11-18 to 2026-12-18 four more checks became required. Each had a
 * producer on pull requests, which is all the law of the day asked
 * (no-merge-gate-without-a-producer); none answered on a queued merge-group
 * commit, and nothing noticed, because with the queue off nothing asks.
 * Switching the queue on would have stopped every merge.
 *
 * The law: every check the ruleset writer requires (REQUIRED_CHECKS of
 * scripts/ci/apply-main-ruleset.mjs, read here, never copied) declares how it
 * answers on a merge group (scripts/ci/merge-group-required-checks.mjs), and
 * the declaration is proven against the workflow files:
 *   - a `job` route: its workflow runs on merge_group and a job named for the
 *     check runs for that event;
 *   - a `reporter` route: its workflow starts on workflow_run when the run that
 *     holds nothing starts on the group, never on merge_group itself; its job
 *     trusts only GitHub's workflow_run fields, checks out the default branch
 *     only, and its script writes the required name.
 * A required check added without a route that holds fails here.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { REQUIRED_CHECKS } from '../scripts/ci/apply-main-ruleset.mjs';
import {
  MERGE_GROUP_ROUTES,
  REQUEST,
  mergeGroupCoverage,
} from '../scripts/ci/merge-group-required-checks.mjs';

const root = resolve(__dirname, '..');
const text = (path: string) =>
  existsSync(resolve(root, path)) ? readFileSync(resolve(root, path), 'utf8') : null;
const workflow = (path: string) => {
  const raw = text(path);
  return raw === null ? null : parse(raw);
};
type Doc = Record<string, any>;
/** The tree as it is, with one workflow replaced by an edited copy. */
const withWorkflow = (path: string, edit: (doc: Doc) => void) => (asked: string) => {
  const doc = workflow(asked);
  if (asked === path && doc) edit(doc);
  return doc;
};
const coverage = (over: Partial<Parameters<typeof mergeGroupCoverage>[0]> = {}) =>
  mergeGroupCoverage({ required: REQUIRED_CHECKS, workflow, text, ...over });

const REHEARSAL = '.github/workflows/window-migrations-install-before-merge.yml';
const WINDOW_GROUP = '.github/workflows/migration-merge-window-merge-group.yml';

describe('every required check answers on a merge group', () => {
  it('reads the required list from the ruleset writer itself', () => {
    const writer = text('scripts/ci/apply-main-ruleset.mjs') ?? '';
    expect(writer).toMatch(/export const REQUIRED_CHECKS = \[/);
    expect(REQUIRED_CHECKS.length).toBeGreaterThanOrEqual(13);
    // No second list: the guard's own file may name a check only as the key of its route.
    const guard = text('scripts/ci/merge-group-required-checks.mjs') ?? '';
    expect(guard).not.toMatch(/REQUIRED_CHECKS\s*=/);
  });

  it('every required check has a merge-group route that holds on this tree', () => {
    expect(coverage()).toEqual([]);
  });

  it('declares a route for each required check and for nothing else', () => {
    expect(Object.keys(MERGE_GROUP_ROUTES).sort()).toEqual(
      REQUIRED_CHECKS.map((c: { context: string }) => c.context).sort()
    );
  });

  it('fails when the ruleset gains a required check with no route (what happened four times before this law)', () => {
    const problems = coverage({
      required: [...REQUIRED_CHECKS, { context: 'A check added in January' }],
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(
      '"A check added in January": required by the ruleset, with no merge-group route'
    );
  });

  it('fails for a route left behind by a check that is no longer required', () => {
    const problems = coverage({
      required: REQUIRED_CHECKS.filter(
        (c: { context: string }) => c.context !== 'Incident class proofs'
      ),
    });
    expect(problems).toEqual([
      expect.stringContaining(
        '"Incident class proofs": has a merge-group route but is not required'
      ),
    ]);
  });

  it('fails on the tree of 2026-12-31 before this change: the rehearsal workflow did not listen, and the window had no group workflow', () => {
    const before = (asked: string) => {
      if (asked === WINDOW_GROUP) return null;
      const doc = workflow(asked);
      if (asked === REHEARSAL && doc) {
        delete doc.on.workflow_run;
        delete doc.jobs['report-merge-group'];
      }
      return doc;
    };
    const failing = new Set(coverage({ workflow: before }).map((p) => /^"([^"]+)":/.exec(p)?.[1]));
    expect([...failing].sort()).toEqual(
      [
        'Migration merge window',
        "Ordinary migrations apply, probe and prove on production's schema",
        "Production's DDL guards pass before merge",
        "Window migrations install against production's schema",
      ].sort()
    );
  });

  it('a job route fails when its workflow stops running on merge_group', () => {
    const ci = '.github/workflows/ci.yml';
    const problems = coverage({ workflow: withWorkflow(ci, (doc) => delete doc.on.merge_group) });
    expect(problems.filter((p) => p.includes('does not run on merge_group'))).toHaveLength(8);
  });

  it('a job route fails when the job named for the check runs for pull requests only', () => {
    const ci = '.github/workflows/ci.yml';
    const problems = coverage({
      workflow: withWorkflow(ci, (doc) => {
        doc.jobs['incident-class-proofs'].if = "github.event_name == 'pull_request'";
      }),
    });
    expect(problems).toEqual([
      '"Incident class proofs": a job named for it in .github/workflows/ci.yml does not run for a merge group',
    ]);
  });

  it("a reporter route fails when its workflow would run the queued commit's own copy", () => {
    const problems = coverage({
      workflow: withWorkflow(WINDOW_GROUP, (doc) => {
        doc.on.merge_group = { types: ['checks_requested'] };
      }),
    });
    expect(problems).toEqual([expect.stringContaining('runs on merge_group itself')]);
  });

  it("a reporter route fails when its job trusts less than GitHub's own workflow_run fields", () => {
    for (const dropped of [
      "github.event.workflow_run.event == 'merge_group'",
      `github.event.workflow_run.path == '${REQUEST.workflow}'`,
      'github.event.workflow_run.head_repository.full_name == github.repository',
      "startsWith(github.event.workflow_run.head_branch, 'gh-readonly-queue/main/')",
    ]) {
      const problems = coverage({
        workflow: withWorkflow(WINDOW_GROUP, (doc) => {
          doc.jobs['group-window'].if = doc.jobs['group-window'].if.replace(dropped, 'true');
        }),
      });
      expect(problems, dropped).toEqual([
        `"Migration merge window": group-window does not require ${dropped}`,
      ]);
    }
  });

  it('a reporter route fails when its job checks out anything but the default branch', () => {
    const problems = coverage({
      workflow: withWorkflow(REHEARSAL, (doc) => {
        doc.jobs['report-merge-group'].steps[0].with.ref =
          '${{ github.event.workflow_run.head_sha }}';
      }),
    });
    expect(problems).toHaveLength(3);
    for (const p of problems)
      expect(p).toContain('report-merge-group checks out something other than the default branch');
  });

  it('a reporter route fails when the request run could hold anything', () => {
    const problems = coverage({
      workflow: withWorkflow(REQUEST.workflow, (doc) => {
        doc.permissions = { contents: 'read' };
      }),
    });
    expect(problems.length).toBeGreaterThanOrEqual(5);
    for (const p of problems) expect(p).toContain('holds a permission');
  });

  it('a reporter route fails when the script would write another name', () => {
    const problems = coverage({
      text: (path: string) =>
        path === 'scripts/ci/merge-group-migration-checks.mjs'
          ? (text(path) ?? '').replace(
              "Production's DDL guards pass before merge",
              "Production's DDL guards passed"
            )
          : text(path),
    });
    expect(problems).toEqual([
      `"Production's DDL guards pass before merge": scripts/ci/merge-group-migration-checks.mjs does not name it`,
    ]);
  });

  it('the request run holds nothing and only names the queued head', () => {
    const request = workflow(REQUEST.workflow) as Doc;
    expect(request.name).toBe(REQUEST.name);
    expect(Object.keys(request.on)).toEqual(['merge_group']);
    expect(request.permissions).toEqual({});
    const raw = text(REQUEST.workflow) ?? '';
    expect(raw).not.toMatch(/secrets\.|environment:|actions\/checkout/);
  });
});
