/**
 * A MERGE QUEUE'S OWN BRANCH IS NEVER PROPOSED AS A PULL REQUEST (2027-01-01).
 *
 * A merge queue builds each entry on a branch of its own,
 * `gh-readonly-queue/<base>/pr-<number>-<sha>`, and GitHub raises `push` for
 * it. Agent Branch Proposal signals for every pushed branch it does not
 * ignore, and Agent Open PR then opens the missing pull request into main.
 *
 * Measured in a rehearsal on the branch `merge-queue-rehearsal`: three queue
 * branches signalled (runs 53092418083, 53093618737 and 53093621838, actor
 * `github-merge-queue[bot]`), and the opener went on to its steps. No pull
 * request was opened only because the entries' subjects began `wip:`. On
 * main's queue every entry would have been proposed into main a second time,
 * with a full CI run each.
 *
 * The law:
 *  1. Agent Branch Proposal does not start for a queue branch.
 *  2. Agent Open PR does not open a pull request for one, whatever signalled.
 *  3. Every branch the signal ignores, the opener refuses: the two lists
 *     cannot drift apart.
 *
 * Registry: docs/laws.d/a-queue-branch-is-never-proposed-as-a-pull-request.md
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = resolve(__dirname, '..');
const workflow = (name: string) =>
  parse(readFileSync(resolve(root, '.github/workflows', name), 'utf8')) as Record<string, any>;

/** The three branches the rehearsal's queue pushed, and one of main's queue. */
const QUEUE_BRANCHES = [
  'gh-readonly-queue/merge-queue-rehearsal/pr-15619-2c1802d06abe2bb1b91a8a146b0b539d6ec784a7',
  'gh-readonly-queue/merge-queue-rehearsal/pr-15627-4ff35ea46af58ccc7f9f5fdb0adff1ea018943be',
  'gh-readonly-queue/merge-queue-rehearsal/pr-15626-70475d4ad3703fd37745844d3389d6b2c3f02b0a',
  `gh-readonly-queue/main/pr-15700-${'a'.repeat(40)}`,
];
const ORDINARY_BRANCHES = [
  'agent/claude/header-help',
  'fix/wipe-stale-cache',
  'claude/gh-readonly-queue-notes',
  'agent/x/gh-readonly-queue/main/pr-1',
];

const ignored: string[] = workflow('agent-branch-proposal.yml').on.push['branches-ignore'];

/**
 * The part of GitHub's branch filter these patterns use: a literal name,
 * `prefix/**` (anything under the prefix) and `prefix*` (no further slash).
 */
function ignores(pattern: string, branch: string) {
  if (pattern.endsWith('/**')) return branch.startsWith(pattern.slice(0, -2));
  if (pattern.endsWith('*')) {
    const prefix = pattern.slice(0, -1);
    return branch.startsWith(prefix) && !branch.slice(prefix.length).includes('/');
  }
  return branch === pattern;
}

/**
 * Agent Open PR's job condition, evaluated. It is `(a && b && ...) && !(bot
 * re-run)`; every term of the first group is read and any other form throws,
 * so a term this cannot evaluate is never taken for true.
 */
const OPENER_IF: string = workflow('agent-open-pr.yml')
  .jobs['open-pr'].if.replace(/\s+/g, ' ')
  .trim();
function opens(branch: string) {
  const match =
    /^\((.+)\) && !\(github\.run_attempt != '1' && github\.triggering_actor == 'github-actions\[bot\]'\)$/.exec(
      OPENER_IF
    );
  if (!match) throw new Error(`unreadable condition: ${OPENER_IF}`);
  if (match[1].includes('||')) throw new Error('the condition holds an OR this law cannot read');
  const known: Record<string, boolean> = {
    "github.event.workflow_run.conclusion == 'success'": true,
    "github.event.workflow_run.event == 'push'": true,
    'github.event.workflow_run.head_repository.full_name == github.repository': true,
    "github.event.workflow_run.path == '.github/workflows/agent-branch-proposal.yml'": true,
    'github.event.workflow_run.head_branch != github.event.repository.default_branch':
      branch !== 'main',
  };
  return match[1].split(' && ').every((term) => {
    if (term in known) return known[term];
    const refused = /^!startsWith\(github\.event\.workflow_run\.head_branch, '([^']+)'\)$/.exec(
      term
    );
    if (!refused) throw new Error(`unreadable term: ${term}`);
    return !branch.startsWith(refused[1]);
  });
}

describe('a merge queue`s own branch is never proposed as a pull request', () => {
  it('Agent Branch Proposal does not start for a queue branch', () => {
    expect(ignored).toContain('gh-readonly-queue/**');
    for (const branch of QUEUE_BRANCHES) {
      expect(
        ignored.some((pattern) => ignores(pattern, branch)),
        branch
      ).toBe(true);
    }
    for (const branch of ORDINARY_BRANCHES) {
      expect(
        ignored.some((pattern) => ignores(pattern, branch)),
        branch
      ).toBe(false);
    }
    // It still starts on push alone, for branches, with nothing else filtering.
    expect(Object.keys(workflow('agent-branch-proposal.yml').on)).toEqual(['push']);
    expect(Object.keys(workflow('agent-branch-proposal.yml').on.push)).toEqual(['branches-ignore']);
  });

  it('Agent Open PR opens nothing for a queue branch, and still opens an ordinary one', () => {
    for (const branch of QUEUE_BRANCHES) expect(opens(branch), branch).toBe(false);
    for (const branch of ORDINARY_BRANCHES) expect(opens(branch), branch).toBe(true);
    expect(opens('main')).toBe(false);
  });

  it('every branch the signal ignores, the opener refuses', () => {
    const examples: Record<string, string> = { main: 'main', 'revert-*': 'revert-15000-fix' };
    for (const pattern of ignored) {
      const branch =
        examples[pattern] ?? (pattern.endsWith('/**') ? `${pattern.slice(0, -2)}some/work` : null);
      expect(branch, `this law cannot read the pattern ${pattern}`).not.toBeNull();
      expect(ignores(pattern, branch as string), pattern).toBe(true);
      expect(opens(branch as string), `the opener would open ${branch}`).toBe(false);
    }
  });
});
