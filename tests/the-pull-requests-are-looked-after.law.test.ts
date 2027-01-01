/**
 * LAW: THE PULL REQUESTS ARE LOOKED AFTER, AND SO IS THE ROAD THEY TAKE (2026-12-31).
 *
 * Four things nobody was told: a pull request that passes and that nobody merges; two
 * that change the same lines (#15357 and #15362, ten minutes apart); a week in which
 * everything got slower; and an undo that nobody had practised. The answers of GitHub
 * used here are recorded ones (tests/fixtures/pull-requests).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import * as lines from '../scripts/agents/same-lines.mjs';
import * as others from '../scripts/agents/who-else.mjs';
import * as one from '../scripts/ci/lib/one-issue.mjs';
import { patiently } from '../scripts/ci/lib/patiently.mjs';
import * as watching from '../scripts/ci/pipeline-watch.mjs';
import * as speed from '../scripts/ci/speed-line.mjs';
import * as telling from '../scripts/ci/tell-same-lines.mjs';
import * as practice from '../scripts/ci/undo-practice.mjs';
import * as waiting from '../scripts/ci/waiting-pull-requests.mjs';

const { overlap, readPatch } = lines as any;
const { issueRequest, readIssue, stateOf, writeIssue } = one as any;
const { ALERTS, alertStore, watch } = watching as any;
const { MARKER, commentFor, tell } = telling as any;

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const recorded = (name: string) => JSON.parse(read(`tests/fixtures/pull-requests/${name}.json`));
const http = (status: number) =>
  Object.assign(new Error('gh failed'), { stderr: `gh: Server Error (HTTP ${status})` });

/** GitHub's issues, kept in memory, behind the same requests. */
function issueShelf(first: any[] = []) {
  const shelf = [...first];
  const asked: string[] = [];
  const request = async (method: string, path: string, fields: any = {}) => {
    asked.push(`${method} ${path.split('?')[0]}`);
    if (method === 'GET') {
      const label = decodeURIComponent(/labels=([^&]+)/.exec(path)![1]);
      return shelf.filter((issue) => issue.label === label).reverse();
    }
    if (method === 'POST') {
      const made = {
        number: shelf.length + 1,
        state: 'open',
        user: { type: 'Bot' },
        title: fields.title,
        body: fields.body,
        label: fields['labels[]'],
      };
      shelf.push(made);
      return made;
    }
    const issue = shelf.find(({ number }) => path === `issues/${number}`)!;
    return Object.assign(issue, fields);
  };
  return { shelf, asked, request };
}

describe('1. which lines two pull requests share', () => {
  const patches = recorded('patches');
  const files = (name: string) =>
    patches[name].map(({ filename, patch, status }: any) => ({
      path: filename,
      patch,
      isNew: status === 'added',
    }));
  /** Main as both of them read it: every old line of both patches. */
  const mainOf =
    (...names: string[]) =>
    async (path: string) =>
      names
        .flatMap((name) => files(name))
        .filter((file: any) => file.path === path)
        .flatMap((file: any) => file.patch.split('\n'))
        .filter((row: string) => /^[- ]/.test(row))
        .map((row: string) => row.slice(1))
        .join('\n');
  const between = (a: string, b: string, main = mainOf(a, b)) => overlap(files(a), files(b), main);

  it('#15357 and the first push of #15362: the same function, the same lines', async () => {
    const [found, ...more] = await between('15357', '15362 as first pushed');
    expect(more).toEqual([]);
    expect(found.path).toBe('src/core/IdentityDNA.ts');
    expect(found.lines).toEqual(expect.arrayContaining([21, 211, 212, 213]));
  });

  it('#14743 and #14745: one repair of one file, in two pull requests', async () => {
    expect((await between('14745', '14743')).map(({ path }: any) => path)).toEqual([
      'scripts/ci/rehearse-window-queue.sh',
    ]);
  });

  it('#15386 and #15389 change one file of 12,000 lines in different places: nothing to say', async () => {
    expect(files('15386')[0].path).toBe(files('15389')[0].path);
    expect(await between('15386', '15389')).toEqual([]);
  });

  it('a change main already holds is one of them being behind, not two people at one task', async () => {
    const landed = async () =>
      files('15357')[0]
        .patch.split('\n')
        .filter((row: string) => /^[+ ]/.test(row))
        .map((row: string) => row.slice(1))
        .join('\n');
    expect(await between('15357', '15362 as first pushed', landed)).toEqual([]);
  });

  it('an edit, its neighbour and an insertion at the same spot meet; one equal line does not', async () => {
    const old = ['const first = 1;', 'const second = 2;', 'const third = 3;', 'const fourth = 4;'];
    const patch = (rows: string[]) => `@@ -10,4 +10,4 @@ x\n${rows.join('\n')}`;
    const [a, b, c, d] = old;
    const file = (rows: string[], path = 'src/x.ts') => [{ path, patch: patch(rows) }];
    const main = async () => old.join('\n');
    const edit = file([` ${a}`, `-${b}`, '+const second = 22;', ` ${c}`, ` ${d}`]);
    const insert = file([` ${a}`, ` ${b}`, '+const extra = 0;', ` ${c}`, ` ${d}`]);
    const far = file([` ${a}`, ` ${b}`, ` ${c}`, ` ${d}`, '+const last = 5;']);
    expect(await overlap(edit, insert, main)).toHaveLength(1);
    expect(await overlap(edit, far, main)).toEqual([]);
    const adds = (rows: string[]) => file([` ${a}`, ...rows.map((row) => `+${row}`)]);
    const long = 'reportTheFailureToSomebody(error);';
    expect(await overlap(adds([long]), adds([long]), main)).toEqual([]);
    expect(
      await overlap(adds([long, `${long} // 2`]), adds([long, `${long} // 2`]), main)
    ).toHaveLength(1);
  });

  it('ignores what a machine writes and what everybody adds to', async () => {
    const [file] = files('15357');
    for (const path of [
      'package-lock.json',
      'docs/changelog/x.md',
      'docs/laws.d/x.md',
      'scripts/ci/entry-chunk-baseline.json',
      'scripts/ci/recorded-migrations.manifest.json',
      '.github/workflows/ci.yml',
      'CLAUDE.md',
    ])
      expect(await overlap([{ ...file, path }], [{ ...file, path }], async () => ''), path).toEqual(
        []
      );
  });

  it('a patch GitHub leaves out of its answer is not a match', () => {
    expect(readPatch(undefined).places.size).toBe(0);
  });
});

