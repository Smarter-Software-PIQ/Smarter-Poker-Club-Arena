/**
 * LAW: THE RULESET WRITER KEEPS A LIVE MERGE QUEUE (2026-12-31).
 *
 * scripts/ci/apply-main-ruleset.mjs writes ruleset 21163380 ("main protection").
 * A ruleset update replaces the whole rule list, and until 2026-12-31 the file
 * did not know a merge_queue rule existed: it built its list from its own
 * constants and sent it without reading what was live. The first `--stage=2`
 * after a switch-on (a new required check, say) would have switched the queue
 * off without a word. That is the loss of 2026-12-18 again, when three required
 * checks added by hand were one run away from being removed.
 *
 * The law, each part driven against a simulated GitHub:
 *   - without --merge-queue the live queue rule is sent back unchanged, with its
 *     live parameters; a run that cannot read the live state sends nothing;
 *   - --merge-queue=on writes the rule of the design, and only when the
 *     repository's own law "every required check answers on a merge group"
 *     passes on a tree whose workflows and CI scripts are main's;
 *   - --merge-queue=off removes it;
 *   - every run prints the exact difference first, and --dry-run sends nothing;
 *   - the repository variable that tells CI the queue is on changes with the
 *     rule or not at all.
 *
 * THE RULE AND THE VARIABLE ARE ONE SWITCH (2026-12-31, later the same day).
 * The writer and the reader of that variable (ci.yml, through
 * scripts/ci/pull-request-run-mode.mjs) were built in parallel and met only at
 * a name written in the design. The writer's side stayed null, so `on` wrote
 * the rule alone and `off` removed it without looking at one pull request: a
 * head that had gone green from a light run would then have merged on checks
 * that never ran its tests. Added to the law:
 *   - the writer's variable IS the reader's: the name and both values are
 *     imported from the file ci.yml is held to, never copied;
 *   - `on` proves the token can write variables before it touches the rule;
 *   - `off` sets the variable off first and does not remove the rule while an
 *     open pull request is green only from a light run, or cannot be told yet.
 *     It names each one with the command that re-runs it, and no argument
 *     skips that.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  MERGE_QUEUE_RULE,
  MERGE_QUEUE_VARIABLE,
  PENDING_WAIT,
  REQUIRED_CHECKS,
  applyQueueAndVariable,
  buildPayload,
  mergeGroupLawOnThisTree,
  parseArgs,
  planMergeQueue,
  rulesetDiff,
  run,
  treeDiffersFromMain,
} from '../scripts/ci/apply-main-ruleset.mjs';
import {
  DECIDING_CHECK,
  lightHeads,
  lightHeadsAsync,
} from '../scripts/ci/light-pull-request-heads.mjs';
import {
  LIGHT_NOTICE_TITLE,
  OFF,
  ON,
  SWITCH,
  completeBeforeAsking,
} from '../scripts/ci/pull-request-run-mode.mjs';

const root = resolve(__dirname, '..');
const SRC = readFileSync(resolve(root, 'scripts/ci/apply-main-ruleset.mjs'), 'utf8');
const MAIN = 'a'.repeat(40);
const ID = 21163380;

/** A live queue rule with values that are NOT this file's, so "kept" and "rewritten" can be told apart. */
const LIVE_QUEUE = {
  type: 'merge_queue',
  parameters: {
    merge_method: 'SQUASH',
    grouping_strategy: 'ALLGREEN',
    max_entries_to_build: 3,
    min_entries_to_merge: 1,
    max_entries_to_merge: 1,
    min_entries_to_merge_wait_minutes: 0,
    check_response_timeout_minutes: 90,
  },
};
/** The live ruleset as GitHub answers it: the stage 2 rules, plus fields GitHub fills in itself. */
const liveRuleset = (extraRules: object[] = []) => {
  const sent = buildPayload(2);
  return {
    id: ID,
    name: sent.name,
    target: 'branch',
    source_type: 'Repository',
    enforcement: 'active',
    conditions: sent.conditions,
    rules: [
      ...sent.rules.map((r: { type: string; parameters?: object }) =>
        r.type === 'pull_request'
          ? {
              ...r,
              parameters: {
                ...r.parameters,
                required_reviewers: [],
                automatic_copilot_code_review_enabled: false,
              },
            }
          : r
      ),
      ...extraRules,
    ],
  };
};

type Call = { method: string; path: string; body?: any };
/** One open pull request of the simulated GitHub, with the "What changed" check of its head. */
type Pull = {
  number: number;
  sha?: string;
  draft?: boolean;
  /** Its newest run was a light run: the check carries the notice. */
  light?: boolean;
  /** The check's status; `completed` unless said. */
  status?: string;
};
const shaOf = (pull: Pull) => pull.sha ?? pull.number.toString(16).padStart(40, '0');
type Sim = {
  ruleset?: any | null;
  variable?: string | null;
  pulls?: Pull[];
  /** Called after each applied write, with the state, so a test can move the world between two calls. */
  after?: (call: Call, state: { ruleset: any; variable: string | null; pulls: Pull[] }) => void;
  fail?: (call: Call) => number | undefined;
  broken?: (call: Call) => boolean;
};
/** A simulated GitHub: it holds one ruleset and one variable, records every call, and applies the writes. */
function github(sim: Sim = {}) {
  const state = {
    ruleset: sim.ruleset === undefined ? liveRuleset() : sim.ruleset,
    variable: sim.variable === undefined ? null : sim.variable,
    pulls: (sim.pulls ?? []).map((pull) => ({ ...pull })),
  };
  const calls: Call[] = [];
  const answer = (status: number, body: unknown = {}) => ({ status, json: async () => body });
  const fetchImpl = async (url: string, init: { method?: string; body?: string } = {}) => {
    const path = url.replace(/^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+/, '');
    const call: Call = {
      method: init.method ?? 'GET',
      path,
      ...(init.body ? { body: JSON.parse(init.body) } : {}),
    };
    calls.push(call);
    if (sim.broken?.(call)) throw new Error('socket hang up');
    const forced = sim.fail?.(call);
    if (forced) return answer(forced, { message: `simulated ${forced}` });
    const answered = await route(call, path);
    if (call.method !== 'GET' && answered.status < 300) sim.after?.(call, state);
    return answered;
  };
  const route = async (call: Call, path: string) => {
    // The open pull requests and the check of each head, as scripts/ci/light-pull-request-heads.mjs asks.
    if (call.method === 'GET' && path.startsWith('/pulls?')) {
      if (!path.includes('state=open') || !path.includes('base=main')) return answer(422);
      return answer(
        200,
        path.endsWith('page=1')
          ? state.pulls.map((pull) => ({
              number: pull.number,
              draft: pull.draft ?? false,
              head: { sha: shaOf(pull) },
            }))
          : []
      );
    }
    const checks = /^\/commits\/([0-9a-f]{40})\/check-runs\?/.exec(path);
    if (call.method === 'GET' && checks) {
      const pull = state.pulls.find((each) => shaOf(each) === checks[1]);
      return answer(200, {
        check_runs: pull
          ? [
              {
                id: pull.number,
                name: DECIDING_CHECK,
                status: pull.status ?? 'completed',
                started_at: '2027-01-01T00:00:00Z',
                html_url: `https://github.com/o/r/actions/runs/${9000 + pull.number}/job/1`,
                output: { annotations_count: pull.light ? 1 : 0 },
              },
            ]
          : [],
      });
    }
    const notes = /^\/check-runs\/(\d+)\/annotations\?/.exec(path);
    if (call.method === 'GET' && notes) {
      const pull = state.pulls.find((each) => each.number === Number(notes[1]));
      return answer(200, pull?.light ? [{ title: LIGHT_NOTICE_TITLE }] : []);
    }
    if (call.method === 'GET' && path === '/rulesets')
      return answer(200, state.ruleset ? [{ id: ID, name: state.ruleset.name }] : []);
    if (call.method === 'GET' && path === `/rulesets/${ID}`)
      return state.ruleset ? answer(200, state.ruleset) : answer(404);
    if (call.method === 'GET' && path === '/git/ref/heads/main')
      return answer(200, { object: { sha: MAIN } });
    if (call.method === 'PUT' && path === `/rulesets/${ID}`) {
      state.ruleset = { ...state.ruleset, ...call.body };
      return answer(200, state.ruleset);
    }
    if (call.method === 'POST' && path === '/rulesets') {
      state.ruleset = { id: ID, ...call.body };
      return answer(201, state.ruleset);
    }
    const variable = /^\/actions\/variables(?:\/([A-Z_]+))?$/.exec(path);
    if (variable) {
      if (call.method === 'GET')
        return state.variable === null
          ? answer(404)
          : answer(200, { name: variable[1], value: state.variable });
      if (call.method === 'DELETE') state.variable = null;
      else state.variable = call.body.value;
      return answer(call.method === 'POST' ? 201 : 204, null);
    }
    return answer(404, { message: `no such simulated route ${call.method} ${path}` });
  };
  return { fetchImpl, calls, state, writes: () => calls.filter((c) => c.method !== 'GET') };
}

