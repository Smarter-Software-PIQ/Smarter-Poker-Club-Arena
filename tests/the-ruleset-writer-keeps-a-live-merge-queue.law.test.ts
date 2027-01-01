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
 *   - the repository variable that tells CI the queue is on (an extension point
 *     until the design names it) changes with the rule or not at all.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  MERGE_QUEUE_RULE,
  MERGE_QUEUE_VARIABLE,
  REQUIRED_CHECKS,
  buildPayload,
  mergeGroupLawOnThisTree,
  parseArgs,
  planMergeQueue,
  rulesetDiff,
  run,
  treeDiffersFromMain,
} from '../scripts/ci/apply-main-ruleset.mjs';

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
type Sim = {
  ruleset?: any | null;
  variable?: string | null;
  fail?: (call: Call) => number | undefined;
  broken?: (call: Call) => boolean;
};
/** A simulated GitHub: it holds one ruleset and one variable, records every call, and applies the writes. */
function github(sim: Sim = {}) {
  const state = {
    ruleset: sim.ruleset === undefined ? liveRuleset() : sim.ruleset,
    variable: sim.variable === undefined ? null : sim.variable,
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
  const code = await run({
    args,
    token: 'simulated-token',
    fetchImpl: hub.fetchImpl as unknown as typeof fetch,
    log: (line: string) => out.push(String(line)),
    err: (line: string) => errors.push(String(line)),
    law: async () => [],
    differsFromMain: () => null,
    variable: null,
    ...over,
  });
  return { code, out: out.join('\n'), errors: errors.join('\n'), ...hub };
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

  it('is not named by the design yet, so the writer writes no variable (extension point)', async () => {
    expect(MERGE_QUEUE_VARIABLE).toBeNull();
    expect(SRC).toContain('export const MERGE_QUEUE_VARIABLE = null;');
    const { code, calls, out } = await drive(
      ['--stage=2', '--merge-queue=on'],
      {},
      { variable: MERGE_QUEUE_VARIABLE }
    );
    expect(code).toBe(0);
    expect(calls.some((c) => c.path.startsWith('/actions/variables'))).toBe(false);
    expect(out).toContain(
      'No repository variable is tied to the queue yet (MERGE_QUEUE_VARIABLE is null)'
    );
  });

  it('on: the rule first, then the variable', async () => {
    const created = await drive(['--stage=2', '--merge-queue=on'], {}, { variable: VARIABLE });
    expect(created.code).toBe(0);
    expect(names(created.calls)).toEqual([`PUT /rulesets/${ID}`, 'POST /actions/variables']);
    expect(created.state.variable).toBe('on');
    const updated = await drive(
      ['--stage=2', '--merge-queue=on'],
      { variable: 'off' },
      { variable: VARIABLE }
    );
    expect(names(updated.calls)).toEqual([
      `PUT /rulesets/${ID}`,
      'PATCH /actions/variables/MERGE_QUEUE_STATE',
    ]);
    expect(updated.state.variable).toBe('on');
    expect(queueOf(updated.state.ruleset)).toHaveLength(1);
  });

  it('off: the variable first, then the rule', async () => {
    const { code, calls, state } = await drive(
      ['--stage=2', '--merge-queue=off'],
      { ruleset: liveRuleset([LIVE_QUEUE]), variable: 'on' },
      { variable: VARIABLE }
    );
    expect(code).toBe(0);
    expect(names(calls)).toEqual([
      'PATCH /actions/variables/MERGE_QUEUE_STATE',
      `PUT /rulesets/${ID}`,
    ]);
    expect(state.variable).toBe('off');
    expect(queueOf(state.ruleset)).toEqual([]);
  });

  it('on, and the variable cannot be written: the ruleset is put back as it was read', async () => {
    const before = liveRuleset();
    const { code, calls, state, errors } = await drive(
      ['--stage=2', '--merge-queue=on'],
      {
        ruleset: before,
        variable: 'off',
        fail: (c) => (c.method === 'PATCH' ? 403 : undefined),
      },
      { variable: VARIABLE }
    );
    expect(code).toBe(1);
    expect(names(calls)).toEqual([
      `PUT /rulesets/${ID}`,
      'PATCH /actions/variables/MERGE_QUEUE_STATE',
      `PUT /rulesets/${ID}`,
    ]);
    expect(queueOf(state.ruleset)).toEqual([]);
    expect(state.ruleset.rules).toEqual(before.rules);
    expect(state.variable).toBe('off');
    expect(errors).toContain('Nothing is changed');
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
    expect(names(calls)).toEqual([
      'PATCH /actions/variables/MERGE_QUEUE_STATE',
      `PUT /rulesets/${ID}`,
      'PATCH /actions/variables/MERGE_QUEUE_STATE',
    ]);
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
    expect(names(calls)).toEqual(['PATCH /actions/variables/MERGE_QUEUE_STATE']);
    expect(queueOf(state.ruleset)).toEqual([LIVE_QUEUE]);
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
      'DELETE /actions/variables/MERGE_QUEUE_STATE',
    ]);
    expect(state.variable).toBeNull();
  });

  it('a second failure says exactly what is live', async () => {
    let puts = 0;
    const { code, errors } = await drive(
      ['--stage=2', '--merge-queue=on'],
      {
        variable: 'off',
        fail: (c) =>
          c.method === 'PATCH' ? 403 : c.method === 'PUT' && ++puts === 2 ? 500 : undefined,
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

  it('without --merge-queue the variable is neither read nor written', async () => {
    const { code, calls } = await drive(
      ['--stage=2'],
      { ruleset: liveRuleset([LIVE_QUEUE]), variable: 'on' },
      { variable: VARIABLE }
    );
    expect(code).toBe(0);
    expect(calls.some((c) => c.path.startsWith('/actions/variables'))).toBe(false);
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
    const on = body.slice(
      body.indexOf("if (choice === 'on') {"),
      body.indexOf('if (variableMoves) {')
    );
    expect(on.indexOf('await writeRuleset()')).toBeGreaterThan(0);
    expect(on.indexOf('await writeRuleset()')).toBeLessThan(on.indexOf('await setVariable('));
    const off = body.slice(body.indexOf('if (variableMoves) {'));
    expect(off.indexOf('await setVariable(')).toBeLessThan(off.indexOf('await writeRuleset()'));
  });
});