describe('2. the pull request is told, once', () => {
  const NOW = Date.parse('2026-12-31T06:08:00Z');
  const patches = recorded('patches');
  function world(over: any = {}) {
    const pulls = [
      { number: 15362, ref: 'claude/first-load-weight', files: patches['15362 as first pushed'] },
      { number: 15357, ref: 'perf/first-load-headroom-1230', files: patches['15357'] },
      ...(over.more ?? []),
    ].map((pr) => ({
      state: 'open',
      base: { ref: 'main' },
      updated_at: '2026-12-31T06:00:00Z',
      title: `Trophies @everyone \`load\` #${pr.number}`,
      ...pr,
      head: { ref: pr.ref },
    }));
    const comments: any[] = over.comments ?? [];
    const commits: any = over.commits ?? {};
    const wrote: string[] = [];
    const api = {
      requestsLeft: async () => over.left ?? 5000,
      file: async () =>
        [...patches['15357'], ...patches['15362 as first pushed']]
          .flatMap(({ patch }: any) => patch.split('\n'))
          .filter((row: string) => /^[- ]/.test(row))
          .map((row: string) => row.slice(1))
          .join('\n'),
      say: async (pr: number, body: string) => {
        wrote.push(`say ${pr}`);
        comments.push({ id: 7, body, user: { type: 'Bot' } });
      },
      renew: async (id: number, body: string) => {
        wrote.push(`renew ${id}`);
        comments.find((c) => c.id === id).body = body;
      },
      json: async (path: string) => {
        if (path.startsWith('pulls?')) return pulls;
        const n = Number(/\d+/.exec(path)![0]);
        if (path.startsWith('issues')) return comments;
        if (path.includes('/files')) return pulls.find((pr) => pr.number === n)!.files;
        if (path.includes('/commits'))
          return commits[n] ?? [{ sha: `c${n}`, commit: { message: 'x' } }];
        return pulls.find((pr) => pr.number === n);
      },
    };
    return { api, comments, wrote, pulls };
  }

  it('writes one comment, leaves it when nothing changed, and takes it back when the other is gone', async () => {
    const { api, comments, wrote, pulls } = world();
    expect(await tell(api, 15362, NOW)).toBe('told: #15357');
    expect(await tell(api, 15362, NOW)).toBe('already said: #15357');
    expect(comments).toHaveLength(1);
    expect(comments[0].body).toContain('- #15357 `');
    expect(comments[0].body).toContain('`src/core/IdentityDNA.ts` (lines 21,');
    expect(comments[0].body, 'a title never mentions anybody').not.toContain('@');
    pulls[1].state = 'closed';
    pulls.splice(1, 1);
    await tell(api, 15362, NOW);
    expect(wrote).toEqual(['say 15362', 'renew 7']);
    expect(comments[0].body).toBe(commentFor([]));
  });

  it('says nothing when the two know, are one lane, or are stacked, or the other is old or a copy', async () => {
    const know = {
      15362: [
        { sha: 'a', commit: { message: 'x\n\nCoordinated-with: perf/first-load-headroom-1230' } },
      ],
    };
    const stacked = Object.fromEntries(
      [15357, 15362].map((n) => [n, [{ sha: 'same', commit: { message: 'x' } }]])
    );
    const quiet = async (set: any, change = (_: any) => {}) => {
      const { api, wrote, pulls } = world(set);
      change(pulls);
      expect(await tell(api, 15362, NOW)).toBe('nobody changes the same lines');
      expect(wrote).toEqual([]);
    };
    await quiet({ commits: know });
    await quiet({ commits: stacked });
    await quiet({}, (pulls) => (pulls[1].updated_at = '2026-12-28T00:00:00Z'));
    await quiet({}, (pulls) => (pulls[1].head.ref = 'backup/first-load'));
    await quiet({}, (pulls) => {
      pulls[0].head.ref = 'agent/one/fix/a';
      pulls[1].head.ref = 'agent/one/fix/b';
    });
  });

  it('asks nothing when the requests are kept for the releases, and never believes a comment of a person', async () => {
    const few = world({ left: 499 });
    expect(await tell(few.api, 15362, NOW)).toContain('kept for the releases');
    expect(few.wrote).toEqual([]);
    const forged = world({
      comments: [{ id: 1, body: `${MARKER}\nall fine`, user: { type: 'User' } }],
    });
    await tell(forged.api, 15362, NOW);
    expect(forged.wrote).toEqual(['say 15362']);
  });

  it('the push hears of a branch whatever its name begins with, and never loses origin/main', () => {
    const source = read('scripts/agents/who-else.mjs');
    expect(source).toContain('`+refs/heads/*:${OTHERS}/*`');
    // A left-out name is left out of the main line as well, and --prune then deletes origin/main.
    expect(source).not.toMatch(/\^refs\/heads\/(main|\*)/);
    expect((others as any).laneOf('perf/x')).toBe('perf/x');
  });
});