const VARIABLE = { name: 'MERGE_QUEUE_STATE', on: 'on', off: 'off' };
async function drive(args: string[], sim: Sim = {}, over: Record<string, unknown> = {}) {
  const hub = github(sim);
  const out: string[] = [];
  const errors: string[] = [];
  const slept: number[] = [];
  const code = await run({
    args,
    token: 'simulated-token',
    fetchImpl: hub.fetchImpl as unknown as typeof fetch,
    log: (line: string) => out.push(String(line)),
    err: (line: string) => errors.push(String(line)),
    law: async () => [],
    differsFromMain: () => null,
    variable: null,
    // No test waits for a real clock: each wait is recorded and returns at once.
    sleep: async (ms: number) => {
      slept.push(ms);
    },
    ...over,
  });
  return { code, out: out.join('\n'), errors: errors.join('\n'), slept, ...hub };
}
const queueOf = (ruleset: any) =>
  ruleset.rules.filter((r: { type: string }) => r.type === 'merge_queue');

describe('without --merge-queue, the queue is left exactly as it is live', () => {
  it('a live queue rule is sent back unchanged, with its live parameters', async () => {
    const { code, writes, state, out } = await drive(['--stage=2'], {
      ruleset: liveRuleset([LIVE_QUEUE]),
    });
    expect(code).toBe(0);
    expect(writes()).toHaveLength(1);
    expect(queueOf(writes()[0].body)).toEqual([LIVE_QUEUE]);
    expect(queueOf(state.ruleset)).toEqual([LIVE_QUEUE]);
    expect(out).toContain(
      'merge queue: ON live; this run: kept as it is live (no --merge-queue argument)'
    );
    expect(out).not.toMatch(/^\s*[-+~] rule merge_queue/m);
  });

  it('what the writer sent before 2026-12-31 (its own list, the live one never read) has no queue rule', () => {
    // buildPayload(2) with no rule is byte for byte the payload of the old file: sent over a live queue, it removes it.
    expect(buildPayload(2).rules.map((r: { type: string }) => r.type)).toEqual([
      'deletion',
      'non_fast_forward',
      'pull_request',
      'required_status_checks',
    ]);
    const lost = rulesetDiff(liveRuleset([LIVE_QUEUE]), buildPayload(2)).changes;
    expect(lost).toEqual([
      expect.stringMatching(/^- rule merge_queue \{.*"max_entries_to_build":3/),
    ]);
  });

  it('no queue live, none sent', async () => {
    const { code, writes, out } = await drive(['--stage=2']);
    expect(code).toBe(0);
    expect(queueOf(writes()[0].body)).toEqual([]);
    expect(out).toContain('merge queue: off live; this run: none live, none sent');
  });

  it('stage 1 over a live queue is refused, because it removes the gate the queue stands on', async () => {
    const { code, writes, errors } = await drive(['--stage=1', '--allow-drop=x'], {
      ruleset: liveRuleset([LIVE_QUEUE]),
    });
    expect(code).toBe(1);
    expect(writes()).toEqual([]);
    expect(errors).toContain(
      'REFUSED: the live ruleset has a merge queue and --stage=1 removes the pull request gate'
    );
  });

  it('a live queue rule whose parameters cannot be read is not guessed at', () => {
    expect(
      planMergeQueue({ choice: null, stage: 2, liveRule: { type: 'merge_queue' } }).refused
    ).toContain('cannot be sent back unchanged');
  });
});

describe('a run that cannot read the live state sends nothing', () => {
  const unreadable: [string, Sim][] = [
    ['the list answers 500', { fail: (c) => (c.path === '/rulesets' ? 500 : undefined) }],
    ['the list answers 403', { fail: (c) => (c.path === '/rulesets' ? 403 : undefined) }],
    ['the list never answers', { broken: (c) => c.path === '/rulesets' }],
    ['the ruleset answers 500', { fail: (c) => (c.path === `/rulesets/${ID}` ? 500 : undefined) }],
    [
      'the ruleset answers 404 after being listed',
      { fail: (c) => (c.path === `/rulesets/${ID}` ? 404 : undefined) },
    ],
    ['the ruleset never answers', { broken: (c) => c.path === `/rulesets/${ID}` }],
    ['the ruleset answers without its rules', { ruleset: { id: ID, name: 'main protection' } }],
  ];
  it.each(unreadable)('%s', async (_name, sim) => {
    for (const args of [
      ['--stage=2'],
      ['--stage=2', '--merge-queue=on'],
      ['--stage=2', '--merge-queue=off'],
      ['--stage=2', '--dry-run'],
    ]) {
      const { code, writes, errors } = await drive(args, sim);
      expect(code, args.join(' ')).toBe(1);
      expect(writes(), args.join(' ')).toEqual([]);
      expect(errors).toContain('REFUSED:');
      expect(errors).toContain('could not be read');
      expect(errors).toContain('Nothing was sent.');
    }
  });

  it('the live ruleset is read before anything is built or sent', () => {
    const first = SRC.indexOf("await api('/rulesets')");
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(SRC.indexOf('planMergeQueue({ choice: mergeQueue'));
    expect(first).toBeLessThan(SRC.indexOf('buildPayload(stage, plan.rule)'));
    expect(first).toBeLessThan(SRC.indexOf("method: 'PUT'"));
  });
});

describe('--merge-queue=on', () => {
  it("writes the design's rule, after the law passed on a tree that is main's", async () => {
    const asked: string[] = [];
    const { code, writes, state } = await drive(
      ['--stage=2', '--merge-queue=on'],
      {},
      {
        law: async () => (asked.push('law'), []),
        differsFromMain: (sha: string) => (asked.push(`main ${sha}`), null),
      }
    );
    expect(code).toBe(0);
    expect(asked).toEqual([`main ${MAIN}`, 'law']);
    expect(writes()).toHaveLength(1);
    expect(queueOf(state.ruleset)).toEqual([
      { type: 'merge_queue', parameters: { ...MERGE_QUEUE_RULE.parameters } },
    ]);
  });

  it("the rule is the design's, parameter for parameter", () => {
    const design = readFileSync(resolve(root, 'docs/MERGE-QUEUE-READINESS.md'), 'utf8');
    const block = /```json\n(\{\s*"type": "merge_queue"[\s\S]*?)\n```/.exec(design);
    expect(block, 'docs/MERGE-QUEUE-READINESS.md no longer shows the rule').not.toBeNull();
    expect(JSON.parse(block![1])).toEqual(JSON.parse(JSON.stringify(MERGE_QUEUE_RULE)));
    expect(MERGE_QUEUE_RULE.parameters).toEqual({
      merge_method: 'SQUASH',
      grouping_strategy: 'ALLGREEN',
      max_entries_to_build: 5,
      min_entries_to_merge: 1,
      max_entries_to_merge: 1,
      min_entries_to_merge_wait_minutes: 0,
      check_response_timeout_minutes: 60,
    });
    // One commit at a time and squash only: what the pull_request rule and every consumer of a merge assume.
    expect(
      buildPayload(2).rules.find((r: { type: string }) => r.type === 'pull_request').parameters
        .allowed_merge_methods
    ).toEqual(['squash']);
  });

  it('replaces a live rule that has other values, and says so in the difference', async () => {
    const { code, out, state } = await drive(['--stage=2', '--merge-queue=on'], {
      ruleset: liveRuleset([LIVE_QUEUE]),
    });
    expect(code).toBe(0);
    expect(out).toContain('~ rule merge_queue.max_entries_to_build: 3 -> 5');
    expect(out).toContain('~ rule merge_queue.check_response_timeout_minutes: 90 -> 60');
    expect(queueOf(state.ruleset)[0].parameters.max_entries_to_build).toBe(5);
  });

  const refusals: [string, string[], Sim, Record<string, unknown>, string][] = [
    [
      'a required check that would never answer on a queued commit',
      ['--stage=2', '--merge-queue=on'],
      {},
      {
        law: async () => [
          '"A check added in January": required by the ruleset, with no merge-group route',
        ],
      },
      '"A check added in January": required by the ruleset, with no merge-group route',
    ],
    [
      'a law that could not be run',
      ['--stage=2', '--merge-queue=on'],
      {},
      {
        law: async () => {
          throw new Error("Cannot find package 'yaml'");
        },
      },
      'A law that did not run is not a law that passed',
    ],
    [
      'a law that gave no list',
      ['--stage=2', '--merge-queue=on'],
      {},
      { law: async () => undefined },
      'the law gave no list',
    ],
    [
      "a tree that is not main's",
      ['--stage=2', '--merge-queue=on'],
      {},
      {
        differsFromMain: () =>
          'these files differ from main aaaaaaaaaaaa: .github/workflows/ci.yml.',
      },
      'these files differ from main',
    ],
    [
      "main's head unreadable",
      ['--stage=2', '--merge-queue=on'],
      { fail: (c) => (c.path === '/git/ref/heads/main' ? 502 : undefined) },
      {},
      "main's head could not be read",
    ],
    [
      'stage 1',
      ['--stage=1', '--merge-queue=on'],
      {},
      {},
      'a merge queue needs the pull request gate',
    ],
    [
      'a ruleset that does not exist yet',
      ['--stage=2', '--merge-queue=on'],
      { ruleset: null },
      {},
      'the ruleset does not exist yet',
    ],
  ];
  it.each(refusals)(
    'is refused for %s, and sends nothing',
    async (_name, args, sim, over, says) => {
      const { code, writes, errors } = await drive(args, sim, over);
      expect(code).toBe(1);
      expect(writes()).toEqual([]);
      expect(errors).toContain('REFUSED:');
      expect(errors).toContain(says);
    }
  );

  it("the law it runs is the repository's own, on this tree, and it passes today", async () => {
    expect(SRC).toContain(
      "import { mergeGroupCoverage } from './merge-group-required-checks.mjs';"
    );
    expect(SRC).toContain(
      'return mergeGroupCoverage({ required: REQUIRED_CHECKS, workflow, text });'
    );
    expect(await mergeGroupLawOnThisTree(root)).toEqual([]);
    // On a tree without the workflows nothing answers: every required check is named.
    const empty = mkdtempSync(join(tmpdir(), 'ruleset-writer-empty-'));
    try {
      expect((await mergeGroupLawOnThisTree(empty)).length).toBeGreaterThanOrEqual(
        REQUIRED_CHECKS.length
      );
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("a tree is main's when the files the law reads are main's", () => {
  const repo = mkdtempSync(join(tmpdir(), 'ruleset-writer-tree-'));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-C',
        repo,
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          GIT_DIR: undefined,
          GIT_WORK_TREE: undefined,
          GIT_INDEX_FILE: undefined,
        } as NodeJS.ProcessEnv,
      }
    ).trim();
  mkdirSync(join(repo, '.github/workflows'), { recursive: true });
  mkdirSync(join(repo, 'scripts/ci'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, '.github/workflows/ci.yml'), 'on: merge_group\n');
  writeFileSync(join(repo, 'scripts/ci/a.mjs'), 'export {};\n');
  writeFileSync(join(repo, 'src/app.ts'), 'export {};\n');
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '--no-verify', '-m', 'main');
  const main = git('rev-parse', 'HEAD');
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it('the same files: no difference; a change elsewhere does not count', () => {
    expect(treeDiffersFromMain(main, repo)).toBeNull();
    writeFileSync(join(repo, 'src/app.ts'), 'export const x = 1;\n');
    expect(treeDiffersFromMain(main, repo)).toBeNull();
  });

  it('an edited workflow, an edited CI script or a new untracked one is a difference', () => {
    writeFileSync(join(repo, '.github/workflows/ci.yml'), 'on: pull_request\n');
    expect(treeDiffersFromMain(main, repo)).toContain('.github/workflows/ci.yml');
    git('checkout', '-q', '--', '.github/workflows/ci.yml');
    writeFileSync(join(repo, 'scripts/ci/new.mjs'), 'export {};\n');
    expect(treeDiffersFromMain(main, repo)).toContain('scripts/ci/new.mjs');
    rmSync(join(repo, 'scripts/ci/new.mjs'));
    expect(treeDiffersFromMain(main, repo)).toBeNull();
  });

  it("a clone without main's commit cannot tell, and says how to get it", () => {
    expect(treeDiffersFromMain('f'.repeat(40), repo)).toContain('run "git fetch origin main"');
  });
});

describe('--merge-queue=off', () => {
  it('removes a live queue rule and keeps everything else', async () => {
    const { code, writes, state, out } = await drive(['--stage=2', '--merge-queue=off'], {
      ruleset: liveRuleset([LIVE_QUEUE]),
    });
    expect(code).toBe(0);
    expect(writes()).toHaveLength(1);
    expect(queueOf(state.ruleset)).toEqual([]);
    expect(state.ruleset.rules.map((r: { type: string }) => r.type)).toEqual([
      'deletion',
      'non_fast_forward',
      'pull_request',
      'required_status_checks',
    ]);
    expect(out).toMatch(/^\s*- rule merge_queue \{.*"max_entries_to_build":3/m);
  });

  it('needs no law and no main: switching off must work when everything else is broken', async () => {
    const { code, calls } = await drive(
      ['--stage=2', '--merge-queue=off'],
      { ruleset: liveRuleset([LIVE_QUEUE]) },
      {
        law: async () => {
          throw new Error('not asked');
        },
        differsFromMain: () => {
          throw new Error('not asked');
        },
      }
    );
    expect(code).toBe(0);
    expect(calls.some((c) => c.path === '/git/ref/heads/main')).toBe(false);
  });

  it('with no queue live it changes nothing about the queue', async () => {
    const { code, out, state } = await drive(['--stage=2', '--merge-queue=off']);
    expect(code).toBe(0);
    expect(out).toContain('this run: stays off');
    expect(queueOf(state.ruleset)).toEqual([]);
  });
});

describe('--dry-run prints the exact difference and sends nothing', () => {
  it.each([
    [['--stage=2', '--dry-run'], [LIVE_QUEUE]],
    [['--stage=2', '--dry-run', '--merge-queue=on'], []],
    [['--stage=2', '--dry-run', '--merge-queue=off'], [LIVE_QUEUE]],
    [
      [
        '--stage=1',
        '--dry-run',
        ...REQUIRED_CHECKS.map((c: { context: string }) => `--allow-drop=${c.context}`),
      ],
      [],
    ],
  ] as [string[], object[]][])('%j', async (args, extra) => {
    const { code, calls, out } = await drive(
      args,
      { ruleset: liveRuleset(extra), variable: 'off' },
      { variable: VARIABLE }
    );
    expect(code).toBe(0);
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
    expect(out).toContain('--dry-run: nothing sent.');
  });

  it('on: the one added rule, and nothing else', async () => {
    const { out } = await drive(['--stage=2', '--dry-run', '--merge-queue=on']);
    const diff = out.slice(out.indexOf('Difference between'), out.indexOf('--dry-run'));
    expect(diff).toContain(
      '+ rule merge_queue {"check_response_timeout_minutes":60,"grouping_strategy":"ALLGREEN","max_entries_to_build":5,"max_entries_to_merge":1,"merge_method":"SQUASH","min_entries_to_merge":1,"min_entries_to_merge_wait_minutes":0}'
    );
    expect(diff.split('\n').filter((l) => /^\s+[-+~] /.test(l))).toHaveLength(1);
    // What GitHub filled in itself is reported apart, never as a change.
    expect(diff).toContain('Live values this file does not send');
    expect(diff).toContain('rule pull_request.required_reviewers: []');
  });

  it('no argument and nothing to change: it says none', async () => {
    const { out } = await drive(['--stage=2', '--dry-run'], { ruleset: liveRuleset([LIVE_QUEUE]) });
    expect(out).toContain('none: the live ruleset already holds everything this run sends.');
  });

  it('a required check added live and a changed setting are both in the difference', () => {
    const live = liveRuleset();
    live.enforcement = 'evaluate';
    const checks = live.rules.find(
      (r: { type: string }) => r.type === 'required_status_checks'
    ) as any;
    checks.parameters = {
      ...checks.parameters,
      required_status_checks: [
        ...REQUIRED_CHECKS.slice(1),
        { context: 'Added by hand', integration_id: 15368 },
      ],
    };
    expect(rulesetDiff(live, buildPayload(2)).changes).toEqual([
      '~ enforcement: "evaluate" -> "active"',
      '- required check Added by hand (integration 15368)',
      `+ required check ${REQUIRED_CHECKS[0].context}`,
    ]);
  });

  it('a ruleset that does not exist yet is shown as all new', () => {
    const { changes } = rulesetDiff(null, buildPayload(1));
    expect(changes).toEqual([
      '+ ruleset "main protection" (it does not exist yet)',
      '+ rule deletion',
      '+ rule non_fast_forward',
    ]);
  });
});

describe('the rest of the writer is as it was', () => {
  it('still refuses to drop a live required check it does not list, before any write', async () => {
    const live = liveRuleset([LIVE_QUEUE]);
    const checks = live.rules.find(
      (r: { type: string }) => r.type === 'required_status_checks'
    ) as any;
    checks.parameters = {
      ...checks.parameters,
      required_status_checks: [...REQUIRED_CHECKS, { context: 'Added by hand' }],
    };
    const refused = await drive(['--stage=2'], { ruleset: live });
    expect(refused.code).toBe(1);
    expect(refused.writes()).toEqual([]);
    expect(refused.errors).toContain(
      'REFUSED: this update would remove live required checks this file does not list'
    );
    const named = await drive(['--stage=2', '--allow-drop=Added by hand'], { ruleset: live });
    expect(named.code).toBe(0);
    expect(queueOf(named.state.ruleset)).toEqual([LIVE_QUEUE]);
  });

  it('creates the ruleset when there is none', async () => {
    const { code, writes } = await drive(['--stage=2'], { ruleset: null });
    expect(code).toBe(0);
    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual(['POST /rulesets']);
  });

  it('reads its arguments, and refuses one it does not understand', async () => {
    expect(parseArgs(['--stage=2', '--merge-queue=on']).mergeQueue).toBe('on');
    expect(parseArgs(['--stage=2']).mergeQueue).toBeNull();
    for (const bad of [
      ['--merge-queue=yes'],
      ['--merge-queue'],
      ['--merge-queue=on', '--merge-queue=off'],
      ['--stage=3'],
    ]) {
      expect(parseArgs(bad).problems, bad.join(' ')).toHaveLength(1);
      const { code, calls } = await drive(bad);
      expect(code).toBe(1);
      expect(calls).toEqual([]);
    }
    expect((await drive(['--stage=2'], {}, { token: '' })).calls).toEqual([]);
  });

  it('importing the file sends nothing and reads no command line', () => {
    expect(SRC).toContain(
      'if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {'
    );
    const beforeRun = SRC.slice(0, SRC.indexOf('export async function run('));
    expect(beforeRun).not.toContain('process.argv');
    expect(beforeRun).not.toContain('process.exit');
    expect(SRC).not.toMatch(/^const (?:args|token|payload) = /m);
  });

  it('GitHub answering with another queue state than was sent is an error, not a success', async () => {
    const { code, errors } = await drive(
      ['--stage=2', '--merge-queue=off'],
      {
        ruleset: liveRuleset([LIVE_QUEUE]),
        fail: () => undefined,
      },
      {
        fetchImpl: (async (url: string, init: { method?: string } = {}) => {
          const live = liveRuleset([LIVE_QUEUE]);
          if ((init.method ?? 'GET') === 'PUT') return { status: 200, json: async () => live };
          if (url.includes('/pulls?')) return { status: 200, json: async () => [] };
          return {
            status: 200,
            json: async () => (url.endsWith('/rulesets') ? [{ id: ID, name: live.name }] : live),
          };
        }) as unknown as typeof fetch,
      }
    );
    expect(code).toBe(1);
    expect(errors).toContain('its answer shows the merge queue ON, and this run sent it off');
  });
});

describe('the variable that tells CI the queue is on changes with the rule, or not at all', () => {
  const names = (calls: Call[]) =>
    calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
  const PATH = '/actions/variables/MERGE_QUEUE_STATE';
  /** Fails the nth write to the variable (1 is the first), and lets every other call through. */
  const failVariableWrite = (nth: number, status = 403) => {
    let seen = 0;
    return (c: Call) =>
      c.method !== 'GET' && c.path.startsWith('/actions/variables') && ++seen === nth
        ? status
        : undefined;
  };

  it('a run given no variable writes the rule alone, and says so', async () => {
    const { code, calls, out } = await drive(['--stage=2', '--merge-queue=on']);
    expect(code).toBe(0);
    expect(calls.some((c) => c.path.startsWith('/actions/variables'))).toBe(false);
    expect(out).toContain('No repository variable is tied to the queue in this run');
  });

  it('on: a write that changes nothing proves the token, then the rule, then the variable', async () => {
    const created = await drive(['--stage=2', '--merge-queue=on'], {}, { variable: VARIABLE });
    expect(created.code).toBe(0);
    expect(names(created.calls)).toEqual([
      'POST /actions/variables',
      `PUT /rulesets/${ID}`,
      `PATCH ${PATH}`,
    ]);
    // Unset is read as off by ci.yml, so creating it as off changes nothing a run can see.
    expect(created.writes()[0].body).toEqual({ name: 'MERGE_QUEUE_STATE', value: 'off' });
    expect(created.writes()[2].body).toEqual({ name: 'MERGE_QUEUE_STATE', value: 'on' });
    expect(created.state.variable).toBe('on');
    const updated = await drive(
      ['--stage=2', '--merge-queue=on'],
      { variable: 'off' },
      { variable: VARIABLE }
    );
    expect(names(updated.calls)).toEqual([`PATCH ${PATH}`, `PUT /rulesets/${ID}`, `PATCH ${PATH}`]);
    // The proof writes the value the variable already has.
    expect(updated.writes()[0].body.value).toBe('off');
    expect(updated.state.variable).toBe('on');
    expect(queueOf(updated.state.ruleset)).toHaveLength(1);
  });

  it.each([
    ['the variable does not exist', null, 'POST /actions/variables'],
    ['the variable is off', 'off', `PATCH ${PATH}`],
    ['the variable holds something else', 'true', `PATCH ${PATH}`],
  ] as [string, string | null, string][])(
    'on, with a token that cannot write variables (%s): refused before the rule is touched',
    async (_name, variable, proof) => {
      const before = liveRuleset();
      const { code, calls, state, errors } = await drive(
        ['--stage=2', '--merge-queue=on'],
        {
          ruleset: before,
          variable,
          // GitHub's answer to a token without "Variables: Read and write".
          fail: (c) =>
            c.method !== 'GET' && c.path.startsWith('/actions/variables') ? 403 : undefined,
        },
        { variable: VARIABLE }
      );
      expect(code).toBe(1);
      // One call was made and GitHub refused it: nothing was applied, and the ruleset was never sent.
      expect(names(calls)).toEqual([proof]);
      expect(state.ruleset).toEqual(before);
      expect(state.variable).toBe(variable);
      expect(errors).toContain(
        'REFUSED: this token cannot write the repository variable MERGE_QUEUE_STATE'
      );
      expect(errors).toContain('"Variables: Read and write"');
      expect(errors).toContain('The ruleset was not touched. Nothing is changed.');
    }
  );

  it('off: the variable first, then the rule', async () => {
    const { code, calls, state } = await drive(
      ['--stage=2', '--merge-queue=off'],
      { ruleset: liveRuleset([LIVE_QUEUE]), variable: 'on' },
      { variable: VARIABLE }
    );
    expect(code).toBe(0);
    expect(names(calls)).toEqual([`PATCH ${PATH}`, `PUT /rulesets/${ID}`]);
    expect(state.variable).toBe('off');
    expect(queueOf(state.ruleset)).toEqual([]);
  });

  it('on, and the second half fails: the ruleset is put back as it was read', async () => {
    const before = liveRuleset();
    const { code, calls, state, errors } = await drive(
      ['--stage=2', '--merge-queue=on'],
      { ruleset: before, variable: 'off', fail: failVariableWrite(2) },
      { variable: VARIABLE }
    );
    expect(code).toBe(1);
    expect(names(calls)).toEqual([
      `PATCH ${PATH}`,
      `PUT /rulesets/${ID}`,
      `PATCH ${PATH}`,
      `PUT /rulesets/${ID}`,
    ]);
    expect(queueOf(state.ruleset)).toEqual([]);
    expect(state.ruleset.rules).toEqual(before.rules);
    expect(state.variable).toBe('off');
    expect(errors).toContain('Nothing is changed');
  });

  it('on, and the second half fails for a variable that did not exist: it is removed again too', async () => {
    const before = liveRuleset();
    const { code, calls, state, errors } = await drive(
      ['--stage=2', '--merge-queue=on'],
      { ruleset: before, variable: null, fail: failVariableWrite(2, 500) },
      { variable: VARIABLE }
    );
    expect(code).toBe(1);
    expect(names(calls)).toEqual([
      'POST /actions/variables',
      `PUT /rulesets/${ID}`,
      `PATCH ${PATH}`,
      `PUT /rulesets/${ID}`,
      `DELETE ${PATH}`,
    ]);
    expect(state.ruleset.rules).toEqual(before.rules);
    expect(state.variable).toBeNull();
    expect(errors).toContain('Nothing is changed');
  });

  it('on, and the first half (the rule) fails: the variable made for the proof is removed again', async () => {
    const before = liveRuleset();
    const { code, calls, state, errors } = await drive(
      ['--stage=2', '--merge-queue=on'],
      { ruleset: before, variable: null, fail: (c) => (c.method === 'PUT' ? 500 : undefined) },
      { variable: VARIABLE }
    );
    expect(code).toBe(1);
    expect(names(calls)).toEqual([
      'POST /actions/variables',
      `PUT /rulesets/${ID}`,
      `DELETE ${PATH}`,
    ]);
    expect(state.ruleset).toEqual(before);
    expect(state.variable).toBeNull();
    expect(errors).toContain('Nothing is changed');
    // A variable that existed was proven with its own value: there is nothing to put back.
    const existed = await drive(
      ['--stage=2', '--merge-queue=on'],
      { ruleset: before, variable: 'off', fail: (c) => (c.method === 'PUT' ? 500 : undefined) },
      { variable: VARIABLE }
    );
    expect(existed.code).toBe(1);
    expect(names(existed.calls)).toEqual([`PATCH ${PATH}`, `PUT /rulesets/${ID}`]);
    expect(existed.state.variable).toBe('off');
  });

  it('off, and the ruleset cannot be written: the variable is put back', async () => {
    const { code, calls, state, errors } = await drive(
      ['--stage=2', '--merge-queue=off'],
      {
        ruleset: liveRuleset([LIVE_QUEUE]),
        variable: 'on',
        fail: (c) => (c.method === 'PUT' ? 500 : undefined),
      },
      { variable: VARIABLE }
    );
    expect(code).toBe(1);
    expect(names(calls)).toEqual([`PATCH ${PATH}`, `PUT /rulesets/${ID}`, `PATCH ${PATH}`]);
    expect(state.variable).toBe('on');
    expect(queueOf(state.ruleset)).toEqual([LIVE_QUEUE]);
    expect(errors).toContain('Nothing is changed');
  });

  it('off, and the variable cannot be written: the ruleset is never touched', async () => {
    const { code, calls, state } = await drive(
      ['--stage=2', '--merge-queue=off'],
      {
        ruleset: liveRuleset([LIVE_QUEUE]),
        variable: 'on',
        fail: (c) => (c.method === 'PATCH' ? 403 : undefined),
      },
      { variable: VARIABLE }
    );
    expect(code).toBe(1);
    expect(names(calls)).toEqual([`PATCH ${PATH}`]);
    expect(queueOf(state.ruleset)).toEqual([LIVE_QUEUE]);
    expect(state.variable).toBe('on');
  });

  it('a variable that did not exist is removed again when the rule fails', async () => {
    const { code, calls, state } = await drive(
      ['--stage=2', '--merge-queue=off'],
      {
        ruleset: liveRuleset([LIVE_QUEUE]),
        variable: null,
        fail: (c) => (c.method === 'PUT' ? 500 : undefined),
      },
      { variable: VARIABLE }
    );
    expect(code).toBe(1);
    expect(names(calls)).toEqual([
      'POST /actions/variables',
      `PUT /rulesets/${ID}`,
      `DELETE ${PATH}`,
    ]);
    expect(state.variable).toBeNull();
  });

  it('a second failure says exactly what is live', async () => {
    let puts = 0;
    const second = failVariableWrite(2);
    const { code, errors } = await drive(
      ['--stage=2', '--merge-queue=on'],
      {
        variable: 'off',
        fail: (c) => second(c) ?? (c.method === 'PUT' && ++puts === 2 ? 500 : undefined),
      },
      { variable: VARIABLE }
    );
    expect(code).toBe(1);
    expect(errors).toContain('PUTTING THE RULESET BACK FAILED TOO');
    expect(errors).toContain('LIVE NOW: the merge queue rule is ON and MERGE_QUEUE_STATE is "off"');
  });

  it('a variable that cannot be read refuses the whole run', async () => {
    const { code, writes, errors } = await drive(
      ['--stage=2', '--merge-queue=on'],
      {
        fail: (c) => (c.path.startsWith('/actions/variables') ? 500 : undefined),
      },
      { variable: VARIABLE }
    );
    expect(code).toBe(1);
    expect(writes()).toEqual([]);
    expect(errors).toContain('repository variable MERGE_QUEUE_STATE could not be read');
  });

  it('without --merge-queue the variable is neither read nor written, and no pull request is read', async () => {
    const { code, calls } = await drive(
      ['--stage=2'],
      {
        ruleset: liveRuleset([LIVE_QUEUE]),
        variable: 'on',
        pulls: [{ number: 41, light: true }],
      },
      { variable: VARIABLE }
    );
    expect(code).toBe(0);
    expect(calls.some((c) => c.path.startsWith('/actions/variables'))).toBe(false);
    expect(calls.some((c) => c.path.startsWith('/pulls'))).toBe(false);
  });

  it('a variable already at its value is left alone, and the rule still changes', async () => {
    const { code, calls, state } = await drive(
      ['--stage=2', '--merge-queue=on'],
      { variable: 'on' },
      { variable: VARIABLE }
    );
    expect(code).toBe(0);
    expect(names(calls)).toEqual([`PUT /rulesets/${ID}`]);
    expect(queueOf(state.ruleset)).toHaveLength(1);
  });

  it('the unsafe order is never written: light pull requests with no queue behind them', () => {
    const body = SRC.slice(
      SRC.indexOf('export async function applyQueueAndVariable'),
      SRC.indexOf('export async function run(')
    );
    const offStarts = body.indexOf('const res = before === null ? await create(want)');
    expect(offStarts).toBeGreaterThan(0);
    const on = body.slice(body.indexOf("if (choice === 'on') {"), offStarts);
    const ruleOn = on.indexOf('await writeRuleset()');
    expect(ruleOn).toBeGreaterThan(0);
    // The value `on` is written once, after the rule. What comes before the rule writes only what changes nothing.
    expect(on.match(/await patch\(want\)/g)).toHaveLength(1);
    expect(ruleOn).toBeLessThan(on.indexOf('await patch(want)'));
    const proof = on.slice(0, ruleOn);
    expect(proof).toContain('before === null ? await create(variable.off) : await patch(before)');
    expect(proof).not.toMatch(/\bwant\b|variable\.on/);
    const off = body.slice(offStarts);
    const [variable, hold, rule] = [
      0,
      off.indexOf('await holdForLightHeads('),
      off.indexOf('await writeRuleset()'),
    ];
    expect(variable).toBeLessThan(hold);
    expect(hold).toBeLessThan(rule);
    expect(off.match(/await writeRuleset\(\)/g)).toHaveLength(1);
  });
});

describe("the writer's variable is the one ci.yml reads", () => {
  const ci = parse(readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8'));
  const mode = (ci.jobs.changes.steps as any[]).find((step) => step.id === 'mode');

  it('its name and both values are the constants the reader exports, imported and not copied', () => {
    expect(MERGE_QUEUE_VARIABLE).toEqual({ name: SWITCH, on: ON, off: OFF });
    expect(Object.isFrozen(MERGE_QUEUE_VARIABLE)).toBe(true);
    expect(SRC).toContain("import { OFF, ON, SWITCH } from './pull-request-run-mode.mjs';");
    expect(SRC).toContain(
      'export const MERGE_QUEUE_VARIABLE = Object.freeze({ name: SWITCH, on: ON, off: OFF });'
    );
    // No second spelling anywhere in the writer's code: the name appears in its comments only.
    const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n');
    expect(code).not.toContain(SWITCH);
    expect(code.match(/MERGE_QUEUE_VARIABLE\s*=[^=]/g)).toHaveLength(1);
  });

  it('ci.yml starts its light step on exactly that name and that value', () => {
    expect(mode.if).toBe(
      `github.event_name == 'pull_request' && vars.${MERGE_QUEUE_VARIABLE.name} == '${MERGE_QUEUE_VARIABLE.on}'`
    );
    expect(mode.env.SWITCH_VALUE).toBe(`\${{ vars.${MERGE_QUEUE_VARIABLE.name} }}`);
    expect(mode.run).toBe('node scripts/ci/pull-request-run-mode.mjs');
  });

  it('the reader takes what the writer writes: its `on` can be light, its `off` never is', () => {
    const finished = { eventName: 'pull_request', draft: 'false', headCurrent: 'true' };
    expect(completeBeforeAsking({ ...finished, switchValue: MERGE_QUEUE_VARIABLE.on })).toBeNull();
    expect(completeBeforeAsking({ ...finished, switchValue: MERGE_QUEUE_VARIABLE.off })).toContain(
      `${MERGE_QUEUE_VARIABLE.name} is not`
    );
    // Unset is what `off` is, which is why the proof write of `on` may create the variable as `off`.
    expect(completeBeforeAsking({ ...finished, switchValue: undefined })).toEqual(
      completeBeforeAsking({ ...finished, switchValue: MERGE_QUEUE_VARIABLE.off })
    );
  });

  it('a run of the writer as it is shipped moves that variable with the rule', async () => {
    const on = await drive(['--stage=2', '--merge-queue=on'], {}, { variable: undefined });
    expect(on.code).toBe(0);
    expect(on.writes().map((c) => [c.method, c.path, c.body?.value])).toEqual([
      ['POST', '/actions/variables', OFF],
      ['PUT', `/rulesets/${ID}`, undefined],
      ['PATCH', `/actions/variables/${SWITCH}`, ON],
    ]);
    expect(on.state.variable).toBe(ON);
    expect(queueOf(on.state.ruleset)).toHaveLength(1);
    const off = await drive(
      ['--stage=2', '--merge-queue=off'],
      { ruleset: liveRuleset([LIVE_QUEUE]), variable: ON },
      { variable: undefined }
    );
    expect(off.code).toBe(0);
    expect(off.writes().map((c) => [c.method, c.path, c.body?.value])).toEqual([
      ['PATCH', `/actions/variables/${SWITCH}`, OFF],
      ['PUT', `/rulesets/${ID}`, undefined],
    ]);
    expect(off.state.variable).toBe(OFF);
    expect(queueOf(off.state.ruleset)).toEqual([]);
  });

  it('--dry-run prints both changes, the rule and the variable, and sends nothing', async () => {
    const on = await drive(
      ['--stage=2', '--merge-queue=on', '--dry-run'],
      {},
      { variable: undefined }
    );
    expect(on.code).toBe(0);
    expect(on.writes()).toEqual([]);
    expect(on.out).toMatch(/^\s+\+ rule merge_queue \{/m);
    expect(on.out).toContain(
      `Repository variable ${SWITCH}: not set -> "${ON}", in the same operation as the rule (the rule first, then the variable).`
    );
    const off = await drive(
      ['--stage=2', '--merge-queue=off', '--dry-run'],
      {
        ruleset: liveRuleset([LIVE_QUEUE]),
        variable: ON,
        pulls: [{ number: 41, light: true }, { number: 42 }],
      },
      { variable: undefined }
    );
    expect(off.code).toBe(0);
    expect(off.writes()).toEqual([]);
    expect(off.out).toMatch(/^\s+- rule merge_queue \{/m);
    expect(off.out).toContain(
      `Repository variable ${SWITCH}: "${ON}" -> "${OFF}", in the same operation as the rule (the variable first, then the rule).`
    );
    expect(off.out).toContain(
      'Open pull requests green only from a light run, read just now (2 finished open pull request(s)): 1.'
    );
    expect(off.out).toContain('#41 ');
    expect(off.out).toContain('re-run: env -u GH_TOKEN -u GITHUB_TOKEN gh run rerun 9041');
    expect(off.out).toContain('--dry-run: nothing sent.');
  });
});

describe('--merge-queue=off never removes the queue under a pull request that is green only from a light run', () => {
  const names = (calls: Call[]) =>
    calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
  const PATH = '/actions/variables/MERGE_QUEUE_STATE';
  const OFF_ARGS = ['--stage=2', '--merge-queue=off'];
  const queued = (more: Sim = {}): Sim => ({
    ruleset: liveRuleset([LIVE_QUEUE]),
    variable: 'on',
    ...more,
  });

  it('holds: the variable goes off, the rule stays, and each pull request is named with its re-run command', async () => {
    const { code, calls, state, errors } = await drive(
      OFF_ARGS,
      queued({ pulls: [{ number: 40 }, { number: 41, light: true }, { number: 43, light: true }] }),
      { variable: VARIABLE }
    );
    expect(code).toBe(2);
    expect(names(calls)).toEqual([`PATCH ${PATH}`]);
    expect(state.variable).toBe('off');
    expect(queueOf(state.ruleset)).toEqual([LIVE_QUEUE]);
    expect(errors).toContain('HELD: the merge queue rule was NOT removed.');
    expect(errors).toContain('2 open pull request(s) are green only from a light run');
    expect(errors).toContain(
      `#41 ${'0'.repeat(38)}29  re-run: env -u GH_TOKEN -u GITHUB_TOKEN gh run rerun 9041`
    );
    expect(errors).toContain('re-run: env -u GH_TOKEN -u GITHUB_TOKEN gh run rerun 9043');
    expect(errors).not.toContain('#40 ');
    expect(errors).toContain(
      'All of them: for run in 9041 9043; do env -u GH_TOKEN -u GITHUB_TOKEN gh run rerun "$run"; done'
    );
    expect(errors).toContain(
      'LIVE NOW: the merge queue rule is ON and MERGE_QUEUE_STATE is "off" (set by this run and left there on purpose)'
    );
    expect(errors).toContain('No argument skips this.');
  });

  it('releases: once each named run has been run again, the same command removes the rule', async () => {
    const pulls: Pull[] = [{ number: 41, light: true }];
    const held = await drive(OFF_ARGS, queued({ pulls }), { variable: VARIABLE });
    expect(held.code).toBe(2);
    // What the held run left live, with the named run re-run: complete now, because the variable is off.
    const released = await drive(
      OFF_ARGS,
      {
        ruleset: held.state.ruleset,
        variable: held.state.variable,
        pulls: [{ number: 41, light: false }],
      },
      { variable: VARIABLE }
    );
    expect(released.code).toBe(0);
    expect(names(released.calls)).toEqual([`PUT /rulesets/${ID}`]);
    expect(queueOf(released.state.ruleset)).toEqual([]);
    expect(released.state.variable).toBe('off');
    expect(released.out).toContain('No open pull request is green only from a light run');
  });

  it('with the variable already off nothing at all is written while one is light', async () => {
    const { code, writes, errors, state } = await drive(
      OFF_ARGS,
      queued({ variable: 'off', pulls: [{ number: 41, light: true }] }),
      { variable: VARIABLE }
    );
    expect(code).toBe(2);
    expect(writes()).toEqual([]);
    expect(errors).toContain('REFUSED: the merge queue rule was NOT removed.');
    expect(queueOf(state.ruleset)).toEqual([LIVE_QUEUE]);
  });

  it('the reading that decides is the one made after the variable is off', async () => {
    // Nobody is light when the run starts. A run that had read `on` finishes light while the variable is written.
    const { code, calls, state, errors, out } = await drive(
      OFF_ARGS,
      queued({
        pulls: [{ number: 41 }],
        after: (call, world) => {
          if (call.path.startsWith('/actions/variables')) world.pulls[0].light = true;
        },
      }),
      { variable: VARIABLE }
    );
    expect(out).toContain('read just now (1 finished open pull request(s)): none.');
    expect(code).toBe(2);
    expect(names(calls)).toEqual([`PATCH ${PATH}`]);
    expect(queueOf(state.ruleset)).toEqual([LIVE_QUEUE]);
    expect(errors).toContain('gh run rerun 9041');
    // Both readings were made: the list was asked for before the write and again after it.
    const order = calls.map((c) =>
      c.path.startsWith('/pulls') ? 'list' : c.method === 'PATCH' ? 'variable' : ''
    );
    expect(order.filter(Boolean)).toEqual(['list', 'variable', 'list']);
  });

  it('a "What changed" that has not finished is waited for, and a complete one then releases', async () => {
    let asked = 0;
    const { code, slept, state, calls } = await drive(
      OFF_ARGS,
      queued({ pulls: [{ number: 41, status: 'in_progress' }] }),
      {
        variable: VARIABLE,
        sleep: async () => {
          asked += 1;
        },
      }
    );
    // The simulated check never finishes on its own here, so the run waits its whole allowance and holds.
    expect(asked).toBe(PENDING_WAIT.rounds);
    expect(slept).toEqual([]);
    expect(code).toBe(2);
    expect(queueOf(state.ruleset)).toEqual([LIVE_QUEUE]);
    expect(names(calls)).toEqual([`PATCH ${PATH}`]);

    const finishing = github(queued({ pulls: [{ number: 41, status: 'queued' }] }));
    const errors: string[] = [];
    let rounds = 0;
    const done = await run({
      args: OFF_ARGS,
      token: 'simulated-token',
      fetchImpl: finishing.fetchImpl as unknown as typeof fetch,
      log: () => {},
      err: (line: string) => errors.push(line),
      variable: VARIABLE,
      sleep: async () => {
        if (++rounds === 2) finishing.state.pulls[0].status = 'completed';
      },
    });
    expect(done).toBe(0);
    expect(rounds).toBe(2);
    expect(queueOf(finishing.state.ruleset)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('a "What changed" that finishes light after the wait holds the rule', async () => {
    const hub = github(queued({ pulls: [{ number: 41, status: 'in_progress' }] }));
    const errors: string[] = [];
    const code = await run({
      args: OFF_ARGS,
      token: 'simulated-token',
      fetchImpl: hub.fetchImpl as unknown as typeof fetch,
      log: () => {},
      err: (line: string) => errors.push(line),
      variable: VARIABLE,
      sleep: async () => {
        Object.assign(hub.state.pulls[0], { status: 'completed', light: true });
      },
    });
    expect(code).toBe(2);
    expect(queueOf(hub.state.ruleset)).toEqual([LIVE_QUEUE]);
    expect(errors.join('\n')).toContain('gh run rerun 9041');
  });

  it('says how long it waited for the ones it still cannot tell', async () => {
    const { errors } = await drive(
      OFF_ARGS,
      queued({ pulls: [{ number: 41, status: 'in_progress' }] }),
      { variable: VARIABLE, pendingWait: { rounds: 2, ms: 15_000 } }
    );
    expect(errors).toContain(
      '1 open pull request(s) have a "What changed" that has not finished after 30 seconds'
    );
    expect(errors).toContain('https://github.com/o/r/actions/runs/9041/job/1');
  });

  const unreadable: [string, (c: Call) => number | undefined][] = [
    ['the list of pull requests', (c) => (c.path.startsWith('/pulls') ? 403 : undefined)],
    ['the checks of a head', (c) => (c.path.includes('/check-runs?') ? 403 : undefined)],
    ['the notices of a check', (c) => (c.path.includes('/annotations') ? 500 : undefined)],
  ];
  it.each(unreadable)(
    'a token that cannot read %s is refused before the variable moves',
    async (_name, fail) => {
      const { code, writes, errors, state } = await drive(
        OFF_ARGS,
        queued({ pulls: [{ number: 41, light: true }], fail }),
        { variable: VARIABLE }
      );
      expect(code).toBe(1);
      expect(writes()).toEqual([]);
      expect(state.variable).toBe('on');
      expect(errors).toContain('could not all be read');
      expect(errors).toContain('Nothing was sent.');
    }
  );

  it('could not tell after the variable is off is a hold, never a removal', async () => {
    let lists = 0;
    const { code, calls, state, errors } = await drive(
      OFF_ARGS,
      queued({
        pulls: [{ number: 41 }],
        fail: (c) => (c.path.startsWith('/pulls') && ++lists === 2 ? 502 : undefined),
      }),
      { variable: VARIABLE }
    );
    expect(code).toBe(2);
    expect(names(calls)).toEqual([`PATCH ${PATH}`]);
    expect(queueOf(state.ruleset)).toEqual([LIVE_QUEUE]);
    expect(errors).toContain('Could not tell is not "none"');
  });

  it('a draft is not counted: it cannot merge, and marking it ready starts a complete run', async () => {
    const { code, state } = await drive(
      OFF_ARGS,
      queued({ pulls: [{ number: 41, light: true, draft: true }] }),
      { variable: VARIABLE }
    );
    expect(code).toBe(0);
    expect(queueOf(state.ruleset)).toEqual([]);
  });

  it('no argument skips the check', async () => {
    expect(Object.keys(parseArgs(['--stage=2', '--merge-queue=off'])).sort()).toEqual([
      'allowDrop',
      'dryRun',
      'mergeQueue',
      'problems',
      'stage',
    ]);
    for (const extra of [
      '--force',
      '-f',
      '--yes',
      '--skip-light-heads',
      '--no-light-check',
      '--emergency',
      '--allow-drop=light',
    ]) {
      const { code, state } = await drive(
        [...OFF_ARGS, extra],
        queued({ pulls: [{ number: 41, light: true }] }),
        { variable: VARIABLE }
      );
      expect(code, extra).toBe(2);
      expect(queueOf(state.ruleset), extra).toEqual([LIVE_QUEUE]);
    }
    // Nothing in the writer reads the environment to decide it, and the hold has one way out: none left.
    const hold = SRC.slice(
      SRC.indexOf('const holdForLightHeads = async'),
      SRC.indexOf('if (!touchesVariable) {')
    );
    expect(hold).not.toMatch(/process\.env|allowDrop|dryRun|args\b/);
    expect(hold.match(/return false;/g)).toHaveLength(2);
  });

  it('a writer given no variable holds the rule all the same', async () => {
    const { code, writes, state } = await drive(
      OFF_ARGS,
      queued({ pulls: [{ number: 41, light: true }] })
    );
    expect(code).toBe(2);
    expect(writes()).toEqual([]);
    expect(queueOf(state.ruleset)).toEqual([LIVE_QUEUE]);
  });

  it('with no queue live there is nothing to hold, and no pull request is read', async () => {
    const { code, calls, state } = await drive(
      OFF_ARGS,
      { variable: 'on', pulls: [{ number: 41, light: true }] },
      { variable: VARIABLE }
    );
    expect(code).toBe(0);
    expect(calls.some((c) => c.path.startsWith('/pulls'))).toBe(false);
    expect(state.variable).toBe('off');
  });

  it('the hold is asked after the variable and before the rule, and only the rule waits for it', async () => {
    const asked: string[] = [];
    const ok = async () => ({ status: 204, body: null });
    const code = await applyQueueAndVariable({
      api: async (path: string, init: { method?: string } = {}) => {
        asked.push(`${init.method ?? 'GET'} ${path}`);
        return ok();
      },
      choice: 'off',
      variable: VARIABLE,
      before: 'on',
      writeRuleset: async () => (asked.push('rule'), { ok: true, status: 200 }),
      restoreRuleset: async () => ({ ok: true, status: 200 }),
      holdForLightHeads: async ({ reread }: { reread: boolean }) => (
        asked.push(`hold reread=${reread}`),
        true
      ),
      log: () => {},
      err: () => {},
    });
    expect(code).toBe(2);
    expect(asked).toEqual([`PATCH ${PATH}`, 'hold reread=true']);
  });

  it('the writer reads pull requests with the very reading the script uses', async () => {
    expect(SRC).toContain("from './light-pull-request-heads.mjs';");
    expect(SRC).toContain('lightHeadsAsync({ repository }, ask)');
    // One reading, two readers: the same answers, path for path, whether the reader answers now or later.
    const hub = github({
      pulls: [{ number: 41, light: true }, { number: 42 }, { number: 44, status: 'queued' }],
    });
    const answers = new Map<string, unknown>();
    const later = async (path: string) => {
      const res = await hub.fetchImpl(`https://api.github.com/${path}`);
      const body = await res.json();
      answers.set(path, body);
      return body;
    };
    const fromWriter = await lightHeadsAsync({ repository: 'o/r' }, later);
    const fromScript = lightHeads({ repository: 'o/r' }, (path: string) => answers.get(path));
    expect(fromWriter).toEqual(fromScript);
    expect(fromWriter.heads.map((head: { state: string }) => head.state)).toEqual([
      'light',
      'complete',
      'pending',
    ]);
    expect(fromWriter.unread).toBe(true);
    expect(fromWriter.listRead).toBe(true);
  });
});
