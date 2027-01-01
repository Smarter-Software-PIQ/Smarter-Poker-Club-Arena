/**
 * LAW: THE MONEY TRIGGER READS A MERGE GROUP'S MIGRATION TREES (2026-12-31).
 *
 * "Money trigger declaration authority" is a required check. On a merge group
 * its trusted verifier read the group's migrations from a GitHub compare, whose
 * file list stops at 300 files, and refused a list of 300 or more ("diff
 * truncated"). A group commit holds main plus every entry ahead of it in the
 * queue, so in a deep queue the compare passes 300 changed files and every
 * entry behind that point would have failed this check and been removed from
 * the queue, whatever it changed. The queue was never on, so it never happened.
 *
 * The refusal was right and the source was wrong. The merge-group route now
 * reads the two commits' own migration trees (scripts/ci/money-trigger-merge-group-files.mjs),
 * which have no file cap, and still refuses everything it cannot read whole.
 * The pull-request route is not changed.
 *
 * The behaviour is proven by tests/money-trigger-merge-group.test.mjs, which
 * runs the real scripts against a closed model of GitHub. This law keeps three
 * things true that no behaviour test can: that those cases run in CI at all
 * (from 2026-11-11 to 2026-12-31 no workflow ran them), that no route reads a
 * capped list as if it were whole, and that the pull-request branch stays the
 * text that was proven.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  assertTreeBlob,
  migrationTreeEntries,
  treeMigrationFiles,
} from '../scripts/ci/money-trigger-merge-group-files.mjs';

const root = resolve(__dirname, '..');
const text = (path: string) => readFileSync(resolve(root, path), 'utf8');
const PRODUCER = text('scripts/ci/produce-money-trigger-recovery.mjs');
const REPORTER = text('scripts/ci/money-trigger-check-report.mjs');
const READER = text('scripts/ci/money-trigger-merge-group-files.mjs');
const entry = (path: string, sha: string, mode = '100644') => ({
  path,
  mode,
  type: 'blob',
  sha: sha.repeat(40),
});

describe("the money trigger reads a merge group's migration trees", () => {
  it('the merge-group cases run in a required CI step', () => {
    const caller = text('tests/money-trigger-ci-caller.test.mjs');
    expect(caller).toContain("import './money-trigger-merge-group.test.mjs';");
    const ci = parse(text('.github/workflows/ci.yml'));
    const steps = Object.values<any>(ci.jobs).flatMap((job) => job.steps ?? []);
    expect(
      steps.some((s: { run?: string }) =>
        (s.run ?? '').includes('node --test tests/money-trigger-ci-caller.test.mjs')
      )
    ).toBe(true);
    // The cases this law leans on exist by name.
    const cases = text('tests/money-trigger-merge-group.test.mjs');
    for (const name of [
      'a deep queue: a group whose compare passes 300 changed files is verified, not removed',
      'a group that changes more than 300 migrations is verified file by file',
      'a tree that was cut short, or does not say, is refused: an unread list is never an empty one',
      'the tree reading agrees with the compare classification for every kind of change',
      'the pull-request route asks GitHub exactly what it asked before, and never a tree or a compare',
      'only the merge-group branch of the producer changed: the pull-request and dispatch branches are the text of 2026-12-31',
    ]) {
      expect(cases, name).toContain(`test('${name}'`);
    }
    expect(cases).toContain('fails closed when ${name}: no proof, and the check is failure');
  });

  it('the merge-group route reads trees, at the start and at the finish, through one reading', () => {
    const group = PRODUCER.slice(
      PRODUCER.indexOf("if(process.env.GITHUB_EVENT_NAME==='workflow_run'){"),
      PRODUCER.indexOf("}else if(process.env.GITHUB_EVENT_NAME==='workflow_dispatch'){")
    );
    expect(group).toContain('readGroupMigrationFiles(gh,baseSha,headSha)');
    expect(group).toContain('assertTreeBlob(changed,p,sql)');
    expect(group).toContain("throw Error('merge group is not built on current main')");
    expect(group).toContain("throw Error('invalid merge group base')");
    const finish = REPORTER.slice(REPORTER.indexOf("}else if(process.argv[2]==='finish-group'){"));
    expect(finish).toContain('readGroupMigrationFiles(data,base,state.head)');
    expect(finish).toContain('assertTreeBlob(changed,p,sql)');
    expect(READER).toContain('`git/trees/${base}:${MIGRATIONS_DIR}`');
    expect(READER).toContain('`git/trees/${head}:${MIGRATIONS_DIR}`');
    expect(READER).toContain("throw Error('merge group is not ahead of its base')");
  });

  it('no route reads a capped file list as if it were whole', () => {
    for (const source of [PRODUCER, REPORTER, READER]) {
      // A compare is asked only for what describes the whole range; its file list is never read.
      expect(source).not.toMatch(
        /cmp\??\.files|compare[^\n]*\)\)?\.files|\.files\.length\s*>=?\s*300/
      );
      for (const call of source.matchAll(/compare\/[^`'"]*/g))
        expect(call[0]).toMatch(/\?per_page=1$/);
    }
    // The pull request route pages its own file list to the end and refuses a list it cannot finish.
    expect(PRODUCER).toContain(
      "if(rows.length<100)break;if(page===30)throw Error('diff truncated')"
    );
  });

  it('an unread tree is never an empty set', () => {
    const whole = { truncated: false, tree: [entry('20261231000000_a.sql', 'a')] };
    expect(treeMigrationFiles({ truncated: false, tree: [] }, whole).content).toEqual([
      'supabase/migrations/20261231000000_a.sql',
    ]);
    for (const cut of [
      { ...whole, truncated: true },
      { tree: whole.tree },
      { truncated: false },
      null,
    ]) {
      expect(() => migrationTreeEntries(cut)).toThrow('truncated or unreadable');
      expect(() => treeMigrationFiles(whole, cut)).toThrow('truncated or unreadable');
    }
  });

  it('added, modified, renamed and removed migrations are each bound', () => {
    const base = {
      truncated: false,
      tree: [
        entry('a_kept.sql', '1'),
        entry('b_edited.sql', '2'),
        entry('c_old.sql', '3'),
        entry('d_gone.sql', '4'),
      ],
    };
    const head = {
      truncated: false,
      tree: [
        entry('a_kept.sql', '1'),
        entry('b_edited.sql', '5'),
        entry('c_new.sql', '3'),
        entry('e_added.sql', '6'),
      ],
    };
    const set = treeMigrationFiles(base, head);
    const m = (n: string) => `supabase/migrations/${n}.sql`;
    expect(set.content).toEqual([m('b_edited'), m('c_new'), m('e_added')]);
    expect(set.removed).toEqual([m('c_old'), m('d_gone')]);
    expect(() => assertTreeBlob(set, m('e_added'), 'not those bytes')).toThrow(
      'differs from the merge group tree'
    );
  });
});