describe('3. the pull requests nobody is moving', () => {
  const NOW = Date.parse('2026-12-31T12:00:00Z');
  const TWO_HOURS = 2 * 3_600_000;
  const pr = (more = {}) => ({
    held: false,
    armed: false,
    running: false,
    conflict: false,
    failing: [],
    pushedAt: '2026-12-31T08:00:00Z',
    greenSince: '2026-12-31T09:00:00Z',
    ...more,
  });

  it('waits to be merged: everything passes, nothing is armed, and nobody said why', () => {
    const waits = (more = {}) => waiting.isWaitingToMerge(pr(more) as any, NOW, TWO_HOURS);
    expect(waits()).toBe(true);
    for (const more of [
      { held: true },
      { armed: true },
      { running: true },
      { conflict: true },
      { conflict: null }, // GitHub has not worked it out
      { failing: ['CI'] },
      { greenSince: null },
      { greenSince: '2026-12-31T11:00:00Z' },
      { spokeAt: '2026-12-31T11:00:00Z' },
      { claimedUntil: '2026-12-31T13:00:00Z' },
    ])
      expect(waits(more), JSON.stringify(more)).toBe(false);
  });

  it('passes only when every required check does, and a missing one is not a pass', () => {
    const check = (id: number, name: string, conclusion: string | null, completed_at: string) => ({
      id,
      name,
      conclusion,
      completed_at,
    });
    const checks = [
      check(1, 'Build', 'failure', '2026-12-31T08:00:00Z'),
      check(2, 'Build', 'success', '2026-12-31T09:00:00Z'),
    ];
    const window = { context: 'Window', state: 'success', updated_at: '2026-12-31T09:30:00Z' };
    const green = (more: any) =>
      waiting.greenSince({ required: ['Build', 'Window'], checks, statuses: [window], ...more });
    expect(green({})).toBe('2026-12-31T09:30:00.000Z');
    expect(green({ statuses: [] })).toBeNull();
    expect(green({ statuses: [{ ...window, state: 'pending' }] })).toBeNull();
    expect(green({ checks: [...checks, check(3, 'Build', null, '')] })).toBeNull();
    expect(green({ required: [] }), 'rules that could not be read').toBeNull();
  });

  it('knows the marks of a held one, and a title that only uses the word', () => {
    const held = (title: string, more = {}) =>
      waiting.isHeld({ title, head: { ref: 'fix/a' }, ...more } as any);
    for (const title of [
      '[HOLD: MIGRATION] fix(db): the boards load again',
      '[HOLD] x',
      'HELD: promotions carry no unpaid prize',
      'DRAFT DO NOT MERGE: a statement',
      'wip: x',
    ])
      expect(held(title), title).toBe(true);
    for (const title of [
      'fix: a hold on a seat ends',
      '[RELEASE CONTROL] a route',
      'fix: wipe the card',
    ])
      expect(held(title), title).toBe(false);
    expect(held('x', { draft: true })).toBe(true);
    expect(held('x', { labels: [{ name: 'do-not-ship' }] })).toBe(true);
    expect(held('x', { head: { ref: 'agent/x/wip/y' } })).toBe(true);
  });

  const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

  // 14 finished fixes were on hold on December 31, and no list named one of them.
  describe('a held one says who looks at it and by when', () => {
    const late = 'Reviewer: the release lead\nReview-By: 2026-12-31T11:00Z';
    const why = (more = {}) =>
      (waiting as any).whyHeldIsListed(
        { title: '[HOLD: MIGRATION] x', head: { ref: 'fix/a' }, created_at: day(1), ...more },
        NOW
      );

    it('is left alone until that time, and listed after it', () => {
      expect(why({ body: late.replace('T11:00Z', 'T12:01Z') })).toBeNull();
      expect(why({ body: late })).toBe(
        'the release lead was to review it by December 31, 2026 at 5:00 AM Chicago'
      );
      expect(why({ body: late.replace('T11:00Z', ' 05:00 -06:00') })).toContain('5:00 AM Chicago');
      expect(why({ body: late, title: 'not held' })).toBeNull();
      // A date that never comes would be the old silence again.
      expect(why({ body: late.replace('2026-12-31', '2027-02-01') })).toContain('7 days away');
    });

    it('one that names neither has two hours, and a draft without a mark has a day', () => {
      const hours = (n: number) => ({ created_at: day(n / 24) });
      expect(why(hours(1.9))).toBeNull();
      expect(why(hours(2.1))).toBe('it names no reviewer and no time to review it by');
      const draft = { title: 'fix: x', draft: true };
      expect(why({ ...draft, ...hours(23) })).toBeNull();
      expect(why({ ...draft, ...hours(25) })).toContain('no reviewer');
      expect(why({ created_at: undefined }), 'an age that cannot be read').not.toBeNull();
    });

    it('half an answer, a placeholder and a line in a comment are no answer', () => {
      expect(why({ body: 'Reviewer: the release lead' })).toContain('no time to do it by');
      expect(why({ body: 'Review-By: 2026-12-31T22:00Z' })).toBe('it names no reviewer');
      for (const body of [
        'Reviewer: <who>\nReview-By: <when>',
        'Reviewer: TBD\nReview-By: tomorrow',
        'Reviewer:\nReview-By: 2026-12-31T22:00',
        `<!-- ${late.replace('T11', 'T22')} -->`,
      ])
        expect(why({ body }), body).toContain('it names no reviewer');
      expect(why({ body: '**Reviewer:** @lead `x`\n**Review-By:** 2026-12-31T11:00:00Z' })).toMatch(
        /^lead x was to review it by/
      );
    });
  });

  function github(over: any = {}) {
    const shelf = issueShelf();
    const pulls = [
      { number: 1, title: 'ready @all', updated_at: day(0.5) },
      { number: 2, title: 'conflicts', updated_at: day(0.5), mergeable: false },
      { number: 3, title: '[HOLD] later', updated_at: day(0.5) },
      { number: 4, title: 'armed', updated_at: day(0.5), auto_merge: {} },
      { number: 5, title: 'old', updated_at: day(9) },
      { number: 6, title: 'a draft', updated_at: day(9), created_at: day(9), draft: true },
      {
        number: 7,
        title: '[HOLD] reviewed tonight',
        updated_at: day(0.5),
        body: 'Reviewer: the release lead\nReview-By: 2026-12-31T22:00Z',
      },
    ]
      .filter(({ number }) => !over.only || over.only.includes(number))
      .map((one) => ({
        mergeable: true,
        auto_merge: null,
        labels: [],
        created_at: day(1),
        ...one,
        head: { ref: `fix/${one.number}`, sha: `sha${one.number}` },
      }));
    const api = {
      requestsLeft: async () => 5000,
      issues: shelf.request,
      text: async () => '',
      raw: async () => '',
      any: async () => ({ total_count: 0, items: [] }),
      json: async (path: string) => {
        if (over.broken?.test(path)) throw http(502);
        if (path.startsWith('pulls?')) return pulls;
        if (path === 'rules/branches/main')
          return [
            {
              type: 'required_status_checks',
              parameters: { required_status_checks: [{ context: 'Build' }] },
            },
          ];
        if (path.startsWith('contents/claims')) return [];
        if (path.includes('/check-runs'))
          return {
            check_runs: [{ id: 1, name: 'Build', conclusion: 'success', completed_at: day(0.4) }],
          };
        if (path.includes('/status')) return { statuses: [] };
        if (path.startsWith('issues/')) return [];
        if (path.startsWith('actions/runs?head_sha'))
          return {
            workflow_runs: [
              {
                event: 'pull_request',
                status: 'completed',
                conclusion: 'success',
                created_at: day(0.5),
                name: 'CI',
                id: 1,
              },
            ],
          };
        if (path.startsWith('pulls/')) return pulls.find((p) => `pulls/${p.number}` === path);
        if (path.startsWith('actions')) return { workflow_runs: [], total_count: 0 };
        throw new Error(`not asked for: ${path}`);
      },
    };
    const rows: any[] = [];
    const query = async (sql: string, v: any[]) => {
      if (!sql.includes('fn_record_operational_alert'))
        return { rows: rows.filter((r) => r.source === v[0]).reverse() };
      rows.push({
        id: rows.length + 1,
        source: v[0],
        event_key: v[1],
        status: v[3],
        investigation_status: 'new',
        payload: JSON.parse(v[5]),
        last_received_at: new Date(NOW).toISOString(),
      });
      return { rows: [{ id: rows.length }] };
    };
    const said: string[] = [];
    const ask = () =>
      watch('hourly', { api, store: alertStore(query, (s: string) => said.push(s)), now: NOW });
    return { ask, shelf: shelf.shelf, asked: shelf.asked, rows, said };
  }

  it('one issue names each with how long and the next step, and the production alerts hear once', async () => {
    const { ask, shelf, rows } = github();
    await ask();
    await ask();
    const lists = shelf.filter(({ label }) => label === waiting.LABEL);
    expect(lists).toHaveLength(1);
    const { body } = lists[0];
    expect(body).toMatch(
      /\[#1\]\(https:\/\/redirect\.github\.com\S+\) `ready all`\. \*\*10 h\.\*\* Next: merge it/
    );
    expect(body).toMatch(/\[#2\]\S+ `conflicts`\. \*\*12 h\.\*\* Next: merge main into `fix\/2`/);
    expect(body).toMatch(/Untouched For More Than Three Days: 1\n[\s\S]*\[#5\]/);
    for (const n of [4, 7]) expect(body).not.toContain(`[#${n}]`);
    const held = /## Held And Nobody Is Looking: 2\n([\s\S]*?)\n## /.exec(body)![1];
    expect(held).toMatch(/\[#6\]\S+ `a draft`\. \*\*Opened 9 days ago\.\*\* It names no reviewer/);
    expect(held).toMatch(
      /\[#3\]\S+ `\[HOLD\] later`\. \*\*Opened 24 h ago\.\*\* It names no reviewer/
    );
    expect(body.replace(held, ''), 'under that heading only').not.toMatch(/\[#[36]\]/);
    expect(body).not.toContain('@');
    const told = rows.filter(({ source }) => source === ALERTS.left.source);
    expect(told).toHaveLength(1);
    expect(told[0].payload.pull_requests).toEqual([
      expect.objectContaining({ pr: 1, ready: true }),
      expect.objectContaining({ pr: 2, conflict: true }),
    ]);
  });

  it('a held one alone keeps the issue open, and it is only ever read', async () => {
    const { ask, shelf, asked } = github({ only: [3] });
    await ask();
    const list = shelf.find(({ label }) => label === waiting.LABEL);
    expect(list.state).toBe('open');
    expect(list.body).toContain('## Held And Nobody Is Looking: 1');
    // No merge, no close, no push, no label, no word on the pull request: only the issues.
    expect(new Set(asked.map((one) => one.replace(/\d+/, 'N')))).toEqual(
      new Set(['GET issues', 'POST issues'])
    );
  });

  it('a 502 leaves the list as it was, and the other questions are still asked', async () => {
    const { ask, shelf, said } = github({ broken: /^commits\/sha2/ });
    expect(await ask()).toBe(false);
    expect(shelf.some(({ label }) => label === waiting.LABEL)).toBe(false);
    expect(shelf.some(({ label }) => label === speed.LABEL)).toBe(true);
    expect(said).toContain('undo_due: true');
  });
});

describe('4. one issue, rewritten in place', () => {
  const LABEL = 'a-list';
  const say = (shelf: any, issue: any, more = {}) =>
    writeIssue(shelf.request, { label: LABEL, issue, title: 'T', body: 'B', open: true, ...more });

  it('is made once, updated, closed and opened again, and left alone when nothing changed', async () => {
    const shelf = issueShelf();
    const now = () => readIssue(shelf.request, LABEL);
    await say(shelf, await now(), { state: { a: '--> <b>' } });
    expect(stateOf(await now())).toEqual({ a: '--> <b>' });
    await say(shelf, await now(), { body: 'C', open: false });
    await say(shelf, await now(), { body: 'C', open: true });
    expect(await say(shelf, await now(), { body: 'C', open: true })).toContain('already says so');
    expect(shelf.shelf).toHaveLength(1);
    expect(shelf.asked.filter((one: string) => one.startsWith('P'))).toEqual([
      'POST issues',
      'PATCH issues/1',
      'PATCH issues/1',
    ]);
    expect(await say(issueShelf(), null, { open: false })).toBe('nothing to say');
  });

  it('believes only the automation`s own, and an unreadable memory is not an empty one', async () => {
    const mine = { number: 1, label: LABEL, user: { type: 'Bot' }, state: 'open', body: 'x' };
    const shelf = issueShelf([mine, { ...mine, number: 2, user: { type: 'User' } }]);
    expect((await readIssue(shelf.request, LABEL)).number).toBe(1);
    expect(() => stateOf(mine)).toThrow('no longer holds');
  });

  it('asks three times through a 502, never repeats what makes something, and can ask nothing else', async () => {
    let calls = 0;
    const flaky = (fails: number) => async () => {
      calls += 1;
      if (calls <= fails) throw http(502);
      return { stdout: '[]' };
    };
    expect(await patiently(flaky(2), async () => {})).toEqual({ stdout: '[]' });
    calls = 0;
    await expect(patiently(flaky(3), async () => {})).rejects.toThrow();
    calls = 0;
    await expect(
      patiently(async () => {
        calls += 1;
        throw http(404);
      })
    ).rejects.toThrow();
    expect(calls).toBe(1);
    calls = 0;
    await expect(issueRequest('o/r', flaky(1))('POST', 'issues')).rejects.toThrow();
    expect(calls, 'a second try could make a second issue').toBe(1);
    for (const [method, path] of [
      ['PUT', 'pulls/1/merge'],
      ['POST', 'dispatches'],
      ['POST', 'issues/1/labels'],
      ['PATCH', 'pulls/1'],
      ['DELETE', 'git/refs/heads/x'],
    ])
      await expect(issueRequest('o/r', flaky(0))(method, path)).rejects.toThrow('does not ask');
  });
});

describe('5. a line for each day', () => {
  const day30 = recorded('december-30');
  const paged = (key: string, total: string, all: any[]) => (path: string) => {
    const page = Number(/&page=(\d+)/.exec(path)?.[1] ?? 1);
    return { [total]: all.length, [key]: page === 1 ? all : [] };
  };
  const api = (over: any = {}) => ({
    any: async (path: string) =>
      paged('items', 'total_count', path.includes('World-Hub') ? day30.hub : day30.merged)(path),
    json: async (path: string) => {
      if (path.includes('status=cancelled')) return { total_count: 314, workflow_runs: [] };
      if (path.includes('status=success'))
        return paged('workflow_runs', 'total_count', day30.passed)(path);
      return { total_count: 496, workflow_runs: [] };
    },
    raw: async (path: string) => {
      if (path.includes('2026-12'))
        return day30.records.map((r: any) => JSON.stringify(r)).join('\n');
      throw http(404);
    },
    ...over,
  });
  const names = { repo: 'S/Smarter-Poker-Club-Arena', hub: 'S/Smarter-Poker-World-Hub' };

  it('December 30, from the recorded answers', async () => {
    const asked: string[] = [];
    const watched = api();
    const any = async (path: string) => (asked.push(path), watched.any(path));
    expect(await speed.measureDay({ ...watched, any } as any, '2026-12-30', names)).toEqual({
      day: '2026-12-30',
      opened: { n: 7, mid: 67, high: 88 },
      run: { n: 6, mid: 56, high: 76 },
      live: { n: 2, mid: 50, high: 63 },
      cancelled: [314, 496],
      hub: { n: 5, mid: 15, high: 51 },
    });
    // The Chicago day, not the UTC one.
    expect(asked[0]).toContain('merged:2026-12-30T06:00:00Z..2026-12-31T05:59:59Z');
  });

  it('half an answer is no answer', async () => {
    const any = async () => ({ total_count: 1, incomplete_results: true, items: [] });
    await expect(speed.measureDay(api({ any }) as any, '2026-12-30', names)).rejects.toThrow(
      'a part'
    );
    const raw = async () => {
      throw http(502);
    };
    await expect(speed.measureDay(api({ raw }) as any, '2026-12-30', names)).rejects.toThrow();
  });

  it('a day starts at midnight in Chicago, in winter and in summer', () => {
    expect(new Date(speed.startOf('2026-12-30')).toISOString()).toBe('2026-12-30T06:00:00.000Z');
    expect(new Date(speed.startOf('2026-07-04')).toISOString()).toBe('2026-07-04T05:00:00.000Z');
    // The two days the clock changes.
    expect(speed.startOf('2027-03-15') - speed.startOf('2027-03-14')).toBe(23 * 3_600_000);
    expect(speed.startOf('2026-11-02') - speed.startOf('2026-11-01')).toBe(25 * 3_600_000);
  });

  it('yesterday is measured from 3:00 AM, once, and a missed day is measured later', () => {
    const at = (time: string) => Date.parse(`2026-12-31T${time}Z`);
    expect(speed.daysMissing([], at('08:59:00'))[0]).toBe('2026-12-29');
    expect(speed.daysMissing([], at('09:00:00'))[0]).toBe('2026-12-30');
    const rows = ['2026-12-30', '2026-12-28'].map((day) => ({ day }));
    expect(speed.daysMissing(rows as any, at('09:00:00')).slice(0, 2)).toEqual([
      '2026-12-29',
      '2026-12-27',
    ]);
  });

  const spread = (mid: number, n = 20) => ({ n, mid, high: mid * 2 });
  const rowsOf = (now: number, before: number, n = 20) =>
    Array.from({ length: 14 }, (_, i) => ({
      day: speed.dayBefore('2026-12-31', i + 1),
      opened: spread(i < 7 ? now : before, n),
      run: spread(20, n),
      live: null,
      cancelled: [1, 4],
      hub: spread(20, n),
    }));
  const decide = (rows: any[], open: any[] = []) =>
    speed.decideSlower({
      compared: speed.compareWeeks(rows, '2026-12-31') as any,
      open,
      today: '2026-12-31',
    });

  it('a clearly slower week is told once, and is over when it is not slower any more', () => {
    const { fire } = decide(rowsOf(60, 40));
    expect(fire!.payload.slower).toEqual([
      { what: 'Club Arena, opened to merged', median_minutes: 60, week_before: 40 },
    ]);
    const open = [{ event_key: fire!.key, payload: fire!.payload }];
    expect(decide(rowsOf(60, 40), open)).toEqual({ resolve: [], fire: null });
    expect(decide(rowsOf(46, 40), open), 'a little slower still').toEqual({
      resolve: [],
      fire: null,
    });
    expect(decide(rowsOf(41, 40), open)).toEqual({ resolve: open, fire: null });
    // Nothing to compare for two weeks: it does not stay open for ever.
    const old = [{ event_key: 'x', payload: { week_ending: '2026-12-01' } }];
    expect(decide([], old).resolve).toEqual(old);
  });

  it('is not told for a few minutes, a few changes or a few days', () => {
    expect(decide(rowsOf(14, 8)).fire).toBeNull();
    expect(decide(rowsOf(60, 40, 4)).fire).toBeNull();
    expect(decide(rowsOf(60, 40).slice(0, 10)).fire).toBeNull();
    // One bad day is not a bad week.
    const one = rowsOf(40, 40);
    one[0].opened = spread(400);
    expect(decide(one).fire).toBeNull();
  });

  it('keeps 45 days, the most runs that waited, and fits in an issue', () => {
    let state: any = null;
    const now = Date.parse('2026-12-31T09:30:00Z');
    const measured = Array.from({ length: 60 }, (_, i) => ({
      ...rowsOf(1000, 1000)[0],
      live: spread(1000),
      day: speed.dayBefore('2026-12-31', i + 1),
    }));
    for (const waitingNow of [3, 9, 4])
      state = speed.addLines(state, { measured: state ? [] : measured, waiting: waitingNow, now });
    expect(state.rows).toHaveLength(speed.DAYS_KEPT);
    expect(state.rows[0].day).toBe('2026-12-30');
    expect(state.queue).toEqual({ '2026-12-31': 9 });
    const body = speed.speedBody({
      ...state,
      compared: speed.compareWeeks(state.rows, '2026-12-31'),
    });
    expect(body.length + JSON.stringify(state).length).toBeLessThan((one as any).LONGEST_BODY / 2);
    expect(body).toContain('25% (1 of 4) | n/m |');
  });
});

describe('6. the undo is practised once a month', () => {
  const at = (instant: string) => Date.parse(instant);
  it('is due until this Chicago month has a pass, and a day after a failure', () => {
    const passed = { passed_at: '2026-12-31T10:00:00Z', tried_at: '2026-12-31T10:00:00Z' };
    expect(practice.isDue(null, at('2026-12-31T10:00:00Z'))).toBe(true);
    expect(practice.isDue(passed, at('2027-01-01T05:59:00Z')), 'still December in Chicago').toBe(
      false
    );
    // A missed first of the month loses nothing.
    for (const when of ['2027-01-01T07:00:00Z', '2027-01-09T07:00:00Z'])
      expect(practice.isDue(passed, at(when)), when).toBe(true);
    const failed = { ...passed, tried_at: '2027-01-02T07:00:00Z' };
    expect(practice.isDue(failed, at('2027-01-02T20:00:00Z'))).toBe(false);
    expect(practice.isDue(failed, at('2027-01-03T07:00:00Z'))).toBe(true);
  });

  it('opens its issue on a failure, closes it on a pass, and after 35 days without a pass it is overdue', async () => {
    const shelf = issueShelf();
    const go = (passed: boolean, when: string) =>
      practice.record(shelf.request, { passed, url: 'https://run', now: at(when) });
    await go(true, '2026-12-31T10:00:00Z');
    expect(shelf.shelf).toHaveLength(1);
    expect(shelf.shelf[0].state).toBe('closed');
    await go(false, '2027-01-01T10:00:00Z');
    expect(shelf.shelf[0].state).toBe('open');
    expect(shelf.shelf[0].body).toContain('December 31, 2026 at 4:00 AM Chicago');
    const state = stateOf(shelf.shelf[0]);
    expect(practice.isOverdue(state, at('2027-02-03T10:00:00Z'))).toBe(false);
    expect(practice.isOverdue(state, at('2027-02-05T10:00:00Z'))).toBe(true);
    await go(true, '2027-01-02T10:00:00Z');
    expect(shelf.shelf[0].state).toBe('closed');
    expect(shelf.shelf).toHaveLength(1);
    expect(
      practice.isOverdue(
        { first_try_at: '2026-12-01T00:00:00Z' } as any,
        at('2027-02-05T00:00:00Z')
      )
    ).toBe(true);
  });

  it('a drill that did not run did not pass', () => {
    const report = (ancestorTitles: string[], status: string) => ({
      testResults: [{ assertionResults: [{ ancestorTitles, status }] }],
    });
    expect(practice.drillPassed(report(['the drill'], 'passed'))).toBe(true);
    expect(practice.drillPassed(report(['the drill'], 'skipped'))).toBe(false);
    expect(practice.drillPassed(report(['the drill'], 'failed'))).toBe(false);
    expect(practice.drillPassed(report(['another'], 'passed'))).toBe(false);
    expect(practice.drillPassed({})).toBe(false);
    expect(read('tests/a-bad-client-is-undone-while-others-publish.law.test.ts')).toContain(
      "('the drill', () => {"
    );
  });
});

describe('7. where it runs, and what it may do', () => {
  const audit = parse(read('.github/workflows/production-integrity-audit.yml'));
  const tellIt = parse(read('.github/workflows/two-pull-requests-one-change.yml'));
  const {
    pipeline_watch: hourly,
    undo_practice: drill,
    undo_practice_is_recorded: kept,
  } = audit.jobs;

  it('the hourly watch can write issues and nothing else', () => {
    expect(hourly.permissions).toEqual({
      actions: 'read',
      checks: 'read',
      contents: 'read',
      issues: 'write',
      'pull-requests': 'read',
      statuses: 'read',
    });
    for (const file of ['speed-line.mjs', 'waiting-pull-requests.mjs', 'undo-practice.mjs'])
      expect(read(`scripts/ci/${file}`), file).not.toMatch(/'-X'|--method|dispatches/);
  });

  it('the drill holds no secret, no environment, a token that reads code, and no network', () => {
    expect(drill.needs).toBe('pipeline_watch');
    expect(drill.if).toContain("undo_due == 'true'");
    expect(drill.environment).toBeUndefined();
    expect(drill.env).toBeUndefined();
    expect(drill.permissions).toEqual({ contents: 'read' });
    expect(drill.steps[0].with).toEqual({ ref: 'main', 'persist-credentials': false });
    expect(JSON.stringify(drill)).not.toMatch(
      /secrets\.|github\.token|dispatch|ssh|undo-client\.sh/
    );
    const { run, env } = drill.steps.at(-1);
    expect(env).toBeUndefined();
    expect(run).toContain('sudo unshare --net --');
    expect(run.indexOf('unshare --net')).toBeLessThan(run.indexOf('vitest run'));
    expect(run).toContain('the drill could reach the live origin; it was not run');
    expect(run).toContain('undo-practice.mjs prove');
    expect(kept.if).toContain('always()');
    expect(kept.permissions).toEqual({ contents: 'read', issues: 'write' });
    expect(kept.environment).toBeUndefined();
  });

  it('a pull request`s own code never runs where the token can write', () => {
    expect(Object.keys(tellIt.on)).toEqual(['pull_request_target']);
    expect(tellIt.permissions).toEqual({});
    const { tell: job } = tellIt.jobs;
    expect(job.permissions).toEqual({ contents: 'read', 'pull-requests': 'write' });
    expect(job.environment).toBeUndefined();
    expect(job.steps[0].with).toMatchObject({ ref: 'main', 'persist-credentials': false });
    expect(JSON.stringify(job)).not.toMatch(/head\.|secrets\.|npm (ci|install)/);
    expect(job.steps.at(-1).env.PR).toBe('${{ github.event.pull_request.number }}');
    expect(job.steps.at(-1).run).toBe('node scripts/ci/tell-same-lines.mjs');
  });
});
